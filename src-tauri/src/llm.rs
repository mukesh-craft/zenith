// Shared LLM completion helper (Phase 2 provider resolution + reqwest calls).
// Used by chat, benchmark grading, news explain, AI ticker search, backtest summary.

use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::State;


pub(crate) fn scoped_setting(conn: &Connection, key: &str) -> Option<String> {
    let user = crate::session_user_id(conn);
    let scoped = user.as_ref().map(|u| format!("user:{}:{}", u, key));
    if let Some(k) = &scoped {
        if let Some(v) = crate::db_setting(conn, k) { return Some(v); }
    }
    crate::db_setting(conn, key)
}

/// Local-Only mode (persisted setting): only Ollama/LM Studio on this Mac
/// may be used; cloud providers and Yahoo market data are disabled.
/// Enforced in resolve_provider (LLM) and at the Yahoo command/fetch layer.
pub(crate) fn local_only_enabled(conn: &Connection) -> bool {
    scoped_setting(conn, "localOnlyMode").map(|v| v.trim() == "true" || v.trim() == "1").unwrap_or(false)
}

pub(crate) static LOCAL_ONLY_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Refresh the process-wide fast-path flag consulted by Yahoo fetch helpers
/// that have no DB handle (agent tools, portfolio pricing).
pub(crate) fn refresh_local_only_static(conn: &Connection) {
    LOCAL_ONLY_ACTIVE.store(local_only_enabled(conn), std::sync::atomic::Ordering::SeqCst);
}

pub(crate) fn local_only_active() -> bool {
    LOCAL_ONLY_ACTIVE.load(std::sync::atomic::Ordering::SeqCst)
}

pub(crate) fn resolve_provider(conn: &Connection, provider_override: Option<&str>, model_override: Option<&str>) -> (String, String, String, String) {
    // An explicit per-call pick (chat picker payload, Benchmark) is trusted
    // verbatim below: Local-Only forcing and the stale-model guard must
    // never silently swap it for another provider/model.
    let explicit_provider = provider_override.map(|s| !s.trim().is_empty()).unwrap_or(false);
    let explicit_model = model_override.map(|s| !s.trim().is_empty()).unwrap_or(false);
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
    // Local-Only mode enforcement: an explicit cloud selection is overridden
    // by the local provider (never the reverse). Explicit per-call overrides
    // (e.g. Benchmark) are respected - they are the user testing that model.
    let mut provider_id = provider_id;
    if !explicit_provider && !explicit_model && local_only_enabled(conn) && !matches!(provider_id.as_str(), "ollama" | "lmstudio") {
        let has_ollama = conn.query_row("SELECT COUNT(*) FROM providers WHERE id = 'ollama'", [], |r| r.get::<_, i64>(0)).unwrap_or(0) > 0;
        provider_id = if has_ollama { "ollama".to_string() } else { "lmstudio".to_string() };
        let local_models: Vec<String> = conn.query_row("SELECT models FROM providers WHERE id = ?1", rusqlite::params![provider_id], |r| r.get::<_, String>(0))
            .optional().ok().flatten()
            .and_then(|j| serde_json::from_str::<Value>(&j).ok())
            .and_then(|v| v.as_array().cloned())
            .map(|a| a.iter().filter_map(|m| m.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        if !local_models.is_empty() && !local_models.contains(&model) {
            model = local_models[0].clone();
        }
    }
    // Stale-model guard: a saved model belonging to a *different* provider
    // (e.g. 'gpt-4o' left over after switching to Gemini) would 403/404 at the
    // provider. If the resolved model is in another provider's known list but
    // not this provider's, fall back to this provider's first known model.
    // Custom-typed models (in no list) are left untouched.
    // Skipped entirely for an explicit pick: stored lists go stale, and
    // substituting own[0] under an explicit choice is silent rerouting.
    if !explicit_model {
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

/// User-selected reasoning effort tier (composer control, persisted as
/// the reasoningEffort setting). Effort is ONLY the provider's own
/// reasoning knob: OpenAI-compatible `reasoning_effort` name, Anthropic
/// thinking budget tokens, Ollama `think` level, and Rig's portable
/// `GenerationOptions::reasoning` on the agent path. It sets NO turn,
/// token, context or verification budgets anywhere — output and
/// context limits come from the provider's own advertised window, and
/// the agent loop runs until the model stops calling tools.
#[derive(Clone, Copy, Debug)]
pub(crate) struct EffortConfig {
    pub tier: &'static str,
    pub thinking_budget: Option<i64>,
    pub openai_effort: &'static str,
    /// Ollama thinking level (provider reasoning knob for local models).
    pub local_think: &'static str,
}

/// Sentinel for direct completions: requests at/above this value mean
/// "spend the provider's full remaining context window" (omit
/// max_tokens entirely when the provider has advertised no window, so
/// the provider itself decides). Smaller explicit requests (titles,
/// benchmark grading answers) pass through unchanged. The Rig primary
/// path sets no token cap at all.
pub(crate) const CHAT_MAX_TOKENS: u32 = 32768;

/// Provider-advertised context windows, prefetched at model-fetch time
/// (and at startup for every configured provider) and persisted in the
/// `modelCtx:{provider}` settings. Keyed by (provider, model). This is
/// the ONLY source of context sizes — no local/guessed tables.
fn provider_contexts() -> &'static std::sync::RwLock<std::collections::HashMap<(String, String), u32>> {
    static MAP: std::sync::OnceLock<std::sync::RwLock<std::collections::HashMap<(String, String), u32>>> = std::sync::OnceLock::new();
    MAP.get_or_init(|| std::sync::RwLock::new(std::collections::HashMap::new()))
}

pub(crate) fn set_provider_context(provider: &str, model: &str, ctx: u32) {
    if ctx == 0 || model.is_empty() { return; }
    if let Ok(mut g) = provider_contexts().write() {
        g.insert((provider.to_lowercase(), model.to_string()), ctx);
    }
}

/// Context window the provider itself advertised for (provider, model).
pub(crate) fn provider_context(provider: &str, model: &str) -> Option<u32> {
    let key = (provider.to_lowercase(), model.to_string());
    if let Ok(g) = provider_contexts().read() {
        if let Some(v) = g.get(&key) { return Some(*v); }
    }
    None
}

/// Cache-first, then the persisted `modelCtx` setting (user-scoped).
pub(crate) fn provider_context_conn(conn: &Connection, provider: &str, model: &str) -> Option<u32> {
    if let Some(v) = provider_context(provider, model) { return Some(v); }
    let raw = scoped_setting(conn, &format!("modelCtx:{}", provider))?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    let n = v.get(model).and_then(|x| x.as_u64()).map(|n| n as u32)?;
    set_provider_context(provider, model, n);
    Some(n)
}

/// Load every persisted `modelCtx:*` setting into the in-memory cache
/// (startup hydration so paths work before/without a fresh prefetch).
pub(crate) fn hydrate_provider_contexts(conn: &Connection) {
    let mut stmt = match conn.prepare("SELECT key, value FROM settings WHERE key LIKE '%modelCtx:%'") { Ok(s) => s, Err(_) => return };
    let rows = match stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) { Ok(r) => r, Err(_) => return };
    for row in rows.flatten() {
        let (k, raw) = row;
        let Some(idx) = k.rfind("modelCtx:") else { continue };
        let provider = &k[idx + "modelCtx:".len()..];
        let Ok(v) = serde_json::from_str::<Value>(&raw) else { continue };
        if let Some(obj) = v.as_object() {
            for (model, n) in obj { if let Some(n) = n.as_u64() { set_provider_context(provider, model, n as u32); } }
        }
    }
}

/// Anthropic's API REQUIRES an explicit max_tokens and rejects values
/// above the model's output ceiling; this is that provider ceiling
/// (not a budget we chose): 64k on Sonnet/Opus-4-class, 8k elsewhere.
fn anthropic_output_ceiling(model: &str) -> u32 {
    let m = model.to_lowercase();
    if m.contains("sonnet-4") || m.contains("opus-4") { 64_000 } else { 8192 }
}

/// Rough token estimate (chars/4 + per-message overhead), sufficient
/// for budget/compaction decisions.
pub(crate) fn estimate_tokens(messages: &[Value]) -> u32 {
    let mut total: u32 = 0;
    for m in messages {
        if let Some(s) = m.get("content").and_then(|v| v.as_str()) { total += (s.chars().count() as u32) / 4 + 4; }
    }
    total
}

/// Effective output ceiling for a direct completion.
/// - Explicit small requests (< CHAT_MAX_TOKENS) pass through.
/// - Chat requests spend the provider's full remaining window when the
///   provider advertised one (context - estimated input, clamped only
///   to the provider API's own output maxima so requests cannot 400).
/// - With no advertised window, omit max_tokens (None) and let the
///   provider use its full window — except Anthropic, whose API
///   requires the field.
fn effective_max_tokens(provider: &str, model: &str, requested: u32, est_input: u32) -> Option<u32> {
    if requested < CHAT_MAX_TOKENS { return Some(requested); }
    match provider_context(provider, model) {
        Some(ctx) => {
            let avail = ctx.saturating_sub(est_input).saturating_sub(1024).max(1024);
            Some(match provider {
                "anthropic" => avail.min(anthropic_output_ceiling(model)),
                "google" => avail.min(65_536),
                _ => avail,
            })
        }
        None => match provider {
            "anthropic" => Some(anthropic_output_ceiling(model)),
            _ => None,
        },
    }
}

pub(crate) fn effort_from_str(s: &str) -> EffortConfig {
    match s.trim().to_lowercase().as_str() {
        "low" => EffortConfig { tier: "low", thinking_budget: Some(1024), openai_effort: "low", local_think: "low" },
        "high" => EffortConfig { tier: "high", thinking_budget: Some(8192), openai_effort: "high", local_think: "high" },
        "deep" => EffortConfig { tier: "deep", thinking_budget: Some(16384), openai_effort: "high", local_think: "high" },
        "xhigh" => EffortConfig { tier: "xhigh", thinking_budget: Some(16384), openai_effort: "xhigh", local_think: "high" },
        "max" => EffortConfig { tier: "max", thinking_budget: Some(32000), openai_effort: "xhigh", local_think: "high" },
        "default" => EffortConfig { tier: "default", thinking_budget: None, openai_effort: "", local_think: "medium" },
        _ => EffortConfig { tier: "medium", thinking_budget: Some(4096), openai_effort: "medium", local_think: "medium" },
    }
}

pub(crate) fn effort_from_setting(conn: &Connection) -> EffortConfig {
    scoped_setting(conn, "reasoningEffort")
        .map(|s| effort_from_str(&s))
        .unwrap_or_else(|| effort_from_str("medium"))
}


fn set_scoped_setting(conn: &Connection, user_id: Option<&str>, key: &str, value: &str) -> Result<(), String> {
    let k = match user_id { Some(u) => format!("user:{}:{}", u, key), None => key.to_string() };
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params![k, value],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

async fn probe_ollama_models(client: &reqwest::Client, native_base: &str) -> Option<Vec<String>> {
    let base = native_base.trim_end_matches('/');
    let version = client.get(format!("{}/api/version", base)).send().await.ok()?;
    if !version.status().is_success() { return None; }
    let tags = client.get(format!("{}/api/tags", base)).send().await.ok()?;
    if !tags.status().is_success() { return None; }
    let body: Value = tags.json().await.ok()?;
    let names: Vec<String> = body.get("models")?.as_array()?.iter().filter_map(|m| m.get("name").and_then(|v| v.as_str()).map(|s| s.to_string())).collect();
    if names.is_empty() { None } else { Some(names) }
}

async fn probe_lmstudio_models(client: &reqwest::Client, base: &str) -> Option<Vec<String>> {
    let base = base.trim_end_matches('/');
    let resp = client.get(format!("{}/models", base)).send().await.ok()?;
    if !resp.status().is_success() { return None; }
    let body: Value = resp.json().await.ok()?;
    let names: Vec<String> = body.get("data")?.as_array()?.iter().filter_map(|m| m.get("id").and_then(|v| v.as_str()).map(|s| s.to_string())).collect();
    if names.is_empty() { None } else { Some(names) }
}

/// Local-first default: when the user has not explicitly chosen a provider
/// and a local Ollama (preferred) or LM Studio server answers on this Mac,
/// select it (and its first pulled model) as the default. Cloud providers
/// stay strictly opt-in via Settings. Never overrides an explicit choice.
pub(crate) async fn run_local_autodetect_bases(state: &crate::DbState, ollama_native: &str, lmstudio_base: &str) -> Result<Value, String> {
    let (already_selected, user_id) = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        (scoped_setting(&conn, "selectedProvider").map(|s| !s.trim().is_empty()).unwrap_or(false), crate::session_user_id(&conn))
    };
    if already_selected {
        return Ok(json!({"detected": false, "reason": "provider already selected"}));
    }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(2)).build().map_err(|e| e.to_string())?;
    let found: Option<(&str, Vec<String>)> = match probe_ollama_models(&client, ollama_native).await {
        Some(models) => Some(("ollama", models)),
        None => match probe_lmstudio_models(&client, lmstudio_base).await {
            Some(models) => Some(("lmstudio", models)),
            None => None,
        },
    };
    let Some((provider, models)) = found else {
        return Ok(json!({"detected": false}));
    };
    let model = models.first().cloned().unwrap_or_default();
    {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        if scoped_setting(&conn, "selectedProvider").map(|s| !s.trim().is_empty()).unwrap_or(false) {
            return Ok(json!({"detected": false, "reason": "provider already selected"}));
        }
        set_scoped_setting(&conn, user_id.as_deref(), "selectedProvider", provider)?;
        if !model.is_empty() {
            set_scoped_setting(&conn, user_id.as_deref(), "selectedModel", &model)?;
        }
        conn.execute(
            "UPDATE providers SET models = ?1 WHERE id = ?2",
            rusqlite::params![json!(models).to_string(), provider],
        ).map_err(|e| e.to_string())?;
    }
    Ok(json!({"detected": true, "provider": provider, "model": model, "models": models}))
}

pub(crate) async fn run_local_autodetect(state: &crate::DbState) -> Result<Value, String> {
    run_local_autodetect_bases(state, "http://127.0.0.1:11434", "http://127.0.0.1:1234/v1").await
}

#[tauri::command]
pub(crate) async fn local_autodetect(state: State<'_, crate::DbState>) -> Result<Value, String> {
    run_local_autodetect(&state).await
}
/// Effort levels advertised for a provider/model, from the provider's own
/// vocabulary where one exists (not a fixed UI list): Tinsel models expose
/// a single Max level; OpenAI reasoning families expose low..xhigh or no
/// control; Gemini exposes its thinking levels; Anthropic exposes budget
/// tiers; Ollama is refined by capability probe in the command below.
pub(crate) fn effort_options_for(provider_id: &str, model: &str) -> Vec<Value> {
    let m = model.to_lowercase();
    let opt = |id: &str, label: &str| json!({"id": id, "label": label});
    // Model-name vocabulary first: providers route the same families under
    // many provider ids (openai, openrouter, custom, ...), and the effort
    // ladder belongs to the model family, not the transport provider id.
    if m.contains("tinsel") {
        return vec![opt("deep", "Max")];
    }
    if m.contains("claude") {
        return vec![opt("low", "Low"), opt("medium", "Medium"), opt("high", "High"), opt("xhigh", "Extra High"), opt("max", "Max")];
    }
    // Extra High exists on gateway/OpenRouter-style reasoning_effort for
    // Qwen thinking models; native Ollama/LM Studio transports use the
    // provider fallback below (Ollama probe / single Default).
    if m.contains("qwen") && !matches!(provider_id, "ollama" | "lmstudio") {
        return vec![opt("low", "Low"), opt("medium", "Medium"), opt("high", "High"), opt("xhigh", "Extra High")];
    }
    if m.contains("gemini-3") {
        return vec![opt("low", "Low"), opt("high", "High")];
    }
    if m.contains("gemini-2.5") {
        return vec![opt("low", "Low"), opt("medium", "Medium"), opt("high", "High")];
    }
    if m.contains("gpt-5") {
        return vec![opt("low", "Low"), opt("medium", "Medium"), opt("high", "High"), opt("xhigh", "Extra High")];
    }
    if m.contains("o1-") || m.contains("/o1") || m.contains("o3-") || m.contains("/o3") || m.contains("o4-") || m.contains("/o4") {
        return vec![opt("low", "Low"), opt("medium", "Medium"), opt("high", "High")];
    }
    // Provider-native fallbacks when the model name carries no signal.
    match provider_id {
        "anthropic" => vec![opt("low", "Low"), opt("medium", "Medium"), opt("high", "High"), opt("xhigh", "Extra High"), opt("max", "Max")],
        "ollama" => vec![opt("low", "Low"), opt("medium", "Medium"), opt("high", "High")],
        _ => vec![opt("default", "Default")],
    }
}
/// Effort levels captured from the provider at model-fetch time
/// (model_efforts table), if this provider/model was ever enriched.
pub(crate) fn stored_efforts(conn: &Connection, provider: &str, model: &str) -> Option<Vec<Value>> {
    conn.query_row(
        "SELECT efforts FROM model_efforts WHERE provider_id = ?1 AND model_id = ?2",
        rusqlite::params![provider, model],
        |r| r.get::<_, String>(0),
    ).optional().ok().flatten()
        .and_then(|j| serde_json::from_str::<Value>(&j).ok())
        .and_then(|v| v.as_array().cloned())
}
#[tauri::command]
pub(crate) async fn effort_options(state: State<'_, crate::DbState>) -> Result<Value, String> {
    let (pid, mdl, base) = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        let r = resolve_provider(&conn, None, None);
        // Provider-supplied efforts captured at model-fetch time win over
        // the catalog: they came from the provider's own model list.
        if let Some(options) = stored_efforts(&conn, &r.0, &r.1) {
            return Ok(json!({"provider": r.0, "model": r.1, "options": options}));
        }
        (r.0, r.1, r.2)
    };
    if pid == "ollama" && !mdl.to_lowercase().contains("tinsel") {
        let native = base.trim_end_matches('/').trim_end_matches("/v1");
        let client = reqwest::Client::builder().timeout(Duration::from_secs(3)).build();
        if let Ok(client) = client {
            if let Ok(resp) = client.post(format!("{}/api/show", native)).json(&json!({"name": mdl})).send().await {
                if resp.status().is_success() {
                    if let Ok(v) = resp.json::<Value>().await {
                        let caps: Vec<String> = v.get("capabilities").and_then(|c| c.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
                        let options = crate::efforts_for_ollama_caps(&caps);
                        return Ok(json!({"provider": pid, "model": mdl, "options": options}));
                    }
                }
            }
        }
    }
    Ok(json!({"provider": pid, "model": mdl, "options": effort_options_for(&pid, &mdl)}))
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
    let est_input = estimate_tokens(&messages);
    let effective_max = effective_max_tokens(provider_id, model, max_tokens, est_input);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let base = base_url.trim_end_matches('/');
    if provider_id == "anthropic" {
        let system: Vec<String> = messages.iter().filter(|m| m.get("role").and_then(|v| v.as_str()) == Some("system"))
            .filter_map(|m| m.get("content").and_then(|v| v.as_str()).map(|s| s.to_string())).collect();
        let convo: Vec<Value> = messages.iter().filter(|m| m.get("role").and_then(|v| v.as_str()) != Some("system")).cloned().collect();
        // Anthropic rejects max_tokens above the model's output ceiling;
        // clamp to their common 8192 max (thinking budgets above raise it
        // again below only where the selected model supports them).
        let anthropic_cap = effective_max.unwrap_or_else(|| anthropic_output_ceiling(model));
        let mut body = json!({
            "model": model,
            "messages": convo,
            "max_tokens": anthropic_cap,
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
    });
    // No cap unless the provider advertised a window to spend (or the
    // caller asked for an explicit small budget): omit max_tokens and
    // let the provider use its full remaining window.
    if let Some(m) = effective_max { body["max_tokens"] = json!(m); }
    // Local endpoints: context size is the provider-advertised window
    // (prefetched), never an effort-tier guess.
    if matches!(provider_id, "ollama" | "lmstudio") {
        if let Some(ctx) = provider_context(provider_id, model) {
            body["options"] = json!({"num_ctx": ctx});
        }
    }
    if let Some(cfg) = effort {
        if cfg.tier != "default" {
        match provider_id {
            "openai" | "google" | "custom" | "deepseek" | "xai" => {
                body["reasoning_effort"] = json!(cfg.openai_effort);
            }
            "ollama" => {
                body["think"] = json!(cfg.local_think);
            }
            "lmstudio" => {}
            _ => {}
        }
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
        assert!(low.thinking_budget.unwrap() < med.thinking_budget.unwrap());
        assert!(med.thinking_budget.unwrap() < high.thinking_budget.unwrap());
        assert_eq!(low.openai_effort, "low");
        assert_eq!(med.openai_effort, "medium");
        assert_eq!(high.openai_effort, "high");
        assert_eq!(effort_from_str("deep").openai_effort, "high");
        assert_eq!(effort_from_str("nonsense").tier, "medium");
        assert_eq!(effort_from_str("DEEP").tier, "deep");
        assert_eq!(low.local_think, "low");
        assert!(effort_from_str("default").thinking_budget.is_none());
        // Context sizes come from the provider store only — an
        // unprefetched model has NO known window (no guessed table).
        assert!(provider_context("openai", "test-ctx-model-xyz").is_none());
        set_provider_context("openai", "test-ctx-model-xyz", 123_456);
        assert_eq!(provider_context("openai", "test-ctx-model-xyz"), Some(123_456));
        assert_eq!(effective_max_tokens("openai", "test-ctx-model-xyz", 512, 100), Some(512), "explicit small budgets pass through");
        assert_eq!(effective_max_tokens("openai", "test-ctx-model-xyz", CHAT_MAX_TOKENS, 100), Some(123_456 - 100 - 1024), "chat spends the full provider window");
        assert_eq!(effective_max_tokens("openai", "never-prefetched-xyz", CHAT_MAX_TOKENS, 100), None, "unknown window: omit max_tokens, provider decides");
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
        set_provider_context("ollama", "llama3", 32768);
        let eff = effort_from_str("high");
        let out = run_async(chat_complete_with_effort("ollama", "llama3", &base, "", msgs.clone(), 0.3, 512, Some(eff))).unwrap();
        assert_eq!(out, "local answer 42");
        let captured = bodies.lock().unwrap()[0].clone();
        assert!(captured.contains("calculate tool for SIP"), "skill text must reach the local provider: {}", captured);
        assert!(!captured.contains("reasoning_effort"), "local endpoint must not receive reasoning_effort: {}", captured);
        assert!(captured.contains("num_ctx") && captured.contains("32768"), "ollama must send the provider-advertised num_ctx 32768: {}", captured);
        assert!(captured.contains("think") && captured.contains("high"), "ollama high tier must send think=high");
        let _ = run_async(chat_complete_with_effort("openai", "gpt-x", &base, "", msgs, 0.3, 512, Some(eff))).unwrap();
        let captured2 = bodies.lock().unwrap()[1].clone();
        assert!(captured2.contains("\"reasoning_effort\":\"high\""), "openai path should carry the effort tier: {}", captured2);
        assert!(!captured2.contains("num_ctx"), "openai path must not receive local num_ctx: {}", captured2);
    }
}

#[cfg(test)]
mod tests_autodetect {
    use super::*;

    fn run_async<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap().block_on(f)
    }

    fn temp_state() -> crate::DbState {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        crate::DbState(std::sync::Mutex::new(conn))
    }

    fn mock_ollama() -> (usize, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        test_support::start_mock(|path, _body| {
            if path.contains("/api/version") {
                json!({"version": "0.40.21"}).to_string()
            } else if path.contains("/api/tags") {
                json!({"models": [{"name": "qwen2.5:0.5b"}, {"name": "llama3.2:1b"}]}).to_string()
            } else {
                json!({}).to_string()
            }
        })
    }

    #[test]
    fn autodetect_selects_ollama_only_when_unset() {
        let (port, _bodies) = mock_ollama();
        let state = temp_state();
        let base = format!("http://127.0.0.1:{}", port);
        let r = run_async(run_local_autodetect_bases(&state, &base, "http://127.0.0.1:9/v1")).unwrap();
        assert_eq!(r.get("detected").and_then(|v| v.as_bool()), Some(true), "{}", r);
        assert_eq!(r.get("provider").and_then(|v| v.as_str()), Some("ollama"));
        assert_eq!(r.get("model").and_then(|v| v.as_str()), Some("qwen2.5:0.5b"));
        {
            let conn = state.0.lock().unwrap();
            assert_eq!(scoped_setting(&conn, "selectedProvider").as_deref(), Some("ollama"));
            assert_eq!(scoped_setting(&conn, "selectedModel").as_deref(), Some("qwen2.5:0.5b"));
            let models_json: String = conn.query_row("SELECT models FROM providers WHERE id = 'ollama'", [], |row| row.get(0)).unwrap();
            assert!(models_json.contains("qwen2.5:0.5b"), "provider models updated: {}", models_json);
        }
        // Second run: a selection now exists, so autodetect is a no-op.
        let r2 = run_async(run_local_autodetect_bases(&state, &base, "http://127.0.0.1:9/v1")).unwrap();
        assert_eq!(r2.get("detected").and_then(|v| v.as_bool()), Some(false));
    }

    #[test]
    fn autodetect_respects_explicit_cloud_selection() {
        let (port, _bodies) = mock_ollama();
        let state = temp_state();
        {
            let conn = state.0.lock().unwrap();
            set_scoped_setting(&conn, None, "selectedProvider", "google").unwrap();
        }
        let base = format!("http://127.0.0.1:{}", port);
        let r = run_async(run_local_autodetect_bases(&state, &base, "http://127.0.0.1:9/v1")).unwrap();
        assert_eq!(r.get("detected").and_then(|v| v.as_bool()), Some(false));
        let conn = state.0.lock().unwrap();
        assert_eq!(scoped_setting(&conn, "selectedProvider").as_deref(), Some("google"));
    }
}

#[cfg(test)]
pub(crate) mod real_ollama_gate {
    use std::sync::{Mutex, MutexGuard, OnceLock};
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    /// Serialize ignored real-server tests: one local Ollama runner serves
    /// one model at a time reliably; parallel suites contend and flake.
    pub(crate) fn lock() -> MutexGuard<'static, ()> {
        LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(test)]
mod tests_local_only {
    use super::*;

    fn temp_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        conn
    }

    #[test]
    fn local_only_forces_ollama_over_cloud_selection() {
        let conn = temp_conn();
        conn.execute("UPDATE providers SET models = ?1 WHERE id = 'ollama'", rusqlite::params![json!(["qwen2.5:0.5b"]).to_string()]).unwrap();
        set_scoped_setting(&conn, None, "selectedProvider", "google").unwrap();
        set_scoped_setting(&conn, None, "selectedModel", "gemini-2.0-flash").unwrap();
        // Control: without Local-Only, the cloud selection resolves as-is.
        let (pid0, _, _, _) = resolve_provider(&conn, None, None);
        assert_eq!(pid0, "google");
        set_scoped_setting(&conn, None, "localOnlyMode", "true").unwrap();
        assert!(local_only_enabled(&conn));
        let (pid, model, base, _) = resolve_provider(&conn, None, None);
        assert_eq!(pid, "ollama", "Local-Only must force the local provider");
        assert_eq!(model, "qwen2.5:0.5b");
        assert!(base.contains("11434"), "local base url: {}", base);
        // Explicit per-call override (e.g. Benchmark) is still respected.
        let (pid2, _, _, _) = resolve_provider(&conn, Some("google"), Some("gemini-2.0-flash"));
        assert_eq!(pid2, "google");
        // Static fast-path flag follows the DB setting.
        refresh_local_only_static(&conn);
        assert!(local_only_active());
        set_scoped_setting(&conn, None, "localOnlyMode", "false").unwrap();
        refresh_local_only_static(&conn);
        assert!(!local_only_active());
    }
}

#[cfg(test)]
mod tests_effort_catalog {
    use super::*;

    fn labels(opts: &[Value]) -> Vec<String> {
        opts.iter().filter_map(|o| o.get("label").and_then(|v| v.as_str()).map(|s| s.to_string())).collect()
    }

    #[test]
    fn effort_options_come_from_the_provider() {
        assert_eq!(labels(&effort_options_for("openai", "stealth/tinsel-alpha")), vec!["Max"]);
        assert_eq!(labels(&effort_options_for("ollama", "tinsel-1")), vec!["Max"]);
        assert_eq!(labels(&effort_options_for("openai", "gpt-5")), vec!["Low", "Medium", "High", "Extra High"]);
        assert_eq!(labels(&effort_options_for("openai", "o3-mini")), vec!["Low", "Medium", "High"]);
        assert_eq!(labels(&effort_options_for("openai", "gpt-4o")), vec!["Default"]);
        assert_eq!(labels(&effort_options_for("google", "gemini-3-flash")), vec!["Low", "High"]);
        assert_eq!(labels(&effort_options_for("google", "gemini-2.5-pro")), vec!["Low", "Medium", "High"]);
        assert_eq!(effort_options_for("anthropic", "claude-sonnet-4-5").len(), 5);
        assert_eq!(labels(&effort_options_for("custom", "some-model")), vec!["Default"]);
        assert_eq!(effort_from_str("xhigh").openai_effort, "xhigh");
        assert_eq!(effort_from_str("default").tier, "default");
        // Model-family vocabulary wins over the transport provider id.
        assert_eq!(labels(&effort_options_for("custom", "openai/gpt-5")), vec!["Low", "Medium", "High", "Extra High"]);
        assert_eq!(labels(&effort_options_for("openrouter", "anthropic/claude-sonnet-4.5")), vec!["Low", "Medium", "High", "Extra High", "Max"]);
        assert_eq!(labels(&effort_options_for("custom", "qwen/qwen3.5-35b-a3b")), vec!["Low", "Medium", "High", "Extra High"]);
        assert_eq!(labels(&effort_options_for("lmstudio", "qwen2.5-7b")), vec!["Default"]);
    }
}

#[cfg(test)]
mod tests_model_efforts {
    use super::*;

    #[test]
    fn stored_efforts_from_provider_fetch_win_over_catalog() {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        // Nothing stored yet.
        assert!(stored_efforts(&conn, "custom", "foo-model").is_none());
        let stored = vec![json!({"id": "deep", "label": "Max"})];
        conn.execute(
            "INSERT INTO model_efforts (provider_id, model_id, efforts) VALUES ('custom', 'foo-model', ?1)",
            rusqlite::params![json!(stored).to_string()],
        ).unwrap();
        let got = stored_efforts(&conn, "custom", "foo-model").expect("stored efforts");
        assert_eq!(got[0].get("label").and_then(|v| v.as_str()), Some("Max"));
        // Unknown model/provider pairs stay empty.
        assert!(stored_efforts(&conn, "custom", "other-model").is_none());
        assert!(stored_efforts(&conn, "openai", "foo-model").is_none());
    }
}

#[cfg(test)]
mod tests_explicit_routing {
    use super::*;

    fn temp_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        conn
    }

    #[test]
    fn explicit_model_is_never_substituted_by_guard() {
        let conn = temp_conn();
        // Ernie-free lives only in custom's stale list, not openrouter's own.
        conn.execute("UPDATE providers SET models = ?1 WHERE id = 'openrouter'", rusqlite::params![json!(["some/other-model"]).to_string()]).unwrap();
        conn.execute("UPDATE providers SET models = ?1 WHERE id = 'custom'", rusqlite::params![json!(["baidu/ernie-5.5-flash-preview:free"]).to_string()]).unwrap();
        set_scoped_setting(&conn, None, "selectedProvider", "openrouter").unwrap();
        set_scoped_setting(&conn, None, "selectedModel", "baidu/ernie-5.5-flash-preview:free").unwrap();
        // Explicit pick: trusted verbatim even though absent from openrouter's list.
        let (pid, mdl, _, _) = resolve_provider(&conn, Some("openrouter"), Some("baidu/ernie-5.5-flash-preview:free"));
        assert_eq!(pid, "openrouter");
        assert_eq!(mdl, "baidu/ernie-5.5-flash-preview:free", "explicit pick must not be substituted");
        // Implicit (DB-only) resolution keeps the stale guard behaviour.
        let (_, mdl2, _, _) = resolve_provider(&conn, None, None);
        assert_eq!(mdl2, "some/other-model", "stale DB model belonging elsewhere falls back to own first model");
    }
}
