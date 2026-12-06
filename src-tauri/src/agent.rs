// Agent harness for chat: provider tool-calling loop with finance tools
// (live quotes/charts, web search, page reading, stock news).
// Anthropic is handled by the single-shot path in services.rs (its native
// tool format differs); all OpenAI-compatible providers (incl. Gemini via
// its OpenAI-compatible endpoint) use this loop.

use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub(crate) struct ToolCall {
    id: String,
    name: String,
    arguments: Value,
}

fn tool_defs() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "market_quote",
                "description": "Get the live quote (price, change, currency) for a Yahoo Finance symbol, e.g. AAPL, RELIANCE.NS, ^NSEI, BTC-USD.",
                "parameters": {"type": "object", "properties": {"symbol": {"type": "string"}}, "required": ["symbol"]}
            }
        },
        {
            "type": "function",
            "function": {
                "name": "market_chart",
                "description": "Get historical price data for a symbol as summaries plus recent closes.",
                "parameters": {"type": "object", "properties": {"symbol": {"type": "string"}, "range": {"type": "string", "description": "1d, 5d, 1mo, 3mo, 6mo, 1y, 5y (default 1mo)"}}, "required": ["symbol"]}
            }
        },
        {
            "type": "function",
            "function": {
                "name": "web_search",
                "description": "Search the live web. Returns result titles, urls and snippets.",
                "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}
            }
        },
        {
            "type": "function",
            "function": {
                "name": "fetch_page",
                "description": "Fetch a URL and extract its readable text content (title + main text). Use for reading articles, filings, exchange pages.",
                "parameters": {"type": "object", "properties": {"url": {"type": "string"}}, "required": ["url"]}
            }
        },
        {
            "type": "function",
            "function": {
                "name": "stock_news",
                "description": "Get recent news headlines for a company/ticker from Google News RSS.",
                "parameters": {"type": "object", "properties": {"symbol": {"type": "string"}}, "required": ["symbol"]}
            }
        },
        {
            "type": "function",
            "function": {
                "name": "research_symbol",
                "description": "Deep research bundle for one symbol: live quote, fundamentals (P/E, EPS, dividend yield, beta, margins, sector), computed 1M/3M/6M/1Y returns, annualized volatility, position in 52-week range, and recent news headlines. Use this first for deep-dive/compare/analysis questions.",
                "parameters": {"type": "object", "properties": {"symbol": {"type": "string"}}, "required": ["symbol"]}
            }
        }
    ])
}

async fn chat_complete_tools_with(
    provider_id: &str,
    model: &str,
    base_url: &str,
    api_key: &str,
    messages: &[Value],
    tools: &Value,
    temperature: f64,
    max_tokens: u32,
) -> Result<(Option<String>, Vec<ToolCall>), String> {
    if provider_id == "anthropic" {
        return Err("tool calling not supported for anthropic in this harness".to_string());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let body = json!({
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "tools": tools,
        "tool_choice": "auto",
    });
    let mut req = client.post(format!("{}/chat/completions", base_url.trim_end_matches('/')))
        .header("content-type", "application/json");
    if !api_key.is_empty() { req = req.bearer_auth(api_key); }
    let resp = req.json(&body).send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        let snippet: String = text.chars().take(300).collect();
        return Err(format!("Provider API error {}: {}", status.as_u16(), snippet));
    }
    let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let msg = v.get("choices").and_then(|c| c.get(0)).and_then(|c| c.get("message")).cloned().unwrap_or(json!({}));
    let content = msg.get("content").and_then(|c| c.as_str()).map(|s| s.to_string());
    let mut calls = Vec::new();
    if let Some(tcs) = msg.get("tool_calls").and_then(|t| t.as_array()) {
        for tc in tcs {
            let id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let name = tc.pointer("/function/name").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let args_raw = tc.pointer("/function/arguments").and_then(|v| v.as_str()).unwrap_or("{}");
            let arguments: Value = serde_json::from_str(args_raw).unwrap_or(json!({}));
            if !name.is_empty() { calls.push(ToolCall { id, name, arguments }); }
        }
    }
    Ok((content, calls))
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            match u8::from_str_radix(hex, 16) {
                Ok(b) => { out.push(b); i += 3; }
                Err(_) => { out.push(bytes[i]); i += 1; }
            }
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn strip_tags(html: &str) -> String {
    let mut out = String::new();
    let mut chars = html.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '<' {
            for next in chars.by_ref() {
                if next == '>' { break; }
            }
            out.push(' ');
        } else {
            out.push(c);
        }
    }
    out
}

fn remove_blocks(html: &str, tag: &str) -> String {
    let mut s = html.to_string();
    loop {
        let open = format!("<{}", tag);
        let close = format!("</{}>", tag);
        let Some(start) = s.find(&open) else { break };
        let Some(end_rel) = s[start..].find(&close) else { break };
        let end = start + end_rel + close.len();
        s.replace_range(start..end, " ");
    }
    s
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn push_source(sources: &mut Vec<Value>, url: &str, title: &str, excerpt: &str) {
    if url.is_empty() { return; }
    if sources.iter().any(|s| s.get("url").and_then(|v| v.as_str()) == Some(url)) { return; }
    sources.push(json!({"url": url, "title": title, "excerpt": excerpt}));
}

fn b64_decode(input: &str) -> Option<String> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let clean: String = input.chars().filter(|c| !c.is_whitespace()).collect();
    let mut vals: Vec<u8> = Vec::new();
    let mut buf: u32 = 0;
    let mut bits = 0u32;
    for ch in clean.bytes() {
        if ch == b'=' { break; }
        let v = match ch {
            b'A'..=b'Z' => ch - b'A',
            b'a'..=b'z' => ch - b'a' + 26,
            b'0'..=b'9' => ch - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            vals.push((buf >> bits) as u8);
        }
    }
    let _ = ALPHABET;
    String::from_utf8(vals).ok()
}

async fn tool_web_search_bing(query: &str, sources: &mut Vec<Value>) -> Vec<Value> {
    let url = format!("https://www.bing.com/search?q={}", crate::yahoo::query_encode(query));
    let Ok(html) = crate::yahoo::fetch_text(&url).await else { return Vec::new() };
    let mut results: Vec<Value> = Vec::new();
    let mut rest = html.as_str();
    while results.len() < 6 {
        let Some(pos) = rest.find("b_algo") else { break };
        let block_start = pos;
        let next = rest[block_start + 6..].find("b_algo").map(|n| block_start + 6 + n).unwrap_or(rest.len());
        let block = &rest[block_start..next];
        rest = &rest[next..];
        let Some(h2) = block.find("<h2") else { continue };
        let Some(href_rel) = block[h2..].find("href=\"") else { continue };
        let href_start = h2 + href_rel + 6;
        let Some(href_end_rel) = block[href_start..].find('"') else { continue };
        let href = &block[href_start..href_start + href_end_rel];
        let title_start = block_start + href_start + href_end_rel + 1 + block[h2 + href_rel..].find('>').unwrap_or(0);
        let _ = title_start;
        let after_href = &block[href_start + href_end_rel..];
        let Some(gt) = after_href.find('>') else { continue };
        let title_slice = &after_href[gt + 1..];
        let title_end = title_slice.find("</a>").unwrap_or(title_slice.len());
        let title = collapse_ws(&crate::yahoo::decode_entities(&strip_tags(&title_slice[..title_end])));
        let snippet = match block.find("<p") {
            Some(pi) => {
                let seg = &block[pi..];
                let gt2 = seg.find('>').unwrap_or(0);
                let end2 = seg[gt2..].find('<').unwrap_or(0);
                collapse_ws(&crate::yahoo::decode_entities(&strip_tags(&seg[gt2..gt2 + end2])))
            }
            None => String::new(),
        };
        let real_url = if href.contains("ck/a?") || href.contains("bing.com/ck") {
            let u_param = href.split("u=").nth(1).unwrap_or("").split('&').next().unwrap_or("");
            let stripped = u_param.strip_prefix("a1").unwrap_or(u_param);
            b64_decode(stripped).unwrap_or_else(|| href.to_string())
        } else {
            href.to_string()
        };
        if title.is_empty() || !real_url.starts_with("http") { continue; }
        push_source(sources, &real_url, &title, &snippet.chars().take(300).collect::<String>());
        results.push(json!({"title": title, "url": real_url, "snippet": snippet}));
    }
    results
}

async fn tool_web_search(query: &str, sources: &mut Vec<Value>) -> Value {
    let url = format!("https://html.duckduckgo.com/html/?q={}", crate::yahoo::query_encode(query));
    let Ok(html) = crate::yahoo::fetch_text(&url).await else {
        return json!({"error": "web search request failed"});
    };
    let mut results: Vec<Value> = Vec::new();
    let mut rest = html.as_str();
    while results.len() < 6 {
        let Some(pos) = rest.find("result__a") else { break };
        let window = &rest[pos..];
        // href is before the class in the same anchor tag.
        let href_start = match window.rfind("href=\"") { Some(h) => pos + h + 6, None => break };
        let abs = &rest[href_start..];
        let Some(qend) = abs.find('"') else { break };
        let raw_href = &abs[..qend];
        let title_start = match abs[qend..].find('>') { Some(t) => href_start + qend + t + 1, None => break };
        let title_end_rel = rest[title_start..].find("</a>").unwrap_or(0);
        let title = crate::yahoo::decode_entities(&strip_tags(&rest[title_start..title_start + title_end_rel]));
        let snippet = {
            let after = &rest[title_start..];
            match after.find("result__snippet") {
                Some(sp) => {
                    let seg = &after[sp..];
                    let gt = seg.find('>').unwrap_or(0);
                    let end = seg[gt..].find('<').unwrap_or(0);
                    collapse_ws(&crate::yahoo::decode_entities(&strip_tags(&seg[gt..gt + end])))
                }
                None => String::new(),
            }
        };
        let real_url = if let Some(uddg) = raw_href.split("uddg=").nth(1) {
            let encoded = uddg.split('&').next().unwrap_or(uddg);
            percent_decode(encoded)
        } else if raw_href.starts_with("//") {
            format!("https:{}", raw_href)
        } else {
            raw_href.to_string()
        };
        if !real_url.is_empty() && real_url.starts_with("http") {
            push_source(sources, &real_url, title.trim(), &snippet.chars().take(300).collect::<String>());
            results.push(json!({"title": title.trim(), "url": real_url, "snippet": snippet}));
        }
        rest = &rest[title_start..];
    }
    if results.is_empty() {
        let bing = tool_web_search_bing(query, sources).await;
        if !bing.is_empty() {
            return json!({"query": query, "results": bing});
        }
    }
    if results.is_empty() {
        // Google News RSS search as the last resort (reliable, no key).
        let items = crate::yahoo::get_stock_news(query).await;
        for it in &items {
            push_source(sources,
                it.get("link").and_then(|v| v.as_str()).unwrap_or(""),
                it.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                it.get("publisher").and_then(|v| v.as_str()).unwrap_or(""));
        }
        let rss_results: Vec<Value> = items.iter().map(|it| json!({
            "title": it.get("title").cloned().unwrap_or(Value::Null),
            "url": it.get("link").cloned().unwrap_or(Value::Null),
            "snippet": it.get("publisher").cloned().unwrap_or(Value::Null),
        })).collect();
        if !rss_results.is_empty() {
            return json!({"query": query, "results": rss_results});
        }
    }
    json!({"query": query, "results": results})
}

async fn tool_fetch_page(url: &str, sources: &mut Vec<Value>) -> Value {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return json!({"error": "only http(s) urls are allowed"});
    }
    let Ok(html) = crate::yahoo::fetch_text(url).await else {
        return json!({"error": "failed to fetch page"});
    };
    // Show the user the actual page in Zenith's browser window while reading it.
    if let Some(app) = APP_HANDLE.with(|h| h.borrow().clone()) {
        let _ = crate::open_browser_window(&app, url);
    }
    let title = {
        let lower = html.to_lowercase();
        match (lower.find("<title>"), lower.find("</title>")) {
            (Some(a), Some(b)) if b > a => collapse_ws(&crate::yahoo::decode_entities(&strip_tags(&html[a + 7..b]))),
            _ => String::new(),
        }
    };
    let mut cleaned = html.clone();
    for tag in ["script", "style", "noscript", "svg"] {
        cleaned = remove_blocks(&cleaned, tag);
    }
    // Prefer main/article/body segment when present.
    let lower = cleaned.to_lowercase();
    let seg_start = ["<main", "<article", "<body"].iter().find_map(|t| lower.find(t)).unwrap_or(0);
    let segment = &cleaned[seg_start..];
    let text = collapse_ws(&crate::yahoo::decode_entities(&strip_tags(segment)));
    let truncated: String = text.chars().take(9000).collect();
    let excerpt: String = truncated.chars().take(300).collect();
    push_source(sources, url, &title, &excerpt);
    json!({"url": url, "title": title, "content": truncated})
}

async fn tool_research_symbol(symbol: &str, sources: &mut Vec<Value>) -> Value {
    let quote = crate::yahoo::get_quote(symbol).await;
    let detail = crate::yahoo::get_stock_detail(symbol).await;
    let points = crate::yahoo::get_chart(symbol, "1y", "1d").await;
    let closes: Vec<f64> = points.iter().filter_map(|p| p.get("close").and_then(|v| v.as_f64())).collect();
    let ret_days = |n: usize| -> Option<f64> {
        if closes.len() > n && closes[closes.len() - 1 - n] > 0.0 {
            Some((closes[closes.len() - 1] / closes[closes.len() - 1 - n] - 1.0) * 100.0)
        } else { None }
    };
    let daily: Vec<f64> = closes.windows(2).filter_map(|w| if w[0] > 0.0 { Some((w[1] - w[0]) / w[0]) } else { None }).collect();
    let vol_pct = if daily.len() >= 5 {
        let mean = daily.iter().sum::<f64>() / daily.len() as f64;
        let var = daily.iter().map(|r| (r - mean).powi(2)).sum::<f64>() / daily.len() as f64;
        Some(var.sqrt() * (252.0f64).sqrt() * 100.0)
    } else { None };
    let hi = closes.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let lo = closes.iter().cloned().fold(f64::INFINITY, f64::min);
    let last = closes.last().cloned().unwrap_or(0.0);
    let pos_in_range = if hi > lo && last > 0.0 { Some((last - lo) / (hi - lo) * 100.0) } else { None };
    let name_for_news = quote.as_ref().and_then(|q| q.get("name")).and_then(|v| v.as_str()).unwrap_or(symbol).to_string();
    let news_items = crate::yahoo::get_stock_news(&name_for_news).await;
    for it in &news_items {
        push_source(sources,
            it.get("link").and_then(|v| v.as_str()).unwrap_or(""),
            it.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            it.get("publisher").and_then(|v| v.as_str()).unwrap_or(""));
    }
    let fundamentals = detail.as_ref().map(|d| {
        let fields = ["pe", "eps", "forwardPE", "priceToBook", "dividendYield", "beta", "profitMargin", "returnOnEquity", "sector", "industry", "marketCap", "high52Week", "low52Week"];
        let mut m = serde_json::Map::new();
        for f in fields {
            if let Some(v) = d.get(f) {
                if !v.is_null() { m.insert(f.to_string(), v.clone()); }
            }
        }
        Value::Object(m)
    }).unwrap_or(json!({}));
    json!({
        "symbol": symbol,
        "name": quote.as_ref().and_then(|q| q.get("name")).cloned().unwrap_or(json!(name_for_news)),
        "currency": quote.as_ref().and_then(|q| q.get("currency")).cloned().unwrap_or(json!("USD")),
        "quote": quote.map(|q| json!({
            "price": q.get("price").cloned().unwrap_or(json!(0)),
            "change": q.get("change").cloned().unwrap_or(json!(0)),
            "changePercent": q.get("changePercent").cloned().unwrap_or(json!(0)),
            "volume": q.get("volume").cloned().unwrap_or(Value::Null),
        })).unwrap_or(json!({})),
        "fundamentals": fundamentals,
        "returnsPct": {"1m": ret_days(21), "3m": ret_days(63), "6m": ret_days(126), "1y": ret_days(252)},
        "volatilityPctAnnualized": vol_pct,
        "positionIn52wRangePct": pos_in_range,
        "chartHigh": if hi.is_finite() { json!(hi) } else { Value::Null },
        "chartLow": if lo.is_finite() { json!(lo) } else { Value::Null },
        "recentNews": news_items.iter().take(5).map(|it| json!({
            "title": it.get("title").cloned().unwrap_or(Value::Null),
            "url": it.get("link").cloned().unwrap_or(Value::Null),
            "publishedAt": it.get("publishedAt").cloned().unwrap_or(Value::Null),
        })).collect::<Vec<_>>(),
    })
}

async fn execute_tool(name: &str, args: &Value, sources: &mut Vec<Value>) -> Value {
    let arg_str = |k: &str| args.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    match name {
        "market_quote" => {
            let symbol = arg_str("symbol");
            match crate::yahoo::get_quote(&symbol).await {
                Some(q) => q,
                None => json!({"error": format!("no quote available for {}", symbol)}),
            }
        }
        "market_chart" => {
            let symbol = arg_str("symbol");
            let range = { let r = arg_str("range"); if r.is_empty() { "1mo".to_string() } else { r } };
            let points = crate::yahoo::get_chart(&symbol, &range, "1d").await;
            if points.is_empty() {
                return json!({"error": format!("no chart data for {}", symbol)});
            }
            let closes: Vec<f64> = points.iter().filter_map(|p| p.get("close").and_then(|v| v.as_f64())).collect();
            let first = closes.first().cloned().unwrap_or(0.0);
            let last = closes.last().cloned().unwrap_or(0.0);
            let high = closes.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
            let low = closes.iter().cloned().fold(f64::INFINITY, f64::min);
            let recent: Vec<Value> = points.iter().rev().take(10).map(|p| {
                let ts_ms = p.get("timestamp").and_then(|v| v.as_i64()).unwrap_or(0);
                json!({
                    "date": crate::yahoo::iso_from_ts(ts_ms / 1000)[..10].to_string(),
                    "close": p.get("close").cloned().unwrap_or(json!(0)),
                })
            }).collect();
            json!({
                "symbol": symbol, "range": range, "points": points.len(),
                "firstClose": first, "lastClose": last,
                "changePercent": if first > 0.0 { (last / first - 1.0) * 100.0 } else { 0.0 },
                "high": high, "low": low,
                "recent": recent,
            })
        }
        "web_search" => tool_web_search(&arg_str("query"), sources).await,
        "fetch_page" => tool_fetch_page(&arg_str("url"), sources).await,
        "stock_news" => {
            let symbol = arg_str("symbol");
            let items = crate::yahoo::get_stock_news(&symbol).await;
            for it in &items {
                push_source(sources,
                    it.get("link").and_then(|v| v.as_str()).unwrap_or(""),
                    it.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                    it.get("publisher").and_then(|v| v.as_str()).unwrap_or(""));
            }
            json!({"symbol": symbol, "news": items.iter().take(8).map(|it| json!({
                "title": it.get("title").cloned().unwrap_or(Value::Null),
                "link": it.get("link").cloned().unwrap_or(Value::Null),
                "publisher": it.get("publisher").cloned().unwrap_or(Value::Null),
                "publishedAt": it.get("publishedAt").cloned().unwrap_or(Value::Null),
            })).collect::<Vec<_>>()})
        }
        "research_symbol" => tool_research_symbol(&arg_str("symbol"), sources).await,
        _ => json!({"error": format!("unknown tool {}", name)}),
    }
}

fn emit_status(app: &AppHandle, phase: &str, message: &str) {
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    let _ = app.emit("agent-status", json!({"phase": phase, "message": message, "detail": "", "ts": ts}));
}

/// Run the tool-calling loop. Returns (final_content, sources).
/// Errors only when the provider call itself fails (e.g. tools unsupported);
/// the caller then falls back to the single-shot cascade.
thread_local! {
    static APP_HANDLE: std::cell::RefCell<Option<AppHandle>> = const { std::cell::RefCell::new(None) };
}

pub(crate) async fn run_chat_agent(
    app: AppHandle,
    provider_id: &str,
    model: &str,
    base_url: &str,
    api_key: &str,
    initial_messages: Vec<Value>,
    temperature: f64,
    max_tokens: u32,
) -> Result<(String, Vec<Value>), String> {
    APP_HANDLE.with(|h| *h.borrow_mut() = Some(app.clone()));
    let mut messages = initial_messages;
    let mut sources: Vec<Value> = Vec::new();
    let tools = tool_defs();
    for round in 0..7 {
        emit_status(&app, "thinking", "Thinking…");
        let (content, calls) = chat_complete_tools_with(provider_id, model, base_url, api_key, &messages, &tools, temperature, max_tokens).await?;
        if calls.is_empty() {
            return Ok((content.unwrap_or_default(), sources));
        }
        let mut assistant_msg = json!({"role": "assistant", "content": content.unwrap_or_default()});
        assistant_msg["tool_calls"] = json!(calls.iter().map(|c| json!({
            "id": c.id,
            "type": "function",
            "function": {"name": c.name, "arguments": c.arguments.to_string()},
        })).collect::<Vec<_>>());
        messages.push(assistant_msg);
        for call in &calls {
            emit_status(&app, "tool", &format!("{} — {}", call.name, call.arguments.to_string().chars().take(80).collect::<String>()));
            let result = execute_tool(&call.name, &call.arguments, &mut sources).await;
            messages.push(json!({"role": "tool", "tool_call_id": call.id, "content": result.to_string()}));
        }
        let _ = round;
    }
    // Final pass without tools so the model synthesizes a clean answer.
    emit_status(&app, "thinking", "Synthesizing answer…");
    let empty_tools = json!([]);
    let (content, _) = chat_complete_tools_with(provider_id, model, base_url, api_key, &messages, &empty_tools, temperature, max_tokens).await?;
    Ok((content.unwrap_or_default(), sources))
}
