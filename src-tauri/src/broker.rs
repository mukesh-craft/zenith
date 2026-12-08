// Direct broker connection (Zerodha Kite Connect, strictly read-only).
//
// Credentials and access tokens live ONLY in the macOS Keychain (shared
// keyring helpers in lib.rs) - never in SQLite and never logged. The
// connection imports holdings into the local portfolio for on-device
// analysis; no order-placement endpoints exist in this module.

use rusqlite::{params, Connection, OptionalExtension};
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
    let access_token = kite_exchange_token("https://api.kite.trade", &api_key, &api_secret, &request_token).await?;
    crate::keychain_set(KEY_ACCESS_TOKEN, uid.as_deref(), &access_token)?;

    Ok(json!({"connected": true}))
}

fn yahoo_ticker(symbol: &str, exchange: &str) -> (String, &'static str) {
    match exchange {
        "NSE" => (format!("{}.NS", symbol), "INR"),
        "BSE" => (format!("{}.BO", symbol), "INR"),
        _ => (symbol.to_string(), "USD"),
    }
}

/// Parse one Kite holding: (yahoo ticker, currency, quantity, avg price).
pub(crate) fn parse_holding(h: &Value) -> Option<(String, &'static str, f64, f64)> {
    let symbol = h.get("tradingsymbol").and_then(|v| v.as_str())?.trim();
    if symbol.is_empty() { return None; }
    let exchange = h.get("exchange").and_then(|v| v.as_str()).unwrap_or("");
    let (ticker, currency) = yahoo_ticker(symbol, exchange);
    let qty = h.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let avg = h.get("average_price").and_then(|v| v.as_f64()).unwrap_or(0.0);
    Some((ticker, currency, qty, avg))
}

/// Upsert parsed holdings for one user; returns how many were synced.
pub(crate) fn upsert_holdings(conn: &Connection, uid: &str, holdings: &Value) -> Result<usize, String> {
    let mut synced = 0usize;
    if let Some(arr) = holdings.as_array() {
        for h in arr {
            let Some((ticker, currency, qty, avg)) = parse_holding(h) else { continue; };
            let existing: Option<String> = conn.query_row(
                "SELECT id FROM holdings WHERE user_id = ?1 AND ticker = ?2", params![uid, ticker], |r| r.get::<_, String>(0),
            ).optional().ok().flatten();
            match existing {
                Some(id) => {
                    conn.execute(
                        "UPDATE holdings SET quantity = ?1, avg_buy_price = ?2, currency = ?3, updated_at = CURRENT_TIMESTAMP WHERE id = ?4",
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
    Ok(synced)
}

/// Parse one completed Kite order: (ticker, currency, buy/sell, timestamp, qty, price).
pub(crate) fn parse_order(o: &Value) -> Option<(String, &'static str, String, String, f64, f64)> {
    let status = o.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if !status.is_empty() && status != "COMPLETE" { return None; }
    let symbol = o.get("tradingsymbol").and_then(|v| v.as_str())?.trim();
    if symbol.is_empty() { return None; }
    let exchange = o.get("exchange").and_then(|v| v.as_str()).unwrap_or("");
    let (ticker, currency) = yahoo_ticker(symbol, exchange);
    let ttype = match o.get("transaction_type").and_then(|v| v.as_str()).unwrap_or("") {
        "BUY" => "buy".to_string(),
        "SELL" => "sell".to_string(),
        _ => return None,
    };
    let qty = o.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let price = o.get("price").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let date = o.get("order_timestamp").and_then(|v| v.as_str()).unwrap_or("").to_string();
    Some((ticker, currency, ttype, date, qty, price))
}

/// Import completed orders as portfolio transactions (deduped on
/// holding/type/quantity/price/timestamp, so re-syncs never double-count).
pub(crate) fn import_trades(conn: &Connection, uid: &str, orders: &Value) -> Result<usize, String> {
    let mut imported = 0usize;
    if let Some(arr) = orders.as_array() {
        for o in arr {
            let Some((ticker, currency, ttype, date, qty, price)) = parse_order(o) else { continue; };
            let holding_id: String = {
                let existing: Option<String> = conn.query_row(
                    "SELECT id FROM holdings WHERE user_id = ?1 AND ticker = ?2", params![uid, ticker], |r| r.get::<_, String>(0),
                ).optional().ok().flatten();
                match existing {
                    Some(id) => id,
                    None => {
                        let id = uuid::Uuid::new_v4().to_string();
                        conn.execute(
                            "INSERT INTO holdings (id, user_id, ticker, asset_type, quantity, avg_buy_price, currency) VALUES (?1, ?2, ?3, 'stock', 0, ?4, ?5)",
                            params![id, uid, ticker, price, currency],
                        ).map_err(|e| e.to_string())?;
                        id
                    }
                }
            };
            let dup: i64 = conn.query_row(
                "SELECT COUNT(*) FROM transactions WHERE holding_id = ?1 AND type = ?2 AND quantity = ?3 AND price = ?4 AND date = ?5",
                params![holding_id, ttype, qty, price, date],
                |r| r.get::<_, i64>(0),
            ).unwrap_or(0);
            if dup > 0 { continue; }
            conn.execute(
                "INSERT INTO transactions (id, holding_id, type, quantity, price, fees, date) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)",
                params![uuid::Uuid::new_v4().to_string(), holding_id, ttype, qty, price, date],
            ).map_err(|e| e.to_string())?;
            imported += 1;
        }
    }
    Ok(imported)
}
async fn kite_get(path: &str, api_key: &str, access_token: &str) -> Result<Value, String> {
    kite_get_base("https://api.kite.trade", path, api_key, access_token).await
}

/// Pure token exchange (injectable base URL for mock-server tests):
/// SHA-256 checksum of api_key + request_token + api_secret, POSTed to
/// {base}/session/token; returns the access token on success.
pub(crate) async fn kite_exchange_token(base: &str, api_key: &str, api_secret: &str, request_token: &str) -> Result<String, String> {
    let api_key = api_key.trim();
    let api_secret = api_secret.trim();
    let mut hasher = Sha256::new();
    hasher.update(format!("{}{}{}", api_key.trim(), request_token, api_secret.trim()).as_bytes());
    let checksum = format!("{:x}", hasher.finalize());
    let form = [
        ("api_key", api_key.trim().to_string()),
        ("request_token", request_token.to_string()),
        ("checksum", checksum),
    ];
    let resp = http_client()?
        .post(format!("{}/session/token", base))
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

    Ok(access_token.to_string())
}

async fn kite_get_base(base: &str, path: &str, api_key: &str, access_token: &str) -> Result<Value, String> {
    let resp = http_client()?
        .get(format!("{}{}", base, path))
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
    let orders = kite_get("/orders", &api_key, &access_token).await.unwrap_or(Value::Null);

    let conn = state.0.lock().map_err(|e| e.to_string())?;
    let synced = upsert_holdings(&conn, &uid, &holdings)?;
    let trades = import_trades(&conn, &uid, &orders)?;
    let position_count = positions
        .get("net")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    Ok(json!({"holdings": synced, "positions": position_count, "trades": trades}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_extraction_handles_urls() {
        assert_eq!(extract_request_token("abc123"), "abc123");
        assert_eq!(extract_request_token("https://127.0.0.1/cb?request_token=tok9&other=1"), "tok9");
    }

    #[test]
    fn holding_and_order_parsing() {
        let h = json!({"tradingsymbol": "RELIANCE", "exchange": "NSE", "quantity": 10, "average_price": 2500.5});
        assert_eq!(parse_holding(&h), Some(("RELIANCE.NS".to_string(), "INR", 10.0, 2500.5)));
        let o = json!({"tradingsymbol": "TCS", "exchange": "NSE", "transaction_type": "BUY", "quantity": 2, "price": 4000, "status": "COMPLETE", "order_timestamp": "2024-01-15 10:15:00"});
        let p = parse_order(&o).unwrap();
        assert_eq!(p.0, "TCS.NS");
        assert_eq!(p.2, "buy");
        let rejected = json!({"tradingsymbol": "TCS", "exchange": "NSE", "transaction_type": "BUY", "quantity": 2, "price": 4000, "status": "REJECTED", "order_timestamp": "2024-01-15 10:15:00"});
        assert!(parse_order(&rejected).is_none());
    }

    #[test]
    fn sync_upserts_holdings_and_imports_trades_once() {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        let holdings = json!([
            {"tradingsymbol": "RELIANCE", "exchange": "NSE", "quantity": 10, "average_price": 2500.0},
            {"tradingsymbol": "INFY", "exchange": "NSE", "quantity": 5, "average_price": 1500.0}
        ]);
        assert_eq!(upsert_holdings(&conn, "u1", &holdings).unwrap(), 2);
        let holdings2 = json!([{"tradingsymbol": "RELIANCE", "exchange": "NSE", "quantity": 12, "average_price": 2520.0}]);
        assert_eq!(upsert_holdings(&conn, "u1", &holdings2).unwrap(), 1);
        let (count, qty, avg): (i64, f64, f64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(MAX(CASE WHEN ticker = 'RELIANCE.NS' THEN quantity END), 0), COALESCE(MAX(CASE WHEN ticker = 'RELIANCE.NS' THEN avg_buy_price END), 0) FROM holdings WHERE user_id = 'u1'",
            [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).unwrap();
        assert_eq!(count, 2);
        assert_eq!(qty, 12.0);
        assert_eq!(avg, 2520.0);

        let orders = json!([
            {"tradingsymbol": "RELIANCE", "exchange": "NSE", "transaction_type": "BUY", "quantity": 10, "price": 2510, "status": "COMPLETE", "order_timestamp": "2024-01-15 10:15:00"},
            {"tradingsymbol": "TCS", "exchange": "NSE", "transaction_type": "BUY", "quantity": 2, "price": 4000, "status": "COMPLETE", "order_timestamp": "2024-01-16 09:15:00"},
            {"tradingsymbol": "INFY", "exchange": "NSE", "transaction_type": "SELL", "quantity": 1, "price": 1600, "status": "REJECTED", "order_timestamp": "2024-01-17 09:15:00"}
        ]);
        assert_eq!(import_trades(&conn, "u1", &orders).unwrap(), 2);
        // Re-syncing the same payload imports nothing new (deduped).
        assert_eq!(import_trades(&conn, "u1", &orders).unwrap(), 0);
        let trades: i64 = conn.query_row("SELECT COUNT(*) FROM transactions", [], |r| r.get(0)).unwrap();
        assert_eq!(trades, 2);
        let holdings_total: i64 = conn.query_row("SELECT COUNT(*) FROM holdings WHERE user_id = 'u1'", [], |r| r.get(0)).unwrap();
        assert_eq!(holdings_total, 3); // TCS holding created by trade import
    }
}

#[cfg(test)]
mod tests_e2e {
    use super::*;
    fn run_async<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap().block_on(f)
    }

    #[test]
    fn mock_kite_exchange_and_sync_e2e() {
        let (port, bodies) = crate::llm::test_support::start_mock(|path, _body| {
            if path.contains("/session/token") {
                json!({"status": "success", "data": {"access_token": "tok123"}}).to_string()
            } else if path.contains("/portfolio/holdings") {
                json!({"status": "success", "data": [{"tradingsymbol": "RELIANCE", "exchange": "NSE", "quantity": 10, "average_price": 2500.0}]}).to_string()
            } else if path.contains("/portfolio/positions") {
                json!({"status": "success", "data": {"net": [{"tradingsymbol": "RELIANCE"}]}}).to_string()
            } else if path.contains("/orders") {
                json!({"status": "success", "data": [{"tradingsymbol": "RELIANCE", "exchange": "NSE", "transaction_type": "BUY", "quantity": 10, "price": 2510, "status": "COMPLETE", "order_timestamp": "2024-01-15 10:15:00"}]}).to_string()
            } else {
                json!({"status": "error"}).to_string()
            }
        });
        let base = format!("http://127.0.0.1:{}", port);
        let token = run_async(kite_exchange_token(&base, "key123", "secret456", "req789")).unwrap();
        assert_eq!(token, "tok123");
        let mut hasher = Sha256::new();
        hasher.update(b"key123req789secret456");
        let expected = format!("{:x}", hasher.finalize());
        let first_body = bodies.lock().unwrap()[0].clone();
        assert!(first_body.contains(&format!("checksum={}", expected)), "checksum must be sha256(key+token+secret): {}", first_body);

        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        let holdings = run_async(kite_get_base(&base, "/portfolio/holdings", "key123", &token)).unwrap();
        let orders = run_async(kite_get_base(&base, "/orders", "key123", &token)).unwrap();
        assert_eq!(upsert_holdings(&conn, "u1", &holdings).unwrap(), 1);
        assert_eq!(import_trades(&conn, "u1", &orders).unwrap(), 1);
        assert_eq!(import_trades(&conn, "u1", &orders).unwrap(), 0);
        let (h, t): (i64, i64) = conn.query_row(
            "SELECT (SELECT COUNT(*) FROM holdings WHERE user_id = 'u1'), (SELECT COUNT(*) FROM transactions)",
            [], |r| Ok((r.get(0)?, r.get(1)?)),
        ).unwrap();
        assert_eq!((h, t), (1, 1));
    }
}
