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
    if model.is_empty() { model = "gpt-4o".to_string(); }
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

pub(crate) async fn chat_complete_with(
    provider_id: &str,
    model: &str,
    base_url: &str,
    api_key: &str,
    messages: Vec<Value>,
    temperature: f64,
    max_tokens: u32,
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
    let body = json!({
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "stream": false,
        "max_tokens": max_tokens,
    });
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
