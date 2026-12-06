// Shared LLM completion helper (Phase 2 provider resolution + reqwest calls).
// Used by chat, benchmark grading, news explain, AI ticker search, backtest summary.

use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::time::Duration;


fn scoped_setting(conn: &Connection, key: &str) -> Option<String> {
    let user = crate::session_user_id(conn);
    let scoped = user.as_ref().map(|u| format!("user:{}:{}", u, key));
    if let Some(k) = &scoped {
        if let Some(v) = crate::db_setting(conn, k) { return Some(v); }
    }
    crate::db_setting(conn, key)
}

pub(crate) fn resolve_provider(conn: &Connection, provider_override: Option<&str>, model_override: Option<&str>) -> (String, String, String, String) {
    let provider_id = provider_override.map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| scoped_setting(conn, "selectedProvider"))
        .unwrap_or_else(|| "openai".to_string());
    let mut model = model_override.map(|s| s.to_string()).filter(|s| !s.is_empty())
        .or_else(|| scoped_setting(conn, "selectedModel"))
        .unwrap_or_default();
    if model.is_empty() {
        // Fall back to the provider's first known model.
        let models_json: Option<String> = conn.query_row("SELECT models FROM providers WHERE id = ?1", rusqlite::params![provider_id], |r| r.get::<_, String>(0)).optional().ok().flatten();
        if let Some(models_json) = models_json {
            if let Ok(arr) = serde_json::from_str::<Value>(&models_json) {
                if let Some(first) = arr.as_array().and_then(|a| a.first()).and_then(|v| v.as_str()) { model = first.to_string(); }
            }
        }
    }
    // Stale-model guard: a saved model belonging to a *different* provider
    // (e.g. 'gpt-4o' left over after switching to Gemini) would 403/404 at the
    // provider. If the resolved model is in another provider's known list but
    // not this provider's, fall back to this provider's first known model.
    // Custom-typed models (in no list) are left untouched.
    {
        let mut all: Vec<(String, Vec<String>)> = Vec::new();
        if let Ok(mut stmt) = conn.prepare("SELECT id, models FROM providers") {
            if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
                for row in rows.flatten() {
                    let models: Vec<String> = serde_json::from_str::<Value>(&row.1).ok()
                        .and_then(|v| v.as_array().cloned()).unwrap_or_default().iter()
                        .filter_map(|m| m.as_str().map(|s| s.to_string())).collect();
                    all.push((row.0, models));
                }
            }
        }
        if let Some((_, own)) = all.iter().find(|(id, _)| id == &provider_id) {
            if !own.is_empty() && !own.contains(&model) {
                let belongs_elsewhere = all.iter().any(|(id, ms)| id != &provider_id && ms.contains(&model));
                if belongs_elsewhere { model = own[0].clone(); }
            }
        }
    }
    let mut base_url = crate::provider_base_url(conn, &provider_id);
    if provider_id == "custom" {
        if let Some(custom) = scoped_setting(conn, "customBaseUrl") {
            if !custom.is_empty() { base_url = custom; }
        }
    }
    let user_id = crate::session_user_id(conn);
    let api_key = crate::keychain_get(&provider_id, user_id.as_deref()).unwrap_or_default();
    (provider_id, model, base_url, api_key)
}

/// User-selected reasoning effort tier (TopBar segmented control, persisted
/// as the reasoningEffort setting). Maps to provider-native knobs where
/// they exist (OpenAI-compatible reasoning_effort, Anthropic thinking
/// budgets, Gemini thought inclusion via Rig) plus harness-side limits:
/// agent max_turns and recursive self-verification passes in services.
#[derive(Clone, Copy, Debug)]
pub(crate) struct EffortConfig {
    pub tier: &'static str,
    pub thinking_budget: Option<i64>,
    pub openai_effort: &'static str,
    pub max_turns: usize,
    pub verify_passes: usize,
}

pub(crate) fn effort_from_str(s: &str) -> EffortConfig {
    match s.trim().to_lowercase().as_str() {
        "low" => EffortConfig { tier: "low", thinking_budget: Some(1024), openai_effort: "low", max_turns: 10, verify_passes: 0 },
        "high" => EffortConfig { tier: "high", thinking_budget: Some(8192), openai_effort: "high", max_turns: 35, verify_passes: 1 },
        "deep" => EffortConfig { tier: "deep", thinking_budget: Some(16384), openai_effort: "high", max_turns: 50, verify_passes: 2 },
        _ => EffortConfig { tier: "medium", thinking_budget: Some(4096), openai_effort: "medium", max_turns: 25, verify_passes: 0 },
    }
}

pub(crate) fn effort_from_setting(conn: &Connection) -> EffortConfig {
    scoped_setting(conn, "reasoningEffort")
        .map(|s| effort_from_str(&s))
        .unwrap_or_else(|| effort_from_str("medium"))
}

pub(crate) async fn chat_complete(
    conn: &Connection,
    provider_override: Option<&str>,
    model_override: Option<&str>,
    messages: Vec<Value>,
    temperature: f64,
    max_tokens: u32,
) -> Result<(String, String, String), String> {
    let (provider_id, model, base_url, api_key) = resolve_provider(conn, provider_override, model_override);
    let content = chat_complete_with(&provider_id, &model, &base_url, &api_key, messages, temperature, max_tokens).await?;
    Ok((content, provider_id, model))
}

pub(crate) fn provider_models(conn: &Connection, provider_id: &str) -> Vec<String> {
    let models_json: Option<String> = conn.query_row("SELECT models FROM providers WHERE id = ?1", rusqlite::params![provider_id], |r| r.get::<_, String>(0)).optional().ok().flatten();
    match models_json {
        Some(raw) => serde_json::from_str::<Value>(&raw).ok().and_then(|v| v.as_array().cloned()).unwrap_or_default().iter().filter_map(|m| m.as_str().map(|s| s.to_string())).collect(),
        None => Vec::new(),
    }
}

/// Try the resolved model, then each candidate from the provider's known
/// model list (free-tier models are seeded first), until one succeeds.
/// This turns a hard 403/404 on a single model into a working chat when the
/// key can access any other listed model.
pub(crate) async fn chat_complete_cascade_with(
    provider_id: &str,
    base_url: &str,
    api_key: &str,
    first_model: &str,
    candidates: &[String],
    messages: Vec<Value>,
    temperature: f64,
    max_tokens: u32,
) -> Result<(String, String, String), String> {
    let mut tried: Vec<String> = Vec::new();
    let mut ordered: Vec<String> = Vec::new();
    for m in std::iter::once(first_model.to_string()).chain(candidates.iter().cloned()) {
        if !m.is_empty() && !ordered.contains(&m) { ordered.push(m); }
    }
    ordered.truncate(5);
    let mut last_err = String::new();
    for model in &ordered {
        tried.push(model.clone());
        match chat_complete_with(provider_id, model, base_url, api_key, messages.clone(), temperature, max_tokens).await {
            Ok(content) => return Ok((content, provider_id.to_string(), model.clone())),
            Err(e) => last_err = e,
        }
    }
    Err(format!("{} (tried models: {})", last_err, tried.join(", ")))
}

pub(crate) async fn chat_complete_cascade_with_effort(
    provider_id: &str,
    base_url: &str,
    api_key: &str,
    first_model: &str,
    candidates: &[String],
    messages: Vec<Value>,
    temperature: f64,
    max_tokens: u32,
    effort: Option<EffortConfig>,
) -> Result<(String, String, String), String> {
    let mut tried: Vec<String> = Vec::new();
    let mut ordered: Vec<String> = Vec::new();
    for m in std::iter::once(first_model.to_string()).chain(candidates.iter().cloned()) {
        if !m.is_empty() && !ordered.contains(&m) { ordered.push(m); }
    }
    ordered.truncate(5);
    let mut last_err = String::new();
    for model in &ordered {
        tried.push(model.clone());
        match chat_complete_with_effort(provider_id, model, base_url, api_key, messages.clone(), temperature, max_tokens, effort).await {
            Ok(content) => return Ok((content, provider_id.to_string(), model.clone())),
            Err(e) => last_err = e,
        }
    }
    Err(format!("{} (tried models: {})", last_err, tried.join(", ")))
}

pub(crate) async fn chat_complete_with(
    provider_id: &str,
    model: &str,
    base_url: &str,
    api_key: &str,
    messages: Vec<Value>,
    temperature: f64,
    max_tokens: u32,
) -> Result<String, String> {
    chat_complete_with_effort(provider_id, model, base_url, api_key, messages, temperature, max_tokens, None).await
}
pub(crate) async fn chat_complete_with_effort(
    provider_id: &str,
    model: &str,
    base_url: &str,
    api_key: &str,
    messages: Vec<Value>,
    temperature: f64,
    max_tokens: u32,
    effort: Option<EffortConfig>,
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let base = base_url.trim_end_matches('/');
    if provider_id == "anthropic" {
        let system: Vec<String> = messages.iter().filter(|m| m.get("role").and_then(|v| v.as_str()) == Some("system"))
            .filter_map(|m| m.get("content").and_then(|v| v.as_str()).map(|s| s.to_string())).collect();
        let convo: Vec<Value> = messages.iter().filter(|m| m.get("role").and_then(|v| v.as_str()) != Some("system")).cloned().collect();
        let mut body = json!({
            "model": model,
            "messages": convo,
            "max_tokens": max_tokens,
            "temperature": temperature,
        });
        if !system.is_empty() { body["system"] = json!(system.join("\n\n")); }
        if let Some(cfg) = effort {
            if let Some(budget) = cfg.thinking_budget {
                body["thinking"] = json!({"type": "enabled", "budget_tokens": budget});
                let need = (budget as u32).saturating_add(1024);
                if body.get("max_tokens").and_then(|v| v.as_u64()).map(|v| v < need as u64).unwrap_or(true) { body["max_tokens"] = json!(need); }
                if let Some(obj) = body.as_object_mut() { obj.remove("temperature"); }
            }
        }
        let mut req = client.post(format!("{}/messages", base))
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json");
        if !api_key.is_empty() { req = req.header("x-api-key", api_key); }
        let resp = req.json(&body).send().await.map_err(|e| e.to_string())?;
        let status = resp.status();
        let text = resp.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() { return Err(format!("Provider API error {}: {}", status.as_u16(), truncate(&text, 400))); }
        let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let joined = v.get("content").and_then(|c| c.as_array()).map(|arr| arr.iter()
            .filter_map(|b| b.get("text").and_then(|t| t.as_str())).collect::<Vec<_>>().join(""))
            .unwrap_or_default();
        return Ok(joined);
    }
    let mut body = json!({
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "stream": false,
        "max_tokens": max_tokens,
    });
        if let Some(cfg) = effort {
        if matches!(provider_id, "openai" | "google" | "custom" | "deepseek" | "xai") {
            body["reasoning_effort"] = json!(cfg.openai_effort);
        }
    }
    let mut req = client.post(format!("{}/chat/completions", base)).header("content-type", "application/json");
    if !api_key.is_empty() { req = req.bearer_auth(api_key); }
    let resp = req.json(&body).send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() { return Err(format!("Provider API error {}: {}", status.as_u16(), truncate(&text, 400))); }
    let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let content = v.get("choices").and_then(|c| c.get(0)).and_then(|c| c.get("message")).and_then(|m| m.get("content")).and_then(|c| c.as_str()).unwrap_or("").to_string();
    Ok(content)
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max { s.to_string() } else { s.chars().take(max).collect() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn effort_tiers_escalate_monotonically() {
        let low = effort_from_str("low");
        let med = effort_from_str("medium");
        let high = effort_from_str("high");
        let deep = effort_from_str("deep");
        assert!(low.max_turns < med.max_turns && med.max_turns < high.max_turns && high.max_turns < deep.max_turns);
        assert_eq!(low.verify_passes, 0);
        assert_eq!(med.verify_passes, 0);
        assert_eq!(high.verify_passes, 1);
        assert_eq!(deep.verify_passes, 2);
        assert_eq!(deep.openai_effort, "high");
        assert_eq!(effort_from_str("nonsense").tier, "medium");
        assert_eq!(effort_from_str("DEEP").tier, "deep");
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    /// Minimal HTTP/1.1 mock server for integration tests: handler maps
    /// (path, body) -> JSON response string. Returns (port, captured bodies).
    pub(crate) fn start_mock<F: Fn(&str, &str) -> String + Send + 'static>(handler: F) -> (usize, Arc<Mutex<Vec<String>>>) {
        start_mock_typed(move |path, body| ("application/json".to_string(), handler(path, body)))
    }

    pub(crate) fn start_mock_typed<F: Fn(&str, &str) -> (String, String) + Send + 'static>(handler: F) -> (usize, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let bodies: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let bodies2 = bodies.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
                let mut raw: Vec<u8> = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    match stream.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(n) => {
                            raw.extend_from_slice(&chunk[..n]);
                            let text = String::from_utf8_lossy(&raw);
                            if let Some(hend) = text.find("\r\n\r\n") {
                                let mut clen = 0usize;
                                for line in text[..hend].lines() {
                                    if line.to_lowercase().starts_with("content-length:") {
                                        clen = line.split(':').nth(1).and_then(|v| v.trim().parse().ok()).unwrap_or(0);
                                    }
                                }
                                if raw.len() >= hend + 4 + clen { break; }
                            }
                        }
                        Err(_) => break,
                    }
                }
                let text = String::from_utf8_lossy(&raw).to_string();
                let first_line = text.lines().next().unwrap_or("").to_string();
                let path = first_line.split_whitespace().nth(1).unwrap_or("/").to_string();
                let body = text.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
                bodies2.lock().unwrap().push(body.clone());
                let (content_type, json) = handler(&path, &body);
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", content_type, json.len(), json);
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        (port as usize, bodies)
    }
}

#[cfg(test)]
mod tests_mock {
    use super::*;
    fn run_async<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap().block_on(f)
    }

    #[test]
    fn mock_local_roundtrip_skill_reaches_wire_and_local_skips_reasoning_effort() {
        let (port, bodies) = test_support::start_mock(|_path, _body| {
            json!({"choices": [{"message": {"content": "local answer 42"}}]}).to_string()
        });
        let base = format!("http://127.0.0.1:{}/v1", port);
        let msgs = vec![
            json!({"role": "system", "content": "Learned skill: use the calculate tool for SIP numbers."}),
            json!({"role": "user", "content": "Compute SIP"}),
        ];
        let eff = effort_from_str("high");
        let out = run_async(chat_complete_with_effort("ollama", "llama3", &base, "", msgs.clone(), 0.3, 512, Some(eff))).unwrap();
        assert_eq!(out, "local answer 42");
        let captured = bodies.lock().unwrap()[0].clone();
        assert!(captured.contains("calculate tool for SIP"), "skill text must reach the local provider: {}", captured);
        assert!(!captured.contains("reasoning_effort"), "local endpoint must not receive reasoning_effort: {}", captured);
        let _ = run_async(chat_complete_with_effort("openai", "gpt-x", &base, "", msgs, 0.3, 512, Some(eff))).unwrap();
        let captured2 = bodies.lock().unwrap()[1].clone();
        assert!(captured2.contains("\"reasoning_effort\":\"high\""), "openai path should carry the effort tier: {}", captured2);
    }
}
