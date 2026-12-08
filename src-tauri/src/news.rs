// Finance news graph (port of src/main/news/*): parallel RSS fetch across the
// curated source list, finance filter, sector classification, heuristic links,
// seed fallback when live feeds are unreachable.

use serde_json::{json, Value};
use std::collections::HashSet;

const NEWS_SOURCES_JSON: &str = include_str!("../assets/news_sources.json");
const SEED_NEWS_JSON: &str = include_str!("../assets/seed_news.json");

const FINANCE_HINTS: &[&str] = &[
    "stock", "market", "share", "sensex", "nifty", "reliance", "tcs", "infosys", "hdfc",
    "rbi", "fed", "reserve bank", "inflation", "cpi", "gdp", "earnings", "profit", "revenue",
    "crude", "oil", "brent", "gold", "dollar", "rupee", "inr", "usd", "forex", "currency",
    "crypto", "bitcoin", "btc", "ethereum", "bond", "yield", "ipo", "mutual fund", "equity",
    "bank", "sebi", "trade", "tariff", "economy", "finance", "investor", "fund", "portfolio",
    "nasdaq", "dow", "s&p", "commodit", "nvidia", "apple", "tech", "semiconductor", "fii",
];

const SECTOR_RULES: &[(&str, &[&str])] = &[
    ("banks_regulators", &["rbi", "sebi", "bank", "hdfc", "psu", "nbfc", "fed", "reserve bank", "ecb", "fii", "fpi"]),
    ("commodities", &["crude", "oil", "brent", "gold", "silver", "commodit", "copper", "natural gas", "wheat"]),
    ("crypto", &["bitcoin", "btc", "crypto", "ethereum", "eth", "blockchain", "coin", "token"]),
    ("fx_macro", &["dollar", "usd", "rupee", "inr", "euro", "yen", "forex", "fx", "currency", "yield", "bond"]),
    ("tech", &["tech", "nvidia", "apple", "aapl", "semiconductor", "ai data", "software", "infosys", "tcs", "it stock", "nvda"]),
    ("equities", &["reliance", "sensex", "nifty", "stock", "share", "equity", "bull", "bear", "rally", "ipo", "earnings"]),
    ("macro", &["cpi", "inflation", "gdp", "economy", "growth", "recession", "policy", "budget", "fiscal", "trade deficit"]),
];

const KNOWN_TICKERS: &[&str] = &[
    "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AMD", "INTC",
    "RELIANCE.NS", "TCS.NS", "INFY.NS", "HDFCBANK.NS", "SBIN.NS", "ICICIBANK.NS",
    "BTC", "ETH", "SOL", "DOGE", "SENSEX", "NIFTY",
];

fn classify_sector(title: &str, tickers: &[String]) -> &'static str {
    let text = format!("{} {}", title, tickers.join(" ")).to_lowercase();
    let mut best = "macro";
    let mut best_score = 0;
    for (sector, words) in SECTOR_RULES {
        let score = words.iter().filter(|w| text.contains(**w)).count();
        if score > best_score { best_score = score; best = sector; }
    }
    best
}

fn extract_tickers(title: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let upper = title.to_uppercase();
    for t in KNOWN_TICKERS {
        if upper.contains(t) { out.push(t.to_string()); }
    }
    // $-prefixed cashtags
    for word in title.split_whitespace() {
        if let Some(rest) = word.strip_prefix('$') {
            let sym: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '.' || *c == '^').collect();
            if !sym.is_empty() && sym.len() <= 12 && !out.contains(&sym.to_uppercase()) { out.push(sym.to_uppercase()); }
        }
    }
    out
}

fn xml_tag(block: &str, tag: &str) -> String {
    let open = format!("<{}>", tag);
    let open_prefixed = format!("<{} ", tag);
    let close = format!("</{}>", tag);
    let start = match (block.find(&open), block.find(&open_prefixed)) {
        (Some(a), Some(b)) => std::cmp::min(a, b),
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => return String::new(),
    };
    let gt = match block[start..].find('>') { Some(g) => start + g + 1, None => return String::new() };
    match block[gt..].find(&close) {
        Some(end) => {
            let _ = open_prefixed;
            block[gt..gt + end].trim().to_string()
        }
        None => String::new(),
    }
}

fn xml_link(block: &str) -> String {
    // Atom style: <link href="..."/>
    if let Some(li) = block.find("<link") {
        if let Some(hi) = block[li..].find("href=\"") {
            let rest = &block[li + hi + 6..];
            if let Some(q) = rest.find('"') { return rest[..q].trim().to_string(); }
        }
    }
    xml_tag(block, "link")
}

fn strip_markup(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '<' {
            for n in chars.by_ref() {
                if n == '>' {
                    break;
                }
            }
            out.push(' ');
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_feed(xml: &str, source_name: &str, category: &str) -> Vec<Value> {
    let parsed = crate::yahoo::parse_rss_items(xml);
    let mut items: Vec<Value> = Vec::new();
    let mut n = 0;
    for it in &parsed {
        if n >= 4 {
            break;
        }
        let title_raw = crate::yahoo::decode_entities(&strip_markup(it.get("title").and_then(|v| v.as_str()).unwrap_or("")));
        if title_raw.trim().is_empty() {
            continue;
        }
        let dash = title_raw.rfind(" - ");
        let title = match dash {
            Some(i) if i > 0 => title_raw[..i].trim().to_string(),
            _ => title_raw,
        };
        let lower = title.to_lowercase();
        if !FINANCE_HINTS.iter().any(|h| lower.contains(h)) {
            continue;
        }
        let mut link = it.get("link").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if link.is_empty() {
            link = it.get("guid").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        }
        if link.is_empty() {
            link = source_name.to_string();
        }
        let pub_raw = {
            let p = it.get("pubDate").and_then(|v| v.as_str()).unwrap_or("");
            if !p.is_empty() {
                p.to_string()
            } else {
                let u = it.get("updated").and_then(|v| v.as_str()).unwrap_or("");
                if !u.is_empty() {
                    u.to_string()
                } else {
                    it.get("published").and_then(|v| v.as_str()).unwrap_or("").to_string()
                }
            }
        };
        let ts = crate::yahoo::parse_rfc2822(&crate::yahoo::decode_entities(&pub_raw));
        let tickers = extract_tickers(&title);
        let sector = classify_sector(&title, &tickers);
        let id = format!("{}{}", category.chars().next().unwrap_or('x'), (items.len() * 7919 + title.len() * 31 + ts as usize % 99991));
        let summary_raw = crate::yahoo::decode_entities(&strip_markup(it.get("description").and_then(|v| v.as_str()).unwrap_or("")));
        let summary: String = summary_raw.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(300).collect();
        items.push(json!({
            "id": format!("{}-{}", id, n),
            "title": title,
            "url": link,
            "source": source_name,
            "summary": summary,
            "publishedAt": if ts > 0 { crate::yahoo::iso_from_ts(ts) } else { String::new() },
            "tickers": tickers,
            "sector": sector,
            "sentiment": "neu",
        }));
        n += 1;
    }
    if items.is_empty() {
        // Legacy string-scan fallback for malformed feeds.
        return parse_feed_legacy(xml, source_name, category);
    }
    items
}

fn parse_feed_legacy(xml: &str, source_name: &str, category: &str) -> Vec<Value> {
    let mut items = Vec::new();
    let mut rest = xml;
    let mut n = 0;
    while n < 4 {
        let (block, is_entry) = match (rest.find("<item>"), rest.find("<entry>")) {
            (Some(a), Some(b)) if a < b => {
                let Some(e) = rest[a..].find("</item>") else { break };
                (&rest[a..a + e], false)
            }
            (Some(a), None) => {
                let Some(e) = rest[a..].find("</item>") else { break };
                (&rest[a..a + e], false)
            }
            (None, Some(b)) => {
                let Some(e) = rest[b..].find("</entry>") else { break };
                (&rest[b..b + e], true)
            }
            _ => break,
        };
        let advance = if is_entry { "</entry>".len() } else { "</item>".len() };
        rest = &rest[block.len() + advance..];
        let title_raw = crate::yahoo::decode_entities(&strip_markup(&xml_tag(block, "title")));
        if title_raw.is_empty() { continue; }
        let dash = title_raw.rfind(" - ");
        let title = match dash { Some(i) if i > 0 => title_raw[..i].trim().to_string(), _ => title_raw };
        let lower = title.to_lowercase();
        if !FINANCE_HINTS.iter().any(|h| lower.contains(h)) { continue; }
        let link = {
            let l = xml_link(block);
            if l.is_empty() { source_name.to_string() } else { l }
        };
        let pub_raw = {
            let p = xml_tag(block, "pubDate");
            if !p.is_empty() { p } else { xml_tag(block, "updated") }
        };
        let ts = crate::yahoo::parse_rfc2822(&crate::yahoo::decode_entities(&pub_raw));
        let tickers = extract_tickers(&title);
        let sector = classify_sector(&title, &tickers);
        let id = format!("{}{}", category.chars().next().unwrap_or('x'), (items.len() * 7919 + title.len() * 31 + ts as usize % 99991));
        items.push(json!({
            "id": format!("{}-{}", id, n),
            "title": title,
            "url": link,
            "source": source_name,
            "summary": "",
            "publishedAt": if ts > 0 { crate::yahoo::iso_from_ts(ts) } else { String::new() },
            "tickers": tickers,
            "sector": sector,
            "sentiment": "neu",
        }));
        n += 1;
    }
    items
}

fn tokens_of(s: &str) -> HashSet<String> {
    const STOP: &[&str] = &["the", "a", "an", "of", "to", "in", "on", "and", "for", "with", "as", "at", "by", "from", "is", "are", "be", "this", "that", "its", "amid", "after", "over", "into", "up", "down", "per", "via", "than", "but", "has", "have", "will", "said", "says", "new", "now", "out", "off", "their", "his", "her", "our", "us"];
    s.to_lowercase()
        .chars().map(|c| if c.is_alphanumeric() || c == '.' || c.is_whitespace() { c } else { ' ' }).collect::<String>()
        .split_whitespace()
        .filter(|w| w.len() > 2 && !STOP.contains(w))
        .map(|w| w.to_string())
        .collect()
}

fn build_graph(articles: Vec<Value>) -> Value {
    let mut links: Vec<Value> = Vec::new();
    let n = articles.len();
    for i in 0..n {
        let a = &articles[i];
        let a_title = a.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let a_tickers: Vec<String> = a.get("tickers").and_then(|v| v.as_array()).map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_uppercase())).collect()).unwrap_or_default();
        let a_text = format!("{} {}", a_title, a_tickers.join(" "));
        let a_tok = tokens_of(&a_text);
        let mut scored: Vec<(usize, f64, String)> = Vec::new();
        for j in (i + 1)..n {
            let b = &articles[j];
            let b_tickers: Vec<String> = b.get("tickers").and_then(|v| v.as_array()).map(|arr| arr.iter().filter_map(|x| x.as_str().map(|s| s.to_uppercase())).collect()).unwrap_or_default();
            let shared: Vec<String> = a_tickers.iter().filter(|t| b_tickers.contains(t)).cloned().collect();
            let b_text = format!("{} {}", b.get("title").and_then(|v| v.as_str()).unwrap_or(""), b_tickers.join(" "));
            let b_tok = tokens_of(&b_text);
            let inter = a_tok.intersection(&b_tok).count() as f64;
            let union = a_tok.union(&b_tok).count() as f64;
            let jaccard = if union > 0.0 { inter / union } else { 0.0 };
            let (strength, reason) = if !shared.is_empty() {
                ((0.55 + 0.15 * shared.len() as f64).min(1.0), format!("Both reference {}", shared.iter().take(3).cloned().collect::<Vec<_>>().join(", ")))
            } else if jaccard >= 0.28 {
                ((0.3 + jaccard).min(0.8), "Strong thematic overlap".to_string())
            } else { (0.0, String::new()) };
            if strength > 0.0 { scored.push((j, strength, reason)); }
        }
        scored.sort_by(|x, y| y.1.partial_cmp(&x.1).unwrap_or(std::cmp::Ordering::Equal));
        for (j, strength, reason) in scored.into_iter().take(4) {
            links.push(json!({
                "source": a.get("id").cloned().unwrap_or(Value::Null),
                "target": articles[j].get("id").cloned().unwrap_or(Value::Null),
                "reason": reason,
                "strength": (strength * 100.0).round() / 100.0,
            }));
        }
    }
    json!({"nodes": articles, "links": links})
}

async fn fetch_live_articles() -> Vec<Value> {
    let sources: Vec<Value> = serde_json::from_str(NEWS_SOURCES_JSON).unwrap_or_default();
    let mut set = tokio::task::JoinSet::new();
    for src in sources.iter().take(36) {
        let name = src.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let url = src.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let category = src.get("category").and_then(|v| v.as_str()).unwrap_or("global-wire").to_string();
        set.spawn(async move {
            match crate::yahoo::fetch_text(&url).await {
                Ok(xml) => parse_feed(&xml, &name, &category),
                Err(_) => Vec::new(),
            }
        });
    }
    let mut all: Vec<Value> = Vec::new();
    // Overall deadline: return what arrived within 6s rather than waiting
    // for the slowest feed (each fetch alone allows 20s).
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(6);
    while let Ok(Some(res)) = tokio::time::timeout_at(deadline, set.join_next()).await {
        if let Ok(items) = res { all.extend(items); }
    }
    set.abort_all();
    all.sort_by(|a, b| {
        let pa = a.get("publishedAt").and_then(|v| v.as_str()).unwrap_or("");
        let pb = b.get("publishedAt").and_then(|v| v.as_str()).unwrap_or("");
        pb.cmp(pa)
    });
    all.truncate(60);
    all
}

 fn seed_articles() -> Vec<Value> {
    let arr: Vec<Value> = serde_json::from_str(SEED_NEWS_JSON).unwrap_or_default();
    arr.into_iter().map(|mut a| {
        let title = a.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let tickers: Vec<String> = a.get("tickers").and_then(|v| v.as_array()).map(|x| x.iter().filter_map(|t| t.as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
        if a.get("sector").is_none() { a["sector"] = json!(classify_sector(&title, &tickers)); }
        a
    }).collect()
}

pub(crate) async fn fetch_all_articles(live: bool) -> Vec<Value> {
    if live {
        let a = fetch_live_articles().await;
        if a.is_empty() { seed_articles() } else { a }
    } else {
        seed_articles()
    }
}

#[tauri::command]
pub(crate) async fn news_get_graph(state: tauri::State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    let live = payload.as_ref().and_then(|p| p.get("live")).and_then(|v| v.as_bool()).unwrap_or(true);
    let symbol = payload.as_ref().and_then(|p| p.get("symbol")).and_then(|v| v.as_str()).map(|s| s.to_string());
    let _ = &state;
    let (articles, mode) = if let Some(sym) = &symbol {
        let items = crate::yahoo::get_stock_news(sym).await;
        let mapped: Vec<Value> = items.into_iter().enumerate().map(|(i, it)| {
            let title = it.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let tickers = extract_tickers(&title);
            let ts = it.get("publishedTimestamp").and_then(|v| v.as_i64()).unwrap_or(0);
            json!({
                "id": format!("stock-{}-{}", sym, i),
                "title": title,
                "url": it.get("link").cloned().unwrap_or(Value::Null),
                "source": it.get("publisher").cloned().unwrap_or(Value::Null),
                "summary": "",
                "publishedAt": if ts > 0 { crate::yahoo::iso_from_ts(ts) } else { String::new() },
                "tickers": tickers,
                "sector": classify_sector(&title, &tickers),
                "sentiment": "neu",
            })
        }).collect();
        (mapped, "live")
    } else if live {
        let fetched = fetch_live_articles().await;
        if fetched.is_empty() { (seed_articles(), "seed") } else { (fetched, "live") }
    } else {
        (seed_articles(), "seed")
    };
    let mut graph = build_graph(articles);
    graph["meta"] = json!({"symbol": symbol, "count": graph.get("nodes").and_then(|n| n.as_array()).map(|a| a.len()).unwrap_or(0), "mode": mode});
    Ok(graph)
}

fn dedupe_sentences(text: &str) -> String {
    let mut seen: Vec<String> = Vec::new();
    let mut out: Vec<String> = Vec::new();
    for part in text.split(". ") {
        let sent = part.trim().trim_end_matches('.');
        if sent.is_empty() {
            continue;
        }
        let key = sent.to_lowercase();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(sent.to_string());
    }
    if out.is_empty() {
        text.trim().to_string()
    } else {
        out.join(". ") + "."
    }
}


#[tauri::command]
pub(crate) async fn news_explain_node(state: tauri::State<'_, crate::DbState>, payload: Option<Value>) -> Result<Value, String> {
    let node = payload.as_ref().and_then(|p| p.get("node")).cloned().unwrap_or(json!({}));
    let neighbors: Vec<Value> = payload.as_ref().and_then(|p| p.get("neighbors")).and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let title = node.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let summary = node.get("summary").and_then(|v| v.as_str()).unwrap_or("").to_string();
    // Try the configured LLM first; fall back to a deterministic explanation.
    // Read the actual source article (not just the headline/RSS summary) so
    // the explanation is grounded in the full text.
    let article_text: String = {
        let url = node.get("url").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if url.starts_with("http") {
            let sources = crate::agent::new_sources();
            let title_q = title.clone();
            match tokio::time::timeout(std::time::Duration::from_secs(12), crate::agent::tool_fetch_page(&url, Some(&title_q), &sources)).await {
                Ok(v) => v.get("content").and_then(|x| x.as_str()).unwrap_or("").chars().take(6000).collect(),
                Err(_) => String::new(),
            }
        } else {
            String::new()
        }
    };
    let (pid, mdl, base, key, cands) = { let conn = state.0.lock().map_err(|e| e.to_string())?; let r = crate::llm::resolve_provider(&conn, None, None); let c = crate::llm::provider_models(&conn, &r.0); (r.0, r.1, r.2, r.3, c) };
    let llm_result = {
        let needs: Vec<&str> = vec!["Explain this finance headline in 2-3 sentences in simple, plain English: what happened and why it matters. Base your explanation mainly on the article text provided; if no article text is provided, use the headline and summary only and do not invent details. Do not repeat any sentence. Do not include HTML, links, or markup.", "Then list how it connects to each neighbouring headline with a one-line reason each.", "Reply with JSON only: {\"story\":\"...\",\"connections\":\"...\"}"];
        let article_for_prompt = if article_text.is_empty() {
            "(article text unavailable)".to_string()
        } else {
            article_text.clone()
        };
        let user = format!("Headline: {}\nSummary: {}\nArticle text:\n{}\nNeighbours: {}", title, summary, article_for_prompt, neighbors.iter().map(|n| n.get("title").and_then(|v| v.as_str()).unwrap_or("")).collect::<Vec<_>>().join("; "));
        let messages = vec![
            json!({"role": "system", "content": needs.join(" ")}),
            json!({"role": "user", "content": user}),
        ];
        crate::llm::chat_complete_cascade_with(&pid, &base, &key, &mdl, &cands, messages, 0.3, 2000).await.map(|(c, _, _)| c)
    };
    if let Ok(text) = llm_result {
        let start = text.find('{');
        let end = text.rfind('}');
        if let (Some(a), Some(b)) = (start, end) {
            if let Ok(parsed) = serde_json::from_str::<Value>(&text[a..=b]) {
                let story = dedupe_sentences(parsed.get("story").and_then(|v| v.as_str()).unwrap_or(""));
                let connections = dedupe_sentences(parsed.get("connections").and_then(|v| v.as_str()).unwrap_or(""));
                if !story.is_empty() { return Ok(json!({"story": story, "connections": connections})); }
            }
        }
    }
    let mut conn_lines: Vec<String> = Vec::new();
    for n in &neighbors {
        let t = n.get("title").and_then(|v| v.as_str()).unwrap_or("");
        let r = n.get("reason").and_then(|v| v.as_str()).unwrap_or("Related coverage");
        let line = format!("{} — {}", t, r);
        if !conn_lines.contains(&line) {
            conn_lines.push(line);
        }
    }
    let connections = conn_lines.join("\n");
    let story = if !summary.is_empty() {
        summary
    } else if !article_text.is_empty() {
        let t: String = article_text.split_whitespace().collect::<Vec<_>>().join(" ");
        t.chars().take(300).collect()
    } else {
        format!("{} (reported by {}).", title, node.get("source").and_then(|v| v.as_str()).unwrap_or("this source"))
    };
    Ok(json!({"story": story, "connections": connections}))
}
