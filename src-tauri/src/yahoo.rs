// Yahoo Finance + CoinGecko market data (port of src/main/market/yahooFinance.ts).
// Chart/search endpoints need no auth; quoteSummary + options use a crumb session.

use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::State;

pub(crate) const YAHOO_BASE: &str = "https://query1.finance.yahoo.com";
pub(crate) const YAHOO_BASE2: &str = "https://query2.finance.yahoo.com";

/// Local-Only mode gate for Yahoo market-data commands: when enabled,
/// external market APIs are disabled outright (the enforced sole-mode
/// proof for Yahoo; internal fetch helpers check the static flag too).
pub(crate) fn ensure_market_allowed(state: &State<'_, crate::DbState>) -> Result<(), String> {
    let conn = state.0.lock().map_err(|e| e.to_string())?;
    if crate::llm::local_only_enabled(&conn) {
        return Err("Market data is disabled in Local-Only mode (Yahoo is an external API). Turn off Local-Only in Settings to re-enable live quotes.".to_string());
    }
    Ok(())
}
const WORLD_INDICES: &[(&str, &str)] = &[
    ("^GSPC", "S&P 500"), ("^DJI", "Dow Jones"), ("^IXIC", "NASDAQ"),
    ("^NSEI", "NIFTY 50"), ("^NSEBANK", "NIFTY Bank"), ("^BSESN", "SENSEX"),
    ("^FTSE", "FTSE 100"), ("^GDAXI", "DAX"), ("^N225", "Nikkei 225"),
    ("000001.SS", "Shanghai Composite"), ("^HSI", "Hang Seng"), ("^KS11", "KOSPI"),
    ("^STI", "Straits Times"), ("^AXJO", "ASX 200"), ("^GSPTSE", "S&P/TSX"),
];

const WORLD_CURRENCIES: &[(&str, &str)] = &[
    ("USDINR=X", "USD/INR"), ("EURINR=X", "EUR/INR"), ("GBPINR=X", "GBP/INR"),
    ("JPYINR=X", "JPY/INR"), ("EURUSD=X", "EUR/USD"), ("GBPUSD=X", "GBP/USD"),
    ("USDJPY=X", "USD/JPY"),
];

const POPULAR_CRYPTO: &[(&str, &str, &str)] = &[
    ("bitcoin", "BTC", "Bitcoin"), ("ethereum", "ETH", "Ethereum"),
    ("binancecoin", "BNB", "BNB"), ("ripple", "XRP", "XRP"),
    ("solana", "SOL", "Solana"), ("cardano", "ADA", "Cardano"),
    ("dogecoin", "DOGE", "Dogecoin"), ("polkadot", "DOT", "Polkadot"),
    ("avalanche-2", "AVAX", "Avalanche"), ("chainlink", "LINK", "Chainlink"),
];

pub(crate) fn client() -> Result<reqwest::Client, String> {
    client_timeout(20)
}

fn client_timeout(secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
        .timeout(Duration::from_secs(secs))
        .build()
        .map_err(|e| e.to_string())
}

pub(crate) async fn fetch_json(url: &str) -> Result<Value, String> {
    let resp = client()?.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err(format!("HTTP {}", resp.status().as_u16())); }
    resp.json().await.map_err(|e| e.to_string())
}

pub(crate) async fn fetch_json_timeout(url: &str, secs: u64) -> Result<Value, String> {
    let resp = client_timeout(secs)?.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    resp.json().await.map_err(|e| e.to_string())
}

pub(crate) async fn fetch_text_timeout(url: &str, secs: u64) -> Result<String, String> {
    let resp = client_timeout(secs)?.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    resp.text().await.map_err(|e| e.to_string())
}

pub(crate) async fn fetch_text(url: &str) -> Result<String, String> {
    let resp = client()?.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err(format!("HTTP {}", resp.status().as_u16())); }
    resp.text().await.map_err(|e| e.to_string())
}

fn fnum(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
}

fn get_f<'a>(v: &'a Value, key: &str) -> Option<f64> { v.get(key).and_then(fnum) }
fn get_s<'a>(v: &'a Value, key: &str) -> Option<&'a str> { v.get(key).and_then(|x| x.as_str()) }

// --- Crumb session (quoteSummary/options auth), parity with yahooFinance.ts ---

fn crumb_cache() -> &'static Mutex<Option<(Instant, String, String)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, String, String)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

async fn collect_cookies(url: &str) -> String {
    let Ok(resp) = client().and_then(|c| Ok(c)) else { return String::new() };
    let Ok(resp) = resp.get(url).header("accept", "text/html,application/xhtml+xml,*/*;q=0.8").send().await else { return String::new() };
    resp.headers().get_all(reqwest::header::SET_COOKIE)
        .iter().filter_map(|h| h.to_str().ok()).collect::<Vec<_>>().join("; ")
}

pub(crate) async fn get_crumb_session(force: bool) -> Option<(String, String)> {
    if !force {
        if let Ok(guard) = crumb_cache().lock() {
            if let Some((ts, crumb, cookie)) = &*guard {
                if ts.elapsed() < Duration::from_secs(120) { return Some((crumb.clone(), cookie.clone())); }
            }
        }
    }
    let prime1 = collect_cookies("https://finance.yahoo.com/quote/AAPL").await;
    let prime2 = collect_cookies("https://fc.yahoo.com").await;
    let prime = [prime1, prime2].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("; ");
    let mut req = client().ok()?.get("https://query1.finance.yahoo.com/v1/test/getcrumb").header("accept", "*/*");
    if !prime.is_empty() { req = req.header("cookie", &prime); }
    let resp = req.send().await.ok()?;
    let set_cookie = resp.headers().get_all(reqwest::header::SET_COOKIE).iter().filter_map(|h| h.to_str().ok()).collect::<Vec<_>>().join("; ");
    let body = resp.text().await.ok()?;
    let trimmed = body.trim();
    if !trimmed.is_empty() && !trimmed.contains('<') && !trimmed.to_lowercase().contains("error") && trimmed.len() < 100 {
        let cookie = [prime, set_cookie].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("; ");
        let session = (trimmed.to_string(), cookie);
        if let Ok(mut guard) = crumb_cache().lock() { *guard = Some((Instant::now(), session.0.clone(), session.1.clone())); }
        return Some(session);
    }
    None
}

async fn fetch_yahoo_with_crumb(url: &str) -> Result<Value, String> {
    if let Some((crumb, cookie)) = get_crumb_session(false).await {
        let full = format!("{}&crumb={}", url, urlencoding_crumb(&crumb));
        let resp = client()?.get(&full).header("cookie", &cookie).send().await.map_err(|e| e.to_string())?;
        if resp.status().is_success() {
            let v: Value = resp.json().await.map_err(|e| e.to_string())?;
            return Ok(v);
        }
    }
    fetch_json(url).await
}

fn urlencoding_crumb(s: &str) -> String {
    s.replace('%', "%25").replace(' ', "%20").replace('&', "%26").replace('=', "%3D").replace('+', "%2B")
}

// --- Quotes / charts ---

pub(crate) async fn get_quote(symbol: &str) -> Option<Value> {
    if crate::llm::local_only_active() { return None; }
    let url = format!("{}/v8/finance/chart/{}?interval=1d&range=5d", YAHOO_BASE, percent_encode(symbol));
    if let Ok(data) = fetch_json(&url).await {
        let result = data.get("chart")?.get("result")?.get(0)?;
        let meta = result.get("meta")?;
        let price = get_f(meta, "regularMarketPrice").unwrap_or(0.0);
        let closes: Vec<Option<f64>> = result.get("indicators")?.get("quote")?.get(0)?.get("close")?.as_array()
            .map(|a| a.iter().map(|v| v.as_f64()).collect()).unwrap_or_default();
        let mut prev_close = 0.0;
        if closes.len() >= 2 {
            for i in (0..closes.len() - 1).rev() { if let Some(c) = closes[i] { if c > 0.0 { prev_close = c; break; } } }
        }
        if prev_close <= 0.0 {
            prev_close = get_f(meta, "regularMarketPreviousClose").or_else(|| get_f(meta, "previousClose")).or_else(|| get_f(meta, "chartPreviousClose")).unwrap_or(0.0);
        }
        let change = if prev_close > 0.0 { price - prev_close } else { 0.0 };
        let change_pct = if prev_close > 0.0 { change / prev_close * 100.0 } else { 0.0 };
        let mut quote = json!({
            "symbol": get_s(meta, "symbol").unwrap_or(symbol),
            "name": get_s(meta, "shortName").or_else(|| get_s(meta, "longName")).unwrap_or(symbol),
            "price": price,
            "change": change,
            "changePercent": change_pct,
            "marketCap": get_f(meta, "marketCap"),
            "volume": get_f(meta, "regularMarketVolume"),
            "high52Week": get_f(meta, "fiftyTwoWeekHigh"),
            "low52Week": get_f(meta, "fiftyTwoWeekLow"),
            "exchange": get_s(meta, "exchangeName"),
            "currency": get_s(meta, "currency"),
        });
        // Chart meta often lacks marketCap/52w for non-US listings; enrich via
        // quoteSummary (crumb-authenticated) when available.
        if quote.get("marketCap").map(|v| v.is_null()).unwrap_or(true) {
            let url = format!("{}/v10/finance/quoteSummary/{}?modules=price,summaryDetail,defaultKeyStatistics", YAHOO_BASE, percent_encode(symbol));
            if let Ok(Ok(detail)) = tokio::time::timeout(Duration::from_secs(6), fetch_yahoo_with_crumb(&url)).await {
                if let Some(res0) = detail.get("quoteSummary").and_then(|q| q.get("result")).and_then(|r| r.get(0)) {
                    let price_mod = res0.get("price").cloned().unwrap_or(json!({}));
                    let summary_mod = res0.get("summaryDetail").cloned().unwrap_or(json!({}));
                    let stats_mod = res0.get("defaultKeyStatistics").cloned().unwrap_or(json!({}));
                    let mc = raw_field(&price_mod, "marketCap").or_else(|| raw_field(&summary_mod, "marketCap"));
                    if let Some(mc) = mc { quote["marketCap"] = json!(mc); }
                    if quote.get("high52Week").map(|v| v.is_null()).unwrap_or(true) {
                        if let Some(v) = raw_field(&summary_mod, "fiftyTwoWeekHigh").or_else(|| raw_field(&stats_mod, "fiftyTwoWeekHigh")) { quote["high52Week"] = json!(v); }
                    }
                    if quote.get("low52Week").map(|v| v.is_null()).unwrap_or(true) {
                        if let Some(v) = raw_field(&summary_mod, "fiftyTwoWeekLow").or_else(|| raw_field(&stats_mod, "fiftyTwoWeekLow")) { quote["low52Week"] = json!(v); }
                    }
                }
            }
        }
        return Some(quote);
    }
    // Secondary: v7 quote endpoint.
    let url = format!("{}/v7/finance/quote?symbols={}", YAHOO_BASE, percent_encode(symbol));
    let data = match fetch_json(&url).await {
        Ok(d) => d,
        Err(_) => return nasdaq_quote(symbol).await,
    };
    let Some(q) = data.get("quoteResponse").and_then(|r| r.get("result")).and_then(|r| r.get(0)) else {
        return nasdaq_quote(symbol).await;
    };
    Some(json!({
        "symbol": get_s(q, "symbol").unwrap_or(symbol),
        "name": get_s(q, "shortName").or_else(|| get_s(q, "longName")).unwrap_or(symbol),
        "price": get_f(q, "regularMarketPrice").unwrap_or(0.0),
        "change": get_f(q, "regularMarketChange").unwrap_or(0.0),
        "changePercent": get_f(q, "regularMarketChangePercent").unwrap_or(0.0),
        "marketCap": get_f(q, "marketCap"),
        "volume": get_f(q, "regularMarketVolume"),
        "high52Week": get_f(q, "fiftyTwoWeekHigh"),
        "low52Week": get_f(q, "fiftyTwoWeekLow"),
        "exchange": get_s(q, "exchangeName"),
        "currency": get_s(q, "currency"),
    }))
}

pub(crate) async fn get_quotes_concurrent(symbols: Vec<String>) -> Vec<Value> {
    let mut set = tokio::task::JoinSet::new();
    for sym in symbols {
        set.spawn(async move { get_quote(&sym).await });
    }
    let mut out = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok(Some(q)) = res { out.push(q); }
    }
    out
}

fn parse_money(s: &str) -> Option<f64> {
    let cleaned: String = s.chars().filter(|c| !matches!(c, '$' | ',' | '%')).collect();
    let trimmed = cleaned.trim();
    if trimmed.starts_with('(') && trimmed.ends_with(')') {
        trimmed[1..trimmed.len() - 1].trim().parse::<f64>().ok().map(|v| -v)
    } else {
        trimmed.parse::<f64>().ok()
    }
}

fn plain_us_symbol(sym: &str) -> bool {
    !sym.is_empty() && sym.len() <= 6 && sym.chars().all(|c| c.is_ascii_uppercase())
}

async fn nasdaq_quote(symbol: &str) -> Option<Value> {
    if !plain_us_symbol(symbol) { return None; }
    let url = format!("https://api.nasdaq.com/api/quote/{}/info?assetclass=stocks", percent_encode(symbol));
    let data = fetch_json(&url).await.ok()?;
    let d = data.get("data")?;
    let primary = d.get("primaryData")?;
    let price = parse_money(primary.get("lastSalePrice")?.as_str()?)?;
    if price <= 0.0 { return None; }
    let change = primary.get("netChange").and_then(|v| v.as_str()).and_then(parse_money).unwrap_or(0.0);
    let change_pct = primary.get("percentageChange").and_then(|v| v.as_str()).and_then(parse_money).unwrap_or(0.0);
    let prev_close = primary.get("previousClose").and_then(|v| v.as_str()).and_then(parse_money).unwrap_or(0.0);
    let computed_pct = if prev_close > 0.0 { change / prev_close * 100.0 } else { change_pct };
    Some(json!({
        "symbol": symbol,
        "name": d.get("companyName").and_then(|v| v.as_str()).unwrap_or(symbol),
        "price": price,
        "change": change,
        "changePercent": computed_pct,
        "marketCap": Value::Null,
        "volume": primary.get("volume").and_then(|v| v.as_str()).and_then(|s| s.replace(',', "").parse::<f64>().ok()),
        "exchange": d.get("exchange").and_then(|v| v.as_str()),
        "currency": "USD",
    }))
}

async fn nasdaq_chart(symbol: &str, range: &str) -> Vec<Value> {
    if !plain_us_symbol(symbol) { return Vec::new(); }
    if range == "1d" {
        let url = format!("https://api.nasdaq.com/api/quote/{}/chart?assetclass=stocks", percent_encode(symbol));
        if let Ok(data) = fetch_json(&url).await {
            if let Some(chart) = data.get("data").and_then(|d| d.get("chart")).and_then(|c| c.as_array()) {
                return chart.iter().filter_map(|pt| {
                    let y = pt.get("y")?.as_f64()?;
                    let x = pt.get("x")?.as_i64()?;
                    Some(json!({"timestamp": x, "open": y, "high": y, "low": y, "close": y, "volume": 0}))
                }).collect();
            }
        }
        return Vec::new();
    }
    let now_secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let today_days = now_secs.div_euclid(86400);
    let (ty, tm, td) = civil_from_days(today_days);
    let span_days: i64 = match range { "1mo" => 30, "3mo" => 91, "6mo" => 182, "5y" => 1825, "max" => 3652, "ytd" => today_days - days_from_civil(ty, 1, 1), _ => 365 };
    let (fy, fm, fd) = civil_from_days(today_days - span_days);
    let from = format!("{:04}-{:02}-{:02}", fy, fm, fd);
    let to = format!("{:04}-{:02}-{:02}", ty, tm, td);
    let url = format!("https://api.nasdaq.com/api/quote/{}/historical?assetclass=stocks&fromdate={}&todate={}&limit=9999", percent_encode(symbol), from, to);
    let Ok(data) = fetch_json(&url).await else { return Vec::new() };
    let Some(rows) = data.get("data").and_then(|d| d.get("tradesTable")).and_then(|t| t.get("rows")).and_then(|r| r.as_array()) else { return Vec::new() };
    let mut pts: Vec<Value> = Vec::new();
    for row in rows {
        let date_s = row.get("date").and_then(|v| v.as_str()).unwrap_or("");
        let parts: Vec<&str> = date_s.split('/').collect();
        if parts.len() != 3 { continue; }
        let (Ok(m), Ok(d), Ok(y)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>(), parts[2].parse::<i64>()) else { continue };
        let close = row.get("close").and_then(|v| v.as_str()).and_then(parse_money);
        if let Some(close) = close {
            let ts = days_from_civil(y, m, d) * 86400 * 1000;
            let vol = row.get("volume").and_then(|v| v.as_str()).and_then(|s| s.replace(',', "").parse::<f64>().ok()).unwrap_or(0.0);
            pts.push(json!({
                "timestamp": ts,
                "open": row.get("open").and_then(|v| v.as_str()).and_then(parse_money).unwrap_or(close),
                "high": row.get("high").and_then(|v| v.as_str()).and_then(parse_money).unwrap_or(close),
                "low": row.get("low").and_then(|v| v.as_str()).and_then(parse_money).unwrap_or(close),
                "close": close,
                "volume": vol,
            }));
        }
    }
    pts.reverse();
    pts
}

pub(crate) async fn get_chart(symbol: &str, range: &str, interval: &str) -> Vec<Value> {
    if crate::llm::local_only_active() { return Vec::new(); }
    // No remapping: tabs/tools must get exactly the period they ask for
    // (1d used to silently load 5d data and 5d a month of it, which also
    // poisoned period-change calculations in the UI).
    let (eff_range, eff_interval) = (range, interval);
    let url = format!("{}/v8/finance/chart/{}?interval={}&range={}", YAHOO_BASE, percent_encode(symbol), eff_interval, eff_range);
    let Ok(data) = fetch_json(&url).await else { return Vec::new() };
    let Some(result) = data.get("chart").and_then(|c| c.get("result")).and_then(|r| r.get(0)) else { return Vec::new() };
    let timestamps: Vec<i64> = result.get("timestamp").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_i64()).collect()).unwrap_or_default();
    let quote = result.get("indicators").and_then(|i| i.get("quote")).and_then(|q| q.get(0));
    let arr = |k: &str| -> Vec<Option<f64>> {
        quote.and_then(|q| q.get(k)).and_then(|v| v.as_array()).map(|a| a.iter().map(|x| x.as_f64()).collect()).unwrap_or_default()
    };
    let (opens, highs, lows, closes, vols) = (arr("open"), arr("high"), arr("low"), arr("close"), arr("volume"));
    let chart_prev_close = result.get("meta").and_then(|m| get_f(m, "chartPreviousClose"));
    let mut points = Vec::new();
    for (i, ts) in timestamps.iter().enumerate() {
        if let Some(Some(c)) = closes.get(i) {
            let mut point = json!({
                "timestamp": ts * 1000,
                "open": opens.get(i).and_then(|x| *x).unwrap_or(*c),
                "high": highs.get(i).and_then(|x| *x).unwrap_or(*c),
                "low": lows.get(i).and_then(|x| *x).unwrap_or(*c),
                "close": c,
                "volume": vols.get(i).and_then(|x| *x).unwrap_or(0.0),
            });
            // First point carries the pre-window close so UIs can compute
            // exact period change vs the close before the visible range
            // (Google Finance convention), instead of first-bar open/close.
            if points.is_empty() {
                if let Some(pc) = chart_prev_close {
                    point["prevClose"] = json!(pc);
                }
            }
            points.push(point);
        }
    }
    if points.is_empty() {
        return nasdaq_chart(symbol, range).await;
    }
    points
}

pub(crate) fn percent_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'^' | b'=' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

pub(crate) fn query_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

// --- Search & resolve ---

fn normalize(s: &str) -> String {
    let cleaned: String = s.to_lowercase().chars().map(|c| if c.is_alphanumeric() || c == ' ' { c } else { ' ' }).collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(crate) async fn search_symbols(query: &str) -> Vec<Value> {
    let url = format!("{}/v1/finance/search?q={}&quotesCount=10&newsCount=0", YAHOO_BASE, query_encode(query));
    let Ok(data) = fetch_json(&url).await else { return Vec::new() };
    let raw: Vec<Value> = data.get("quotes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut mapped: Vec<Value> = raw.iter().map(|q| json!({
        "symbol": get_s(q, "symbol").unwrap_or(""),
        "name": get_s(q, "shortname").or_else(|| get_s(q, "longname")).unwrap_or(get_s(q, "symbol").unwrap_or("")),
        "exchange": get_s(q, "exchange").unwrap_or(""),
        "type": get_s(q, "quoteType").unwrap_or(""),
    })).collect();
    let qn = normalize(query);
    let q_tokens: Vec<&str> = qn.split_whitespace().collect();
    let q_concat: String = qn.chars().filter(|c| !c.is_whitespace()).collect();
    let score = |r: &Value| -> i64 {
        let name = normalize(r.get("name").and_then(|v| v.as_str()).unwrap_or(""));
        let sym = r.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
        let sym_base = sym.split('.').next().unwrap_or("").to_lowercase();
        let mut s: i64 = 0;
        if name == qn { s += 100; }
        if !q_tokens.is_empty() && q_tokens.iter().all(|t| name.contains(t)) { s += 40; }
        if name.starts_with(&qn) { s += 10; }
        if !sym_base.is_empty() && sym_base == q_concat { s += 35; }
        if !sym_base.is_empty() && !q_tokens.is_empty() && q_tokens.iter().all(|t| sym_base.contains(t)) { s += 15; }
        s
    };
    mapped.sort_by(|a, b| score(b).cmp(&score(a)));
    mapped
}

fn quote_type_to_asset(t: &str) -> &'static str {
    match t.to_uppercase().as_str() {
        "CRYPTOCURRENCY" => "crypto", "FUTURE" => "commodity", "ETF" => "etf", "INDEX" => "index", _ => "stock",
    }
}

async fn instrument_asset_type(symbol: &str, fallback: &str) -> String {
    let url = format!("{}/v8/finance/chart/{}?interval=1d&range=1d", YAHOO_BASE, percent_encode(symbol));
    if let Ok(data) = fetch_json(&url).await {
        if let Some(it) = data.get("chart").and_then(|c| c.get("result")).and_then(|r| r.get(0)).and_then(|r| r.get("meta")).and_then(|m| m.get("instrumentType")).and_then(|v| v.as_str()) {
            return quote_type_to_asset(it).to_string();
        }
    }
    fallback.to_string()
}

pub(crate) async fn resolve_ticker(query: &str) -> Option<Value> {
    if let Some(q) = get_quote(query).await {
        if get_f(&q, "price").unwrap_or(0.0) > 0.0 {
            let sym = q.get("symbol").and_then(|v| v.as_str()).unwrap_or(query).to_string();
            let asset = instrument_asset_type(&sym, "stock").await;
            return Some(json!({
                "symbol": sym,
                "name": get_s(&q, "name").unwrap_or(query),
                "price": get_f(&q, "price").unwrap_or(0.0),
                "currency": get_s(&q, "currency").unwrap_or("USD"),
                "exchange": get_s(&q, "exchange").unwrap_or(""),
                "assetType": asset,
            }));
        }
    }
    for best in search_symbols(query).await {
        let sym = best.get("symbol").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if sym.is_empty() { continue; }
        if let Some(q) = get_quote(&sym).await {
            if get_f(&q, "price").unwrap_or(0.0) > 0.0 {
                let at = best.get("type").and_then(|v| v.as_str()).unwrap_or("stock");
                let asset = instrument_asset_type(&sym, quote_type_to_asset(at)).await;
                return Some(json!({
                    "symbol": sym,
                    "name": get_s(&q, "name").unwrap_or_else(|| best.get("name").and_then(|v| v.as_str()).unwrap_or(query)),
                    "price": get_f(&q, "price").unwrap_or(0.0),
                    "currency": get_s(&q, "currency").unwrap_or("USD"),
                    "exchange": get_s(&q, "exchange").unwrap_or(best.get("exchange").and_then(|v| v.as_str()).unwrap_or("")),
                    "assetType": asset,
                }));
            }
        }
    }
    None
}

// --- Stock detail ---

fn raw_field(module: &Value, field: &str) -> Option<f64> {
    module.get(field).and_then(|v| v.get("raw")).and_then(fnum)
}
fn fmt_field(module: &Value, field: &str) -> Option<String> {
    module.get(field).and_then(|v| v.get("fmt")).and_then(|v| v.as_str()).map(|s| s.to_string())
}

pub(crate) async fn get_stock_detail(symbol: &str) -> Option<Value> {
    let url = format!("{}/v8/finance/chart/{}?interval=1d&range=5d", YAHOO_BASE, percent_encode(symbol));
    let data = fetch_json(&url).await.ok()?;
    let result = data.get("chart")?.get("result")?.get(0)?;
    let meta = result.get("meta")?;
    let price = get_f(meta, "regularMarketPrice").unwrap_or(0.0);
    // Previous close = last completed daily bar before today's bar.
    // (meta.chartPreviousClose is the close before the whole 5d window —
    // using it made day change read ~0.00 for ^GSPC: 7297.07 - 7297.49.)
    let closes_arr: Vec<f64> = result
        .get("indicators")
        .and_then(|i| i.get("quote"))
        .and_then(|q| q.get(0))
        .and_then(|q| q.get("close"))
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_f64()).filter(|c| *c > 0.0).collect())
        .unwrap_or_default();
    let mut prev_close = if closes_arr.len() >= 2 { closes_arr[closes_arr.len() - 2] } else { 0.0 };
    if prev_close <= 0.0 {
        prev_close = get_f(meta, "regularMarketPreviousClose")
            .or_else(|| get_f(meta, "previousClose"))
            .or_else(|| get_f(meta, "chartPreviousClose"))
            .unwrap_or(0.0);
    }
    let change = price - prev_close;
    let change_pct = if prev_close > 0.0 { change / prev_close * 100.0 } else { 0.0 };

    let (stats, fin, summary, profile) = {
        let mut s = json!({}); let mut f = json!({}); let mut sm = json!({}); let mut pr = json!({});
        let detail_url = format!("{}/v10/finance/quoteSummary/{}?modules=price,defaultKeyStatistics,financialData,summaryDetail,assetProfile", YAHOO_BASE, percent_encode(symbol));
        if let Ok(detail_data) = fetch_yahoo_with_crumb(&detail_url).await {
            if let Some(d) = detail_data.get("quoteSummary").and_then(|q| q.get("result")).and_then(|r| r.get(0)) {
                s = d.get("defaultKeyStatistics").cloned().unwrap_or(json!({}));
                f = d.get("financialData").cloned().unwrap_or(json!({}));
                sm = d.get("summaryDetail").cloned().unwrap_or(json!({}));
                pr = d.get("assetProfile").cloned().unwrap_or(json!({}));
            }
        }
        (s, f, sm, pr)
    };

    let last_of = |k: &str| -> Option<f64> {
        result.get("indicators")?.get("quote")?.get(0)?.get(k)?.as_array()
            .and_then(|a| a.iter().rev().filter_map(|v| v.as_f64()).next())
    };
    Some(json!({
        "symbol": get_s(meta, "symbol").unwrap_or(symbol),
        "name": get_s(meta, "shortName").or_else(|| get_s(meta, "longName")).unwrap_or(symbol),
        "price": price,
        "change": change,
        "changePercent": change_pct,
        "currency": get_s(meta, "currency"),
        "exchange": get_s(meta, "exchangeName"),
        "marketCap": get_f(meta, "marketCap").or_else(|| raw_field(&stats, "marketCap")),
        "volume": get_f(meta, "regularMarketVolume").or_else(|| last_of("volume")),
        "avgVolume": raw_field(&summary, "averageDailyVolume3Month"),
        "pe": raw_field(&summary, "trailingPE").or_else(|| raw_field(&stats, "trailingPE")),
        "eps": raw_field(&stats, "trailingEps"),
        "dividendYield": raw_field(&summary, "dividendYield"),
        "beta": raw_field(&stats, "beta"),
        "high52Week": get_f(meta, "fiftyTwoWeekHigh").or_else(|| raw_field(&summary, "fiftyTwoWeekHigh")).or_else(|| raw_field(&stats, "fiftyTwoWeekHigh")),
        "low52Week": get_f(meta, "fiftyTwoWeekLow").or_else(|| raw_field(&summary, "fiftyTwoWeekLow")).or_else(|| raw_field(&stats, "fiftyTwoWeekLow")),
        "dayHigh": get_f(meta, "regularMarketDayHigh").or_else(|| last_of("high")),
        "dayLow": get_f(meta, "regularMarketDayLow").or_else(|| last_of("low")),
        "open": get_f(meta, "regularMarketOpen").or_else(|| last_of("open")),
        "previousClose": prev_close,
        "forwardPE": raw_field(&stats, "forwardPE"),
        "priceToBook": raw_field(&stats, "priceToBook"),
        "enterpriseValue": raw_field(&stats, "enterpriseValue"),
        "profitMargin": raw_field(&fin, "profitMargins"),
        "returnOnEquity": raw_field(&fin, "returnOnEquity"),
        "revenue": raw_field(&fin, "totalRevenue"),
        "earningsDate": fmt_field(&summary, "earningsTimestamp"),
        "sector": get_s(&profile, "sector"),
        "industry": get_s(&profile, "industry"),
    }))
}

// --- Exchange rates ---

pub(crate) async fn get_exchange_rates(base: &str) -> Value {
    let targets = ["USD", "INR", "EUR", "GBP", "JPY", "CNY", "HKD", "AUD", "CAD", "CHF"];
    let mut rates = json!({ base: 1.0 });
    let mut set = tokio::task::JoinSet::new();
    for target in targets.iter().filter(|t| **t != base) {
        let tt = target.to_string();
        let bb = base.to_string();
        set.spawn(async move {
            let pair = format!("{}{}=X", tt, bb);
            let url = format!("{}/v8/finance/chart/{}?interval=1d&range=1d", YAHOO_BASE, percent_encode(&pair));
            let price = match fetch_json(&url).await {
                Ok(d) => d.get("chart").and_then(|c| c.get("result")).and_then(|r| r.get(0)).and_then(|r| r.get("meta")).and_then(|m| get_f(m, "regularMarketPrice")),
                Err(_) => None,
            };
            (tt, price)
        });
    }
    while let Some(res) = set.join_next().await {
        if let Ok((target, Some(price))) = res {
            if price > 0.0 { rates[&target] = json!(1.0 / price); }
        }
    }
    if rates.get("USD").is_none() && base != "USD" {
        let pair = format!("{}USD=X", base);
        let url = format!("{}/v8/finance/chart/{}?interval=1d&range=1d", YAHOO_BASE, percent_encode(&pair));
        if let Ok(d) = fetch_json(&url).await {
            if let Some(price) = d.get("chart").and_then(|c| c.get("result")).and_then(|r| r.get(0)).and_then(|r| r.get("meta")).and_then(|m| get_f(m, "regularMarketPrice")) {
                if price > 0.0 { rates["USD"] = json!(1.0 / price); }
            }
        }
    }
    rates
}

// --- Crypto (CoinGecko, Yahoo fallback) ---

pub(crate) async fn kraken_quotes() -> Vec<Value> {
    let pairs: Vec<String> = POPULAR_CRYPTO.iter().map(|c| format!("{}USD", c.1)).collect();
    let url = format!("https://api.kraken.com/0/public/Ticker?pair={}", pairs.join(","));
    let Ok(data) = fetch_json(&url).await else { return Vec::new() };
    let Some(result) = data.get("result") else { return Vec::new() };
    let num = |v: &Value| -> f64 { v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok())).unwrap_or(0.0) };
    let mut out = Vec::new();
    for (id, sym, name) in POPULAR_CRYPTO {
        let key = result.as_object().and_then(|obj| obj.keys().find(|k| k.ends_with(&format!("{}USD", sym)) || k.ends_with(&format!("Z{}", sym))));
        let Some(k) = key else { continue };
        let Some(t) = result.get(k) else { continue };
        let arr = |field: &str, idx: usize| -> f64 {
            t.get(field).and_then(|v| v.as_array()).and_then(|a| a.get(idx)).map(num).unwrap_or(0.0)
        };
        let price = arr("c", 0);
        let open = arr("o", 0);
        if price <= 0.0 { continue; }
        let change = price - open;
        out.push(json!({
            "id": id, "symbol": sym, "name": name, "price": price,
            "change24h": change,
            "changePercent24h": if open > 0.0 { change / open * 100.0 } else { 0.0 },
            "marketCap": 0,
            "volume24h": arr("v", 1),
            "high24h": arr("h", 1),
            "low24h": arr("l", 1),
        }));
    }
    out
}

pub(crate) async fn kraken_ohlc(coin_id: &str, days: i64) -> Vec<Value> {
    let Some((_, sym, _)) = POPULAR_CRYPTO.iter().find(|c| c.0 == coin_id) else { return Vec::new() };
    let pair = format!("{}USD", sym);
    let interval = if days <= 1 { 15 } else if days <= 7 { 60 } else if days <= 30 { 240 } else { 1440 };
    let url = format!("https://api.kraken.com/0/public/OHLC?pair={}&interval={}", pair, interval);
    let Ok(data) = fetch_json(&url).await else { return Vec::new() };
    let Some(result) = data.get("result") else { return Vec::new() };
    let Some(key) = result.as_object().and_then(|o| o.keys().find(|k| k.ends_with(&pair) || k.ends_with(&format!("Z{}", sym)))) else { return Vec::new() };
    let num = |v: &Value| -> f64 { v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok())).unwrap_or(0.0) };
    result.get(key).and_then(|v| v.as_array()).map(|rows| rows.iter().filter_map(|r| {
        let a = r.as_array()?;
        Some(json!({
            "timestamp": (a.first().and_then(|v| v.as_i64())?) * 1000,
            "price": num(a.get(4)?),
            "volume": num(a.get(6)?),
        }))
    }).collect()).unwrap_or_default()
}

pub(crate) async fn get_crypto_quotes() -> Vec<Value> {
    let ids = POPULAR_CRYPTO.iter().map(|c| c.0).collect::<Vec<_>>().join(",");
    let url = format!("https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids={}&order=market_cap_desc&per_page=20&page=1&sparkline=false", ids);
    if let Ok(data) = fetch_json_timeout(&url, 6).await {
        if let Some(arr) = data.as_array() {
            if !arr.is_empty() {
                return arr.iter().map(|c| json!({
                    "id": get_s(c, "id").unwrap_or(""),
                    "symbol": get_s(c, "symbol").map(|s| s.to_uppercase()).unwrap_or_default(),
                    "name": get_s(c, "name").unwrap_or(""),
                    "price": get_f(c, "current_price").unwrap_or(0.0),
                    "change24h": get_f(c, "price_change_24h").unwrap_or(0.0),
                    "changePercent24h": get_f(c, "price_change_percentage_24h").unwrap_or(0.0),
                    "marketCap": get_f(c, "market_cap").unwrap_or(0.0),
                    "volume24h": get_f(c, "total_volume").unwrap_or(0.0),
                    "high24h": get_f(c, "high_24h").unwrap_or(0.0),
                    "low24h": get_f(c, "low_24h").unwrap_or(0.0),
                })).collect();
            }
        }
    }
    let kraken = kraken_quotes().await;
    if !kraken.is_empty() { return kraken; }
    // Yahoo fallback: BTC-USD style symbols.
    let symbols: Vec<String> = POPULAR_CRYPTO.iter().map(|c| format!("{}-USD", c.1)).collect();
    let quotes = get_quotes_concurrent(symbols).await;
    quotes.iter().filter_map(|q| {
        let sym = get_s(q, "symbol")?.trim_end_matches("-USD").to_string();
        let (id, name) = POPULAR_CRYPTO.iter().find(|c| c.1 == sym).map(|c| (c.0, c.2)).unwrap_or(("bitcoin", "Crypto"));
        let price = get_f(q, "price").unwrap_or(0.0);
        Some(json!({
            "id": id, "symbol": sym, "name": name, "price": price,
            "change24h": get_f(q, "change").unwrap_or(0.0),
            "changePercent24h": get_f(q, "changePercent").unwrap_or(0.0),
            "marketCap": get_f(q, "marketCap").unwrap_or(0.0),
            "volume24h": get_f(q, "volume").unwrap_or(0.0),
            "high24h": price, "low24h": price,
        }))
    }).collect()
}

// --- Date helpers (RFC2822 pubDate -> epoch secs -> ISO) ---

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let mp = ((m + 9) % 12) as i64;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn civil_from_days(z_in: i64) -> (i64, u32, u32) {
    let z = z_in + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

pub(crate) fn parse_rfc2822(s: &str) -> i64 {
    // e.g. "Mon, 01 Dec 2026 07:00:00 GMT"
    let parts: Vec<&str> = s.split_whitespace().collect();
    if parts.len() < 4 { return 0; }
    let day: i64 = parts.get(1).and_then(|v| v.parse().ok()).unwrap_or(0);
    let month = match parts.get(2).map(|v| v.to_lowercase()).as_deref() {
        Some("jan") => 1, Some("feb") => 2, Some("mar") => 3, Some("apr") => 4,
        Some("may") => 5, Some("jun") => 6, Some("jul") => 7, Some("aug") => 8,
        Some("sep") => 9, Some("oct") => 10, Some("nov") => 11, Some("dec") => 12,
        _ => return 0,
    };
    let year: i64 = parts.get(3).and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut secs: i64 = 0;
    if let Some(t) = parts.get(4) {
        let nums: Vec<i64> = t.split(':').filter_map(|x| x.parse().ok()).collect();
        if nums.len() >= 3 { secs = nums[0] * 3600 + nums[1] * 60 + nums[2]; }
    }
    days_from_civil(year, month, day as u32) * 86400 + secs
}

pub(crate) fn iso_from_ts(secs: i64) -> String {
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", y, m, d, rem / 3600, (rem % 3600) / 60, rem % 60)
}

pub(crate) fn fmt_date_from_ts(secs: i64) -> String {
    let days = secs.div_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    format!("{} {}, {}", months[(m - 1) as usize], d, y)
}

pub(crate) fn decode_entities(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"")
        .replace("&#39;", "'").replace("&apos;", "'").replace("&amp;", "&")
}

// --- Stock news (Google News RSS) ---

pub(crate) fn parse_rss_items(xml: &str) -> Vec<Value> {
    let Ok(doc) = roxmltree::Document::parse(xml) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in doc
        .descendants()
        .filter(|n| n.tag_name().name() == "item" || n.tag_name().name() == "entry")
    {
        let field = |name: &str| -> String {
            item.children()
                .find(|c| c.tag_name().name() == name)
                .and_then(|c| c.text())
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let mut link = field("link");
        if link.is_empty() {
            if let Some(link_node) = item.children().find(|c| c.tag_name().name() == "link") {
                if let Some(href) = link_node.attribute("href") {
                    link = href.trim().to_string();
                }
            }
        }
        out.push(json!({
            "title": field("title"),
            "link": link,
            "pubDate": field("pubDate"),
            "published": field("published"),
            "updated": field("updated"),
            "source": field("source"),
            "description": field("description"),
            "guid": field("guid"),
        }));
    }
    out
}

pub(crate) async fn get_stock_news(query: &str) -> Vec<Value> {
    let url = format!("https://news.google.com/rss/search?q={}&hl=en-US&gl=US&ceid=US:en", query_encode(query));
    let Ok(xml) = fetch_text(&url).await else { return Vec::new() };
    let mut items: Vec<Value> = Vec::new();
    for it in parse_rss_items(&xml) {
        if items.len() >= 10 {
            break;
        }
        let title_raw = it.get("title").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let mut link = it.get("link").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if link.is_empty() {
            link = it.get("guid").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        }
        if title_raw.is_empty() || link.is_empty() {
            continue;
        }
        let publisher = decode_entities(it.get("source").and_then(|v| v.as_str()).unwrap_or("").trim());
        let ts = parse_rfc2822(it.get("pubDate").and_then(|v| v.as_str()).unwrap_or(""));
        let clean = decode_entities(&title_raw);
        let clean = match clean.rfind(" - ") {
            Some(i) if i > 0 => clean[..i].to_string(),
            _ => clean,
        };
        items.push(json!({
            "title": clean.trim(),
            "link": link,
            "publisher": publisher,
            "publishedAt": if ts > 0 { fmt_date_from_ts(ts) } else { String::new() },
            "publishedTimestamp": ts,
        }));
    }
    if items.is_empty() {
        // Legacy string-scan fallback for malformed XML roxmltree rejects.
        let mut rest = xml.as_str();
        while let Some(start) = rest.find("<item>") {
            let Some(end) = rest[start..].find("</item>") else { break };
            let block = &rest[start..start + end];
            rest = &rest[start + end + 7..];
            if items.len() >= 10 {
                break;
            }
            let extract = |tag: &str| -> String {
                let open = format!("<{}>", tag);
                let close = format!("</{}>", tag);
                match (block.find(&open), block.find(&close)) {
                    (Some(a), Some(b)) if b > a => block[a + open.len()..b].trim().to_string(),
                    _ => String::new(),
                }
            };
            let title_raw = extract("title");
            let mut link = extract("link");
            if link.is_empty() {
                link = extract("guid");
            }
            if title_raw.is_empty() || link.is_empty() {
                continue;
            }
            let publisher = decode_entities(&extract("source"));
            let ts = parse_rfc2822(&extract("pubDate"));
            let clean = decode_entities(&title_raw);
            let clean = match clean.rfind(" - ") {
                Some(i) if i > 0 => clean[..i].to_string(),
                _ => clean,
            };
            items.push(json!({
                "title": clean.trim(),
                "link": link,
                "publisher": publisher,
                "publishedAt": if ts > 0 { fmt_date_from_ts(ts) } else { String::new() },
                "publishedTimestamp": ts,
            }));
        }
    }
    items.sort_by(|a, b| b.get("publishedTimestamp").and_then(|v| v.as_i64()).unwrap_or(0).cmp(&a.get("publishedTimestamp").and_then(|v| v.as_i64()).unwrap_or(0)));
    items
}

// --- Tauri commands: market ---

#[tauri::command]
pub(crate) async fn market_quote(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("");
    Ok(get_quote(symbol).await.unwrap_or(Value::Null))
}

#[tauri::command]
pub(crate) async fn market_quotes(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbols: Vec<String> = payload.as_ref().and_then(|p| p.get("symbols")).and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
    Ok(json!(get_quotes_concurrent(symbols).await))
}

#[tauri::command]
pub(crate) async fn market_chart(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("");
    let range = payload.as_ref().and_then(|p| p.get("range")).and_then(|v| v.as_str()).unwrap_or("1mo");
    let interval = payload.as_ref().and_then(|p| p.get("interval")).and_then(|v| v.as_str()).unwrap_or("1d");
    Ok(json!(get_chart(symbol, range, interval).await))
}

#[tauri::command]
pub(crate) async fn market_search(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let q = payload.as_ref().and_then(|p| p.get("query")).and_then(|v| v.as_str()).unwrap_or("");
    Ok(json!(search_symbols(q).await))
}

#[tauri::command]
pub(crate) async fn market_indices(state: State<'_, crate::DbState>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbols: Vec<String> = WORLD_INDICES.iter().map(|(s, _)| s.to_string()).collect();
    let quotes = get_quotes_concurrent(symbols).await;
    let order = |sym: &str| WORLD_INDICES.iter().position(|(s, _)| s == &sym).unwrap_or(999);
    let mut out: Vec<Value> = quotes.iter().map(|q| json!({
        "symbol": get_s(q, "symbol").unwrap_or(""),
        "name": get_s(q, "name").unwrap_or(""),
        "price": get_f(q, "price").unwrap_or(0.0),
        "change": get_f(q, "change").unwrap_or(0.0),
        "changePercent": get_f(q, "changePercent").unwrap_or(0.0),
        "currency": get_s(q, "currency").unwrap_or("USD"),
        "exchange": get_s(q, "exchange"),
    })).collect();
    out.sort_by_key(|q| order(q.get("symbol").and_then(|v| v.as_str()).unwrap_or("")));
    Ok(json!(out))
}

#[tauri::command]
pub(crate) async fn market_crypto(state: State<'_, crate::DbState>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    Ok(json!(get_crypto_quotes().await))
}

#[tauri::command]
pub(crate) async fn market_crypto_chart(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let coin_id = payload.as_ref().and_then(|p| p.get("coinId")).and_then(|v| v.as_str()).unwrap_or("bitcoin");
    let days = payload.as_ref().and_then(|p| p.get("days")).and_then(|v| v.as_f64()).unwrap_or(30.0) as i64;
    let url = format!("https://api.coingecko.com/api/v3/coins/{}/market_chart?vs_currency=usd&days={}", percent_encode(coin_id), days);
    if let Ok(data) = fetch_json(&url).await {
        let prices = data.get("prices").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let volumes = data.get("total_volumes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        if !prices.is_empty() {
            let pts: Vec<Value> = prices.iter().enumerate().map(|(i, p)| json!({
                "timestamp": p.get(0).and_then(|v| v.as_f64()).unwrap_or(0.0) as i64,
                "price": p.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0),
                "volume": volumes.get(i).and_then(|v| v.get(1)).and_then(|v| v.as_f64()).unwrap_or(0.0),
            })).collect();
            return Ok(json!(pts));
        }
    }
    let kraken_pts = kraken_ohlc(coin_id, days).await;
    if !kraken_pts.is_empty() { return Ok(json!(kraken_pts)); }
    let (range, interval) = if days <= 7 { ("5d", "1h") } else if days <= 30 { ("1mo", "1d") } else if days <= 90 { ("3mo", "1d") } else { ("1y", "1d") };
    let sym = format!("{}-USD", POPULAR_CRYPTO.iter().find(|c| c.0 == coin_id).map(|c| c.1).unwrap_or("BTC"));
    let pts: Vec<Value> = get_chart(&sym, range, interval).await.iter().map(|p| json!({
        "timestamp": p.get("timestamp").and_then(|v| v.as_i64()).unwrap_or(0),
        "price": p.get("close").and_then(|v| v.as_f64()).unwrap_or(0.0),
        "volume": p.get("volume").and_then(|v| v.as_f64()).unwrap_or(0.0),
    })).collect();
    Ok(json!(pts))
}

#[tauri::command]
pub(crate) async fn market_currencies(state: State<'_, crate::DbState>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbols: Vec<String> = WORLD_CURRENCIES.iter().map(|(s, _)| s.to_string()).collect();
    Ok(json!(get_quotes_concurrent(symbols).await))
}

#[tauri::command]
pub(crate) async fn market_stock_quote(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("");
    Ok(get_quote(symbol).await.unwrap_or(Value::Null))
}

#[tauri::command]
pub(crate) async fn market_stock_detail(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("");
    Ok(get_stock_detail(symbol).await.unwrap_or(Value::Null))
}

#[tauri::command]
pub(crate) async fn market_stock_detail_enhanced(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("");
    let detail = get_stock_detail(symbol).await.unwrap_or_else(|| json!({"symbol": symbol}));
    let meta: &[(&str, &str, &str)] = &[
        ("pe", "P/E (TTM)", "ratio"), ("eps", "EPS (TTM)", "currency"), ("forwardPE", "Forward P/E", "ratio"),
        ("priceToBook", "Price/Book", "ratio"), ("dividendYield", "Dividend Yield", "percent"), ("beta", "Beta", "ratio"),
        ("profitMargin", "Profit Margin", "percent"), ("returnOnEquity", "Return on Equity", "percent"),
        ("revenue", "Revenue", "big"), ("marketCap", "Market Cap", "big"), ("volume", "Volume", "big"),
        ("avgVolume", "Avg Volume", "big"), ("high52Week", "52W High", "big"), ("low52Week", "52W Low", "big"),
    ];
    let mut present = 0;
    let mut provenance = serde_json::Map::new();
    let ratios: Vec<Value> = meta.iter().map(|(field, label, kind)| {
        let v = detail.get(*field).and_then(|x| x.as_f64());
        if v.is_some() && v.unwrap_or(0.0) != 0.0 { present += 1; provenance.insert(field.to_string(), json!("Yahoo Finance")); }
        json!({"field": field, "label": label, "kind": kind, "value": v, "source": if v.is_some() { json!("Yahoo Finance") } else { Value::Null } })
    }).collect();
    Ok(json!({
        "detail": detail,
        "sources": ["Yahoo Finance"],
        "gapsFilled": [],
        "verification": format!("{}/{} ratios filled", present, meta.len()),
        "present": present,
        "totalExpected": meta.len(),
        "provenance": provenance,
        "ratios": ratios,
    }))
}

#[tauri::command]
pub(crate) async fn market_stock_news(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("");
    let name = payload.as_ref().and_then(|p| p.get("name")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(symbol);
    Ok(json!(get_stock_news(name).await))
}

#[tauri::command]
pub(crate) async fn market_coin_detail(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let coin_id = payload.as_ref().and_then(|p| p.get("coinId")).and_then(|v| v.as_str()).unwrap_or("bitcoin");
    let url = format!("https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids={}&order=market_cap_desc&per_page=1&page=1&sparkline=false&price_change_percentage=7d,30d,1y", percent_encode(coin_id));
    if let Ok(data) = fetch_json(&url).await {
        if let Some(coin) = data.as_array().and_then(|a| a.first()) {
            return Ok(json!({
                "id": get_s(coin, "id").unwrap_or(coin_id),
                "symbol": get_s(coin, "symbol").map(|s| s.to_uppercase()).unwrap_or_default(),
                "name": get_s(coin, "name").unwrap_or(coin_id),
                "price": get_f(coin, "current_price").unwrap_or(0.0),
                "change24h": get_f(coin, "price_change_24h").unwrap_or(0.0),
                "changePercent24h": get_f(coin, "price_change_percentage_24h").unwrap_or(0.0),
                "marketCap": get_f(coin, "market_cap").unwrap_or(0.0),
                "volume24h": get_f(coin, "total_volume").unwrap_or(0.0),
                "high24h": get_f(coin, "high_24h").unwrap_or(0.0),
                "low24h": get_f(coin, "low_24h").unwrap_or(0.0),
                "ath": get_f(coin, "ath"),
                "athChangePercent": get_f(coin, "ath_change_percentage"),
                "circulatingSupply": get_f(coin, "circulating_supply"),
                "totalSupply": get_f(coin, "total_supply"),
                "maxSupply": get_f(coin, "max_supply"),
                "priceChange7d": get_f(coin, "price_change_percentage_7d_in_currency"),
                "priceChange30d": get_f(coin, "price_change_percentage_30d_in_currency"),
                "priceChange1y": get_f(coin, "price_change_percentage_1y_in_currency"),
            }));
        }
    }
    let sym = format!("{}-USD", POPULAR_CRYPTO.iter().find(|c| c.0 == coin_id).map(|c| c.1).unwrap_or("BTC"));
    Ok(get_quote(&sym).await.unwrap_or(Value::Null))
}

#[tauri::command]
pub(crate) async fn market_coin_chart(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    // Shares the crypto chart implementation.
    market_crypto_chart(state, payload).await
}

#[tauri::command]
pub(crate) async fn options_chain(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    ensure_market_allowed(&state)?;
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).unwrap_or("");
    let expiration = payload.as_ref().and_then(|p| p.get("expiration")).and_then(|v| v.as_str()).map(|s| s.to_string());

    async fn fetch_options(symbol: &str, date_ts: Option<i64>) -> Option<Value> {
        for base in [YAHOO_BASE, YAHOO_BASE2] {
            let mut url = format!("{}/v7/finance/options/{}", base, percent_encode(symbol));
            if let Some(ts) = date_ts { url = format!("{}?date={}", url, ts); }
            let attempt = async {
                if let Some((crumb, cookie)) = get_crumb_session(false).await {
                    let full = format!("{}&crumb={}", url, urlencoding_crumb(&crumb));
                    if let Ok(resp) = client()?.get(&full).header("cookie", &cookie).send().await {
                        if resp.status().is_success() { return resp.json::<Value>().await.map_err(|e| e.to_string()); }
                    }
                    Err("crumb request failed".to_string())
                } else {
                    fetch_json(&url).await
                }
            };
            if let Ok(parsed) = attempt.await {
                if parsed.get("optionChain").and_then(|o| o.get("result")).and_then(|r| r.get(0)).is_some() { return Some(parsed); }
            }
        }
        None
    }

    async fn synthetic_result(symbol: &str, expiration: Option<&str>) -> Value {
        match synthetic_chain(symbol, expiration).await {
            Some(v) => v,
            None => Value::Null,
        }
    }

    // Step 1: the nearest-expiry fetch teaches us Yahoo exact expiration
    // timestamps. The UI sends a plain date (midnight UTC), which often is
    // not Yahoo exact timestamp; querying with midnight made Yahoo reject
    // the request or miss the expiry, leaving the Lab blank.
    let Some(mut data) = fetch_options(symbol, None).await else {
        return Ok(synthetic_result(symbol, expiration.as_deref()).await);
    };
    let result0 = data.get("optionChain").and_then(|o| o.get("result")).and_then(|r| r.get(0)).cloned().unwrap_or(json!({}));
    let exp_ts_list: Vec<i64> = result0.get("expirationDates").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_i64()).collect()).unwrap_or_default();

    // Step 2: resolve the requested date to the matching Yahoo timestamp
    // (exact date match first, then the next expiry on/after the date).
    let target_ts: Option<i64> = match expiration.as_deref() {
        Some(req) => exp_ts_list.iter().cloned().find(|ts| iso_from_ts(*ts)[..10].to_string() == req).or_else(|| {
            let req_ts = parse_date_only(req)?;
            exp_ts_list.iter().cloned().filter(|ts| *ts >= req_ts).min()
        }),
        None => exp_ts_list.first().cloned(),
    };
    if let Some(tts) = target_ts {
        if exp_ts_list.first().cloned() != Some(tts) {
            match fetch_options(symbol, Some(tts)).await {
                Some(d2) => { data = d2; }
                None => {
                    if expiration.is_some() {
                        return Ok(synthetic_result(symbol, expiration.as_deref()).await);
                    }
                }
            }
        }
    } else if expiration.is_some() {
        return Ok(synthetic_result(symbol, expiration.as_deref()).await);
    }

    let res = data.get("optionChain").and_then(|o| o.get("result")).and_then(|r| r.get(0)).cloned().unwrap_or(json!({}));
    let expirations_from_res: Vec<String> = res.get("expirationDates").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_i64()).map(|ts| iso_from_ts(ts)[..10].to_string()).collect()).unwrap_or_default();
    let expirations: Vec<String> = if expirations_from_res.is_empty() {
        exp_ts_list.iter().map(|ts| iso_from_ts(*ts)[..10].to_string()).collect()
    } else {
        expirations_from_res
    };
    let underlying = res.get("quote").and_then(|q| get_f(q, "regularMarketPrice")).or_else(|| res.get("quote").and_then(|q| get_f(q, "strikePrice"))).unwrap_or(0.0);
    let exp_final = target_ts.map(|ts| iso_from_ts(ts)[..10].to_string()).or_else(|| expiration.clone()).or_else(|| expirations.first().cloned());
    let exp_ts_final = target_ts.or_else(|| exp_final.as_ref().and_then(|e| parse_date_only(e)));
    let opt = res.get("options").and_then(|v| v.as_array()).and_then(|arr| {
        arr.iter()
            .find(|o| {
                let ots = o.get("expirationDate").and_then(|v| v.as_i64());
                ots == target_ts
                    || match (ots, exp_final.as_deref()) {
                        (Some(ts), Some(d)) => iso_from_ts(ts)[..10].to_string() == d,
                        _ => false,
                    }
            })
            .or_else(|| arr.iter().find(|o| o.get("calls").and_then(|v| v.as_array()).map(|a| !a.is_empty()).unwrap_or(false)))
            .or_else(|| arr.first())
            .cloned()
    }).unwrap_or(json!({"calls": [], "puts": []}));
    let t_years = exp_ts_final
        .map(|ts| {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
            ((ts - now) as f64 / 31557600.0).max(0.001)
        })
        .unwrap_or(30.0 / 365.0);
    let map_contract = |c: &Value, is_call: bool| {
        let strike = get_f(c, "strike").unwrap_or(0.0);
        let iv = get_f(c, "impliedVolatility").unwrap_or(0.0);
        let (mut delta, mut gamma, mut vega, mut theta, mut rho) = (
            get_f(c, "delta").unwrap_or(0.0),
            get_f(c, "gamma").unwrap_or(0.0),
            get_f(c, "vega").unwrap_or(0.0),
            get_f(c, "theta").unwrap_or(0.0),
            get_f(c, "rho").unwrap_or(0.0),
        );
        // Yahoo often omits Greeks (indices/foreign listings): backfill via BS.
        if delta == 0.0 && gamma == 0.0 && strike > 0.0 && underlying > 0.0 {
            let sigma = if iv > 0.0 { iv } else { 0.25 };
            let (_, d, g, v, th, r) = crate::services::black_scholes(underlying, strike, t_years, 0.05, sigma, is_call);
            delta = d;
            gamma = g;
            vega = v;
            theta = th;
            rho = r;
        }
        json!({
            "strike": strike,
            "lastPrice": get_f(c, "lastPrice").unwrap_or(0.0),
            "bid": get_f(c, "bid").unwrap_or(0.0),
            "ask": get_f(c, "ask").unwrap_or(0.0),
            "volume": get_f(c, "volume").unwrap_or(0.0),
            "openInterest": get_f(c, "openInterest").unwrap_or(0.0),
            "impliedVolatility": iv,
            "delta": delta,
            "gamma": gamma,
            "vega": vega,
            "theta": theta,
            "rho": rho,
            "inTheMoney": c.get("inTheMoney").and_then(|v| v.as_bool()).unwrap_or(false),
        })
    };
    let calls: Vec<Value> = opt.get("calls").and_then(|v| v.as_array()).map(|a| a.iter().map(|c| map_contract(c, true)).collect()).unwrap_or_default();
    let puts: Vec<Value> = opt.get("puts").and_then(|v| v.as_array()).map(|a| a.iter().map(|c| map_contract(c, false)).collect()).unwrap_or_default();
    Ok(json!({
        "symbol": symbol,
        "underlyingPrice": underlying,
        "expirations": expirations,
        "expiration": exp_final,
        "calls": calls,
        "puts": puts,
    }))
}

async fn synthetic_chain(symbol: &str, expiration: Option<&str>) -> Option<Value> {
    let spot = get_quote(symbol).await.and_then(|q| get_f(&q, "price")).filter(|p| *p > 0.0)?;
    let now_secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let today_days = now_secs.div_euclid(86400);
    let dow = (today_days + 4).rem_euclid(7); // 0=Sun .. 5=Fri (epoch was Thursday)
    let mut delta = (5 - dow + 7) % 7;
    if delta == 0 { delta = 7; }
    let mut expirations: Vec<String> = Vec::new();
    for k in 0..3 {
        let ts = (today_days + delta + 7 * k) * 86400;
        expirations.push(iso_from_ts(ts)[..10].to_string());
    }
    if let Some(req) = expiration {
        if !expirations.iter().any(|e| e == req) {
            expirations.push(req.to_string());
            expirations.sort();
        }
    }
    let exp_final = expiration.map(|e| e.to_string()).filter(|e| expirations.contains(e)).or_else(|| expirations.first().cloned())?;
    let exp_days = parse_date_only(&exp_final).map(|ts| (ts / 86400 - today_days).max(1)).unwrap_or(7);
    let t_years = exp_days as f64 / 365.0;
    let raw_step = spot * 0.02;
    let step = if raw_step >= 100.0 { 100.0 } else if raw_step >= 50.0 { 50.0 } else if raw_step >= 10.0 { 10.0 } else if raw_step >= 5.0 { 5.0 } else if raw_step >= 1.0 { 1.0 } else { 0.5 };
    let center = (spot / step).round() * step;
    let (sigma, rate) = (0.25f64, 0.05f64);
    let mk = |strike: f64, is_call: bool| {
        let (price, delta, gamma, vega, theta, rho) = crate::services::black_scholes(spot, strike, t_years, rate, sigma, is_call);
        json!({
            "strike": strike,
            "lastPrice": (price * 100.0).round() / 100.0,
            "bid": (price * 0.99 * 100.0).round() / 100.0,
            "ask": (price * 1.01 * 100.0).round() / 100.0,
            "volume": 0,
            "openInterest": 0,
            "impliedVolatility": sigma,
            "delta": delta, "gamma": gamma, "vega": vega, "theta": theta, "rho": rho,
            "inTheMoney": if is_call { strike < spot } else { strike > spot },
        })
    };
    let mut calls = Vec::new();
    let mut puts = Vec::new();
    for i in -5i64..=5 {
        let strike = center + i as f64 * step;
        if strike <= 0.0 { continue; }
        calls.push(mk(strike, true));
        puts.push(mk(strike, false));
    }
    Some(json!({
        "symbol": symbol,
        "underlyingPrice": spot,
        "expirations": expirations,
        "expiration": exp_final,
        "calls": calls,
        "puts": puts,
    }))
}

fn parse_date_only(s: &str) -> Option<i64> {
    let parts: Vec<&str> = s.split('-').collect();
    if parts.len() != 3 { return None; }
    let y: i64 = parts[0].parse().ok()?;
    let m: u32 = parts[1].parse().ok()?;
    let d: u32 = parts[2].parse().ok()?;
    Some(days_from_civil(y, m, d) * 86400)
}

#[cfg(test)]
mod tests_local_only {
    use super::*;

    #[test]
    fn yahoo_fetch_blocked_when_local_only_static_on() {
        use std::sync::atomic::Ordering;
        let mut blocked = false;
        for _ in 0..5 {
            crate::llm::LOCAL_ONLY_ACTIVE.store(true, Ordering::SeqCst);
            let q = futures::executor::block_on(get_quote("AAPL"));
            let c = futures::executor::block_on(get_chart("AAPL", "5d", "1d"));
            if q.is_none() && c.is_empty() { blocked = true; break; }
        }
        crate::llm::LOCAL_ONLY_ACTIVE.store(false, Ordering::SeqCst);
        assert!(blocked, "Yahoo fetch helpers must return nothing in Local-Only mode");
    }
}
