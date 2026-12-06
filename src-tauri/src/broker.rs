// Direct broker connection (Zerodha Kite Connect, strictly read-only).
//
// Credentials and access tokens live ONLY in the macOS Keychain (shared
// keyring helpers in lib.rs) - never in SQLite and never logged. The
// connection imports holdings into the local portfolio for on-device
// analysis; no order-placement endpoints exist in this module.

use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::State;

const KEY_API_KEY: &str = "kite_api_key";
const KEY_API_SECRET: &str = "kite_api_secret";
const KEY_ACCESS_TOKEN: &str = "kite_access_token";

fn ps_b(payload: &Option<Value>, key: &str) -> String {
    payload.as_ref().and_then(|p| p.get(key)).and_then(|v| v.as_str()).unwrap_or("").to_string()
}

fn creds(state: &State<'_, crate::DbState>) -> Result<(String, String, String), String> {
    let uid = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        crate::session_user_id(&conn)
    };
    Ok((
        crate::keychain_get(KEY_API_KEY, uid.as_deref()).unwrap_or_default(),
        crate::keychain_get(KEY_API_SECRET, uid.as_deref()).unwrap_or_default(),
        crate::keychain_get(KEY_ACCESS_TOKEN, uid.as_deref()).unwrap_or_default(),
    ))
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}

fn truncate(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

#[tauri::command]
pub(crate) fn broker_set_credentials(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<bool, String> {
    let uid = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        crate::session_user_id(&conn)
    };
    let api_key = ps_b(&payload, "apiKey");
    let api_secret = ps_b(&payload, "apiSecret");
    if !api_key.trim().is_empty() {
        crate::keychain_set(KEY_API_KEY, uid.as_deref(), api_key.trim())?;
    }
    if !api_secret.trim().is_empty() {
        crate::keychain_set(KEY_API_SECRET, uid.as_deref(), api_secret.trim())?;
    }
    Ok(true)
}

#[tauri::command]
pub(crate) fn broker_status(state: State<'_, crate::DbState>) -> Result<Value, String> {
    let (api_key, api_secret, access_token) = creds(&state)?;
    Ok(json!({
        "configured": !api_key.is_empty() && !api_secret.is_empty(),
        "connected": !access_token.is_empty(),
    }))
}

#[tauri::command]
pub(crate) fn broker_disconnect(state: State<'_, crate::DbState>) -> Result<bool, String> {
    let uid = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        crate::session_user_id(&conn)
    };
    for key in [KEY_API_KEY, KEY_API_SECRET, KEY_ACCESS_TOKEN] {
        crate::keychain_delete(key, uid.as_deref());
    }
    Ok(true)
}

#[tauri::command]
pub(crate) fn broker_login_url(state: State<'_, crate::DbState>) -> Result<String, String> {
    let (api_key, _, _) = creds(&state)?;
    if api_key.trim().is_empty() {
        return Err("Save your Kite API key first.".to_string());
    }
    Ok(format!("https://kite.zerodha.com/connect/login?v=3&api_key={}", api_key.trim()))
}

fn extract_request_token(input: &str) -> String {
    let s = input.trim();
    if let Some(idx) = s.find("request_token=") {
        let rest = &s[idx + "request_token=".len()..];
        return rest.split(|c: char| c == '&' || c == '#' || c == ' ' || c == '"' || c == '\'').next().unwrap_or("").to_string();
    }
    s.to_string()
}

#[tauri::command]
pub(crate) async fn broker_exchange_token(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    let (api_key, api_secret, _) = creds(&state)?;
    if api_key.trim().is_empty() || api_secret.trim().is_empty() {
        return Err("Save your Kite API key and secret first.".to_string());
    }
    let uid = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        crate::session_user_id(&conn)
    };
    let request_token = extract_request_token(&ps_b(&payload, "requestToken"));
    if request_token.is_empty() {
        return Err("Paste the request_token (or the full redirect URL) after login.".to_string());
    }
    let mut hasher = Sha256::new();
    hasher.update(format!("{}{}{}", api_key.trim(), request_token, api_secret.trim()).as_bytes());
    let checksum = format!("{:x}", hasher.finalize());
    let form = [
        ("api_key", api_key.trim().to_string()),
        ("request_token", request_token),
        ("checksum", checksum),
    ];
    let resp = http_client()?
        .post("https://api.kite.trade/session/token")
        .header("X-Kite-Version", "3")
        .form(&form)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let access_token = v.get("data").and_then(|d| d.get("access_token")).and_then(|t| t.as_str()).unwrap_or("");
    if !status.is_success() || access_token.is_empty() {
        return Err(format!("Kite login exchange failed ({}): {}", status.as_u16(), truncate(&text, 240)));
    }
    crate::keychain_set(KEY_ACCESS_TOKEN, uid.as_deref(), access_token)?;
    Ok(json!({"connected": true}))
}

async fn kite_get(path: &str, api_key: &str, access_token: &str) -> Result<Value, String> {
    let resp = http_client()?
        .get(format!("https://api.kite.trade{}", path))
        .header("X-Kite-Version", "3")
        .header("Authorization", format!("token {}:{}", api_key.trim(), access_token.trim()))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if text.contains("TokenException") || text.contains("Invalid") || status.as_u16() == 403 {
            return Err("Kite session expired or invalid — reconnect (access tokens expire daily).".to_string());
        }
        return Err(format!("Kite API error ({}): {}", status.as_u16(), truncate(&text, 240)));
    }
    let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(v.get("data").cloned().unwrap_or(Value::Null))
}

#[tauri::command]
pub(crate) async fn broker_sync(state: State<'_, crate::DbState>) -> Result<Value, String> {
    let (api_key, _, access_token) = creds(&state)?;
    if access_token.trim().is_empty() {
        return Err("Not connected — complete the Kite login first.".to_string());
    }
    let uid = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        crate::session_user_id(&conn)
    };
    let Some(uid) = uid else {
        return Err("Not logged in.".to_string());
    };
    let holdings = kite_get("/portfolio/holdings", &api_key, &access_token).await?;
    let positions = kite_get("/portfolio/positions", &api_key, &access_token).await.unwrap_or(Value::Null);

    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let mut synced = 0usize;
    if let Some(arr) = holdings.as_array() {
        for h in arr {
            let symbol = h.get("tradingsymbol").and_then(|v| v.as_str()).unwrap_or("").trim();
            if symbol.is_empty() { continue; }
            let exchange = h.get("exchange").and_then(|v| v.as_str()).unwrap_or("");
            let ticker = match exchange {
                "NSE" => format!("{}.NS", symbol),
                "BSE" => format!("{}.BO", symbol),
                _ => symbol.to_string(),
            };
            let qty = h.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let avg = h.get("average_price").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let currency = if matches!(exchange, "NSE" | "BSE") { "INR" } else { "USD" };
            let existing: Option<String> = conn
                .query_row("SELECT id FROM holdings WHERE user_id = ?1 AND ticker = ?2", params![uid, ticker], |r| r.get::<_, String>(0))
                .optional()
                .ok()
                .flatten();
            match existing {
                Some(id) => {
                    conn.execute(
                        "UPDATE holdings SET quantity = ?1, avg_buy_price = ?2, currency = ?3, updated_at = datetime('now') WHERE id = ?4",
                        params![qty, avg, currency, id],
                    ).map_err(|e| e.to_string())?;
                }
                None => {
                    conn.execute(
                        "INSERT INTO holdings (id, user_id, ticker, asset_type, quantity, avg_buy_price, currency) VALUES (?1, ?2, ?3, 'stock', ?4, ?5, ?6)",
                        params![uuid::Uuid::new_v4().to_string(), uid, ticker, qty, avg, currency],
                    ).map_err(|e| e.to_string())?;
                }
            }
            synced += 1;
        }
    }
    let position_count = positions
        .get("net")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    Ok(json!({"holdings": synced, "positions": position_count}))
}
