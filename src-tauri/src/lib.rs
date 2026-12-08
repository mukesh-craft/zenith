#![recursion_limit = "256"]
// Zenith Finance - Tauri backend (migration in progress).
//
// Phase 1 (this file): SQLite foundation (settings/providers/history),
// app version, and channel-compatible stubs for every remaining Electron
// IPC channel. See MIGRATION.md for the per-channel porting plan.
// The renderer talks to these commands through src/renderer/src/lib/tauriBridge.ts,
// which mirrors the old Electron preload window.api surface exactly.

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::Manager;

pub(crate) mod agent;
pub(crate) mod acp;
pub mod mcp_server;
pub(crate) mod backtest;
pub(crate) mod harness;
pub(crate) mod memory;
pub(crate) mod broker;
pub(crate) mod llm;
pub(crate) mod news;
pub(crate) mod services;
pub(crate) mod yahoo;

pub struct DbState(pub Mutex<Connection>);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

pub(crate) fn payload_str(payload: &Option<Value>, key: &str) -> Option<String> {
    payload.as_ref()?.get(key)?.as_str().map(|s| s.to_string())
}

pub(crate) fn payload_i64(payload: &Option<Value>, key: &str, default: i64) -> i64 {
    payload
        .as_ref()
        .and_then(|p| p.get(key))
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
        .unwrap_or(default)
}

fn fts_query(raw: &str) -> String {
    // Quote each term so user input can never break FTS5 syntax (no injection).
    raw.split_whitespace()
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" OR ")
}

// ---------------------------------------------------------------------------
// Phase 2: keychain secrets, sessions, auth, providers (parity with
// src/main/storage/secrets.ts + src/main/providers/*)
// ---------------------------------------------------------------------------

const KEYRING_SERVICE: &str = "com.zenith.finance";
const SESSION_TTL_MS: i64 = 24 * 60 * 60 * 1000;

fn keyring_entry(account: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, account).map_err(|e| e.to_string())
}

fn key_account(provider: &str, user_id: Option<&str>) -> String {
    match user_id {
        Some(u) => format!("{}:{}", u, provider),
        None => provider.to_string(),
    }
}

fn keychain_set(provider: &str, user_id: Option<&str>, secret: &str) -> Result<(), String> {
    keyring_entry(&key_account(provider, user_id))?.set_password(secret).map_err(|e| e.to_string())
}

pub(crate) fn keychain_get(provider: &str, user_id: Option<&str>) -> Option<String> {
    // User-scoped entry first, then the legacy global entry.
    if let Some(u) = user_id {
        if let Ok(e) = keyring_entry(&key_account(provider, Some(u))) {
            if let Ok(v) = e.get_password() { return Some(v); }
        }
    }
    keyring_entry(provider).ok()?.get_password().ok()
}

fn keychain_delete(provider: &str, user_id: Option<&str>) {
    if let Some(u) = user_id {
        if let Ok(e) = keyring_entry(&key_account(provider, Some(u))) { let _ = e.delete_credential(); }
    }
    if let Ok(e) = keyring_entry(provider) { let _ = e.delete_credential(); }
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn db_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get(0)).optional().ok().flatten()
}

pub(crate) fn db_set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

fn clear_session(conn: &Connection) {
    let _ = conn.execute(
        "DELETE FROM settings WHERE key IN ('auth_session_token', 'auth_session_user_id', 'auth_session_created')",
        [],
    );
}

/// Returns the persisted session user id, enforcing the 24h TTL.
pub(crate) fn session_user_id(conn: &Connection) -> Option<String> {
    let token = db_setting(conn, "auth_session_token")?;
    let user_id = db_setting(conn, "auth_session_user_id")?;
    if token.is_empty() || user_id.is_empty() { return None; }
    if let Some(created) = db_setting(conn, "auth_session_created") {
        if let Ok(created_ms) = created.parse::<i64>() {
            if now_ms() - created_ms > SESSION_TTL_MS {
                clear_session(conn);
                return None;
            }
        }
    }
    Some(user_id)
}

fn user_json_by_id(conn: &Connection, user_id: &str) -> Option<Value> {
    let row = conn.query_row(
        "SELECT id, username, display_name, created_at, last_login FROM users WHERE id = ?1",
        params![user_id],
        |row| Ok(json!({
            "id": row.get::<_, String>(0)?,
            "username": row.get::<_, String>(1)?,
            "display_name": row.get::<_, String>(2)?,
            "created_at": row.get::<_, String>(3)?,
            "last_login": row.get::<_, Option<String>>(4)?,
        })),
    ).optional().ok().flatten();
    row
}

fn session_user(conn: &Connection) -> Option<Value> {
    user_json_by_id(conn, &session_user_id(conn)?)
}

fn hash_password(password: &str) -> Result<(String, String), String> {
    use argon2::password_hash::SaltString;
    use rand_core::OsRng;
    use argon2::PasswordHasher;
    let salt = SaltString::generate(&mut OsRng);
    let hash = argon2::Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| e.to_string())?;
    Ok((hash.to_string(), salt.as_str().to_string()))
}

fn verify_password(password: &str, stored_phc: &str) -> bool {
    use argon2::password_hash::PasswordHash;
    use argon2::PasswordVerifier;
    match PasswordHash::new(stored_phc) {
        Ok(parsed) => argon2::Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok(),
        Err(_) => false,
    }
}

// Brute-force lockout parity with secrets.ts: 5 failures -> 30s lockout.
fn login_attempts() -> &'static Mutex<std::collections::HashMap<String, (u32, std::time::Instant)>> {
    static ATTEMPTS: std::sync::OnceLock<Mutex<std::collections::HashMap<String, (u32, std::time::Instant)>>> = std::sync::OnceLock::new();
    ATTEMPTS.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn is_locked_out(username: &str) -> bool {
    let key = username.to_lowercase();
    let mut map = login_attempts().lock().unwrap();
    match map.get(&key) {
        Some(&(count, last)) if count >= 5 => {
            if last.elapsed() < std::time::Duration::from_secs(30) { true } else { map.remove(&key); false }
        }
        _ => false,
    }
}

fn record_failed_attempt(username: &str) {
    let key = username.to_lowercase();
    let mut map = login_attempts().lock().unwrap();
    let e = map.entry(key).or_insert((0, std::time::Instant::now()));
    e.0 += 1;
    e.1 = std::time::Instant::now();
}

fn clear_attempts(username: &str) {
    login_attempts().lock().unwrap().remove(&username.to_lowercase());
}

/// Raw model objects from an OpenAI-compatible /models response (kept whole
/// so provider-supplied metadata like OpenRouter supported_parameters can
/// be read alongside the ids).
async fn fetch_models_raw(base_url: &str, api_key: &str) -> Result<Vec<Value>, String> {
    let base = base_url.trim_end_matches('/');
    if base.is_empty() { return Err("Missing base URL".to_string()); }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.get(format!("{}/models", base));
    if !api_key.is_empty() { req = req.bearer_auth(api_key); }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err(format!("HTTP {}", resp.status().as_u16())); }
    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(body.get("data").or_else(|| body.get("models")).and_then(|v| v.as_array()).cloned().unwrap_or_default())
}

/// Effort levels for one model object from its provider-supplied metadata
/// when present (OpenRouter supported_parameters, capability arrays), else
/// the model-family catalog fallback in llm::effort_options_for.
fn effort_label(id: &str) -> String {
    match id {
        "low" => "Low".to_string(),
        "medium" => "Medium".to_string(),
        "high" => "High".to_string(),
        "xhigh" => "Extra High".to_string(),
        "max" => "Max".to_string(),
        "none" => "None".to_string(),
        other => {
            let mut c = other.chars();
            match c.next() {
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => other.to_string(),
            }
        }
    }
}

fn effort_rank(id: &str) -> usize {
    match id {
        "none" => 0,
        "low" => 1,
        "medium" => 2,
        "high" => 3,
        "xhigh" => 4,
        "max" => 5,
        _ => 6,
    }
}

/// Free-tier detection from the provider's own model metadata: local
/// providers cost nothing; otherwise a :free id suffix or zero pricing
/// on the advertised price fields marks the model free.
fn model_is_free(provider: &str, obj: &Value) -> bool {
    if matches!(provider, "ollama" | "lmstudio") { return true; }
    let id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("");
    if id.ends_with(":free") { return true; }
    if let Some(p) = obj.get("pricing") {
        let zero = |k: &str| p.get(k).and_then(|v| v.as_str()).map(|s| s == "0" || s == "0.00" || s == "0.000").unwrap_or(false);
        if zero("prompt") && zero("completion") { return true; }
        if zero("prompt") && p.get("completion").is_none() { return true; }
    }
    false
}
/// Context window from the provider's own model metadata (field names
/// vary by provider: OpenRouter `context_length`, LM Studio
/// `max_context_length`, vLLM `max_model_len`, ...). None when the
/// provider does not advertise one — callers must not guess.
fn extract_context_length(obj: &Value) -> Option<u64> {
    const KEYS: &[&str] = &["context_length", "max_context_length", "context_window", "max_model_len", "input_token_limit", "max_input_tokens"];
    for k in KEYS {
        if let Some(n) = obj.get(*k).and_then(|v| v.as_u64()) { if n > 0 { return Some(n); } }
    }
    if let Some(n) = obj.get("top_provider").and_then(|pp| pp.get("context_length")).and_then(|v| v.as_u64()) { if n > 0 { return Some(n); } }
    None
}
fn efforts_for_model_obj(provider: &str, obj: &Value) -> Vec<Value> {
    let opt = |id: &str, label: &str| json!({"id": id, "label": label});
    // Provider-advertised effort ladder, verbatim (e.g. OpenRouter
    // reasoning.supported_efforts): same names the provider shows,
    // presented ascending low -> max regardless of payload order.
    if let Some(efforts) = obj.get("reasoning").and_then(|r| r.get("supported_efforts")).and_then(|v| v.as_array()) {
        if !efforts.is_empty() {
            let mut ids: Vec<String> = efforts.iter().filter_map(|e| e.as_str().map(|s| s.to_lowercase())).collect();
            ids.sort_by_key(|id| effort_rank(id));
            ids.dedup();
            return ids.iter().map(|id| opt(id, &effort_label(id))).collect();
        }
    }
    if let Some(params) = obj.get("supported_parameters").and_then(|v| v.as_array()) {
        let has_reasoning = params.iter().any(|p| p.as_str() == Some("reasoning"));
        return if has_reasoning {
            vec![opt("low", "Low"), opt("medium", "Medium"), opt("high", "High"), opt("xhigh", "Extra High")]
        } else {
            vec![opt("default", "Default")]
        };
    }
    if let Some(caps) = obj.get("capabilities").and_then(|v| v.as_array()) {
        let cap_strs: Vec<String> = caps.iter().filter_map(|c| c.as_str().map(|s| s.to_string())).collect();
        return efforts_for_ollama_caps(&cap_strs);
    }
    let id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("");
    crate::llm::effort_options_for(provider, id)
}
pub(crate) fn efforts_for_ollama_caps(caps: &[String]) -> Vec<Value> {
    let opt = |id: &str, label: &str| json!({"id": id, "label": label});
    if caps.iter().any(|c| c == "thinking") {
        vec![opt("low", "Low"), opt("medium", "Medium"), opt("high", "High")]
    } else {
        vec![opt("default", "Default")]
    }
}

/// Probe Ollama /api/show per model for thinking capability (capped count).
async fn ollama_model_efforts(base_url: &str, ids: &[String]) -> Vec<(String, Vec<Value>, Option<u64>)> {
    let native = base_url.trim_end_matches('/').trim_end_matches("/v1");
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_millis(1000)).build();
    let Ok(client) = client else { return Vec::new() };
    let mut out: Vec<(String, Vec<Value>, Option<u64>)> = Vec::new();
    for id in ids.iter().take(64) {
        let mut efforts = vec![json!({"id": "default", "label": "Default"})];
        let mut ctx: Option<u64> = None;
        if let Ok(resp) = client.post(format!("{}/api/show", native)).json(&json!({"name": id})).send().await {
            if resp.status().is_success() {
                if let Ok(v) = resp.json::<Value>().await {
                    let caps: Vec<String> = v.get("capabilities").and_then(|c| c.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
                    efforts = efforts_for_ollama_caps(&caps);
                    // Provider-reported context window: /api/show carries
                    // it top-level on newer servers and under
                    // model_info as e.g. `llama.context_length` /
                    // `general.context_length` on others.
                    ctx = v.get("context_length").and_then(|x| x.as_u64())
                        .or_else(|| v.get("model_info").and_then(|m| m.as_object()).and_then(|o| o.iter().find(|(k, _)| k.ends_with("context_length")).and_then(|(_, val)| val.as_u64())));
                }
            }
        }
        out.push((id.clone(), efforts, ctx));
    }
    out
}
fn persist_model_efforts(conn: &Connection, provider: &str, list: &[(String, Vec<Value>)]) {
    for (model_id, efforts) in list {
        let _ = conn.execute(
            "INSERT INTO model_efforts (provider_id, model_id, efforts) VALUES (?1, ?2, ?3) ON CONFLICT(provider_id, model_id) DO UPDATE SET efforts = excluded.efforts",
            params![provider, model_id, json!(efforts).to_string()],
        );
    }
}
async fn fetch_model_ids(base_url: &str, api_key: &str) -> Result<Vec<String>, String> {
    let items = fetch_models_raw(base_url, api_key).await?;
    let mut ids = Vec::new();
    for item in items {
        if let Some(id) = item.get("id").and_then(|v| v.as_str()) { ids.push(id.to_string()); }
        else if let Some(s) = item.as_str() { ids.push(s.to_string()); }
    }
    Ok(ids)
}
async fn anthropic_model_objs(base_url: &str, api_key: &str) -> Result<Vec<Value>, String> {
    let base = base_url.trim_end_matches('/');
    if base.is_empty() {
        return Err("Missing base URL".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client
        .get(format!("{}/models", base))
        .header("anthropic-version", "2023-06-01");
    if !api_key.is_empty() {
        req = req.header("x-api-key", api_key);
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let body: Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(body.get("data").and_then(|v| v.as_array()).cloned().unwrap_or_default())
}

#[allow(dead_code)]
async fn anthropic_model_ids(base_url: &str, api_key: &str) -> Result<Vec<String>, String> {
    Ok(anthropic_model_objs(base_url, api_key).await?.iter()
        .filter_map(|it| it.get("id").and_then(|v| v.as_str()).map(|x| x.to_string()))
        .collect())
}

/// Google's native models endpoint reports inputTokenLimit per model
/// (the OpenAI-compatible listing does not). Best-effort merge source
/// for provider-advertised context windows.
async fn google_native_contexts(base_url: &str, api_key: &str) -> Vec<(String, u64)> {
    if api_key.is_empty() { return Vec::new(); }
    let root = base_url.trim_end_matches('/').trim_end_matches("/openai");
    let Ok(client) = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build() else { return Vec::new() };
    let Ok(resp) = client.get(format!("{}/models", root)).header("x-goog-api-key", api_key).send().await else { return Vec::new() };
    if !resp.status().is_success() { return Vec::new(); }
    let Ok(body) = resp.json::<Value>().await else { return Vec::new() };
    let mut out = Vec::new();
    if let Some(models) = body.get("models").and_then(|v| v.as_array()) {
        for m in models {
            let name = m.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let id = name.strip_prefix("models/").unwrap_or(name);
            if let Some(n) = m.get("inputTokenLimit").and_then(|v| v.as_u64()) {
                if n > 0 && !id.is_empty() { out.push((id.to_string(), n)); }
            }
        }
    }
    out
}
pub(crate) fn provider_base_url(conn: &Connection, provider_id: &str) -> String {
    match conn.query_row("SELECT base_url FROM providers WHERE id = ?1", params![provider_id], |r| r.get::<_, String>(0)).optional() {
        Ok(Some(url)) if !url.is_empty() => return url,
        _ => {}
    }
    SEED_PROVIDERS.iter().find(|(id, _, _, _)| *id == provider_id).map(|(_, _, u, _)| u.to_string()).unwrap_or_default()
}


// ---------------------------------------------------------------------------
// Database bootstrap (subset of src/main/storage/db.ts migrations, v1 core
// plus the v2/v4/v8 shapes needed by Phase 1 commands; full migration
// parity is tracked in MIGRATION.md).
// ---------------------------------------------------------------------------

const SEED_PROVIDERS: &[(&str, &str, &str, i64)] = &[
    ("openai", "OpenAI", "https://api.openai.com/v1", 1),
    ("anthropic", "Anthropic", "https://api.anthropic.com/v1", 1),
    ("google", "Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", 1),
    ("groq", "Groq", "https://api.groq.com/openai/v1", 1),
    ("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", 1),
    ("mistral", "Mistral AI", "https://api.mistral.ai/v1", 1),
    ("deepseek", "DeepSeek", "https://api.deepseek.com/v1", 1),
    ("cohere", "Cohere", "https://api.cohere.com/compatibility/v1", 1),
    ("ollama", "Ollama (Local)", "http://localhost:11434/v1", 0),
    ("lmstudio", "LM Studio (Local)", "http://localhost:1234/v1", 0),
    ("custom", "Custom OpenAI-Compatible", "", 1),
];

fn init_db(conn: &Connection) -> Result<(), String> {
    conn.pragma_update(None, "journal_mode", "WAL").map_err(|e| e.to_string())?;
    conn.pragma_update(None, "foreign_keys", "ON").map_err(|e| e.to_string())?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS conversations (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT 'New Conversation',
            mode TEXT NOT NULL DEFAULT 'managed',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            user_id TEXT
        );
        CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('user','assistant','system','tool')),
            content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS sources (
            id TEXT PRIMARY KEY,
            message_id TEXT NOT NULL,
            url TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            excerpt TEXT NOT NULL DEFAULT '',
            fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS tool_calls (
            id TEXT PRIMARY KEY,
            message_id TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            input TEXT NOT NULL DEFAULT '{}',
            output_summary TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS providers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            base_url TEXT NOT NULL DEFAULT '',
            api_key_encrypted TEXT NOT NULL DEFAULT '',
            models TEXT NOT NULL DEFAULT '[]',
            requires_api_key INTEGER NOT NULL DEFAULT 1,
            user_id TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS memory (
            id TEXT PRIMARY KEY,
            conversation_id TEXT,
            question TEXT NOT NULL,
            conclusion TEXT NOT NULL DEFAULT '',
            sources_used TEXT NOT NULL DEFAULT '[]',
            credibility_score REAL NOT NULL DEFAULT 0.5,
            user_feedback TEXT,
            embedding BLOB,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            expires_at TEXT,
            FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
        );
        CREATE TABLE IF NOT EXISTS uploaded_files (
            id TEXT PRIMARY KEY,
            conversation_id TEXT,
            original_name TEXT NOT NULL,
            mime_type TEXT NOT NULL DEFAULT 'text/plain',
            size_bytes INTEGER NOT NULL DEFAULT 0,
            content TEXT NOT NULL,
            summary TEXT NOT NULL DEFAULT '',
            user_id TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages(conversation_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_sources_message ON sources(message_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(content, content=messages, content_rowid=rowid);
        CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
            INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
        END;
        CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
            INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
        END;
        CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
            INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
            INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
        END;
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            salt TEXT NOT NULL,
            display_name TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            last_login TEXT
        );
        CREATE TABLE IF NOT EXISTS holdings (
            id TEXT PRIMARY KEY, user_id TEXT, ticker TEXT NOT NULL,
            asset_type TEXT NOT NULL DEFAULT 'stock', quantity REAL NOT NULL DEFAULT 0,
            avg_buy_price REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS transactions (
            id TEXT PRIMARY KEY, holding_id TEXT NOT NULL,
            type TEXT NOT NULL CHECK(type IN ('buy','sell','dividend')),
            quantity REAL NOT NULL DEFAULT 0, price REAL NOT NULL DEFAULT 0,
            fees REAL NOT NULL DEFAULT 0, date TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS benchmark_runs (
            id TEXT PRIMARY KEY, user_id TEXT, model_name TEXT NOT NULL, provider TEXT NOT NULL,
            total_questions INTEGER NOT NULL DEFAULT 0, correct INTEGER NOT NULL DEFAULT 0,
            accuracy REAL NOT NULL DEFAULT 0, avg_response_time_ms INTEGER NOT NULL DEFAULT 0,
            category_scores TEXT NOT NULL DEFAULT '{}', difficulty_scores TEXT NOT NULL DEFAULT '{}',
            results_json TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS agent_episodes (
            id TEXT PRIMARY KEY, user_id TEXT, task TEXT NOT NULL DEFAULT '',
            workflow TEXT NOT NULL DEFAULT '', outcome TEXT NOT NULL DEFAULT 'success',
            lesson TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS skills (
            id TEXT PRIMARY KEY, user_id TEXT, name TEXT NOT NULL DEFAULT '',
            trigger TEXT NOT NULL DEFAULT '', procedure TEXT NOT NULL DEFAULT '',
            tools TEXT NOT NULL DEFAULT '[]',
            success_count INTEGER NOT NULL DEFAULT 0, failure_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS skills_fts USING fts5(name, trigger, procedure, content=skills, content_rowid=rowid);
        CREATE TRIGGER IF NOT EXISTS skills_ai AFTER INSERT ON skills BEGIN
            INSERT INTO skills_fts(rowid, name, trigger, procedure) VALUES (new.rowid, new.name, new.trigger, new.procedure);
        END;
        CREATE TRIGGER IF NOT EXISTS skills_ad AFTER DELETE ON skills BEGIN
            INSERT INTO skills_fts(skills_fts, rowid, name, trigger, procedure) VALUES('delete', old.rowid, old.name, old.trigger, old.procedure);
        END;
        CREATE TRIGGER IF NOT EXISTS skills_au AFTER UPDATE ON skills BEGIN
            INSERT INTO skills_fts(skills_fts, rowid, name, trigger, procedure) VALUES('delete', old.rowid, old.name, old.trigger, old.procedure);
            INSERT INTO skills_fts(rowid, name, trigger, procedure) VALUES (new.rowid, new.name, new.trigger, new.procedure);
        END;
        CREATE TABLE IF NOT EXISTS harness_runs (
            id TEXT PRIMARY KEY, user_id TEXT, agent_id TEXT NOT NULL DEFAULT '',
            proposed TEXT NOT NULL DEFAULT '', prev_system_prompt TEXT NOT NULL DEFAULT '',
            current_score REAL NOT NULL DEFAULT 0, candidate_score REAL NOT NULL DEFAULT 0,
            probes INTEGER NOT NULL DEFAULT 0, composed INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS model_efforts (
            provider_id TEXT NOT NULL, model_id TEXT NOT NULL, efforts TEXT NOT NULL DEFAULT '[]',
            PRIMARY KEY (provider_id, model_id)
        );
        CREATE TABLE IF NOT EXISTS agents (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
            system_prompt TEXT NOT NULL, tools TEXT NOT NULL DEFAULT '[]',
            is_default INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS agent_commands (
            id TEXT PRIMARY KEY, command TEXT NOT NULL, response TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '',
            tool_calls INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS alerts (
            id TEXT PRIMARY KEY, symbol TEXT NOT NULL,
            type TEXT NOT NULL CHECK(type IN ('price_above','price_below','percent_change','keyword')),
            value REAL NOT NULL DEFAULT 0, keyword TEXT NOT NULL DEFAULT '',
            note TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1,
            triggered INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')), last_checked TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_alerts_active ON alerts(active);
        CREATE TABLE IF NOT EXISTS saved_backtests (
            id TEXT PRIMARY KEY, saved_at TEXT NOT NULL DEFAULT (datetime('now')),
            label TEXT, result_json TEXT NOT NULL DEFAULT '{}'
        );
        INSERT INTO messages_fts(messages_fts) VALUES('rebuild');",
    )
    .map_err(|e| e.to_string())?;

    // Transcript persistence: reasoning + tool activity per assistant message.
    {
        let mut cols: Vec<String> = Vec::new();
        if let Ok(mut stmt) = conn.prepare("PRAGMA table_info(messages)") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) {
                for r in rows.flatten() {
                    cols.push(r);
                }
            }
        }
        for (name, ddl) in [
            ("reasoning", "TEXT NOT NULL DEFAULT ''"),
            ("tool_calls", "TEXT NOT NULL DEFAULT '[]'"),
            ("thinking_ms", "INTEGER NOT NULL DEFAULT 0"),
            ("segments", "TEXT NOT NULL DEFAULT '[]'"),
            ("output_tokens", "INTEGER NOT NULL DEFAULT 0"),
            ("tok_per_sec", "REAL NOT NULL DEFAULT 0"),
            ("turn_ms", "INTEGER NOT NULL DEFAULT 0"),
            ("model", "TEXT NOT NULL DEFAULT ''"),
            ("provider", "TEXT NOT NULL DEFAULT ''"),
        ] {
            if !cols.iter().any(|c| c == name) {
                let _ = conn.execute(&format!("ALTER TABLE messages ADD COLUMN {} {}", name, ddl), []);
            }
        }
    }

    // Managed/NIM mode removed (upstream model retired): drop any legacy row.
    let _ = conn.execute("DELETE FROM providers WHERE id = 'nim'", []);
    // Clear stale managed-mode selections from earlier builds.
    let _ = conn.execute("DELETE FROM settings WHERE key LIKE '%selectedProvider' AND value = 'nim'", []);
    let _ = conn.execute("DELETE FROM settings WHERE key LIKE '%selectedModel' AND value LIKE 'nvidia/nemotron%'", []);
    let _ = conn.execute("DELETE FROM settings WHERE key LIKE '%accessMode'", []);
    let seeded: Vec<Value> = serde_json::from_str(include_str!("../assets/providers.json")).unwrap_or_default();
    if seeded.is_empty() {
        for (id, name, base_url, requires) in SEED_PROVIDERS {
            conn.execute(
                "INSERT OR IGNORE INTO providers (id, name, base_url, models, requires_api_key) VALUES (?1, ?2, ?3, '[]', ?4)",
                params![id, name, base_url, requires],
            ).map_err(|e| e.to_string())?;
        }
    } else {
        for prov in &seeded {
            let id = prov.get("id").and_then(|v| v.as_str()).unwrap_or("");
            if id.is_empty() || id == "nim" { continue; }
            let name = prov.get("name").and_then(|v| v.as_str()).unwrap_or(id);
            let base_url = prov.get("baseUrl").and_then(|v| v.as_str()).unwrap_or("");
            let models = prov.get("models").cloned().unwrap_or(json!([]));
            let requires = if prov.get("requiresApiKey").and_then(|v| v.as_bool()).unwrap_or(true) { 1 } else { 0 };
            conn.execute(
                "INSERT OR IGNORE INTO providers (id, name, base_url, models, requires_api_key) VALUES (?1, ?2, ?3, '[]', ?4)",
                params![id, name, base_url, requires],
            ).map_err(|e| e.to_string())?;
            // Keep provider metadata (base URL/name) in sync across builds.
            // Models are NEVER seeded: they come only from the live /models
            // fetch (settings_get_models) and persist in this table.
            let _ = conn.execute("UPDATE providers SET base_url = ?1, name = ?2 WHERE id = ?3", params![base_url, name, id]);
            // One-time cleanup: DBs written by older builds hold the seeded
            // list verbatim — clear it so only live-fetched models remain.
            let stored: Option<String> = conn
                .query_row("SELECT models FROM providers WHERE id = ?1", params![id], |r| r.get(0))
                .optional()
                .ok()
                .flatten();
            if let Some(raw) = stored {
                if serde_json::from_str::<Value>(&raw).ok() == Some(models.clone()) {
                    let _ = conn.execute("UPDATE providers SET models = '[]' WHERE id = ?1", params![id]);
                }
            }
        }
    }
    // Hermes migration: ACP session id per conversation (SQLite stays UI truth).
    {
        let has_col = (|| -> bool {
            let mut stmt = match conn.prepare("SELECT COUNT(*) FROM pragma_table_info('conversations') WHERE name = 'hermes_session_id'") { Ok(s) => s, Err(_) => return false };
            stmt.query_row([], |r| r.get::<_, i64>(0)).map(|n| n > 0).unwrap_or(false)
        })();
        if !has_col { let _ = conn.execute("ALTER TABLE conversations ADD COLUMN hermes_session_id TEXT", []); }
    }
    {
        let has_col = (|| -> bool {
            let mut stmt = match conn.prepare("SELECT COUNT(*) FROM pragma_table_info('agent_commands') WHERE name = 'segments'") { Ok(s) => s, Err(_) => return false };
            stmt.query_row([], |r| r.get::<_, i64>(0)).map(|n| n > 0).unwrap_or(false)
        })();
        if !has_col { let _ = conn.execute("ALTER TABLE agent_commands ADD COLUMN segments TEXT NOT NULL DEFAULT '[]'", []); }
    }

    Ok(())
}

fn row_to_conversation(row: &rusqlite::Row) -> Result<Value, rusqlite::Error> {
    Ok(json!({
        "id": row.get::<_, String>(0)?,
        "title": row.get::<_, String>(1)?,
        "mode": row.get::<_, String>(2)?,
        "created_at": row.get::<_, String>(3)?,
        "updated_at": row.get::<_, String>(4)?,
        "user_id": row.get::<_, Option<String>>(5)?,
    }))
}

// ---------------------------------------------------------------------------
// Phase 1 commands: implemented
// ---------------------------------------------------------------------------

#[tauri::command]
fn app_get_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn settings_get_providers(state: tauri::State<'_, DbState>) -> Result<Value, String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, name, base_url, api_key_encrypted, models, requires_api_key FROM providers ORDER BY CASE id WHEN 'openai' THEN 0 WHEN 'anthropic' THEN 1 WHEN 'google' THEN 2 ELSE 3 END, name")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let models_raw: String = row.get(4)?;
            let models: Value = serde_json::from_str(&models_raw).unwrap_or_else(|_| json!([]));
            let encrypted: String = row.get(3)?;
            let requires: i64 = row.get(5)?;
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "name": row.get::<_, String>(1)?,
                "base_url": row.get::<_, String>(2)?,
                "baseUrl": row.get::<_, String>(2)?,
                "models": models,
                "requires_api_key": requires != 0,
                "requiresApiKey": requires != 0,
                "has_key": !encrypted.is_empty(),
                "hasKey": !encrypted.is_empty(),
            }))
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(json!(out))
}

#[tauri::command]
fn settings_save_key(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<bool, String> {
    let provider = payload_str(&payload, "provider").unwrap_or_default();
    let key = payload_str(&payload, "key").unwrap_or_default();
    if provider.is_empty() || key.is_empty() { return Ok(false); }
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let user_id = session_user_id(&conn);
    match keychain_set(&provider, user_id.as_deref(), &key) {
        Ok(()) => {
            // Non-secret marker only; the secret itself lives in the OS keychain.
            let _ = conn.execute(
                "INSERT INTO providers (id, name, base_url, api_key_encrypted, models, requires_api_key) VALUES (?1, ?1, '', 'keyring:v1', '[]', 1) ON CONFLICT(id) DO UPDATE SET api_key_encrypted = 'keyring:v1'",
                params![provider],
            );
            Ok(true)
        }
        Err(e) => { eprintln!("[Zenith][Tauri] keychain save failed for {}: {}", provider, e); Ok(false) }
    }
}

#[tauri::command]
fn settings_get_setting(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Option<String>, String> {
    let raw_key = payload_str(&payload, "key").unwrap_or_default();
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let key = match session_user_id(&conn) { Some(u) => format!("user:{}:{}", u, raw_key), None => raw_key };
    let v: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(v)
}

#[tauri::command]
fn settings_set_setting(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<bool, String> {
    let raw_key = payload_str(&payload, "key").unwrap_or_default();
    let value = payload_str(&payload, "value").unwrap_or_default();
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let key = match session_user_id(&conn) { Some(u) => format!("user:{}:{}", u, raw_key), None => raw_key };
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| e.to_string())?;
    if key.ends_with("localOnlyMode") {
        crate::llm::refresh_local_only_static(&conn);
    }
    Ok(true)
}

#[tauri::command]
fn settings_get_mode(state: tauri::State<'_, DbState>) -> Result<String, String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let key = match session_user_id(&conn) { Some(u) => format!("user:{}:accessMode", u), None => "accessMode".to_string() };
    let v: Option<String> = conn
        .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(v.unwrap_or_else(|| "managed".to_string()))
}

#[tauri::command]
fn settings_set_mode(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<bool, String> {
    let mode = payload_str(&payload, "mode").unwrap_or_else(|| "managed".to_string());
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let key = match session_user_id(&conn) { Some(u) => format!("user:{}:accessMode", u), None => "accessMode".to_string() };
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, mode],
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn settings_clear_all(state: tauri::State<'_, DbState>) -> Result<bool, String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let user_id = session_user_id(&conn);
    for (provider, _, _, _) in SEED_PROVIDERS {
        keychain_delete(provider, user_id.as_deref());
    }
    conn.execute_batch(
        "DELETE FROM tool_calls; DELETE FROM sources; DELETE FROM messages;
         DELETE FROM conversations; DELETE FROM memory; DELETE FROM uploaded_files;
         UPDATE providers SET api_key_encrypted = '';",
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn history_list(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Value, String> {
    let limit = payload_i64(&payload, "limit", 50);
    let offset = payload_i64(&payload, "offset", 0);
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, title, mode, created_at, updated_at, user_id FROM conversations ORDER BY updated_at DESC LIMIT ?1 OFFSET ?2")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map(params![limit, offset], row_to_conversation).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows { out.push(r.map_err(|e| e.to_string())?); }
    Ok(json!(out))
}

#[tauri::command]
fn history_messages(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Value, String> {
    let conv_id = payload_str(&payload, "conversationId").unwrap_or_default();
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, conversation_id, role, content, created_at, COALESCE(reasoning,''), COALESCE(tool_calls,'[]'), COALESCE(thinking_ms,0), COALESCE(segments,'[]'), COALESCE(output_tokens,0), COALESCE(tok_per_sec,0), COALESCE(turn_ms,0), COALESCE(model,''), COALESCE(provider,'') FROM messages WHERE conversation_id = ?1 ORDER BY created_at ASC, rowid ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![conv_id], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "conversation_id": row.get::<_, String>(1)?,
                "role": row.get::<_, String>(2)?,
                "content": row.get::<_, String>(3)?,
                "created_at": row.get::<_, String>(4)?,
                "reasoning": row.get::<_, String>(5)?,
                "tool_calls": serde_json::from_str::<Value>(&row.get::<_, String>(6)?).unwrap_or(json!([])),
                "thinking_ms": row.get::<_, i64>(7)?,
                "segments": serde_json::from_str::<Value>(&row.get::<_, String>(8)?).unwrap_or(json!([])),
                "output_tokens": row.get::<_, i64>(9)?,
                "tok_per_sec": row.get::<_, f64>(10)?,
                "turn_ms": row.get::<_, i64>(11)?,
                "model": row.get::<_, String>(12)?,
                "provider": row.get::<_, String>(13)?,
            }))
        })
        .map_err(|e| e.to_string())?;
    let mut out: Vec<Value> = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    drop(stmt);
    for m in out.iter_mut() {
        let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let mut sstmt = match conn.prepare("SELECT url, title, excerpt FROM sources WHERE message_id = ?1 ORDER BY rowid ASC") {
            Ok(v) => v,
            Err(_) => continue,
        };
        let srows = sstmt.query_map(params![mid], |row| {
            Ok(json!({
                "url": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "excerpt": row.get::<_, String>(2)?,
            }))
        });
        if let Ok(srows) = srows {
            let sources: Vec<Value> = srows.flatten().collect();
            if !sources.is_empty() {
                m["sources"] = json!(sources);
            }
        }
    }
    Ok(json!(out))
}

#[tauri::command]
fn history_search(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Value, String> {
    let query = payload_str(&payload, "query").unwrap_or_default();
    let fts = fts_query(&query);
    if fts.is_empty() { return Ok(json!([])); }
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT DISTINCT c.id, c.title, c.mode, c.created_at, c.updated_at, c.user_id FROM conversations c JOIN messages m ON m.conversation_id = c.id JOIN messages_fts f ON f.rowid = m.rowid WHERE messages_fts MATCH ?1 ORDER BY c.updated_at DESC LIMIT 20")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map(params![fts], row_to_conversation).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows { out.push(r.map_err(|e| e.to_string())?); }
    Ok(json!(out))
}

#[tauri::command]
fn history_delete(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<bool, String> {
    let id = payload_str(&payload, "id").unwrap_or_default();
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM conversations WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn history_stats(state: tauri::State<'_, DbState>) -> Result<Value, String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let count = |sql: &str| -> Result<i64, String> {
        conn.query_row(sql, [], |r| r.get::<_, i64>(0)).map_err(|e| e.to_string())
    };
    Ok(json!({
        "conversations": count("SELECT COUNT(*) FROM conversations")?,
        "messages": count("SELECT COUNT(*) FROM messages")?,
        "sources": count("SELECT COUNT(*) FROM sources")?,
    }))
}

// ---------------------------------------------------------------------------
// Stubs: every remaining Electron IPC channel (src/main/ipc/index.ts).
// Each returns not_ported(<channel>) so the UI fails loudly per-feature
// instead of silently. Port order is tracked in MIGRATION.md.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Phase 2 auth commands (parity with src/main/storage/secrets.ts)
// ---------------------------------------------------------------------------

#[tauri::command]
fn auth_register(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Value, String> {
    let username = payload_str(&payload, "username").unwrap_or_default();
    let password = payload_str(&payload, "password").unwrap_or_default();
    let display_name = payload_str(&payload, "displayName").unwrap_or_default();
    if username.chars().count() < 3 { return Ok(json!({"error": "Username must be at least 3 characters"})); }
    if password.chars().count() < 8 { return Ok(json!({"error": "Password must be at least 8 characters"})); }
    if !password.chars().any(|c| c.is_uppercase()) { return Ok(json!({"error": "Password must contain at least one uppercase letter"})); }
    if !password.chars().any(|c| c.is_ascii_digit()) { return Ok(json!({"error": "Password must contain at least one number"})); }
    if display_name.is_empty() { return Ok(json!({"error": "Display name is required"})); }
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let existing: Option<String> = conn.query_row("SELECT id FROM users WHERE username = ?1", params![username], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    if existing.is_some() { return Ok(json!({"error": "Username already exists"})); }
    let (hash, salt) = hash_password(&password)?;
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute("INSERT INTO users (id, username, password_hash, salt, display_name) VALUES (?1, ?2, ?3, ?4, ?5)", params![id, username, hash, salt, display_name]).map_err(|e| e.to_string())?;
    Ok(json!({"user": user_json_by_id(&conn, &id)}))
}

#[tauri::command]
fn auth_login(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Value, String> {
    let username = payload_str(&payload, "username").unwrap_or_default();
    let password = payload_str(&payload, "password").unwrap_or_default();
    let remember = payload.as_ref().and_then(|p| p.get("rememberMe")).and_then(|v| v.as_bool()).unwrap_or(false);
    if is_locked_out(&username) {
        return Ok(json!({"error": "Too many failed attempts. Please wait 30 seconds."}));
    }
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let row = conn.query_row("SELECT id, password_hash FROM users WHERE username = ?1", params![username], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).optional().map_err(|e| e.to_string())?;
    let (user_id, stored_hash) = match row {
        Some(v) => v,
        None => { record_failed_attempt(&username); return Ok(json!({"error": "Invalid username or password"})); }
    };
    if !verify_password(&password, &stored_hash) {
        record_failed_attempt(&username);
        return Ok(json!({"error": "Invalid username or password"}));
    }
    clear_attempts(&username);
    conn.execute("UPDATE users SET last_login = datetime('now') WHERE id = ?1", params![user_id]).map_err(|e| e.to_string())?;
    if remember {
        let token = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
        db_set_setting(&conn, "auth_session_token", &token)?;
        db_set_setting(&conn, "auth_session_user_id", &user_id)?;
        db_set_setting(&conn, "auth_session_created", &now_ms().to_string())?;
    }
    Ok(json!({"user": user_json_by_id(&conn, &user_id)}))
}

#[tauri::command]
fn auth_logout(state: tauri::State<'_, DbState>) -> Result<bool, String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    clear_session(&conn);
    Ok(true)
}

#[tauri::command]
fn auth_current_user(state: tauri::State<'_, DbState>) -> Result<Option<Value>, String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    Ok(session_user(&conn))
}

#[tauri::command]
fn auth_check_session(state: tauri::State<'_, DbState>) -> Result<Option<Value>, String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    Ok(session_user(&conn))
}

#[tauri::command]
fn auth_change_password(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Value, String> {
    let user_id = payload_str(&payload, "userId").unwrap_or_default();
    let old_password = payload_str(&payload, "oldPassword").unwrap_or_default();
    let new_password = payload_str(&payload, "newPassword").unwrap_or_default();
    if new_password.chars().count() < 8 { return Ok(json!({"error": "New password must be at least 8 characters"})); }
    if !new_password.chars().any(|c| c.is_uppercase()) { return Ok(json!({"error": "New password must contain at least one uppercase letter"})); }
    if !new_password.chars().any(|c| c.is_ascii_digit()) { return Ok(json!({"error": "New password must contain at least one number"})); }
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let row = conn.query_row("SELECT password_hash FROM users WHERE id = ?1", params![user_id], |r| r.get::<_, String>(0)).optional().map_err(|e| e.to_string())?;
    let stored = match row { Some(v) => v, None => return Ok(json!({"error": "User not found"})) };
    if !verify_password(&old_password, &stored) { return Ok(json!({"error": "Current password is incorrect"})); }
    let (hash, salt) = hash_password(&new_password)?;
    conn.execute("UPDATE users SET password_hash = ?1, salt = ?2 WHERE id = ?3", params![hash, salt, user_id]).map_err(|e| e.to_string())?;
    Ok(json!({"success": true}))
}

#[tauri::command]
fn auth_update_display_name(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Value, String> {
    let user_id = payload_str(&payload, "userId").unwrap_or_default();
    let display_name = payload_str(&payload, "displayName").unwrap_or_default();
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    conn.execute("UPDATE users SET display_name = ?1 WHERE id = ?2", params![display_name, user_id]).map_err(|e| e.to_string())?;
    Ok(json!({"success": true}))
}

// ---------------------------------------------------------------------------
// Phase 2 provider commands (parity with src/main/providers/*)
// ---------------------------------------------------------------------------

async fn anthropic_validate(base_url: &str, api_key: &str) -> bool {
    let client = match reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build() {
        Ok(c) => c, Err(_) => return false,
    };
    let resp = client
        .post(format!("{}/messages", base_url.trim_end_matches('/')))
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&json!({"model": "claude-3-5-haiku-20241022", "messages": [{"role": "user", "content": "hi"}], "max_tokens": 1}))
        .send().await;
    matches!(resp, Ok(r) if r.status().is_success())
}

#[tauri::command]
async fn settings_validate_key(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<bool, String> {
    let provider = payload_str(&payload, "provider").unwrap_or_default();
    let key = payload_str(&payload, "key").unwrap_or_default();
    if provider.is_empty() { return Ok(false); }
    let base = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        provider_base_url(&conn, &provider)
    };
    if provider == "anthropic" { return Ok(anthropic_validate(&base, &key).await); }
    let ids = fetch_model_ids(&base, &key).await.unwrap_or_default();
    Ok(!ids.is_empty())
}

/// Fetch one provider's full model metadata (ids, effort ladders, free
/// flags, provider-advertised context windows). Used by the interactive
/// model picker AND the startup prefetch, so context sizes are captured
/// for every provider/model up front instead of guessed locally.
async fn fetch_provider_model_meta(provider: &str, base: &str, api_key: &str) -> (Vec<String>, Vec<(String, Vec<Value>)>, Vec<(String, bool)>, Vec<(String, u64)>) {
    if provider == "anthropic" {
        let objs = anthropic_model_objs(base, api_key).await.unwrap_or_default();
        let mut ids = Vec::new();
        let mut efforts_map = Vec::new();
        let mut free_map = Vec::new();
        let mut ctx_map = Vec::new();
        for obj in &objs {
            if let Some(id) = obj.get("id").and_then(|v| v.as_str()) {
                ids.push(id.to_string());
                efforts_map.push((id.to_string(), efforts_for_model_obj(provider, obj)));
                free_map.push((id.to_string(), false));
                if let Some(n) = extract_context_length(obj) { ctx_map.push((id.to_string(), n)); }
            }
        }
        return (ids, efforts_map, free_map, ctx_map);
    }
    let raw_items = fetch_models_raw(base, api_key).await.unwrap_or_default();
    let mut ids: Vec<String> = Vec::new();
    let mut efforts_map: Vec<(String, Vec<Value>)> = Vec::new();
    let mut free_map: Vec<(String, bool)> = Vec::new();
    let mut ctx_map: Vec<(String, u64)> = Vec::new();
    if provider == "ollama" {
        for item in &raw_items {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) { ids.push(id.to_string()); }
            else if let Some(s) = item.as_str() { ids.push(s.to_string()); }
        }
        if !ids.is_empty() {
            for (id, effs, ctx) in ollama_model_efforts(base, &ids).await {
                if let Some(n) = ctx { ctx_map.push((id.clone(), n)); }
                efforts_map.push((id, effs));
            }
        }
        free_map = ids.iter().map(|id| (id.clone(), true)).collect();
    } else {
        for item in &raw_items {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                ids.push(id.to_string());
                efforts_map.push((id.to_string(), efforts_for_model_obj(provider, item)));
                free_map.push((id.to_string(), model_is_free(provider, item)));
                if let Some(n) = extract_context_length(item) { ctx_map.push((id.to_string(), n)); }
            } else if let Some(s) = item.as_str() {
                ids.push(s.to_string());
                efforts_map.push((s.to_string(), efforts_for_model_obj(provider, &json!({"id": s}))));
                free_map.push((s.to_string(), model_is_free(provider, &json!({"id": s}))));
            }
        }
        if provider == "google" {
            // Native endpoint reports inputTokenLimit — overwrite/extend.
            for (id, n) in google_native_contexts(base, api_key).await {
                match ctx_map.iter_mut().find(|(k, _)| *k == id) { Some(e) => e.1 = n, None => ctx_map.push((id, n)) }
            }
        }
    }
    (ids, efforts_map, free_map, ctx_map)
}

/// Persist one provider's fetched metadata (models list, effort ladders,
/// context windows) to the DB and the in-memory context cache.
fn persist_provider_model_meta(conn: &Connection, provider: &str, ids: &[String], efforts_map: &[(String, Vec<Value>)], ctx_map: &[(String, u64)]) {
    if ids.is_empty() { return; }
    let _ = conn.execute("UPDATE providers SET models = ?1 WHERE id = ?2", params![json!(ids).to_string(), provider]);
    persist_model_efforts(conn, provider, efforts_map);
    if !ctx_map.is_empty() {
        let key = match session_user_id(conn) { Some(u) => format!("user:{}:modelCtx:{}", u, provider), None => format!("modelCtx:{}", provider) };
        let mut merged = db_setting(conn, &key).and_then(|raw| serde_json::from_str::<Value>(&raw).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
        for (mid, n) in ctx_map {
            merged.insert(mid.clone(), json!(n));
            crate::llm::set_provider_context(provider, mid, *n as u32);
        }
        let _ = db_set_setting(conn, &key, &Value::Object(merged).to_string());
    }
}

/// Background startup prefetch: for every configured provider, fetch
/// model metadata (ids, efforts, provider-advertised context windows)
/// and persist it, so context sizes are provider-sourced before the
/// first chat. Errors are ignored per provider (offline/no key simply
/// leaves that provider unprefetched until fetched interactively).
async fn prefetch_all_provider_meta<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    use tauri::Manager;
    let Some(state) = app.try_state::<DbState>() else { return };
    let provider_ids: Vec<String> = {
        let Ok(conn) = state.0.lock() else { return };
        let Ok(mut stmt) = conn.prepare("SELECT id FROM providers") else { return };
        let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else { return };
        rows.flatten().collect()
    };
    for pid in provider_ids {
        let (base, api_key) = {
            let Ok(conn) = state.0.lock() else { continue };
            let base = provider_base_url(&conn, &pid);
            let user_id = session_user_id(&conn);
            let api_key = keychain_get(&pid, user_id.as_deref()).unwrap_or_default();
            (base, api_key)
        };
        if base.is_empty() { continue; }
        let (ids, efforts_map, _free, ctx_map) = fetch_provider_model_meta(&pid, &base, &api_key).await;
        if ids.is_empty() { continue; }
        if let Ok(conn) = state.0.lock() {
            persist_provider_model_meta(&conn, &pid, &ids, &efforts_map, &ctx_map);
        }
    }
}

#[tauri::command]
async fn settings_get_models(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Value, String> {
    let provider = payload_str(&payload, "provider").unwrap_or_default();
    let (base, api_key) = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        let base = provider_base_url(&conn, &provider);
        let user_id = session_user_id(&conn);
        let api_key = keychain_get(&provider, user_id.as_deref()).unwrap_or_default();
        (base, api_key)
    };
    let (ids, efforts_map, free_map, ctx_map) = fetch_provider_model_meta(&provider, &base, &api_key).await;
    if !ids.is_empty() {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        persist_provider_model_meta(&conn, &provider, &ids, &efforts_map, &ctx_map);
    }
    Ok(json!(ids.iter().map(|id| {
        let eff = efforts_map.iter().find(|(k, _)| k == id).map(|(_, v)| v.clone()).unwrap_or_else(|| vec![json!({"id": "default", "label": "Default"})]);
        let free = free_map.iter().find(|(k, _)| k == id).map(|(_, v)| *v).unwrap_or(false);
        let ctx = ctx_map.iter().find(|(k, _)| k == id).map(|(_, v)| *v);
        json!({"id": id, "name": id, "description": "", "efforts": eff, "free": free, "context_length": ctx})
    }).collect::<Vec<_>>()))
}
#[tauri::command]
async fn settings_test_connection(state: tauri::State<'_, DbState>, payload: Option<Value>) -> Result<Value, String> {
    let provider = payload_str(&payload, "provider").unwrap_or_default();
    let base_override = payload_str(&payload, "baseUrl").unwrap_or_default();
    let api_key = payload_str(&payload, "apiKey").unwrap_or_default();
    let base = if !base_override.is_empty() {
        base_override
    } else {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        provider_base_url(&conn, &provider)
    };
    let success = if provider == "anthropic" {
        anthropic_validate(&base, &api_key).await
    } else {
        !fetch_model_ids(&base, &api_key).await.unwrap_or_default().is_empty()
    };
    let error: Value = if success { Value::Null } else { json!("Invalid API key") };
    Ok(json!({"success": success, "error": error}))
}

#[tauri::command]
async fn settings_fetch_remote_models(payload: Option<Value>) -> Result<Value, String> {
    let base = payload_str(&payload, "baseUrl").unwrap_or_default();
    let api_key = payload_str(&payload, "apiKey").unwrap_or_default();
    match fetch_model_ids(&base, &api_key).await {
        Ok(ids) => Ok(json!({"models": ids, "error": Value::Null})),
        Err(e) => Ok(json!({"models": [], "error": e})),
    }
}



// ---------------------------------------------------------------------------
// App bootstrap
// ---------------------------------------------------------------------------

// --- Right-side Zenith Browser panel (the ONE browser surface) ---
// A child webview docked in the main window's resizable right sidebar.
// The user (panel toolbar) and the agent (browser_* tools) drive this
// same webview - no standalone browser window is ever created. Remote
// pages are driven host-side via eval only; they get no extra
// capabilities beyond what the main window already has.

pub(crate) const PANEL_LABEL: &str = "browser-panel";

/// Real Safari user-agent for the panel webview: the browsing must look
/// exactly like a person in Safari on this Mac (the wry default UA lacks
/// the Version/Safari tokens and is a known bot tell).
pub(crate) const PANEL_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";

/// Last panel rect in main-window logical coords (set by open/set-rect).
/// Lets the agent map page element coords to screen coords for trusted
/// OS-level input events.
static LAST_PANEL_RECT: std::sync::Mutex<Option<(f64, f64, f64, f64)>> = std::sync::Mutex::new(None);

pub(crate) fn set_last_panel_rect(x: f64, y: f64, w: f64, h: f64) {
    if let Ok(mut g) = LAST_PANEL_RECT.lock() { *g = Some((x, y, w, h)); }
}

pub(crate) fn last_panel_rect() -> Option<(f64, f64, f64, f64)> {
    LAST_PANEL_RECT.lock().ok().and_then(|g| *g)
}

/// Multi-tab registry: labels in strip order + the active tab. Tab 1 keeps
/// the legacy "browser-panel" label; later tabs are "browser-panel-N".
static PANEL_TABS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
static ACTIVE_PANEL_TAB: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
static PANEL_TAB_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(2);

pub(crate) fn panel_tab_labels() -> Vec<String> {
    PANEL_TABS.lock().map(|g| g.clone()).unwrap_or_default()
}

fn active_panel_label() -> String {
    let a = ACTIVE_PANEL_TAB.lock().map(|g| g.clone()).unwrap_or_default();
    if a.is_empty() { PANEL_LABEL.to_string() } else { a }
}

fn register_panel_tab(label: &str, make_active: bool) {
    if let Ok(mut g) = PANEL_TABS.lock() {
        if !g.iter().any(|l| l == label) { g.push(label.to_string()); }
    }
    if make_active {
        if let Ok(mut g) = ACTIVE_PANEL_TAB.lock() { *g = label.to_string(); }
    }
}

fn emit_tabs_changed<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Emitter as _;
    use tauri::Manager as _;
    let tabs: Vec<Value> = panel_tab_labels().iter().map(|l| {
        let url = app.get_webview(l).and_then(|w| w.url().ok()).map(|u| u.to_string()).unwrap_or_default();
        json!({"label": l, "url": url})
    }).collect();
    let _ = app.emit("browser-tabs-changed", json!({"tabs": tabs, "active": active_panel_label()}));
}

/// Ad + tracker hosts blocked at navigation time (main frame and
/// subframes). Document-start script handles subresource requests.
const BLOCK_HOSTS: &[&str] = &[
    // Ad networks
    "doubleclick.net", "googlesyndication.com", "googleadservices.com", "adservice.google.com",
    "amazon-adsystem.com", "ads.yahoo.com", "pubmatic.com", "rubiconproject.com", "casalemedia.com",
    "criteo.com", "taboola.com", "outbrain.com", "adnxs.com", "xandr.com", "smartadserver.com",
    "adroll.com", "yieldmo.com", "mgid.com", "scorecardresearch.com", "adsrvr.org", "bidswitch.net",
    "openx.net", "spotxchange.com", "adsafeprotected.com", "moatads.com", "tremorvideo.com",
    "gumgum.com", "sharethrough.com", "triplelift.com", "33across.com", "seedtag.com", "2mdn.net",
    // Analytics + tracking
    "google-analytics.com", "googletagmanager.com", "connect.facebook.net", "facebook.net",
    "analytics.twitter.com", "snap.licdn.com", "bat.bing.com", "tagsrvcs.com", "clarity.ms",
    "hotjar.com", "fullstory.com", "mixpanel.com", "segment.io", "amplitude.com", "quantserve.com",
    "krxd.net", "everesttech.net", "demdex.net", "adobedtm.com", "omtrdc.net", "nr-data.net",
];

pub(crate) fn is_blocked_host(url: &str) -> bool {
    let host = tauri::Url::parse(url).ok().and_then(|u| u.host_str().map(|s| s.to_lowercase())).unwrap_or_default();
    if host.is_empty() { return false; }
    BLOCK_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{}", h)))
}

/// Document-start blocker (runs before page scripts on every load):
/// patches fetch/XHR/beacon against tracker hosts, gates window.open on
/// real user activation, kills script-dispatched _blank clicks, and
/// continuously removes ad slots + tracker elements from the DOM.
const ADBLOCK_JS: &str = r##"(()=>{try{
const RE=/(doubleclick\.net|googlesyndication\.com|googleadservices\.com|google-analytics\.com|googletagmanager\.com|connect\.facebook\.net|facebook\.net|analytics\.twitter\.com|snap\.licdn\.com|bat\.bing\.com|tagsrvcs\.com|clarity\.ms|hotjar\.com|fullstory\.com|mixpanel\.com|segment\.io|amplitude\.com|scorecardresearch\.com|quantserve\.com|krxd\.net|everesttech\.net|demdex\.net|adobedtm\.com|omtrdc\.net|nr-data\.net|amazon-adsystem\.com|pubmatic\.com|rubiconproject\.com|criteo\.|taboola\.com|outbrain\.com|adnxs\.com|xandr\.com|smartadserver\.com|adroll\.com|yieldmo\.com|mgid\.com|adsrvr\.org|bidswitch\.net|openx\.net|spotxchange\.com|adsafeprotected\.com|moatads\.com|tremorvideo\.com|gumgum\.com|sharethrough\.com|triplelift\.com|33across\.com|seedtag\.com|2mdn\.net|ads\.yahoo\.com|adservice\.google\.)/i;
const abs=u=>{try{return new URL(String(u),location.href).href}catch(e){return String(u)}};
const hit=u=>{try{return !!u&&RE.test(abs(u))}catch(e){return false}};
if(window.fetch){const of=window.fetch;window.fetch=function(i,init){try{const u=typeof i==='string'?i:(i&&i.url)||'';if(u&&hit(u))return Promise.reject(new TypeError('Blocked'));}catch(e){}return of.call(this,i,init);};}
const XO=XMLHttpRequest.prototype.open,XS=XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.open=function(m,u){this.__zab=hit(u);return XO.apply(this,arguments);};
XMLHttpRequest.prototype.send=function(){if(this.__zab){const x=this;setTimeout(()=>{try{x.dispatchEvent(new ProgressEvent('error'));}catch(e){}},0);return;}return XS.apply(this,arguments);};
if(navigator.sendBeacon){const ob=navigator.sendBeacon.bind(navigator);navigator.sendBeacon=function(u,d){return hit(u)?false:ob(u,d);};}
const origOpen=window.open;
window.open=function(u){try{if(navigator.userActivation&&navigator.userActivation.isActive&&u&&!hit(u))return origOpen.call(window,u);}catch(e){}return null;};
document.addEventListener('click',e=>{try{if(e.isTrusted)return;const a=e.target&&e.target.closest?e.target.closest('a[target="_blank"],[target="_blank"]'):null;if(a)e.preventDefault();}catch(err){}},true);
const SEL='ins.adsbygoogle,.ad-container,.ad-wrapper,.advertisement,[id^="google_ads_"],iframe[id^="google_ads"],div[data-ad-slot],div[data-google-query-id],.sponsored-ad,.ad-slot';
const clean=()=>{try{document.querySelectorAll(SEL).forEach(e=>e.remove());document.querySelectorAll('iframe,img,script,link').forEach(el=>{const u=el.src||el.href||'';if(u&&hit(u))el.remove();});}catch(e){}};
if(document.documentElement){clean();new MutationObserver(clean).observe(document.documentElement,{childList:true,subtree:true});}
}catch(e){}})()"##;

pub(crate) fn adblock_enabled_for<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    use tauri::Manager as _;
    let Some(state) = app.try_state::<DbState>() else { return true };
    // Never block (potentially the main thread) on the DB lock: a chat or
    // sync holding it briefly must not stall webview creation. Retry a
    // few times, then default to enabled rather than hanging.
    let mut conn_opt = None;
    for _ in 0..10 {
        match state.0.try_lock() {
            Ok(g) => { conn_opt = Some(g); break; }
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(25)),
        }
    }
    let Some(conn) = conn_opt else { return true };
    let key = match session_user_id(&conn) {
        Some(u) => format!("user:{}:browserAdBlock", u),
        None => "browserAdBlock".to_string(),
    };
    match db_setting(&conn, &key) {
        Some(v) => !(v == "false" || v == "0"),
        None => true,
    }
}

fn panel_domain_of(url: &str) -> String {
    tauri::Url::parse(url).ok().and_then(|u| u.host_str().map(|s| s.to_string())).map(|h| h.strip_prefix("www.").unwrap_or(&h).to_string()).unwrap_or_default()
}

/// On finished page load: read the real title and notify the renderer so
/// Recent history updates instantly (no polling lag).
fn spawn_history_emit<R: tauri::Runtime>(app: tauri::AppHandle<R>, wv: tauri::Webview<R>, url: String) {
    std::thread::spawn(move || {
        use tauri::Emitter as _;
        let domain = panel_domain_of(&url);
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        let slot = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
        let slot2 = slot.clone();
        let _ = wv.eval_with_callback("document.title", move |s: String| {
            if let Ok(mut g) = slot2.lock() { if let Some(tx) = g.take() { let _ = tx.send(s); } }
        });
        let title = rx.recv_timeout(std::time::Duration::from_millis(1200)).ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|v| v.as_str().map(|s| s.to_string()))
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| domain.clone());
        let _ = app.emit("browser-history", json!({"url": url, "title": title, "domain": domain}));
    });
}

/// Append a diagnostic line for browser-tab operations (failure forensics).
fn tab_log(msg: &str) {
    use std::io::Write as _;
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open("/tmp/zenith-tabs.log") {
        let _ = writeln!(f, "[{}] {}", ts, msg);
    }
}

/// The one panel builder: Safari UA, adblock (when enabled), history hook.
fn build_panel_builder<R: tauri::Runtime>(app: &tauri::AppHandle<R>, label: &str, url: tauri::WebviewUrl) -> tauri::webview::WebviewBuilder<R> {
    let adblock = adblock_enabled_for(app);
    let app2 = app.clone();
    let mut b = tauri::webview::WebviewBuilder::new(label, url)
        .user_agent(PANEL_UA)
        .on_navigation(move |u| !adblock || !is_blocked_host(u.as_str()))
        .on_new_window(move |_url, _features| tauri::webview::NewWindowResponse::Deny)
        .on_page_load(move |wv, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                let u = payload.url().to_string();
                if u.starts_with("http") {
                    spawn_history_emit(app2.clone(), wv, u);
                }
            }
        });
    if adblock {
        b = b.initialization_script(ADBLOCK_JS);
    }
    b
}

/// Screen-space origin (points) of the panel webview's top-left corner:
/// main window content origin + panel rect. Page element rects (CSS px in
/// the panel) add onto this to give CGEvent screen coordinates.
pub(crate) fn panel_screen_origin<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<(f64, f64)> {
    use tauri::Manager as _;
    let (rx, ry, _, _) = last_panel_rect()?;
    // NOTE: never resolve the main window via get_webview_window - it
    // returns None whenever child webviews (panel tabs) exist on it.
    let win = app.get_window("main")?;
    let pos = win.inner_position().ok()?;
    let scale = win.scale_factor().unwrap_or(1.0);
    Some((pos.x as f64 / scale + rx, pos.y as f64 / scale + ry))
}

pub(crate) fn panel_webview<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<tauri::Webview<R>> {
    use tauri::Manager as _;
    let active = active_panel_label();
    app.get_webview(&active)
        .or_else(|| app.get_webview(PANEL_LABEL))
        .or_else(|| panel_tab_labels().first().and_then(|l| app.get_webview(l)))
}

/// Branded start page shipped in frontendDist (src/renderer/public).
pub(crate) fn panel_start_url() -> tauri::Url {
    tauri::Url::parse("tauri://localhost/browser-start.html")
        .unwrap_or_else(|_| tauri::Url::parse("https://www.google.com/").expect("valid fallback url"))
}

fn panel_is_start_target(url_text: &str) -> bool {
    let t = url_text.trim();
    t.is_empty() || t == "__home__" || t.contains("browser-start.html")
}

fn panel_normalize_target(url_text: &str) -> String {
    let t = url_text.trim();
    if t.starts_with("https://") || t.starts_with("http://") { t.to_string() } else { format!("https://{}", t) }
}

/// Tell the renderer the agent is using the browser (opens the panel on
/// `browser-agent-open`; updates the "AI browsing" pill on actions).
pub(crate) fn emit_browser_agent<R: tauri::Runtime>(app: &tauri::AppHandle<R>, event: &str, url: &str, action: &str) {
    use tauri::Emitter as _;
    let _ = app.emit(event, json!({"url": url, "action": action}));
}

fn create_panel_webview<R: tauri::Runtime>(app: &tauri::AppHandle<R>, target: Option<&str>) -> Result<tauri::Webview<R>, String> {
    let window = app.get_window("main").or_else(|| app.windows().into_values().next()).ok_or("main window not found")?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let phys = window.inner_size().map_err(|e| e.to_string())?;
    let win_w = (phys.width as f64 / scale).max(320.0);
    let win_h = (phys.height as f64 / scale).max(480.0);
    let w = 560.0f64.min(win_w);
    let x = (win_w - w).max(0.0);
    let (y, h) = (52.0f64, (win_h - 52.0).max(320.0));
    let url = match target {
        Some(t) if !panel_is_start_target(t) => tauri::WebviewUrl::External(tauri::Url::parse(&panel_normalize_target(t)).map_err(|e| e.to_string())?),
        _ => tauri::WebviewUrl::App("browser-start.html".into()),
    };
    set_last_panel_rect(x, y, w, h);
    let builder = build_panel_builder(app, PANEL_LABEL, url);
    let wv = window.add_child(builder, tauri::LogicalPosition::new(x, y), tauri::LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
    register_panel_tab(PANEL_LABEL, true);
    emit_tabs_changed(app);
    Ok(wv)
}

pub(crate) fn panel_navigate_to<R: tauri::Runtime>(wv: &tauri::Webview<R>, target: &str) -> Result<(), String> {
    let url = if panel_is_start_target(target) {
        panel_start_url()
    } else {
        tauri::Url::parse(&panel_normalize_target(target)).map_err(|e| e.to_string())?
    };
    wv.navigate(url).map_err(|e| e.to_string())
}

/// Pause media in a backgrounded tab. Hidden tabs stay alive and switch
/// back instantly, but silent autoplay video/audio is the classic memory
/// and CPU sink in multi-tab browsing - pausing is the optimization
/// (no tab is ever closed or capped to save memory).
fn pause_panel_media<R: tauri::Runtime>(wv: &tauri::Webview<R>) {
    let _ = wv.eval("document.querySelectorAll('video,audio').forEach(m=>{try{m.pause()}catch(e){}});");
}

/// Ensure the right-side panel exists and is visible, optionally
/// navigating it. Asks the frontend first (it owns the exact rect via
/// its toolbar/body div and creates the child at the right place);
/// falls back to creating the child at a default right-docked rect.
pub(crate) async fn ensure_agent_panel<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: Option<&str>) -> Result<tauri::Webview<R>, String> {
    emit_browser_agent(app, "browser-agent-open", url.unwrap_or("__home__"), "Opening Zenith Browser");
    for _ in 0..40 {
        if let Some(wv) = panel_webview(app) {
            let _ = wv.show();
            if let Some(u) = url {
                let _ = panel_navigate_to(&wv, u);
            }
            return Ok(wv);
        }
        tokio::time::sleep(std::time::Duration::from_millis(75)).await;
    }
    let wv = create_panel_webview(app, url)?;
    let _ = wv.show();
    Ok(wv)
}

#[tauri::command]
async fn browser_open<R: tauri::Runtime>(app: tauri::AppHandle<R>, payload: Option<Value>) -> Result<bool, String> {
    let url = payload_str(&payload, "url").unwrap_or_default();
    ensure_agent_panel(&app, Some(&url)).await?;
    Ok(true)
}

#[tauri::command]
fn browser_close<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<bool, String> {
    if let Some(wv) = panel_webview(&app) { let _ = wv.close(); }
    Ok(true)
}

fn panel_rect(payload: &Option<Value>) -> (f64, f64, f64, f64) {
    let get = |k: &str, d: f64| payload.as_ref().and_then(|p| p.get(k)).and_then(|v| v.as_f64()).unwrap_or(d);
    (get("x", 640.0), get("y", 96.0), get("width", 560.0), get("height", 700.0))
}

#[tauri::command]
async fn browser_panel_open<R: tauri::Runtime>(app: tauri::AppHandle<R>, payload: Option<Value>) -> Result<bool, String> {
    let url_text = payload_str(&payload, "url").unwrap_or_default();
    let navigate = payload.as_ref().and_then(|p| p.get("navigate")).and_then(|v| v.as_bool()).unwrap_or(false);
    let (x, y, w, h) = panel_rect(&payload);
    set_last_panel_rect(x, y, w, h);
    if let Some(wv) = panel_webview(&app) {
        let _ = wv.set_position(tauri::LogicalPosition::new(x, y));
        let _ = wv.set_size(tauri::LogicalSize::new(w, h));
        let _ = wv.show();
        // Rect syncs (resize/drag) must never reload the page the user or
        // the agent is looking at; only explicit opens navigate.
        if navigate {
            let _ = panel_navigate_to(&wv, &url_text);
        }
        return Ok(true);
    }
    let window = app.get_window("main").or_else(|| app.windows().into_values().next()).ok_or("main window not found")?;
    let url = if panel_is_start_target(&url_text) {
        tauri::WebviewUrl::App("browser-start.html".into())
    } else {
        tauri::WebviewUrl::External(tauri::Url::parse(&panel_normalize_target(&url_text)).map_err(|e| e.to_string())?)
    };
    set_last_panel_rect(x, y, w, h);
    let builder = build_panel_builder(&app, PANEL_LABEL, url);
    window.add_child(builder, tauri::LogicalPosition::new(x, y), tauri::LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
    register_panel_tab(PANEL_LABEL, true);
    emit_tabs_changed(&app);
    Ok(true)
}

#[tauri::command]
fn browser_panel_set_rect<R: tauri::Runtime>(app: tauri::AppHandle<R>, payload: Option<Value>) -> Result<bool, String> {
    use tauri::Manager as _;
    let (x, y, w, h) = panel_rect(&payload);
    set_last_panel_rect(x, y, w, h);
    let active = active_panel_label();
    for label in panel_tab_labels() {
        if let Some(wv) = app.get_webview(&label) {
            let _ = wv.set_position(tauri::LogicalPosition::new(x, y));
            let _ = wv.set_size(tauri::LogicalSize::new(w, h));
            if label == active { let _ = wv.show(); } else { let _ = wv.hide(); }
        }
    }
    if let Some(wv) = panel_webview(&app) { let _ = wv.show(); }
    Ok(true)
}

#[tauri::command]
fn browser_panel_hide<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<bool, String> {
    use tauri::Manager as _;
    if let Some(wv) = panel_webview(&app) { pause_panel_media(&wv); }
    for label in panel_tab_labels() {
        if let Some(wv) = app.get_webview(&label) { let _ = wv.hide(); }
    }
    if let Some(wv) = panel_webview(&app) { let _ = wv.hide(); }
    Ok(true)
}

#[tauri::command]
fn browser_panel_navigate<R: tauri::Runtime>(app: tauri::AppHandle<R>, payload: Option<Value>) -> Result<bool, String> {
    let url_text = payload_str(&payload, "url").unwrap_or_default();
    if let Some(wv) = panel_webview(&app) {
        match url_text.as_str() {
            "__reload__" => { let _ = wv.reload(); }
            "__back__" => { let _ = wv.eval("history.back();"); }
            "__forward__" => { let _ = wv.eval("history.forward();"); }
            _ => { let _ = panel_navigate_to(&wv, &url_text); }
        }
    }
    Ok(true)
}

#[tauri::command]
fn browser_panel_state<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<Value, String> {
    match panel_webview(&app) {
        Some(wv) => Ok(json!({"open": true, "url": wv.url().map(|u| u.to_string()).unwrap_or_default(), "active": active_panel_label(), "tabs": panel_tab_labels().iter().map(|l| json!({"label": l, "url": app.get_webview(l).and_then(|w| w.url().ok()).map(|u| u.to_string()).unwrap_or_default()})).collect::<Vec<_>>()})),
        None => Ok(json!({"open": false, "url": ""})),
    }
}

#[tauri::command]
fn browser_panel_eval<R: tauri::Runtime>(app: tauri::AppHandle<R>, payload: Option<Value>) -> Result<bool, String> {
    let script = payload_str(&payload, "script").unwrap_or_default();
    if let Some(wv) = panel_webview(&app) {
        if !script.is_empty() { let _ = wv.eval(&script); }
    }
    Ok(true)
}

#[tauri::command]
async fn browser_panel_new_tab<R: tauri::Runtime>(app: tauri::AppHandle<R>, payload: Option<Value>) -> Result<Value, String> {
    use tauri::Manager as _;
    let url_text = payload_str(&payload, "url").unwrap_or_default();
    let (x, y, w, h) = panel_rect(&payload);
    tab_log(&format!("new_tab entry rect=({:.0},{:.0},{:.0}x{:.0}) url={:?} tabs={:?} active={}", x, y, w, h, url_text, panel_tab_labels(), active_panel_label()));
    set_last_panel_rect(x, y, w, h);
    let window = app.get_window("main").or_else(|| app.windows().into_values().next()).ok_or("main window not found")?;
    tab_log("new_tab window ok");
    // Retry with a fresh label: a failed add_child must never silently
    // swallow the new tab (the old code returned Err into a catch-all).
    let mut created: Option<tauri::Webview<R>> = None;
    let mut label = String::new();
    let mut last_err = String::new();
    for attempt in 0..4 {
        let n = PANEL_TAB_COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        label = if attempt < 3 { format!("browser-panel-{}", n) } else { format!("browser-panel-x{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0) % 1_000_000) };
        if app.get_webview(&label).is_some() { continue; }
        let url = if panel_is_start_target(&url_text) {
            tauri::WebviewUrl::App("browser-start.html".into())
        } else {
            match tauri::Url::parse(&panel_normalize_target(&url_text)) { Ok(u) => tauri::WebviewUrl::External(u), Err(e) => { last_err = e.to_string(); continue; } }
        };
        tab_log(&format!("new_tab attempt {} ghost={}", label, app.get_webview(&label).is_some()));
        let builder = build_panel_builder(&app, &label, url);
        tab_log(&format!("new_tab attempt {} builder built, add_child...", label));
        match window.add_child(builder, tauri::LogicalPosition::new(x, y), tauri::LogicalSize::new(w, h)) {
            Ok(w) => { tab_log(&format!("add_child[{}] OK", label)); created = Some(w); break; }
            Err(e) => { tab_log(&format!("add_child[{}] ERR: {}", label, e)); last_err = format!("add_child[{}]: {}", label, e); }
        }
    }
    if created.is_none() { tab_log(&format!("new_tab FAILED last_err={}", last_err)); }
    let wv = created.ok_or(last_err)?;
    let _ = wv.show();
    register_panel_tab(&label, true);
    for other in panel_tab_labels() {
        if other != label {
            if let Some(ow) = app.get_webview(&other) { let _ = ow.hide(); }
        }
    }
    emit_tabs_changed(&app);
    Ok(json!({"label": label, "url": wv.url().map(|u| u.to_string()).unwrap_or_default()}))
}

#[tauri::command]
fn browser_panel_switch<R: tauri::Runtime>(app: tauri::AppHandle<R>, payload: Option<Value>) -> Result<Value, String> {
    use tauri::Manager as _;
    let label = payload_str(&payload, "label").unwrap_or_default();
    if label.is_empty() || !panel_tab_labels().contains(&label) {
        return Ok(json!({"error": "unknown tab"}));
    }
    let prev_tab = active_panel_label();
    if prev_tab != label {
        if let Some(pw) = app.get_webview(&prev_tab) { pause_panel_media(&pw); }
    }
    {
        if let Ok(mut g) = ACTIVE_PANEL_TAB.lock() { *g = label.clone(); }
    }
    let (x, y, w, h) = panel_rect(&payload);
    if payload.as_ref().and_then(|p| p.get("x")).is_some() { set_last_panel_rect(x, y, w, h); }
    for l in panel_tab_labels() {
        if let Some(wv) = app.get_webview(&l) {
            let _ = wv.set_position(tauri::LogicalPosition::new(x, y));
            let _ = wv.set_size(tauri::LogicalSize::new(w, h));
            if l == label { let _ = wv.show(); } else { let _ = wv.hide(); }
        }
    }
    emit_tabs_changed(&app);
    let url = panel_webview(&app).and_then(|w| w.url().ok()).map(|u| u.to_string()).unwrap_or_default();
    Ok(json!({"label": label, "url": url}))
}

#[tauri::command]
fn browser_panel_close_tab<R: tauri::Runtime>(app: tauri::AppHandle<R>, payload: Option<Value>) -> Result<Value, String> {
    use tauri::Manager as _;
    let label = payload_str(&payload, "label").unwrap_or_default();
    let labels = panel_tab_labels();
    if labels.len() <= 1 {
        // Closing the only tab closes the browser itself; the panel will
        // recreate a fresh first tab next time it opens.
        if let Some(wv) = panel_webview(&app) { let _ = wv.close(); }
        if let Ok(mut g) = PANEL_TABS.lock() { g.clear(); }
        if let Ok(mut g) = ACTIVE_PANEL_TAB.lock() { g.clear(); }
        emit_tabs_changed(&app);
        return Ok(json!({"closed": true}));
    }
    let was_active = active_panel_label() == label;
    if let Some(wv) = app.get_webview(&label) { let _ = wv.close(); }
    if let Ok(mut g) = PANEL_TABS.lock() { g.retain(|l| l != &label); }
    if was_active {
        let next = panel_tab_labels().last().cloned().unwrap_or_else(|| PANEL_LABEL.to_string());
        if let Ok(mut g) = ACTIVE_PANEL_TAB.lock() { *g = next.clone(); }
        if let Some(wv) = app.get_webview(&next) { let _ = wv.show(); }
    }
    emit_tabs_changed(&app);
    Ok(json!({"closed": true}))
}

#[tauri::command]
fn browser_panel_close<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<bool, String> {
    if let Some(wv) = panel_webview(&app) { let _ = wv.close(); }
    Ok(true)
}
pub(crate) struct ConfirmState(pub std::sync::Mutex<std::collections::HashMap<String, tokio::sync::oneshot::Sender<bool>>>);

#[tauri::command]
fn agent_confirm_response(state: tauri::State<'_, ConfirmState>, payload: Option<Value>) -> bool {
    let id = payload_str(&payload, "id").unwrap_or_default();
    let approved = payload.as_ref().and_then(|p| p.get("approved")).and_then(|v| v.as_bool()).unwrap_or(false);
    if let Ok(mut map) = state.0.lock() {
        if let Some(tx) = map.remove(&id) {
            let _ = tx.send(approved);
            return true;
        }
    }
    false
}

/// Ask the user to approve a mutating agent action (human-in-the-loop gate).
/// Emits an agent-confirm-request event; the UI answers via the
/// agent_confirm_response command. Denies on timeout (120s).
pub(crate) async fn confirm_with_user<R: tauri::Runtime>(app: &tauri::AppHandle<R>, tool: &str, detail: &str) -> bool {
    use tauri::Emitter as _;
    use tauri::Manager as _;
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    {
        let state = app.state::<ConfirmState>();
        let inserted = match state.0.lock() {
            Ok(mut map) => {
                map.insert(id.clone(), tx);
                true
            }
            Err(_) => false,
        };
        if !inserted {
            return false;
        }
    }
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    let _ = app.emit("agent-confirm-request", json!({"id": id, "tool": tool, "detail": detail, "ts": ts}));
    let approved = match tokio::time::timeout(std::time::Duration::from_secs(120), rx).await {
        Ok(Ok(b)) => b,
        _ => false,
    };
    {
        let state = app.state::<ConfirmState>();
        let done = match state.0.lock() {
            Ok(mut map) => {
                map.remove(&id);
            }
            Err(_) => {}
        };
        done
    }
    approved
}


fn db_key_for(data_dir: &std::path::Path) -> Result<String, String> {
    if let Ok(entry) = keyring_entry("zenith-db-key-v1") {
        if let Ok(k) = entry.get_password() {
            if k.len() == 64 && k.chars().all(|c| c.is_ascii_hexdigit()) { return Ok(k); }
        }
        let k = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
        if entry.set_password(&k).is_ok() { return Ok(k); }
    }
    let key_path = data_dir.join(".zenith-db-key");
    if let Ok(k) = std::fs::read_to_string(&key_path) {
        let k = k.trim().to_string();
        if k.len() == 64 && k.chars().all(|c| c.is_ascii_hexdigit()) { return Ok(k); }
    }
    let k = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    use std::io::Write as _;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&key_path).map_err(|e| e.to_string())?;
    f.write_all(k.as_bytes()).map_err(|e| e.to_string())?;
    Ok(k)
}

/// Open zenith.db encrypted at rest (SQLCipher, raw 32-byte key from
/// the macOS Keychain, 0600 key-file fallback). A pre-existing
/// plaintext DB is migrated via sqlcipher_export, verified, swapped
/// in only after the encrypted copy opens with the key, and the
/// plaintext backup is then destroyed.
fn open_encrypted_db(data_dir: &std::path::Path, db_path: &std::path::Path) -> Result<Connection, String> {
    let key = db_key_for(data_dir)?;
    open_encrypted_db_with_key(data_dir, db_path, &key)
}

fn open_encrypted_db_with_key(data_dir: &std::path::Path, db_path: &std::path::Path, key_in: &str) -> Result<Connection, String> {
    let key = key_in.to_string();
    let pragma = format!("PRAGMA key = \"x'{}'\"", key);
    let is_plain = std::fs::read(db_path).map(|b| b.len() >= 16 && &b[..16] == b"SQLite format 3\0").unwrap_or(false);
    if is_plain {
        let tmp = data_dir.join("zenith.db.enc-tmp");
        let bak = data_dir.join("zenith.db.plain.bak");
        let _ = std::fs::remove_file(&tmp);
        let _ = std::fs::remove_file(&bak);
        {
            let plain = Connection::open(db_path).map_err(|e| e.to_string())?;
            let _ = plain.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            plain.execute(&format!("ATTACH DATABASE '{}' AS enc", tmp.display().to_string().replace('\'', "''")), []).map_err(|e| e.to_string())?;
            plain.execute_batch(&format!("PRAGMA enc.key = \"x'{}'\"", key)).map_err(|e| e.to_string())?;
            {
                let mut stmt = plain.prepare("SELECT sqlcipher_export('enc')").map_err(|e| e.to_string())?;
                let mut rows = stmt.query([]).map_err(|e| e.to_string())?;
                while let Some(_row) = rows.next().map_err(|e| e.to_string())? {}
            }
            plain.execute("DETACH DATABASE enc", []).map_err(|e| e.to_string())?;
        }
        {
            let c = Connection::open(&tmp).map_err(|e| e.to_string())?;
            c.execute_batch(&pragma).map_err(|e| e.to_string())?;
            c.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0)).map_err(|e| e.to_string())?;
        }
        std::fs::rename(db_path, &bak).map_err(|e| e.to_string())?;
        for suf in ["-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", db_path.display(), suf));
            let _ = std::fs::remove_file(format!("{}{}", tmp.display(), suf));
        }
        std::fs::rename(&tmp, db_path).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&bak);
    }
    let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
    conn.execute_batch(&pragma).map_err(|e| e.to_string())?;
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0)).map_err(|e| format!("zenith.db key/open failed: {}", e))?;
    Ok(conn)
}

#[cfg(test)]
mod tests_db_encryption {
    use super::*;

    #[test]
    fn plain_db_migrates_to_sqlcipher_and_roundtrips() {
        let dir = std::env::temp_dir().join(format!("zenith-enc-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("zenith.db");
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch("CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t(v) VALUES('hello');").unwrap();
        }
        let key = "00".repeat(32);
        let conn = open_encrypted_db_with_key(&dir, &path, &key).unwrap();
        let v: String = conn.query_row("SELECT v FROM t WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(v, "hello");
        drop(conn);
        let head = std::fs::read(&path).unwrap();
        assert!(!(head.len() >= 16 && &head[..16] == b"SQLite format 3\0"), "db file must not be plaintext after migration");
        let conn2 = open_encrypted_db_with_key(&dir, &path, &key).unwrap();
        let n: i64 = conn2.query_row("SELECT count(*) FROM t", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("zenith.db");
            let conn = open_encrypted_db(&data_dir, &db_path)?;
            init_db(&conn)?;
            { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(&db_path, std::fs::Permissions::from_mode(0o600)); }
            crate::llm::refresh_local_only_static(&conn);
            app.manage(DbState(Mutex::new(conn)));
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(state) = handle.try_state::<DbState>() {
                        let _ = crate::llm::run_local_autodetect(state.inner()).await;
                    }
                });
            }
            {
                // Hermes ACP supervisor + MCP host-callback socket.
                app.manage(crate::acp::AcpSupervisor::new());
                crate::acp::start_host_socket(app.handle().clone());
            }
            {
                // Pre-warm the Hermes sidecar in the background so the
                // first chat does not pay cold-boot dependency setup.
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let sup = handle.state::<std::sync::Arc<crate::acp::AcpSupervisor>>().inner().clone();
                    let Some(bin) = crate::acp::resolve_hermes_bin(&handle) else { return };
                    let Some(state) = handle.try_state::<DbState>() else { return };
                    let (pid, mdl, base, key, effort_tier) = {
                        let Ok(conn) = state.0.lock() else { return };
                        let r = crate::llm::resolve_provider(&conn, None, None);
                        let tier = crate::llm::effort_from_setting(&conn).tier;
                        (r.0, r.1, r.2, r.3, tier)
                    };
                    let _ = sup.ensure_started(&handle, &bin, &pid, &mdl, &base, &key, effort_tier, "", None).await;
                });
            }
            {
                // Hydrate the provider-context cache from persisted
                // settings, then prefetch every provider's model
                // metadata (incl. context windows) in the background so
                // sizes are always provider-sourced, never guessed.
                if let Ok(conn) = app.state::<DbState>().0.lock() {
                    crate::llm::hydrate_provider_contexts(&conn);
                }
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    prefetch_all_provider_meta(handle).await;
                });
            }
            app.manage(ConfirmState(std::sync::Mutex::new(std::collections::HashMap::new())));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_get_version,
            browser_open,
            browser_close,
            browser_panel_open,
            browser_panel_set_rect,
            browser_panel_hide,
            browser_panel_navigate,
            browser_panel_close,
            browser_panel_state,
            browser_panel_eval,
            browser_panel_new_tab,
            browser_panel_switch,
            browser_panel_close_tab,
            agent_confirm_response,
            settings_get_providers,
            settings_save_key,
            settings_get_setting,
            settings_set_setting,
            settings_get_mode,
            settings_set_mode,
            settings_clear_all,
            settings_validate_key,
            settings_get_models,
            settings_test_connection,
            settings_fetch_remote_models,
            history_list,
            history_messages,
            history_search,
            history_delete,
            history_stats,
            services::chat_send,
            services::agent_run,
            services::agent_get_agents,
            services::agent_create_agent,
            services::agent_update_agent,
            services::agent_delete_agent,
            services::agent_set_active_agent,
            services::agent_history,
            services::agent_clear_history,
            services::agent_strategy_loop,
            news::news_get_graph,
            news::news_explain_node,
            services::files_upload,
            services::files_list,
            services::files_get,
            services::files_delete,
            auth_register,
            auth_login,
            auth_logout,
            auth_current_user,
            auth_check_session,
            auth_change_password,
            auth_update_display_name,
            services::portfolio_add_holding,
            services::portfolio_get_holdings,
            services::portfolio_update_holding,
            services::portfolio_remove_holding,
            services::portfolio_add_transaction,
            services::portfolio_get_transactions,
            services::portfolio_fetch_prices,
            services::portfolio_import_csv,
            services::portfolio_resolve_ticker,
            services::portfolio_resolve_asset,
            services::portfolio_get_exchange_rates,
            services::benchmark_get_questions,
            services::benchmark_get_runs,
            services::benchmark_save_run,
            services::benchmark_run_question,
            yahoo::market_quote,
            yahoo::market_quotes,
            yahoo::market_chart,
            yahoo::market_search,
            yahoo::market_indices,
            yahoo::market_crypto,
            yahoo::market_crypto_chart,
            yahoo::market_currencies,
            yahoo::market_stock_quote,
            yahoo::market_stock_detail,
            yahoo::market_stock_detail_enhanced,
            yahoo::market_stock_news,
            yahoo::market_coin_detail,
            yahoo::market_coin_chart,
            services::market_ai_search,
            yahoo::options_chain,
            services::options_price,
            services::options_payoff,
            services::alerts_list,
            services::alerts_create,
            services::alerts_delete,
            services::alerts_toggle,
            services::alerts_check,
            backtest::backtest_run,
            backtest::backtest_run_portfolio,
            backtest::backtest_save,
            backtest::backtest_get_saved,
            backtest::backtest_delete_saved,
            backtest::backtest_summarize,
            backtest::backtest_optimize,
            backtest::backtest_walkforward,
            broker::broker_set_credentials,
            broker::broker_status,
            broker::broker_disconnect,
            broker::broker_login_url,
            broker::broker_exchange_token,
            broker::broker_sync,
            memory::memory_list_skills,
            memory::memory_delete_skill,
            memory::memory_clear_skills,
            harness::harness_optimize,
            acp::acp_status,
            acp::chat_cancel,
            acp::cron_list,
            acp::cron_create,
            acp::cron_remove,
            acp::cron_run_now,
            harness::harness_runs,
            harness::harness_revert,
            llm::local_autodetect,
            llm::effort_options,
            backtest::backtest_evolve,
            backtest::backtest_analyze,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Zenith Finance (Tauri)");
}

#[cfg(test)]
mod tests_efforts {
    use super::*;
    use serde_json::json;

    fn labels(opts: &[Value]) -> Vec<String> {
        opts.iter().filter_map(|o| o.get("label").and_then(|v| v.as_str()).map(|s| s.to_string())).collect()
    }

    #[test]
    fn provider_supplied_parameters_drive_efforts() {
        // OpenRouter-style: supported_parameters carries the truth.
        let with_reasoning = json!({"id": "openai/gpt-5", "supported_parameters": ["tools", "reasoning"]});
        assert_eq!(labels(&efforts_for_model_obj("openrouter", &with_reasoning)), vec!["Low", "Medium", "High", "Extra High"]);
        let without = json!({"id": "openai/gpt-5", "supported_parameters": ["tools"]});
        assert_eq!(labels(&efforts_for_model_obj("openrouter", &without)), vec!["Default"]);
        // Verbatim provider ladder (descending in payload) -> ascending UI order.
        let fable = json!({"id": "anthropic/claude-fable-5.2", "reasoning": {"supported_efforts": ["max", "xhigh", "high", "medium", "low"]}});
        assert_eq!(labels(&efforts_for_model_obj("openrouter", &fable)), vec!["Low", "Medium", "High", "Extra High", "Max"]);
        // Capability arrays (gateways that expose them) behave the same.
        let caps = json!({"id": "some-model", "capabilities": ["completion", "thinking"]});
        assert_eq!(labels(&efforts_for_model_obj("custom", &caps)), vec!["Low", "Medium", "High"]);
        // No provider signal at all: catalog fallback by model family.
        let plain = json!({"id": "anthropic/claude-sonnet-4.5"});
        assert_eq!(efforts_for_model_obj("openrouter", &plain).len(), 5);
    }

    #[test]
    fn ollama_caps_map_to_efforts() {
        assert_eq!(labels(&efforts_for_ollama_caps(&["completion".to_string(), "thinking".to_string()])), vec!["Low", "Medium", "High"]);
        assert_eq!(labels(&efforts_for_ollama_caps(&["completion".to_string()])), vec!["Default"]);
        assert_eq!(labels(&efforts_for_ollama_caps(&[])), vec!["Default"]);
    }
}

#[cfg(test)]
mod tests_free {
    use super::*;
    use serde_json::json;

    #[test]
    fn free_detection_from_provider_metadata() {
        assert!(model_is_free("openrouter", &json!({"id": "meta-llama/llama-3.3-70b-instruct:free"})));
        assert!(model_is_free("openrouter", &json!({"id": "openai/gpt-5", "pricing": {"prompt": "0", "completion": "0"}})));
        assert!(!model_is_free("openrouter", &json!({"id": "openai/gpt-5", "pricing": {"prompt": "0.000005", "completion": "0.00001"}})));
        assert!(model_is_free("ollama", &json!({"id": "qwen2.5:0.5b"})));
        assert!(!model_is_free("openai", &json!({"id": "gpt-5"})));
    }
}

#[cfg(test)]
mod tests_adblock {
    use super::*;

    #[test]
    fn blocked_hosts_match_ads_and_trackers_only() {
        assert!(is_blocked_host("https://doubleclick.net/ads.js"));
        assert!(is_blocked_host("https://ad.doubleclick.net/x"));
        assert!(is_blocked_host("https://static.criteo.com/lib.js"));
        assert!(is_blocked_host("https://www.google-analytics.com/g/collect"));
        assert!(is_blocked_host("https://connect.facebook.net/en_US/fbevents.js"));
        assert!(is_blocked_host("https://bat.bing.com/bat.js"));
        assert!(!is_blocked_host("https://www.google.com/search?q=x"));
        assert!(!is_blocked_host("https://www.facebook.com/"), "main social domains stay usable");
        assert!(!is_blocked_host("https://notdoubleclick.net/x"), "suffix lookalikes must not match");
        assert!(!is_blocked_host("https://finance.yahoo.com/quote/AAPL"));
        assert!(!is_blocked_host("not a url"));
    }

    #[test]
    fn adblock_script_blocks_popunders_but_allows_gestures() {
        assert!(ADBLOCK_JS.contains("userActivation"), "gesture-gated popup handling");
        assert!(ADBLOCK_JS.contains("MutationObserver"), "dynamic ad removal");
        assert!(ADBLOCK_JS.contains("doubleclick"), "known ad iframe hosts");
        assert!(ADBLOCK_JS.contains("sendBeacon"), "beacon blocking");
        assert!(ADBLOCK_JS.contains("XMLHttpRequest"), "XHR blocking");
        assert!(ADBLOCK_JS.contains("google-analytics"), "tracker hosts");
    }
}
