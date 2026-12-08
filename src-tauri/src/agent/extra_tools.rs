// Additional agent tools ported from the TypeScript backend
// (src/main/agent/tools/*): get_ratios, get_news, social_sentiment,
// extract_table, create_chart, simulate_stock, calculate,
// analyze_uploaded_file, get_settings, update_settings,
// get_conversation_history, get_portfolio, manage_holding, manage_agent,
// run_benchmark, run_backtest, analyze_backtest, run_strategy_loop.
// verifyData.ts is intentionally excluded — it is a verification pipeline
// used by the TS orchestrator, not a model-callable tool. fetchBatchPrices
// is an internal helper; its role is folded into get_portfolio.

use super::{ZenithTool, ZenithToolContext};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::{guard_public_url, push_source, strip_tags, tool_stock_news, tool_web_search, wrap_untrusted, AgentToolError, Sources};
use stochastic_rs_stochastic::traits::ProcessExt;

const BENCHMARK_QUESTIONS_JSON: &str = include_str!("../../assets/benchmark_questions.json");

fn err_json(msg: impl Into<String>) -> Value {
    json!({"error": msg.into()})
}

fn trim(s: &str, max: usize) -> String {
    if s.chars().count() > max {
        let t: String = s.chars().take(max).collect();
        format!("{}…", t)
    } else {
        s.to_string()
    }
}

fn uid() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn scoped_setting(conn: &Connection, key: &str) -> Option<String> {
    if let Some(u) = crate::session_user_id(conn) {
        if let Some(v) = crate::db_setting(conn, &format!("user:{}:{}", u, key)) {
            return Some(v);
        }
    }
    crate::db_setting(conn, key)
}

fn set_scoped_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    let full = match crate::session_user_id(conn) {
        Some(u) => format!("user:{}:{}", u, key),
        None => key.to_string(),
    };
    crate::db_set_setting(conn, &full, value)
}

fn with_conn<R: tauri::Runtime, F>(app: &Option<AppHandle<R>>, f: F) -> Value
where
    F: FnOnce(&Connection) -> Result<Value, String>,
{
    let Some(app) = app else {
        return err_json("database unavailable");
    };
    let state = app.state::<crate::DbState>();
    let conn = match state.0.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    match f(&conn) {
        Ok(v) => v,
        Err(e) => err_json(e),
    }
}

async fn confirm_action<R: tauri::Runtime>(app: &Option<AppHandle<R>>, tool: &str, detail: &str) -> bool {
    match app {
        Some(handle) => crate::confirm_with_user(handle, tool, detail).await,
        None => false,
    }
}

fn fts_query(q: &str) -> String {
    let words: Vec<String> = q
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{}\"", w))
        .collect();
    words.join(" OR ")
}

pub(crate) async fn tool_get_ratios(symbol: &str) -> Value {
    let aliased = match symbol.trim().to_uppercase().as_str() {
        "NIFTY" | "NIFTY50" | "NIFTY 50" => "^NSEI".to_string(),
        "BANKNIFTY" | "NIFTYBANK" | "NIFTY BANK" => "^NSEBANK".to_string(),
        "SENSEX" => "^BSESN".to_string(),
        other => other.to_string(),
    };
    if aliased.starts_with('^') {
        return err_json("fundamentals ratios are not available for indices");
    }
    let symbol = aliased.as_str();
    let Some(mut d) = crate::yahoo::get_stock_detail(symbol).await else {
        return err_json(format!("No fundamentals found for {}", symbol));
    };
    if d.get("marketCap").map(|v| v.is_null()).unwrap_or(true) {
        if let Some(q) = crate::yahoo::get_quote(symbol).await {
            for k in ["marketCap", "price", "currency"] {
                let missing = d.get(k).map(|v| v.is_null()).unwrap_or(true);
                if missing {
                    if let Some(v) = q.get(k) {
                        d[k] = v.clone();
                    }
                }
            }
        }
    }
    let get = |k: &str| d.get(k).cloned().unwrap_or(Value::Null);
    json!({
        "symbol": get("symbol"), "name": get("name"), "price": get("price"),
        "currency": get("currency"), "marketCap": get("marketCap"),
        "pe": get("pe"), "forwardPE": get("forwardPE"), "eps": get("eps"),
        "priceToBook": get("priceToBook"), "returnOnEquity": get("returnOnEquity"),
        "dividendYield": get("dividendYield"), "profitMargins": get("profitMargin"),
        "beta": get("beta"), "enterpriseValue": get("enterpriseValue"),
        "revenue": get("revenue"), "sector": get("sector"), "industry": get("industry"),
        "earningsDate": get("earningsDate"),
    })
}
async fn tool_get_news(symbol: Option<&str>, _live: bool, sources: &Sources) -> Value {
    match symbol.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(sym) => {
            let r = tool_stock_news(sym, sources).await;
            let items: Vec<Value> = r
                .get("news")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(|n| {
                    json!({
                        "title": trim(n.get("title").and_then(|v| v.as_str()).unwrap_or(""), 160),
                        "source": trim(n.get("publisher").and_then(|v| v.as_str()).unwrap_or(""), 60),
                        "url": n.get("link").cloned().unwrap_or(Value::Null),
                        "publishedAt": n.get("publishedAt").cloned().unwrap_or(Value::Null),
                        "sector": "macro", "sentiment": "neu",
                    })
                })
                .collect();
            if items.is_empty() {
                let fallback = super::tool_google_news(&format!("{} stock", sym), sources).await;
                if !fallback.is_empty() {
                    return json!({"scope": format!("company:{}", sym), "count": fallback.len(), "items": fallback});
                }
                return json!({"message": format!("No news found for {}.", sym), "scope": format!("company:{}", sym), "count": 0, "items": []});
            }
            json!({"scope": format!("company:{}", sym), "count": items.len(), "items": items})
        }
        None => {
            let articles = crate::news::fetch_all_articles(true).await;
            let items: Vec<Value> = articles
                .iter()
                .take(15)
                .map(|a| {
                    let url = a.get("url").and_then(|v| v.as_str()).unwrap_or("");
                    push_source(
                        sources,
                        url,
                        a.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                        a.get("summary").and_then(|v| v.as_str()).unwrap_or(""),
                    );
                    json!({
                        "title": trim(a.get("title").and_then(|v| v.as_str()).unwrap_or(""), 160),
                        "source": trim(a.get("source").and_then(|v| v.as_str()).unwrap_or(""), 60),
                        "url": a.get("url").cloned().unwrap_or(Value::Null),
                        "publishedAt": a.get("publishedAt").cloned().unwrap_or(Value::Null),
                        "sector": a.get("sector").cloned().unwrap_or(json!("macro")),
                        "sentiment": a.get("sentiment").cloned().unwrap_or(json!("neu")),
                    })
                })
                .collect();
            if items.is_empty() {
                return json!({"message": "No finance news available right now.", "scope": "all-sources", "count": 0, "items": []});
            }
            json!({"scope": "all-sources", "count": items.len(), "items": items})
        }
    }
}

async fn tool_social_sentiment(query: &str, sources: &Sources) -> Value {
    let token = query.split_whitespace().next().unwrap_or("").to_lowercase();
    let mut items: Vec<Value> = Vec::new();
    let (mut n_stocktwits, mut n_mastodon, mut n_web) = (0i64, 0i64, 0i64);

    // 1) StockTwits public symbol stream (no key required).
    {
        let raw_sym = query
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim_start_matches('$')
            .to_uppercase();
        let base_sym = raw_sym.split('.').next().unwrap_or("").to_string();
        let mut candidates: Vec<String> = Vec::new();
        if !raw_sym.is_empty() {
            candidates.push(raw_sym.clone());
        }
        if !base_sym.is_empty() && base_sym != raw_sym {
            candidates.push(base_sym.clone());
        }
        if !raw_sym.contains('.') && !base_sym.is_empty() {
            candidates.push(format!("{}.NS", base_sym));
            candidates.push(format!("{}.BO", base_sym));
        }
        for sym in candidates {
            if sym.is_empty() || !sym.chars().all(|c| c.is_alphanumeric() || c == '.' || c == '-') {
                continue;
            }
            let url = format!("https://api.stocktwits.com/api/2/streams/symbol/{}.json", sym);
            let Ok(body) = crate::yahoo::fetch_json(&url).await else { continue };
            let Some(msgs) = body.get("messages").and_then(|v| v.as_array()) else { continue };
            if msgs.is_empty() {
                continue;
            }
            for m in msgs.iter().take(10) {
                let text = crate::yahoo::decode_entities(&strip_tags(m.get("body").and_then(|v| v.as_str()).unwrap_or("")));
                let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
                if text.is_empty() {
                    continue;
                }
                let user = m.get("user").and_then(|u| u.get("username")).and_then(|v| v.as_str()).unwrap_or("unknown");
                n_stocktwits += 1;
                items.push(json!({
                    "title": format!("@{} on StockTwits", user),
                    "snippet": trim(&text, 160),
                    "url": url.clone(),
                    "source": "stocktwits",
                }));
            }
            if n_stocktwits > 0 {
                break;
            }
        }
    }

    // 2) Mastodon public search (no key required).
    {
        let url = format!(
            "https://mastodon.social/api/v2/search?q={}&type=statuses&limit=15",
            crate::yahoo::query_encode(query)
        );
        if let Ok(body) = crate::yahoo::fetch_json(&url).await {
            if let Some(statuses) = body.get("statuses").and_then(|v| v.as_array()) {
                for st in statuses {
                    let raw = st.get("content").and_then(|v| v.as_str()).unwrap_or("");
                    let text = crate::yahoo::decode_entities(&strip_tags(raw))
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ");
                    if text.is_empty() {
                        continue;
                    }
                    if token.len() >= 3 && !text.to_lowercase().contains(&token) {
                        continue;
                    }
                    let user = st
                        .get("account")
                        .and_then(|a| a.get("username"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("unknown");
                    let surl = st.get("url").and_then(|v| v.as_str()).unwrap_or("");
                    n_mastodon += 1;
                    items.push(json!({
                        "title": format!("@{} on Mastodon", user),
                        "snippet": trim(&text, 160),
                        "url": surl,
                        "source": "mastodon",
                    }));
                }
            }
        }
    }

    // 3) Web-search fallback (token-filtered, two query shapes).
    if items.is_empty() {
        let mut found: Vec<Value> = Vec::new();
        for q in [
            format!("{} stocktwits OR reddit OR twitter sentiment recent", query),
            format!("{} bullish OR bearish sentiment stock", query),
            format!("site:stocktwits.com {}", query),
            format!("site:reddit.com {}", query),
        ] {
            let raw = tool_web_search(&q, sources).await;
            let results: Vec<Value> = raw.get("results").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let filtered: Vec<Value> = if token.len() >= 3 {
                results
                    .iter()
                    .filter(|r| {
                        format!(
                            "{} {}",
                            r.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                            r.get("snippet").and_then(|v| v.as_str()).unwrap_or("")
                        )
                        .to_lowercase()
                        .contains(&token)
                    })
                    .cloned()
                    .collect()
            } else {
                results
            };
            if !filtered.is_empty() {
                found = filtered;
                break;
            }
        }
        for r in found {
            n_web += 1;
            items.push(json!({
                "title": trim(r.get("title").and_then(|v| v.as_str()).unwrap_or(""), 120),
                "snippet": trim(r.get("snippet").and_then(|v| v.as_str()).unwrap_or(""), 160),
                "url": r.get("url").cloned().unwrap_or(Value::Null),
                "source": "web",
            }));
        }
    }

    if items.is_empty() {
        return json!({"query": query, "signal": "unknown", "summary": "No social signal available — no recent posts actually mention this ticker/topic on StockTwits, Mastodon, or the web."});
    }

    for it in items.iter().take(6) {
        if let Some(u) = it.get("url").and_then(|v| v.as_str()) {
            if !u.is_empty() {
                push_source(
                    sources,
                    u,
                    it.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                    it.get("snippet").and_then(|v| v.as_str()).unwrap_or(""),
                );
            }
        }
    }

    let text = items
        .iter()
        .map(|r| {
            format!(
                "{} {}",
                r.get("title").and_then(|v| v.as_str()).unwrap_or(""),
                r.get("snippet").and_then(|v| v.as_str()).unwrap_or("")
            )
        })
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let bullish = ["bullish", "buy", "moon", "rally", "soar", "breakout", "long", "up", "gain", "calls", "optimistic"];
    let bearish = ["bearish", "sell", "dump", "crash", "drop", "short", "down", "loss", "puts", "pessimistic", "fear"];
    let bull = bullish.iter().filter(|w| text.contains(**w)).count();
    let bear = bearish.iter().filter(|w| text.contains(**w)).count();
    let signal = if bull > bear { "bullish" } else if bear > bull { "bearish" } else { "neutral" };
    let snippets: Vec<Value> = items
        .iter()
        .take(4)
        .map(|r| {
            json!({
                "title": trim(r.get("title").and_then(|v| v.as_str()).unwrap_or(""), 120),
                "snippet": trim(r.get("snippet").and_then(|v| v.as_str()).unwrap_or(""), 160),
                "url": r.get("url").cloned().unwrap_or(Value::Null),
            })
        })
        .collect();
    json!({
        "query": query, "signal": signal,
        "score": {"bullishHits": bull, "bearishHits": bear},
        "sources": {"stocktwits": n_stocktwits, "mastodon": n_mastodon, "web": n_web},
        "summary": format!("Social sentiment for \"{}\" skews {} based on {} posts (StockTwits {}, Mastodon {}, web {}).", query, signal, items.len(), n_stocktwits, n_mastodon, n_web),
        "snippets": snippets,
    })
}

async fn tool_extract_table(url: &str, selector: Option<&str>) -> Value {
    if let Err(e) = guard_public_url(url).await {
        return err_json(e);
    }
    let Ok(html) = crate::yahoo::fetch_text(url).await else {
        return err_json("failed to fetch page");
    };
    let doc = scraper::Html::parse_document(&html);
    let Ok(table_sel) = scraper::Selector::parse("table") else {
        return json!({"url": url, "tables": [], "message": "No tables found on this page."});
    };
    let mut tables: Vec<scraper::ElementRef> = doc.select(&table_sel).collect();
    if tables.is_empty() {
        return json!({"url": url, "tables": [], "message": "No tables found on this page."});
    }
    if let Some(sel) = selector.map(|x| x.trim()).filter(|x| !x.is_empty()) {
        let mut chosen: Vec<scraper::ElementRef> = Vec::new();
        if let Ok(css) = scraper::Selector::parse(sel) {
            chosen = doc.select(&css).filter(|e| e.value().name() == "table").collect();
        }
        if chosen.is_empty() {
            let hint = sel.to_lowercase();
            chosen = tables
                .iter()
                .filter(|t| {
                    let cls = t.value().attr("class").unwrap_or("").to_lowercase();
                    let id = t.value().attr("id").unwrap_or("").to_lowercase();
                    cls.contains(&hint) || id.contains(&hint)
                })
                .cloned()
                .collect();
        }
        if !chosen.is_empty() {
            tables = chosen;
        }
    }
    let row_sel = scraper::Selector::parse("tr").unwrap();
    let cell_sel = scraper::Selector::parse("td, th").unwrap();
    let mut extracted: Vec<String> = Vec::new();
    for (idx, table) in tables.iter().take(5).enumerate() {
        let mut rows: Vec<Vec<String>> = Vec::new();
        for tr in table.select(&row_sel).take(60) {
            let cells: Vec<String> = tr
                .select(&cell_sel)
                .map(|c| {
                    c.text()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .replace('|', "/")
                })
                .collect();
            if !cells.is_empty() {
                rows.push(cells);
            }
        }
        if rows.is_empty() {
            continue;
        }
        let max_cols = rows.iter().map(|r| r.len()).max().unwrap_or(0);
        for r in rows.iter_mut() {
            while r.len() < max_cols {
                r.push(String::new());
            }
        }
        let mut text = format!("Table {}:\n", idx + 1);
        text.push_str(&format!("| {} |\n", rows[0].join(" | ")));
        text.push_str(&format!("| {} |\n", vec!["---"; max_cols].join(" | ")));
        for row in rows.iter().skip(1) {
            text.push_str(&format!("| {} |\n", row.join(" | ")));
        }
        extracted.push(trim(&text, 3000));
    }
    json!({"url": url, "tableCount": extracted.len(), "tables": extracted})
}

const CHART_COLORS: &[&str] = &[
    "#3cd1c6", "#34d399", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#38bdf8", "#a3e635", "#f97316", "#94a3b8",
];

fn esc_svg(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}
fn create_pie_svg(data: &[(String, f64)], title: &str) -> String {
    let size = 400.0;
    let total: f64 = data.iter().map(|(_, v)| v.max(0.0)).sum();
    if total <= 0.0 {
        return "<svg></svg>".to_string();
    }
    let cx = size / 2.0;
    let cy = size / 2.0;
    let r = size * 0.35;
    let mut cum = -std::f64::consts::PI / 2.0;
    let mut slices: Vec<String> = Vec::new();
    let mut legend: Vec<String> = Vec::new();
    for (i, (label, value)) in data.iter().enumerate() {
        let angle = (value.max(0.0) / total) * 2.0 * std::f64::consts::PI;
        if angle < 0.001 {
            continue;
        }
        let color = CHART_COLORS[i % CHART_COLORS.len()];
        let (x1, y1) = (cx + r * cum.cos(), cy + r * cum.sin());
        let (x2, y2) = (cx + r * (cum + angle).cos(), cy + r * (cum + angle).sin());
        let large = if angle > std::f64::consts::PI { 1 } else { 0 };
        slices.push(format!(
            "<path d=\"M {} {} L {} {} A {} {} 0 {} 1 {} {} Z\" fill=\"{}\" stroke=\"#101012\" stroke-width=\"1.5\"/>",
            cx, cy, x1, y1, r, r, large, x2, y2, color
        ));
        let pct = value.max(0.0) / total * 100.0;
        if angle > 0.3 {
            let mid = cum + angle / 2.0;
            let lr = r * 0.65;
            slices.push(format!(
                "<text x=\"{}\" y=\"{}\" text-anchor=\"middle\" dominant-baseline=\"middle\" fill=\"#fff\" font-size=\"11\" font-weight=\"600\">{:.1}%</text>",
                cx + lr * mid.cos(),
                cy + lr * mid.sin(),
                pct
            ));
        }
        legend.push(format!(
            "<rect x=\"0\" y=\"{}\" width=\"14\" height=\"14\" rx=\"3\" fill=\"{}\"/><text x=\"20\" y=\"{}\" fill=\"#c8d6e5\" font-size=\"12\">{}</text>",
            i * 22,
            color,
            i * 22 + 11,
            esc_svg(&format!("{} ({})", label, fmt_num(*value)))
        ));
        cum += angle;
    }
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 600 400\" width=\"600\" height=\"400\" style=\"background:#101012;border-radius:12px;\"><text x=\"200\" y=\"24\" text-anchor=\"middle\" fill=\"#e2e8f0\" font-size=\"14\" font-weight=\"700\">{}</text><g transform=\"translate(0,35)\">{}</g><g transform=\"translate(416,60)\">{}</g></svg>",
        esc_svg(title),
        slices.join("\n"),
        legend.join("\n")
    )
}

fn create_bar_svg(data: &[(String, f64)], title: &str) -> String {
    if data.is_empty() {
        return "<svg></svg>".to_string();
    }
    let (width, height) = (600.0, 370.0);
    let max_val = data.iter().map(|(_, v)| *v).fold(f64::NEG_INFINITY, f64::max).max(0.0);
    let bar_w = (50.0f64).min((width - 80.0) / data.len() as f64 - 8.0).max(4.0);
    let chart_h = height - 80.0;
    let chart_w = data.len() as f64 * (bar_w + 8.0);
    let off_x = (width - chart_w) / 2.0;
    let mut parts: Vec<String> = Vec::new();
    for i in 0..=4 {
        let y = 54.0 + chart_h - (chart_h * i as f64) / 4.0;
        let val = max_val * i as f64 / 4.0;
        parts.push(format!(
            "<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" stroke=\"#26282c\" stroke-width=\"0.5\"/><text x=\"{}\" y=\"{}\" text-anchor=\"end\" fill=\"#8899aa\" font-size=\"10\">{}</text>",
            off_x - 5.0, y, off_x + chart_w + 5.0, y, off_x - 10.0, y + 3.0, fmt_num(val)
        ));
    }
    for (i, (label, value)) in data.iter().enumerate() {
        let color = CHART_COLORS[i % CHART_COLORS.len()];
        let bar_h = if max_val > 0.0 { (value / max_val) * chart_h } else { 0.0 };
        let x = off_x + i as f64 * (bar_w + 8.0);
        let y = 54.0 + chart_h - bar_h;
        let (label_y, label_fill) = if y < 72.0 {
            (y + 16.0, "#101012")
        } else {
            (y - 6.0, "#c8d6e5")
        };
        parts.push(format!(
            "<rect x=\"{:.1}\" y=\"{:.1}\" width=\"{:.1}\" height=\"{:.1}\" rx=\"4\" fill=\"{}\" opacity=\"0.9\"/><text x=\"{:.1}\" y=\"{:.1}\" text-anchor=\"middle\" fill=\"{}\" font-size=\"10\">{}</text>",
            x, y, bar_w, bar_h, color, x + bar_w / 2.0, label_y, label_fill, fmt_num(*value)
        ));
        let short: String = if label.chars().count() > 13 { format!("{}...", label.chars().take(12).collect::<String>()) } else { label.clone() };
        parts.push(format!(
            "<text x=\"{:.1}\" y=\"{:.1}\" text-anchor=\"middle\" fill=\"#8899aa\" font-size=\"10\" transform=\"rotate(-25 {:.1} {:.1})\">{}</text>",
            x + bar_w / 2.0, 54.0 + chart_h + 16.0, x + bar_w / 2.0, 54.0 + chart_h + 16.0, esc_svg(&short)
        ));
    }
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 600 370\" width=\"600\" height=\"370\" style=\"background:#101012;border-radius:12px;\"><text x=\"300\" y=\"24\" text-anchor=\"middle\" fill=\"#e2e8f0\" font-size=\"14\" font-weight=\"700\">{}</text><g>{}</g></svg>",
        esc_svg(title),
        parts.join("\n")
    )
}

fn sanitize_svg(svg: &str) -> String {
    use std::collections::{HashMap, HashSet};
    let mut attrs: HashMap<&str, HashSet<&str>> = HashMap::new();
    attrs.insert("svg", ["xmlns", "viewBox", "width", "height"].into_iter().collect());
    ammonia::Builder::new()
        .tags(["svg", "path", "rect", "circle", "line", "text", "g", "polyline", "polygon"].into_iter().collect())
        .tag_attributes(attrs)
        .generic_attributes(
            ["x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "d", "points", "fill", "stroke", "stroke-width", "opacity", "text-anchor", "font-size", "font-weight", "font-family", "transform"]
                .into_iter()
                .collect(),
        )
        .clean(svg)
        .to_string()
}

fn tool_create_chart(chart_type: &str, title: &str, labels: &[String], values: &[f64]) -> Value {
    if labels.is_empty() || labels.len() != values.len() {
        return err_json("labels and values must be non-empty arrays of the same length");
    }
    let data: Vec<(String, f64)> = labels.iter().cloned().zip(values.iter().cloned()).collect();
    let svg = sanitize_svg(&if chart_type == "pie" { create_pie_svg(&data, title) } else { create_bar_svg(&data, title) });
    json!({"chart_type": chart_type, "title": title, "svg": svg})
}
struct ExprParser {
    chars: Vec<char>,
    pos: usize,
}

impl ExprParser {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).cloned()
    }
    fn next(&mut self) -> Option<char> {
        let c = self.peek();
        if c.is_some() {
            self.pos += 1;
        }
        c
    }
    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(c) if c.is_whitespace()) {
            self.pos += 1;
        }
    }
    fn parse_expr(&mut self) -> Result<f64, String> {
        let mut v = self.parse_term()?;
        loop {
            self.skip_ws();
            match self.peek() {
                Some('+') => {
                    self.next();
                    v += self.parse_term()?;
                }
                Some('-') => {
                    self.next();
                    v -= self.parse_term()?;
                }
                _ => break,
            }
        }
        Ok(v)
    }
    fn parse_term(&mut self) -> Result<f64, String> {
        let mut v = self.parse_power()?;
        loop {
            self.skip_ws();
            match self.peek() {
                Some('*') => {
                    self.next();
                    v *= self.parse_power()?;
                }
                Some('/') => {
                    self.next();
                    let d = self.parse_power()?;
                    if d == 0.0 {
                        return Err("division by zero".into());
                    }
                    v /= d;
                }
                Some('%') => {
                    self.next();
                    let d = self.parse_power()?;
                    if d == 0.0 {
                        return Err("division by zero".into());
                    }
                    v %= d;
                }
                _ => break,
            }
        }
        Ok(v)
    }
    fn parse_power(&mut self) -> Result<f64, String> {
        let base = self.parse_factor()?;
        self.skip_ws();
        if self.peek() == Some('^') {
            self.next();
            let exp = self.parse_power()?;
            let v = base.powf(exp);
            if !v.is_finite() {
                return Err("power result is not finite (check domain)".into());
            }
            return Ok(v);
        }
        Ok(base)
    }
    fn parse_factor(&mut self) -> Result<f64, String> {
        let mut v = self.parse_primary()?;
        loop {
            if self.peek() != Some('%') { break; }
            // Postfix percent only when the next non-space char cannot be
            // a modulo operand (digit, '.', or '('): "200*10%" is percent,
            // "10 % 3" stays modulo handled by parse_term.
            let mut j = self.pos + 1;
            while j < self.chars.len() && self.chars[j].is_whitespace() { j += 1; }
            match self.chars.get(j) {
                Some(c) if c.is_ascii_digit() || *c == '.' || *c == '(' => break,
                _ => { self.next(); v /= 100.0; }
            }
        }
        Ok(v)
    }
    fn parse_primary(&mut self) -> Result<f64, String> {
        self.skip_ws();
        match self.peek() {
            Some('-') => {
                self.next();
                Ok(-self.parse_factor()?)
            }
            Some('+') => {
                self.next();
                self.parse_factor()
            }
            Some('(') => {
                self.next();
                let v = self.parse_expr()?;
                self.skip_ws();
                if self.next() != Some(')') {
                    return Err("expected )".into());
                }
                Ok(v)
            }
            Some(c) if c.is_ascii_digit() || c == '.' => {
                let mut s = String::new();
                while match self.peek() {
                    Some(c) if c.is_ascii_digit() || c == '.' => true,
                    Some(',') => matches!(self.chars.get(self.pos + 1), Some(d) if d.is_ascii_digit()),
                    _ => false,
                } {
                    let c = self.next().unwrap();
                    if c != ',' { s.push(c); }
                }
                if matches!(self.peek(), Some('e') | Some('E')) {
                    let save_pos = self.pos;
                    let save_len = s.len();
                    s.push(self.next().unwrap());
                    if matches!(self.peek(), Some('+') | Some('-')) { s.push(self.next().unwrap()); }
                    let mut exp_digits = false;
                    while matches!(self.peek(), Some(c) if c.is_ascii_digit()) {
                        exp_digits = true;
                        s.push(self.next().unwrap());
                    }
                    if !exp_digits {
                        self.pos = save_pos;
                        s.truncate(save_len);
                    }
                }
                s.parse::<f64>().map_err(|_| format!("bad number {}", s))
            }
            Some(c) if c.is_alphabetic() || c == '_' => {
                let mut name = String::new();
                while matches!(self.peek(), Some(c) if c.is_alphanumeric() || c == '_') {
                    name.push(self.next().unwrap());
                }
                self.skip_ws();
                if self.peek() == Some('(') {
                    self.next();
                    let mut fargs: Vec<f64> = Vec::new();
                    loop {
                        fargs.push(self.parse_expr()?);
                        self.skip_ws();
                        match self.next() {
                            Some(',') => continue,
                            Some(')') => break,
                            _ => return Err("expected , or ) in function call".into()),
                        }
                    }
                    let a = |i: usize| -> Result<f64, String> {
                        fargs.get(i).cloned().ok_or_else(|| format!("{}() missing argument {}", name, i + 1))
                    };
                    match name.to_lowercase().as_str() {
                        "abs" => Ok(a(0)?.abs()),
                        "min" => Ok(fargs.iter().cloned().fold(f64::INFINITY, f64::min)),
                        "max" => Ok(fargs.iter().cloned().fold(f64::NEG_INFINITY, f64::max)),
                        "sqrt" => {
                            let v = a(0)?;
                            if v < 0.0 {
                                return Err("sqrt of negative".into());
                            }
                            Ok(v.sqrt())
                        }
                        "pow" => Ok(a(0)?.powf(a(1)?)),
                        "round" => {
                            let v = a(0)?;
                            if fargs.len() > 1 {
                                let m = 10f64.powf(a(1)?);
                                Ok((v * m).round() / m)
                            } else {
                                Ok(v.round())
                            }
                        }
                        "floor" => Ok(a(0)?.floor()),
                        "ceil" => Ok(a(0)?.ceil()),
                        "log" | "ln" => {
                            let v = a(0)?;
                            if v <= 0.0 {
                                return Err("log of non-positive".into());
                            }
                            Ok(v.ln())
                        }
                        "log10" => {
                            let v = a(0)?;
                            if v <= 0.0 {
                                return Err("log10 of non-positive".into());
                            }
                            Ok(v.log10())
                        }
                        "exp" => Ok(a(0)?.exp()),
                        "sign" => {
                            let v = a(0)?;
                            Ok(if v > 0.0 { 1.0 } else if v < 0.0 { -1.0 } else { 0.0 })
                        }
                        _ => Err(format!("unknown function {}", name)),
                    }
                } else {
                    match name.to_lowercase().as_str() {
                        "pi" => Ok(std::f64::consts::PI),
                        "e" => Ok(std::f64::consts::E),
                        _ => Err(format!("unknown identifier {}", name)),
                    }
                }
            }
            other => Err(format!("unexpected character {:?}", other)),
        }
    }
}
fn clamp_num(n: f64) -> Result<f64, String> {
    if !n.is_finite() {
        return Err("Result is not a finite number".into());
    }
    if n.abs() > 1e15 {
        return Err("Result out of safe range".into());
    }
    Ok(n)
}

fn fmt_num(n: f64) -> String {
    let s = format!("{:.2}", n);
    let (neg, s) = if let Some(rest) = s.strip_prefix('-') {
        (true, rest.to_string())
    } else {
        (false, s)
    };
    let (int_part, frac_part) = match s.split_once('.') {
        Some((i, f)) => (i.to_string(), f.trim_end_matches('0').to_string()),
        None => (s.clone(), String::new()),
    };
    let mut grouped = String::new();
    for (i, c) in int_part.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(c);
    }
    let grouped: String = grouped.chars().rev().collect();
    let mut out = if neg { "-".to_string() } else { String::new() };
    out.push_str(&grouped);
    if !frac_part.is_empty() {
        out.push('.');
        out.push_str(&frac_part);
    }
    out
}

fn eval_expression(expr: &str) -> Result<f64, String> {
    if expr.trim().is_empty() {
        return Err("Empty expression".into());
    }
    if expr.chars().count() > 200 {
        return Err("Expression too long".into());
    }
    let mut p = ExprParser { chars: expr.chars().collect(), pos: 0 };
    let v = p.parse_expr()?;
    p.skip_ws();
    if p.pos != p.chars.len() {
        return Err(format!("unexpected trailing input at position {}", p.pos));
    }
    clamp_num(v)
}

fn tool_calculate(args: &CalculateArgs) -> Value {
    let num = |o: &Option<f64>, name: &str| -> Result<f64, String> {
        o.filter(|v| *v != 0.0).ok_or_else(|| format!("{} is required (non-zero)", name))
    };
    let result: Result<(f64, String), String> = (|| {
        if let Some(formula) = args.formula.as_deref().filter(|s| !s.trim().is_empty()) {
            match formula {
                "pe" => {
                    let price = num(&args.price, "price")?;
                    let eps = num(&args.eps, "eps")?;
                    let v = clamp_num(price / eps)?;
                    Ok((v, format!("P/E = {} / {} = {}", fmt_num(price), fmt_num(eps), fmt_num(v))))
                }
                "pctChange" => {
                    let old = num(&args.old, "old")?;
                    let new = args.new.ok_or("new is required")?;
                    let v = clamp_num((new - old) / old.abs() * 100.0)?;
                    Ok((v, format!("% change = ({} - {}) / {} x 100 = {}%", fmt_num(new), fmt_num(old), fmt_num(old), fmt_num(v))))
                }
                "cagr" => {
                    let start = num(&args.start, "start")?;
                    let end = args.end.ok_or("end is required")?;
                    let years = num(&args.years, "years")?;
                    if end <= 0.0 || start <= 0.0 {
                        return Err("cagr requires positive start and end".into());
                    }
                    let v = clamp_num(((end / start).powf(1.0 / years) - 1.0) * 100.0)?;
                    Ok((v, format!("CAGR = ({}/{})^(1/{}) - 1 = {}%", fmt_num(end), fmt_num(start), fmt_num(years), fmt_num(v))))
                }
                "margin" => {
                    let revenue = num(&args.revenue, "revenue")?;
                    let profit = args.profit.ok_or("profit is required")?;
                    let v = clamp_num(profit / revenue * 100.0)?;
                    Ok((v, format!("Margin = {} / {} x 100 = {}%", fmt_num(profit), fmt_num(revenue), fmt_num(v))))
                }
                "ratio" => {
                    let a = args.a.ok_or("a is required")?;
                    let b = num(&args.b, "b")?;
                    let v = clamp_num(a / b)?;
                    Ok((v, format!("Ratio = {} / {} = {}", fmt_num(a), fmt_num(b), fmt_num(v))))
                }
                _ => Err("Unknown formula".into()),
            }
        } else if let Some(expr) = args.expression.as_deref().filter(|s| !s.trim().is_empty()) {
            let v = eval_expression(expr)?;
            Ok((v, format!("{} = {}", expr, fmt_num(v))))
        } else {
            Err("Provide either expression or formula with inputs".into())
        }
    })();
    match result {
        Ok((v, label)) => json!({"ok": true, "value": (v * 1e6).round() / 1e6, "display": label}),
        Err(e) => json!({"ok": false, "error": e}),
    }
}
fn percentile_sorted(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let rank = p * (sorted.len() - 1) as f64;
    let lo = rank.floor() as usize;
    let hi = (lo + 1).min(sorted.len() - 1);
    let frac = rank - lo as f64;
    sorted[lo] * (1.0 - frac) + sorted[hi] * frac
}

fn sim_stats(mut vals: Vec<f64>, start: f64) -> Value {
    if vals.is_empty() {
        return json!({});
    }
    vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = vals.len() as f64;
    let mean = vals.iter().sum::<f64>() / n;
    let var = vals.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / n;
    let p = |q: f64| percentile_sorted(&vals, q);
    let prob_above = vals.iter().filter(|v| **v > start).count() as f64 / n;
    json!({
        "mean": round2(mean), "median": round2(p(0.5)), "p5": round2(p(0.05)), "p25": round2(p(0.25)), "p50": round2(p(0.5)),
        "p75": round2(p(0.75)), "p95": round2(p(0.95)), "stdDev": round2(var.sqrt()), "probAboveStart": prob_above,
    })
}

async fn tool_simulate_stock(args: &SimulateArgs) -> Value {
    let ticker = args.ticker.trim();
    if ticker.is_empty() {
        return err_json("ticker is required");
    }
    let quote = crate::yahoo::get_quote(ticker).await;
    let mut price = args.current_price.unwrap_or(0.0);
    if price <= 0.0 {
        price = quote.as_ref().and_then(|q| q.get("price")).and_then(|v| v.as_f64()).unwrap_or(0.0);
    }
    if price <= 0.0 {
        return err_json(format!("could not determine a live price for {}", ticker));
    }
    let currency = args
        .currency
        .clone()
        .filter(|s| !s.is_empty())
        .or_else(|| quote.as_ref().and_then(|q| q.get("currency")).and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| "USD".to_string());
    let points = crate::yahoo::get_chart(ticker, "1y", "1d").await;
    let closes: Vec<f64> = points
        .iter()
        .filter_map(|p| p.get("close").and_then(|v| v.as_f64()))
        .filter(|v| *v > 0.0)
        .collect();
    let (drift, vol_daily) = if closes.len() >= 10 {
        let rets: Vec<f64> = closes.windows(2).map(|w| (w[1] / w[0]).ln()).collect();
        let m = rets.iter().sum::<f64>() / rets.len() as f64;
        let var = rets.iter().map(|r| (r - m).powi(2)).sum::<f64>() / rets.len() as f64;
        (m, var.sqrt().max(0.001))
    } else {
        (0.0, 0.02)
    };
    // Monte Carlo paths: stochastic-rs GBM sampler (SIMD normals).
    // drift/vol_daily are per-trading-day log-return moments from 1Y closes;
    // the sampler works in annualized terms over t = 90/252 years, dt = 1/252.
    let gbm = stochastic_rs_stochastic::diffusion::gbm::Gbm::<f64, stochastic_rs_stochastic::simd_rng::Unseeded>::new(
        drift * 252.0,
        vol_daily * 252.0f64.sqrt(),
        91,
        Some(price),
        Some(90.0 / 252.0),
        stochastic_rs_stochastic::simd_rng::Unseeded,
    );
    let sims = 2000usize;
    let mut at30: Vec<f64> = Vec::with_capacity(sims);
    let mut at60: Vec<f64> = Vec::with_capacity(sims);
    let mut at90: Vec<f64> = Vec::with_capacity(sims);
    for _ in 0..sims {
        let path = gbm.sample();
        at30.push(path[30]);
        at60.push(path[60]);
        at90.push(path[90]);
    }
    let proj = |vals: Vec<f64>, d: usize| -> Value {
        let st = sim_stats(vals, price);
        let getf = |k: &str| st.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
        json!({
            "days": d, "mean": getf("mean"), "median": getf("median"), "mid": getf("median"),
            "low": getf("p5"), "high": getf("p95"),
            "p5": getf("p5"), "p25": getf("p25"), "p50": getf("p50"), "p75": getf("p75"), "p95": getf("p95"),
            "stdDev": getf("stdDev"), "probAboveStart": (getf("probAboveStart") * 1000.0).round() / 10.0,
        })
    };
    let p30 = proj(at30, 30);
    let p60 = proj(at60, 60);
    let p90 = proj(at90, 90);
    let median90 = p90.get("median").and_then(|v| v.as_f64()).unwrap_or(price);
    let expected90 = (median90 / price - 1.0) * 100.0;
    let prob90 = p90.get("probAboveStart").and_then(|v| v.as_f64()).unwrap_or(50.0);
    let momentum30 = if closes.len() > 30 && closes[closes.len() - 31] > 0.0 {
        (closes[closes.len() - 1] / closes[closes.len() - 31] - 1.0) * 100.0
    } else {
        0.0
    };
    let recent: Vec<f64> = closes.iter().rev().take(90).cloned().collect();
    let support = recent.iter().cloned().fold(f64::INFINITY, f64::min);
    let resistance = recent.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let headlines_text = args.news_headlines.clone().unwrap_or_default().join(" ");
    let sentiment_text = format!("{} {}", args.sentiment.clone().unwrap_or_default(), headlines_text).to_lowercase();
    let (mut bull, mut bear) = (0, 0);
    for w in ["surge", "rally", "beat", "upgrade", "buy", "strong", "growth", "record", "bullish", "outperform", "positive", "gain", "rise", "soar", "breakout"] {
        if sentiment_text.contains(w) {
            bull += 1;
        }
    }
    for w in ["crash", "drop", "fall", "downgrade", "sell", "weak", "loss", "bearish", "underperform", "negative", "decline", "slump", "miss", "cut", "risk", "correction", "pullback"] {
        if sentiment_text.contains(w) {
            bear += 1;
        }
    }
    let sentiment_label = if bull + bear == 0 {
        "Neutral"
    } else if bull > bear * 2 {
        "Bullish"
    } else if bear > bull * 2 {
        "Bearish"
    } else {
        "Mixed"
    };
    let pe_val = args.pe.unwrap_or(0.0);
    let mut verdict_score: i32 = 0;
    let mut verdict_factors: Vec<String> = Vec::new();
    if expected90 > 3.0 {
        verdict_score += 2;
        verdict_factors.push(format!("90-day median expected return {:+.1}%", expected90));
    } else if expected90 < -3.0 {
        verdict_score -= 2;
        verdict_factors.push(format!("90-day median expected return {:+.1}%", expected90));
    }
    if prob90 > 58.0 {
        verdict_score += 1;
        verdict_factors.push(format!("probability above today's price {:.0}%", prob90));
    } else if prob90 < 42.0 {
        verdict_score -= 1;
        verdict_factors.push(format!("probability above today's price {:.0}%", prob90));
    }
    if momentum30 > 5.0 {
        verdict_score += 1;
        verdict_factors.push(format!("30-day momentum {:+.1}%", momentum30));
    } else if momentum30 < -5.0 {
        verdict_score -= 1;
        verdict_factors.push(format!("30-day momentum {:+.1}%", momentum30));
    }
    match sentiment_label {
        "Bullish" => {
            verdict_score += 1;
            verdict_factors.push("news sentiment bullish".into());
        }
        "Bearish" => {
            verdict_score -= 1;
            verdict_factors.push("news sentiment bearish".into());
        }
        _ => {}
    }
    if pe_val > 0.0 && pe_val <= 15.0 {
        verdict_score += 1;
        verdict_factors.push(format!("P/E {:.1} is not expensive", pe_val));
    } else if pe_val >= 40.0 {
        verdict_score -= 1;
        verdict_factors.push(format!("P/E {:.1} is expensive", pe_val));
    }
    if verdict_factors.is_empty() {
        verdict_factors.push("mixed signals across return, momentum and valuation".into());
    }
    let verdict = if verdict_score >= 3 {
        "BUY"
    } else if verdict_score <= -3 {
        "SELL"
    } else {
        "HOLD"
    };
    let r2 = |v: f64| (v * 100.0).round() / 100.0;
    let vol_ann = vol_daily * 252.0f64.sqrt() * 100.0;
    json!({
        "ticker": ticker, "currentPrice": if price.abs() >= 0.01 { round2(price) } else { price }, "currency": currency,
        "projections": [p30, p60, p90],
        "risk": {
            "expectedReturn90Pct": r2(expected90), "probAboveStart90Pct": r2(prob90),
            "volatilityPctAnnualized": r2(vol_ann),
            "momentum30Pct": r2(momentum30),
            "support": if support.is_finite() { json!(round2(support)) } else { Value::Null },
            "resistance": if resistance.is_finite() { json!(round2(resistance)) } else { Value::Null },
        },
        "sentiment": {"label": sentiment_label, "bullishHits": bull, "bearishHits": bear},
        "inputs": {"pe": args.pe, "eps": args.eps, "beta": args.beta, "dividendYield": args.dividend_yield},
        "verdict": verdict,
        "verdictFactors": verdict_factors,
        "summary": format!("Monte Carlo (2000 GBM paths, vol {:.1}%/yr from 1Y history): median 90-day price {:.2} ({:+.1}%), probability above today's price {:.0}%. Verdict: {}.", vol_ann, median90, expected90, prob90, verdict),
    })
}

fn csv_summary(content: &str, delimiter: u8) -> String {
    let mut rdr = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .trim(csv::Trim::All)
        .delimiter(delimiter)
        .from_reader(content.as_bytes());
    let headers: Vec<String> = match rdr.headers() {
        Ok(h) => h.iter().map(|x| x.trim().to_string()).collect(),
        Err(_) => return "Empty file".to_string(),
    };
    if headers.is_empty() {
        return "Empty file".to_string();
    }
    let rows: Vec<Vec<String>> = rdr
        .records()
        .flatten()
        .map(|r| r.iter().map(|x| x.trim().to_string()).collect())
        .collect();
    let mut s = format!("CSV: {} columns, {} rows.\nColumns: {}\n", headers.len(), rows.len(), headers.join(", "));
    let clean_num = |t: &str| -> Option<f64> {
        let cleaned: String = t.chars().filter(|c| !matches!(c, '\u{20b9}' | '$' | '\u{20ac}' | '\u{a3}' | '\u{a5}' | ',')).collect();
        cleaned.trim().parse::<f64>().ok()
    };
    for (ci, h) in headers.iter().enumerate() {
        let vals: Vec<f64> = rows.iter().filter_map(|r| r.get(ci)).filter_map(|c| clean_num(c)).collect();
        if vals.len() > rows.len() / 2 && !vals.is_empty() {
            let min = vals.iter().cloned().fold(f64::INFINITY, f64::min);
            let max = vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
            let avg = vals.iter().sum::<f64>() / vals.len() as f64;
            s.push_str(&format!("{}: min={}, max={}, avg={:.2}\n", h, min, max, avg));
        }
    }
    s.push_str(&format!("\nFirst rows:\n| {} |\n| {} |\n", headers.join(" | "), vec!["---"; headers.len()].join(" | ")));
    for row in rows.iter().take(5) {
        s.push_str(&format!("| {} |\n", row.join(" | ")));
    }
    s
}

fn json_summary(content: &str) -> String {
    let Ok(data) = serde_json::from_str::<Value>(content) else {
        return trim(content, 5000);
    };
    match &data {
        Value::Array(items) => {
            let mut s = format!("JSON array: {} items.\n", items.len());
            if let Some(first) = items.first().and_then(|v| v.as_object()) {
                let keys: Vec<&String> = first.keys().collect();
                s.push_str(&format!("Fields: {}\n", keys.iter().map(|k| k.as_str()).collect::<Vec<_>>().join(", ")));
                for k in &keys {
                    let vals: Vec<f64> = items.iter().filter_map(|it| it.get(*k)).filter_map(|v| v.as_f64()).collect();
                    if vals.len() > items.len() / 2 && !vals.is_empty() {
                        let min = vals.iter().cloned().fold(f64::INFINITY, f64::min);
                        let max = vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
                        let avg = vals.iter().sum::<f64>() / vals.len() as f64;
                        s.push_str(&format!("{}: min={}, max={}, avg={:.2}\n", k, min, max, avg));
                    }
                }
            }
            let first3: Vec<Value> = items.iter().take(3).cloned().collect();
            s.push_str(&format!("\nFirst items:\n{}", serde_json::to_string_pretty(&first3).unwrap_or_default()));
            s
        }
        Value::Object(map) => format!("JSON object with {} fields: {}\n{}", map.len(), map.keys().cloned().collect::<Vec<_>>().join(", "), trim(&serde_json::to_string_pretty(&data).unwrap_or_default(), 3000)),
        other => format!("JSON value: {}", other),
    }
}

fn tool_analyze_uploaded_file<R: tauri::Runtime>(app: &Option<AppHandle<R>>, file_id: &str, query: &str) -> Value {
    with_conn(app, |conn| {
        let row = conn
            .query_row(
                "SELECT id, original_name, mime_type, size_bytes, content, summary FROM uploaded_files WHERE id = ?1",
                params![file_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((id, name, mime, size, content, summary)) = row else {
            return Ok(err_json("File not found"));
        };
        let lower = name.to_lowercase();
        let structured = if lower.ends_with(".csv") || lower.ends_with(".tsv") {
            csv_summary(&content, if lower.ends_with(".tsv") { b'\t' } else { b',' })
        } else if lower.ends_with(".json") {
            json_summary(&content)
        } else {
            String::new()
        };
        let truncated = content.chars().count() > 30000;
        let body: String = content.chars().take(30000).collect();
        Ok(json!({
            "file_id": id, "name": name, "mime": mime, "size_bytes": size, "query": query,
            "content": if truncated { format!("{}\n\n... [truncated]", body) } else { body },
            "truncated": truncated, "summary": summary,
            "structured_analysis": if structured.is_empty() { Value::Null } else { json!(structured) },
        }))
    })
}
fn tool_get_settings<R: tauri::Runtime>(app: &Option<AppHandle<R>>) -> Value {
    with_conn(app, |conn| {
        let selected_provider = scoped_setting(conn, "selectedProvider").unwrap_or_else(|| "openai".into());
        let selected_model = scoped_setting(conn, "selectedModel").unwrap_or_else(|| "gpt-4o".into());
        let custom_base_url = scoped_setting(conn, "customBaseUrl").unwrap_or_default();
        let mut stmt = conn.prepare("SELECT id, name, api_key_encrypted, models FROM providers").map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut providers = Vec::new();
        for row in rows.flatten() {
            let count = serde_json::from_str::<Value>(&row.3).ok().and_then(|v| v.as_array().map(|a| a.len())).unwrap_or(0);
            providers.push(json!({"id": row.0, "name": row.1, "has_key": !row.2.is_empty(), "models_count": count}));
        }
        Ok(json!({
            "selected_provider": selected_provider, "selected_model": selected_model,
            "access_mode": "byok", "custom_base_url": custom_base_url,
            "available_providers": providers,
        }))
    })
}

fn tool_update_settings<R: tauri::Runtime>(app: &Option<AppHandle<R>>, key: &str, value: &str) -> Value {
    with_conn(app, |conn| {
        let valid = ["selectedProvider", "selectedModel", "customBaseUrl"];
        if !valid.contains(&key) {
            return Ok(err_json(format!("Invalid setting key. Valid: {}", valid.join(", "))));
        }
        if key == "selectedProvider" {
            let exists: Option<i64> = conn
                .query_row("SELECT COUNT(*) FROM providers WHERE id = ?1", params![value], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            if exists.unwrap_or(0) == 0 {
                return Ok(err_json(format!("Unknown provider {}", value)));
            }
        }
        set_scoped_setting(conn, key, value)?;
        Ok(json!({"success": true, "message": format!("Updated {} to {}", key, value)}))
    })
}

fn tool_get_conversation_history<R: tauri::Runtime>(app: &Option<AppHandle<R>>, args: &HistoryArgs) -> Value {
    with_conn(app, |conn| {
        match args.action.as_str() {
            "list" => {
                let limit = args.limit.unwrap_or(10.0).clamp(1.0, 50.0) as i64;
                let mut stmt = conn
                    .prepare("SELECT id, title, created_at, mode FROM conversations ORDER BY updated_at DESC LIMIT ?1")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![limit], |r| {
                        Ok(json!({"id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?, "date": r.get::<_, String>(2)?, "mode": r.get::<_, String>(3)?}))
                    })
                    .map_err(|e| e.to_string())?;
                let convs: Vec<Value> = rows.flatten().collect();
                Ok(json!({"conversations": convs}))
            }
            "search" => {
                let Some(q) = args.query.clone().filter(|s| !s.trim().is_empty()) else {
                    return Ok(err_json("query is required for search"));
                };
                let fts = fts_query(&q);
                if fts.is_empty() {
                    return Ok(json!({"conversations": []}));
                }
                let mut stmt = conn
                    .prepare("SELECT DISTINCT c.id, c.title, c.created_at FROM conversations c JOIN messages m ON m.conversation_id = c.id JOIN messages_fts f ON f.rowid = m.rowid WHERE messages_fts MATCH ?1 ORDER BY c.updated_at DESC LIMIT 10")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![fts], |r| {
                        Ok(json!({"id": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?, "date": r.get::<_, String>(2)?}))
                    })
                    .map_err(|e| e.to_string())?;
                let convs: Vec<Value> = rows.flatten().collect();
                Ok(json!({"conversations": convs}))
            }
            "get" => {
                let Some(cid) = args.conversation_id.clone().filter(|s| !s.is_empty()) else {
                    return Ok(err_json("conversation_id is required for get"));
                };
                let title: Option<String> = conn
                    .query_row("SELECT title FROM conversations WHERE id = ?1", params![cid], |r| r.get(0))
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some(title) = title else {
                    return Ok(err_json("Conversation not found"));
                };
                let mut stmt = conn
                    .prepare("SELECT role, content, created_at FROM messages WHERE conversation_id = ?1 ORDER BY created_at ASC, rowid ASC")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![cid], |r| {
                        Ok(json!({
                            "role": r.get::<_, String>(0)?,
                            "content": trim(&r.get::<_, String>(1)?, 500),
                            "date": r.get::<_, String>(2)?,
                        }))
                    })
                    .map_err(|e| e.to_string())?;
                let mut msgs: Vec<Value> = rows.flatten().collect();
                let start = msgs.len().saturating_sub(20);
                msgs = msgs.split_off(start);
                Ok(json!({"title": title, "messages": msgs}))
            }
            _ => Ok(err_json("Invalid action. Use list, search, or get")),
        }
    })
}
async fn tool_get_portfolio<R: tauri::Runtime>(app: &Option<AppHandle<R>>, action: &str, holding_id: Option<&str>) -> Value {
    if action == "transactions" {
        return with_conn(app, |conn| {
            let Some(hid) = holding_id.filter(|s| !s.is_empty()) else {
                return Ok(err_json("holding_id is required for transactions"));
            };
            let mut stmt = conn
                .prepare("SELECT id, holding_id, type, quantity, price, fees, date FROM transactions WHERE holding_id = ?1 ORDER BY date DESC")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![hid], |r| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?, "holding_id": r.get::<_, String>(1)?,
                        "type": r.get::<_, String>(2)?, "quantity": r.get::<_, f64>(3)?,
                        "price": r.get::<_, f64>(4)?, "fees": r.get::<_, f64>(5)?, "date": r.get::<_, String>(6)?,
                    }))
                })
                .map_err(|e| e.to_string())?;
            let txs: Vec<Value> = rows.flatten().collect();
            Ok(json!({"transactions": txs}))
        });
    }
    // Phase 1: holdings under a brief lock (no await while held).
    let hv = with_conn(app, |conn| {
        let Some(user_id) = crate::session_user_id(conn) else {
            return Ok(err_json("Must be logged in to access portfolio"));
        };
        let mut stmt = conn
            .prepare("SELECT id, ticker, asset_type, quantity, avg_buy_price, currency FROM holdings WHERE user_id = ?1 ORDER BY created_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![user_id], |r| {
                Ok(json!({
                    "id": r.get::<_, String>(0)?, "ticker": r.get::<_, String>(1)?,
                    "asset_type": r.get::<_, String>(2)?, "quantity": r.get::<_, f64>(3)?,
                    "avg_buy_price": r.get::<_, f64>(4)?, "currency": r.get::<_, String>(5)?,
                }))
            })
            .map_err(|e| e.to_string())?;
        Ok(json!(rows.flatten().collect::<Vec<Value>>()))
    });
    if hv.get("error").is_some() {
        return hv;
    }
    let holdings: Vec<Value> = hv.as_array().cloned().unwrap_or_default();
    if action == "summary" {
        let total_value: f64 = holdings
            .iter()
            .map(|h| {
                h.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0)
                    * h.get("avg_buy_price").and_then(|v| v.as_f64()).unwrap_or(0.0)
            })
            .sum();
        return json!({
            "total_value": total_value, "total_cost": total_value, "total_pnl": 0.0,
            "holdings_count": holdings.len(),
            "note": "Summary uses stored average cost; use action holdings for live-priced values.",
        });
    }
    if holdings.is_empty() {
        return json!({"holdings": [], "message": "No holdings yet. Add your first stock or crypto to start tracking."});
    }
    // Phase 2: live prices concurrently (lock not held).
    let mut set = tokio::task::JoinSet::new();
    for h in &holdings {
        let ticker = h.get("ticker").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let asset_type = h.get("asset_type").and_then(|v| v.as_str()).unwrap_or("stock").to_string();
        set.spawn(async move {
            let sym = if asset_type == "crypto" && !ticker.ends_with("-USD") && !ticker.contains('-') {
                format!("{}-USD", ticker)
            } else {
                ticker.clone()
            };
            let q = crate::yahoo::get_quote(&sym).await;
            (ticker, q)
        });
    }
    let mut prices: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    while let Some(res) = set.join_next().await {
        if let Ok((ticker, Some(q))) = res {
            prices.insert(ticker, q);
        }
    }
    // Phase 3: enrich.
    let mut enriched: Vec<Value> = Vec::new();
    let (mut total_value, mut total_cost) = (0.0, 0.0);
    for h in &holdings {
        let ticker = h.get("ticker").and_then(|v| v.as_str()).unwrap_or("");
        let qty = h.get("quantity").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let avg = h.get("avg_buy_price").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let q = prices.get(ticker);
        let current = q.and_then(|x| x.get("price")).and_then(|v| v.as_f64()).unwrap_or(avg);
        let market_value = qty * current;
        let cost = qty * avg;
        total_value += market_value;
        total_cost += cost;
        let pnl = market_value - cost;
        enriched.push(json!({
            "id": h.get("id"), "ticker": ticker, "asset_type": h.get("asset_type"),
            "quantity": qty, "avg_buy_price": avg, "current_price": current,
            "currency": q.and_then(|x| x.get("currency")).cloned().unwrap_or_else(|| h.get("currency").cloned().unwrap_or(json!("USD"))),
            "market_value": market_value, "unrealized_pnl": pnl,
            "pnl_percent": if cost > 0.0 { pnl / cost * 100.0 } else { 0.0 },
            "day_change": q.and_then(|x| x.get("change")).cloned().unwrap_or(json!(0)),
            "day_change_percent": q.and_then(|x| x.get("changePercent")).cloned().unwrap_or(json!(0)),
        }));
    }
    json!({
        "total_value": total_value, "total_cost": total_cost,
        "total_pnl": total_value - total_cost, "holdings": enriched,
    })
}
fn tool_manage_holding<R: tauri::Runtime>(app: &Option<AppHandle<R>>, args: &ManageHoldingArgs) -> Value {
    with_conn(app, |conn| {
        let Some(user_id) = crate::session_user_id(conn) else {
            return Ok(err_json("Must be logged in to manage holdings"));
        };
        match args.action.as_str() {
            "add" => {
                let ticker = args.ticker.clone().unwrap_or_default().to_uppercase();
                let qty = args.quantity.unwrap_or(0.0);
                let price = args.price.unwrap_or(0.0);
                if ticker.is_empty() {
                    return Ok(err_json("Ticker is required"));
                }
                if qty <= 0.0 {
                    return Ok(err_json("Quantity must be positive"));
                }
                if price <= 0.0 {
                    return Ok(err_json("Price must be positive"));
                }
                let asset_type = args.asset_type.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| "stock".into());
                let id = uid();
                conn.execute(
                    "INSERT INTO holdings (id, user_id, ticker, asset_type, quantity, avg_buy_price, currency) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'USD')",
                    params![id, user_id, ticker, asset_type, qty, price],
                )
                .map_err(|e| e.to_string())?;
                Ok(json!({"success": true, "holding_id": id, "message": format!("Added {} {} at {}", qty, ticker, price)}))
            }
            "update" => {
                let Some(hid) = args.holding_id.clone().filter(|s| !s.is_empty()) else {
                    return Ok(err_json("holding_id is required"));
                };
                if let Some(q) = args.quantity {
                    conn.execute("UPDATE holdings SET quantity = ?1, updated_at = datetime('now') WHERE id = ?2", params![q, hid]).map_err(|e| e.to_string())?;
                }
                if let Some(p) = args.price {
                    conn.execute("UPDATE holdings SET avg_buy_price = ?1, updated_at = datetime('now') WHERE id = ?2", params![p, hid]).map_err(|e| e.to_string())?;
                }
                Ok(json!({"success": true, "message": "Holding updated"}))
            }
            "remove" => {
                let Some(hid) = args.holding_id.clone().filter(|s| !s.is_empty()) else {
                    return Ok(err_json("holding_id is required"));
                };
                conn.execute("DELETE FROM holdings WHERE id = ?1", params![hid]).map_err(|e| e.to_string())?;
                Ok(json!({"success": true, "message": "Holding removed"}))
            }
            _ => Ok(err_json("Invalid action. Use add, update, or remove")),
        }
    })
}

type AgentRow = (String, String, String, String, String, i64);
const AGENT_COLS: &str = "id, name, description, system_prompt, tools, is_default";

fn agent_row_to_json(row: &AgentRow, active_id: &str) -> Value {
    let tools: Value = serde_json::from_str(&row.4).unwrap_or(json!([]));
    json!({
        "id": row.0, "name": row.1, "description": row.2, "system_prompt": row.3,
        "tools": tools, "is_default": row.5 != 0, "active": row.0 == active_id,
    })
}

fn find_agent(conn: &Connection, id: Option<&str>, name: Option<&str>) -> Result<Option<AgentRow>, String> {
    let row = |r: &rusqlite::Row| -> Result<AgentRow, rusqlite::Error> {
        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
    };
    if let Some(id) = id.filter(|s| !s.is_empty()) {
        return conn
            .query_row(&format!("SELECT {} FROM agents WHERE id = ?1", AGENT_COLS), params![id], row)
            .optional()
            .map_err(|e| e.to_string());
    }
    if let Some(name) = name.filter(|s| !s.is_empty()) {
        return conn
            .query_row(&format!("SELECT {} FROM agents WHERE lower(name) = lower(?1)", AGENT_COLS), params![name], row)
            .optional()
            .map_err(|e| e.to_string());
    }
    Ok(None)
}

fn tool_manage_agent<R: tauri::Runtime>(app: &Option<AppHandle<R>>, args: &ManageAgentArgs) -> Value {
    with_conn(app, |conn| {
        let active_id = crate::db_setting(conn, "active_agent_id").unwrap_or_default();
        match args.action.as_str() {
            "list" => {
                let mut stmt = conn
                    .prepare(&format!("SELECT {} FROM agents ORDER BY is_default DESC, created_at ASC", AGENT_COLS))
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, i64>(5)?,
                        ))
                    })
                    .map_err(|e| e.to_string())?;
                let agents: Vec<Value> = rows.flatten().map(|r| agent_row_to_json(&r, &active_id)).collect();
                Ok(json!({"agents": agents}))
            }
            "get" => match find_agent(conn, args.id.as_deref(), args.name.as_deref())? {
                Some(r) => Ok(agent_row_to_json(&r, &active_id)),
                None => Ok(err_json("Agent not found")),
            },
            "create" => {
                let (Some(name), Some(prompt)) = (
                    args.name.clone().filter(|s| !s.is_empty()),
                    args.system_prompt.clone().filter(|s| !s.is_empty()),
                ) else {
                    return Ok(err_json("Both name and system_prompt are required to create an agent"));
                };
                let id = uid();
                let tools_json = json!(args.tools.clone().unwrap_or_default()).to_string();
                conn.execute(
                    "INSERT INTO agents (id, name, description, system_prompt, tools, is_default) VALUES (?1, ?2, ?3, ?4, ?5, 0)",
                    params![id, name, args.description.clone().unwrap_or_default(), prompt, tools_json],
                )
                .map_err(|e| e.to_string())?;
                Ok(json!({"success": true, "agent": {"id": id, "name": name}, "message": "Agent created. Tell the user they can open Agent Creator to edit it visually."}))
            }
            "update" => {
                let Some(r) = find_agent(conn, args.id.as_deref(), args.name.as_deref())? else {
                    return Ok(err_json("Agent not found"));
                };
                if let Some(n) = args.name.clone().filter(|s| !s.is_empty()) {
                    let _ = conn.execute("UPDATE agents SET name = ?1 WHERE id = ?2", params![n, r.0]);
                }
                if let Some(d) = &args.description {
                    let _ = conn.execute("UPDATE agents SET description = ?1 WHERE id = ?2", params![d, r.0]);
                }
                if let Some(p) = &args.system_prompt {
                    let _ = conn.execute("UPDATE agents SET system_prompt = ?1 WHERE id = ?2", params![p, r.0]);
                }
                if let Some(t) = &args.tools {
                    let _ = conn.execute("UPDATE agents SET tools = ?1 WHERE id = ?2", params![json!(t).to_string(), r.0]);
                }
                let _ = conn.execute("UPDATE agents SET updated_at = datetime('now') WHERE id = ?1", params![r.0]);
                Ok(json!({"success": true, "agent": {"id": r.0, "name": r.1}, "message": format!("Updated agent {}.", r.1)}))
            }
            "delete" => {
                let Some(r) = find_agent(conn, args.id.as_deref(), args.name.as_deref())? else {
                    return Ok(err_json("Agent not found"));
                };
                if r.5 != 0 {
                    return Ok(json!({"success": false, "message": "Cannot delete the default agent."}));
                }
                conn.execute("DELETE FROM agents WHERE id = ?1", params![r.0]).map_err(|e| e.to_string())?;
                Ok(json!({"success": true, "message": format!("Deleted {}.", r.1)}))
            }
            "set_active" => {
                let Some(r) = find_agent(conn, args.id.as_deref(), args.name.as_deref())? else {
                    return Ok(err_json("Agent not found"));
                };
                crate::db_set_setting(conn, "active_agent_id", &r.0)?;
                Ok(json!({"success": true, "active_id": r.0, "name": r.1, "message": format!("{} is now the active agent.", r.1)}))
            }
            other => Ok(err_json(format!("Unknown action: {}", other))),
        }
    })
}
fn clean_benchmark_answer(a: &str) -> String {
    let mut s = a.to_string();
    for tag in ["think", "thinking", "thought", "reasoning"] {
        let open = format!("<{}", tag);
        let close = format!("</{}>", tag);
        loop {
            let lower = s.to_lowercase();
            if let Some(start) = lower.find(&open) {
                if let Some(end_rel) = lower[start..].find(&close) {
                    let end = start + end_rel + close.len();
                    s.replace_range(start..end, "");
                    continue;
                }
            }
            break;
        }
    }
    s.trim().to_string()
}

fn score_answer(answer: &str, question: &Value) -> (f64, f64, Vec<Value>) {
    let lower = answer.to_lowercase();
    // Parity with the Benchmark page scorer: rubric values may be a list of
    // alternatives (any match passes); very short tokens must match as
    // whole words so e.g. "ai" does not pass inside "said".
    let padded: String = {
        let mut p = String::from(" ");
        for c in lower.chars() {
            p.push(if c.is_ascii_alphanumeric() { c } else { ' ' });
        }
        p.push(' ');
        p
    };
    let matches_one = |s: &str| -> bool {
        let needle = s.to_lowercase();
        if needle.len() <= 3 && needle.chars().all(|c| c.is_ascii_alphanumeric()) {
            padded.contains(&format!(" {} ", needle))
        } else {
            lower.contains(&needle)
        }
    };
    let matches_text = |value: &Value| -> bool {
        match value {
            Value::Array(arr) => arr.iter().any(|v| v.as_str().map(matches_one).unwrap_or(false)),
            Value::String(s) => matches_one(s),
            _ => false,
        }
    };
    let mut total = 0.0f64;
    let mut max_score = 0.0f64;
    let mut details: Vec<Value> = Vec::new();
    let rubric = question.get("rubric").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    for rule in &rubric {
        let rtype = rule.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let points = rule.get("points").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let value = rule.get("value").cloned().unwrap_or(Value::Null);
        max_score += points;
        let mut earned = 0.0;
        match rtype {
            "must_contain" | "must_reason" => {
                if matches_text(&value) { earned = points; }
            }
            "must_not_contain" => {
                if !matches_text(&value) { earned = points; }
            }
            "must_calculate" => {
                if let Some(s) = value.as_str() {
                    let tol = rule.get("tolerance").and_then(|v| v.as_f64()).unwrap_or_else(|| match question.get("difficulty").and_then(|v| v.as_str()) { Some("L4") => 0.03, Some("L3") => 0.05, _ => 0.1 });
                    let cleaned: String = s.chars().filter(|c| !matches!(c, '~' | '$' | ',' | '%')).collect();
                    let num_val: Option<f64> = {
                        let mut num_s = String::new();
                        for c in cleaned.chars() {
                            if c.is_ascii_digit() || c == '.' || (c == '-' && num_s.is_empty()) {
                                num_s.push(c);
                            } else {
                                break;
                            }
                        }
                        num_s.parse::<f64>().ok()
                    };
                    let found = match num_val {
                        Some(expected) => {
                            let mut found = false;
                            let chars: Vec<char> = answer.chars().collect();
                            let mut idx = 0usize;
                            while idx < chars.len() {
                                let is_start = chars[idx].is_ascii_digit()
                                    || (chars[idx] == '-' && idx + 1 < chars.len() && chars[idx + 1].is_ascii_digit());
                                if !is_start { idx += 1; continue; }
                                let nstart = idx;
                                if chars[idx] == '-' { idx += 1; }
                                while idx < chars.len() && (chars[idx].is_ascii_digit() || chars[idx] == ',' || chars[idx] == '.') { idx += 1; }
                                let num_s: String = chars[nstart..idx].iter().filter(|c| **c != ',').collect();
                                let mut k = idx;
                                while k < chars.len() && chars[k] == ' ' { k += 1; }
                                let wstart = k;
                                while k < chars.len() && chars[k].is_ascii_alphabetic() { k += 1; }
                                let unit: String = chars[wstart..k].iter().collect::<String>().to_lowercase();
                                let factor = match unit.as_str() {
                                    "crore" => 1e7, "lakh" => 1e5, "million" => 1e6,
                                    "billion" => 1e9, "thousand" => 1e3, "k" => 1e3,
                                    _ => 1.0,
                                };
                                if let Ok(n) = num_s.parse::<f64>() {
                                    let scaled = n * factor;
                                    if (scaled - expected).abs() / expected.abs().max(1.0) <= tol { found = true; }
                                }
                            }
                            found
                        }
                        None => false,
                    };
                    if found || lower.contains(&s.to_lowercase()) {
                        earned = points;
                    }
                }
            }
            "min_length" => {
                if let Some(n) = value.as_f64() {
                    if (answer.chars().count() as f64) >= n {
                        earned = points;
                    }
                }
            }
            _ => {}
        }
        total += earned;
        details.push(json!({
            "description": rule.get("description").cloned().unwrap_or(Value::Null),
            "earned": earned, "possible": points, "passed": earned > 0.0,
        }));
    }
    (total, max_score, details)
}
async fn tool_run_benchmark<R: tauri::Runtime>(app: &Option<AppHandle<R>>, action: &str, limit: Option<f64>) -> Value {
    let questions_all: Vec<Value> = serde_json::from_str(BENCHMARK_QUESTIONS_JSON).unwrap_or_default();
    match action {
        "questions" => {
            let qs: Vec<Value> = questions_all
                .iter()
                .map(|q| {
                    json!({
                        "id": q.get("id"), "category": q.get("category"), "difficulty": q.get("difficulty"),
                        "question": trim(q.get("question").and_then(|v| v.as_str()).unwrap_or(""), 120),
                    })
                })
                .collect();
            return json!({"count": qs.len(), "questions": qs});
        }
        "runs" => {
            return with_conn(app, |conn| {
                let user_id = crate::session_user_id(conn);
                let sql = match &user_id {
                    Some(_) => "SELECT id, model_name, provider, correct, total_questions, accuracy, avg_response_time_ms, created_at FROM benchmark_runs WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 10",
                    None => "SELECT id, model_name, provider, correct, total_questions, accuracy, avg_response_time_ms, created_at FROM benchmark_runs ORDER BY created_at DESC LIMIT 10",
                };
                let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
                let map = |r: &rusqlite::Row| {
                    Ok(json!({
                        "id": r.get::<_, String>(0)?, "model": r.get::<_, String>(1)?, "provider": r.get::<_, String>(2)?,
                        "correct_points": r.get::<_, i64>(3)?, "questions": r.get::<_, i64>(4)?,
                        "zenith_score": (r.get::<_, f64>(5)? * 100.0).round() as i64,
                        "avg_response_ms": r.get::<_, i64>(6)?, "date": r.get::<_, String>(7)?,
                    }))
                };
                let runs: Vec<Value> = match &user_id {
                    Some(u) => stmt.query_map(params![u], map).map_err(|e| e.to_string())?.flatten().collect(),
                    None => stmt.query_map([], map).map_err(|e| e.to_string())?.flatten().collect(),
                };
                if runs.is_empty() {
                    return Ok(json!({"message": "No benchmark runs yet. Say run the benchmark to test your model."}));
                }
                Ok(json!({"runs": runs}))
            });
        }
        _ => {}
    }
    let Some(handle) = app.as_ref() else {
        return err_json("database unavailable");
    };
    let (pid, mdl, base, key) = {
        let state = handle.state::<crate::DbState>();
        let resolved = match state.0.lock() {
            Ok(c) => crate::llm::resolve_provider(&c, None, None),
            Err(e) => return err_json(e.to_string()),
        };
        resolved
    };
    if key.is_empty() && !matches!(pid.as_str(), "ollama" | "lmstudio") {
        return err_json("No API key for the selected provider. Add it in Settings.");
    }
    let total_q = questions_all.len().max(1);
    let lim = limit.map(|v| v as usize).unwrap_or(total_q).clamp(1, total_q);
    let questions: Vec<Value> = questions_all.iter().take(lim).cloned().collect();
    let mut results: Vec<Value> = Vec::new();
    for q in &questions {
        let t0 = std::time::Instant::now();
        let question_text = q.get("question").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let (answer, error_text) = {
            let mut ans = String::new();
            let mut err = String::new();
            let context_text = q.get("context").and_then(|v| v.as_str()).unwrap_or("");
            let base_user = if context_text.trim().is_empty() {
                question_text.clone()
            } else {
                format!("Use only the following source excerpt to answer.\n\nExcerpt:\n{}\n\nQuestion: {}", context_text, question_text)
            };
            for attempt in 0..2 {
                let user_content = if attempt == 0 {
                    base_user.clone()
                } else {
                    format!("{}\n\nAnswer directly: show brief steps, then give the final numeric answer clearly on its own line. Do not leave the answer empty.", base_user)
                };
                let messages = vec![
                    json!({"role": "system", "content": "You are a finance expert being evaluated on a rigorous benchmark. Answer with structured steps: state the formula/method, show each calculation step, then give the final numeric answer clearly (with units) on its own line. Be direct and factual; do not hedge with generic disclaimers. If the question has multiple parts, answer every part."}),
                    json!({"role": "user", "content": user_content}),
                ];
                match crate::llm::chat_complete_with(&pid, &mdl, &base, &key, messages, 0.3, 4096).await {
                    Ok(a) => {
                        let cleaned = clean_benchmark_answer(&a);
                        if !cleaned.is_empty() { ans = cleaned; err.clear(); break; }
                        err = "Model returned an empty answer".to_string();
                    }
                    Err(e) => { err = e; }
                }
            }
            (ans, err)
        };
        let (score, max_score, details) = score_answer(&answer, q);
        results.push(json!({
            "questionId": q.get("id"), "correct": max_score > 0.0 && score >= max_score * 0.7,
            "score": score, "maxScore": max_score, "responseTimeMs": t0.elapsed().as_millis() as i64,
            "category": q.get("category"), "difficulty": q.get("difficulty"),
            "answered": !answer.is_empty(), "answer": answer,
            "error": if error_text.is_empty() { Value::Null } else { json!(error_text) },
            "details": details,
        }));
    }
    let model_name = mdl.clone();
    let provider_id = pid.clone();
    let saved = with_conn(app, |conn| {
        let total_points: f64 = results.iter().map(|r| r.get("maxScore").and_then(|v| v.as_f64()).unwrap_or(0.0)).sum();
        let earned: f64 = results.iter().map(|r| r.get("score").and_then(|v| v.as_f64()).unwrap_or(0.0)).sum();
        let accuracy = if total_points > 0.0 { earned / total_points } else { 0.0 };
        let avg_ms = if results.is_empty() { 0.0 } else { results.iter().map(|r| r.get("responseTimeMs").and_then(|v| v.as_f64()).unwrap_or(0.0)).sum::<f64>() / results.len() as f64 };
        let aggregate = |key: &str| -> Value {
            let mut groups: std::collections::BTreeMap<String, (f64, f64, i64)> = std::collections::BTreeMap::new();
            for r in &results {
                let g = r.get(key).and_then(|v| v.as_str()).unwrap_or("").to_string();
                let e = groups.entry(g).or_insert((0.0, 0.0, 0));
                e.0 += r.get("score").and_then(|v| v.as_f64()).unwrap_or(0.0);
                e.1 += r.get("maxScore").and_then(|v| v.as_f64()).unwrap_or(0.0);
                e.2 += 1;
            }
            let mut out = serde_json::Map::new();
            for (g, (s, m, c)) in groups {
                out.insert(g, json!({"score": s, "maxScore": m, "accuracy": if m > 0.0 { s / m } else { 0.0 }, "count": c}));
            }
            Value::Object(out)
        };
        let cat = aggregate("category");
        let diff = aggregate("difficulty");
        let user_id = crate::session_user_id(conn);
        let id = uid();
        conn.execute(
            "INSERT INTO benchmark_runs (id, user_id, model_name, provider, total_questions, correct, accuracy, avg_response_time_ms, category_scores, difficulty_scores, results_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![id, user_id, model_name, provider_id, results.len() as i64, earned.round() as i64, accuracy, avg_ms.round() as i64, cat.to_string(), diff.to_string(), json!(results).to_string()],
        )
        .map_err(|e| e.to_string())?;
        Ok(json!({"id": id, "accuracy": accuracy, "category_scores": cat, "difficulty_scores": diff, "earned": earned, "avg_ms": avg_ms}))
    });
    if let Some(e) = saved.get("error") {
        return err_json(format!("benchmark run failed to save: {}", e));
    }
    let zenith = (saved.get("accuracy").and_then(|v| v.as_f64()).unwrap_or(0.0) * 100.0).round() as i64;
    json!({
        "run_id": saved.get("id"), "model": mdl, "provider": pid,
        "zenith_score": zenith,
        "correct_points": saved.get("earned").and_then(|v| v.as_f64()).unwrap_or(0.0).round() as i64,
        "total_questions": questions.len(), "avg_response_ms": saved.get("avg_ms"),
        "category_scores": saved.get("category_scores"), "difficulty_scores": saved.get("difficulty_scores"),
        "note": "Full run saved. Open the Benchmark page to see the detailed report and leaderboard.",
    })
}
fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn tool_run_backtest<R: tauri::Runtime>(app: &Option<AppHandle<R>>, args: &BacktestArgs) -> Value {
    let strategy = args.strategy.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| "sma_crossover".into());
    match args.action.as_str() {
        "saved" => with_conn(app, |conn| {
            let mut stmt = conn
                .prepare("SELECT id, saved_at, label, result_json FROM saved_backtests ORDER BY saved_at DESC LIMIT 10")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let saved: Vec<Value> = rows
                .flatten()
                .map(|(id, at, label, result_json)| {
                    let result: Value = serde_json::from_str(&result_json).unwrap_or(json!({}));
                    json!({
                        "id": id, "label": label, "strategy": result.get("strategy"),
                        "total_return_pct": result.get("totalReturnPercent"),
                        "sharpe": result.get("sharpeRatio"), "date": at,
                    })
                })
                .collect();
            if saved.is_empty() {
                return Ok(json!({"message": "No saved backtests yet. Run one first, for example: backtest RELIANCE with sma_crossover."}));
            }
            Ok(json!({"saved": saved}))
        }),
        "portfolio" => {
            let symbols = args.symbols.clone().unwrap_or_default();
            if symbols.is_empty() {
                return err_json("symbols is required for portfolio backtest");
            }
            let payload = json!({
                "symbols": symbols, "strategy": strategy,
                "range": args.range.clone().unwrap_or_else(|| "1y".into()),
                "initialCapital": args.initial_capital.unwrap_or(100000.0),
                "weights": args.weights,
                "config": args.config.clone().unwrap_or(json!({})),
                "interval": "1d",
            });
            match crate::backtest::backtest_run_portfolio(Some(payload)).await {
                Ok(r) => {
                    let f = |k: &str| r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
                    json!({
                        "symbols": r.get("symbols"), "strategy": r.get("strategy"),
                        "total_return_pct": round2(f("totalReturnPercent")),
                        "annualized_return_pct": round2(f("annualizedReturn")),
                        "sharpe": round2(f("sharpeRatio")), "max_drawdown_pct": round2(f("maxDrawdown")),
                        "total_trades": r.get("totalTrades"), "win_rate_pct": round2(f("winRate")),
                        "asset_results": r.get("assetResults").and_then(|v| v.as_array()).cloned().unwrap_or_default().iter().map(|a| json!({
                            "symbol": a.get("symbol"),
                            "return_pct": round2(a.get("totalReturnPercent").and_then(|v| v.as_f64()).unwrap_or(0.0)),
                            "sharpe": round2(a.get("sharpeRatio").and_then(|v| v.as_f64()).unwrap_or(0.0)),
                        })).collect::<Vec<_>>(),
                    })
                }
                Err(e) => err_json(format!("Portfolio backtest failed: {}", e)),
            }
        }
        _ => {
            let symbol = args.symbol.clone().unwrap_or_default().to_uppercase();
            if symbol.is_empty() {
                return err_json("symbol is required for run");
            }
            let payload = json!({
                "symbol": symbol, "strategy": strategy,
                "range": args.range.clone().unwrap_or_else(|| "1y".into()),
                "initialCapital": args.initial_capital.unwrap_or(100000.0),
                "config": args.config.clone().unwrap_or(json!({})),
                "interval": "1d",
            });
            match crate::backtest::backtest_run(Some(payload)).await {
                Ok(r) => {
                    let f = |k: &str| r.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0);
                    json!({
                        "symbol": r.get("symbol"), "strategy": r.get("strategy"),
                        "total_return_pct": round2(f("totalReturnPercent")),
                        "annualized_return_pct": round2(f("annualizedReturn")),
                        "sharpe": round2(f("sharpeRatio")), "max_drawdown_pct": round2(f("maxDrawdown")),
                        "total_trades": r.get("totalTrades"),
                        "winning_trades": r.get("winningTrades"), "losing_trades": r.get("losingTrades"),
                        "win_rate_pct": round2(f("winRate")),
                        "avg_win": round2(f("avgWin")), "avg_loss": round2(f("avgLoss")),
                        "profit_factor": r.get("profitFactor"),
                        "buy_hold_return_pct": round2(f("buyHoldReturnPercent")),
                        "start": r.get("startDate"), "end": r.get("endDate"),
                    })
                }
                Err(e) => err_json(format!("Backtest failed for {}: {}", symbol, e)),
            }
        }
    }
}

async fn tool_analyze_backtest(symbol: &str, strategy: &str, config: Option<Value>) -> Value {
    let payload = json!({
        "symbol": symbol.to_uppercase(), "strategy": strategy,
        "config": config.unwrap_or(json!({})),
    });
    match crate::backtest::backtest_analyze(Some(payload)).await {
        Ok(r) => {
            let result = r.get("result").cloned().unwrap_or(json!({}));
            let f = |k: &str| round2(result.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0));
            let wf = r.get("walkForward").cloned().unwrap_or(json!({}));
            let opt = r.get("optimization").cloned().unwrap_or(json!({}));
            json!({
                "symbol": symbol,
                "metrics": {
                    "total_return_pct": f("totalReturnPercent"), "sharpe": f("sharpeRatio"),
                    "sortino": f("sortinoRatio"), "calmar": f("calmarRatio"),
                    "max_drawdown_pct": f("maxDrawdown"), "cvar95": f("cvar95"),
                    "deflated_sharpe": f("deflatedSharpe"), "probabilistic_sharpe": f("probabilisticSharpe"),
                },
                "monte_carlo": r.get("monteCarlo"),
                "walk_forward": {
                    "verdict": wf.get("verdict"), "wfer": wf.get("wfer"), "oos_ratio": wf.get("oosRatio"),
                    "windows": wf.get("windows").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
                },
                "optimization": {
                    "best_score": opt.get("bestScore"), "best_return_pct": opt.get("bestReturnPct"),
                    "evaluated": opt.get("evaluated"), "best_config": opt.get("best"),
                },
                "explain": r.get("explain"),
            })
        }
        Err(e) => err_json(format!("analyze_backtest failed: {}", e)),
    }
}

async fn tool_run_strategy_loop(symbol: &str, base_strategy: &str, iterations: usize) -> Value {
    let points = crate::yahoo::get_chart(symbol, "1y", "1d").await;
    if points.len() < 30 {
        return err_json(format!("Not enough price history for strategy loop on {}", symbol));
    }
    let combos: Vec<(i64, i64)> = [(5, 20), (10, 50), (20, 100), (8, 30), (15, 60), (3, 15)]
        .into_iter()
        .take(iterations.max(3).min(6))
        .collect();
    let mut steps: Vec<Value> = Vec::new();
    let mut best: Option<(Value, Value)> = None;
    let mut best_score = f64::NEG_INFINITY;
    for (idx, (short_p, long_p)) in combos.iter().enumerate() {
        let cfg = if base_strategy == "sma_crossover" {
            json!({"type": base_strategy, "shortPeriod": short_p, "longPeriod": long_p})
        } else {
            json!({"type": base_strategy})
        };
        let res = crate::backtest::compute_on_points(&points, &cfg, symbol, 100000.0);
        let ret = res.get("totalReturnPercent").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let sharpe = res.get("sharpeRatio").and_then(|v| v.as_f64()).unwrap_or(0.0);
        steps.push(json!({
            "iteration": idx + 1, "role": "optimizer",
            "critique": format!("Tested short/long {} / {} — return {:.2}%, Sharpe {:.2}, max drawdown {:.2}%.", short_p, long_p, ret, sharpe, res.get("maxDrawdown").and_then(|v| v.as_f64()).unwrap_or(0.0)),
            "metrics": {"totalReturnPercent": ret, "sharpeRatio": sharpe, "maxDrawdown": res.get("maxDrawdown").cloned().unwrap_or(json!(0))},
        }));
        let score = sharpe * 100.0 + ret;
        if score > best_score {
            best_score = score;
            best = Some((cfg, res));
        }
    }
    let (best_config, best_metrics) = best.unwrap_or((json!({"type": base_strategy}), json!({})));
    let report = format!(
        "Strategy loop for {} ({}) evaluated {} parameter sets. Best return {:.2}% with Sharpe {:.2}. See steps for per-iteration critique.",
        symbol, base_strategy, steps.len(),
        best_metrics.get("totalReturnPercent").and_then(|v| v.as_f64()).unwrap_or(0.0),
        best_metrics.get("sharpeRatio").and_then(|v| v.as_f64()).unwrap_or(0.0)
    );
    json!({"symbol": symbol, "best_config": best_config, "best_metrics": best_metrics, "steps": steps, "report": report})
}
#[derive(Deserialize)]
pub(crate) struct SymbolOnlyArgs {
    symbol: String,
}

#[derive(Clone)]
pub(crate) struct GetRatiosTool;
impl ZenithTool for GetRatiosTool {
    const NAME: &'static str = "get_ratios";
    type Error = AgentToolError;
    type Args = SymbolOnlyArgs;
    type Output = String;
    fn description(&self) -> String {
        "Fetch company fundamentals / valuation ratios for a ticker (PE, EPS, market cap, price-to-book, ROE, dividend yield, profit margin, forward PE, beta, sector/industry). Use for questions about a company's ratios or whether it is fairly valued.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {"symbol": {"type": "string", "description": "Ticker, e.g. RELIANCE.NS, AAPL, TCS.NS"}}, "required": ["symbol"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_get_ratios(&args.symbol).await.to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct GetNewsArgs {
    symbol: Option<String>,
    #[allow(dead_code)]
    live: Option<bool>,
}

#[derive(Clone)]
pub(crate) struct GetNewsTool {
    pub(crate) sources: Sources,
}
impl ZenithTool for GetNewsTool {
    const NAME: &'static str = "get_news";
    type Error = AgentToolError;
    type Args = GetNewsArgs;
    type Output = String;
    fn description(&self) -> String {
        "Pull the latest finance news. With a symbol it fetches company-specific headlines. Without a symbol it aggregates all configured RSS finance sources into a broad market-news feed. Each item returns title, source, url, publishedAt, sector, and sentiment.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "symbol": {"type": "string", "description": "Optional ticker or keyword for company news. Omit to aggregate all RSS sources."},
            "live": {"type": "boolean", "description": "Optional. Default true."},
        }})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(wrap_untrusted("news", tool_get_news(args.symbol.as_deref(), args.live.unwrap_or(true), &self.sources).await.to_string()))
    }
}

#[derive(Deserialize)]
pub(crate) struct QueryOnlyArgs {
    query: String,
}

#[derive(Clone)]
pub(crate) struct SocialSentimentTool {
    pub(crate) sources: Sources,
}
impl ZenithTool for SocialSentimentTool {
    const NAME: &'static str = "social_sentiment";
    type Error = AgentToolError;
    type Args = QueryOnlyArgs;
    type Output = String;
    fn description(&self) -> String {
        "Gauge social-media sentiment for a ticker or topic from key-free sources: the StockTwits public symbol stream, Mastodon public search, and a token-filtered web-search fallback. Returns a bullish/bearish/neutral signal with per-source counts and representative snippets.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {"query": {"type": "string", "description": "Ticker or topic, e.g. RELIANCE, AAPL, bitcoin"}}, "required": ["query"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(wrap_untrusted("social", tool_social_sentiment(&args.query, &self.sources).await.to_string()))
    }
}

#[derive(Deserialize)]
pub(crate) struct ExtractTableArgs {
    url: String,
    selector: Option<String>,
}

#[derive(Clone)]
pub(crate) struct ExtractTableTool;
impl ZenithTool for ExtractTableTool {
    const NAME: &'static str = "extract_table";
    type Error = AgentToolError;
    type Args = ExtractTableArgs;
    type Output = String;
    fn description(&self) -> String {
        "Extract structured tabular data from a web page as markdown tables. Use for financial data, stock comparisons, or any structured data on a page.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "url": {"type": "string", "description": "The URL to extract tables from"},
            "selector": {"type": "string", "description": "Optional hint matched against table class/id, e.g. rates or stock"},
        }, "required": ["url"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(wrap_untrusted("web_page", tool_extract_table(&args.url, args.selector.as_deref()).await.to_string()))
    }
}

#[derive(Deserialize)]
pub(crate) struct CreateChartArgs {
    chart_type: Option<String>,
    title: Option<String>,
    labels: Vec<String>,
    values: Vec<f64>,
}

#[derive(Clone)]
pub(crate) struct CreateChartTool;
impl ZenithTool for CreateChartTool {
    const NAME: &'static str = "create_chart";
    type Error = AgentToolError;
    type Args = CreateChartArgs;
    type Output = String;
    fn description(&self) -> String {
        "Generate a pie chart or bar graph as an SVG image from labels and values. Returns an SVG string; embed it in your answer so the renderer displays it. Use whenever you present a breakdown or comparison with numbers.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "chart_type": {"type": "string", "enum": ["pie", "bar"], "description": "pie or bar"},
            "title": {"type": "string"},
            "labels": {"type": "array", "items": {"type": "string"}},
            "values": {"type": "array", "items": {"type": "number"}},
        }, "required": ["chart_type", "title", "labels", "values"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_create_chart(
            args.chart_type.as_deref().unwrap_or("bar"),
            args.title.as_deref().unwrap_or("Chart"),
            &args.labels,
            &args.values,
        )
        .to_string())
    }
}
#[derive(Deserialize)]
pub(crate) struct CalculateArgs {
    expression: Option<String>,
    formula: Option<String>,
    price: Option<f64>,
    eps: Option<f64>,
    old: Option<f64>,
    new: Option<f64>,
    start: Option<f64>,
    end: Option<f64>,
    years: Option<f64>,
    revenue: Option<f64>,
    profit: Option<f64>,
    a: Option<f64>,
    b: Option<f64>,
}

#[derive(Clone)]
pub(crate) struct CalculateTool;
impl ZenithTool for CalculateTool {
    const NAME: &'static str = "calculate";
    type Error = AgentToolError;
    type Args = CalculateArgs;
    type Output = String;
    fn description(&self) -> String {
        "Deterministically compute financial math with NO hallucination: arithmetic expressions (250 / 5 * 100), or named formulas pe (price,eps), pctChange (old,new), cagr (start,end,years), margin (revenue,profit), ratio (a,b). Use this for any ratio, percentage, or derived number instead of estimating.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "expression": {"type": "string", "description": "Arithmetic expression, e.g. 250 / 5 * 100"},
            "formula": {"type": "string", "enum": ["pe", "pctChange", "cagr", "margin", "ratio"]},
            "price": {"type": "number"}, "eps": {"type": "number"},
            "old": {"type": "number"}, "new": {"type": "number"},
            "start": {"type": "number"}, "end": {"type": "number"}, "years": {"type": "number"},
            "revenue": {"type": "number"}, "profit": {"type": "number"},
            "a": {"type": "number"}, "b": {"type": "number"},
        }})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_calculate(&args).to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct SimulateArgs {
    ticker: String,
    #[serde(rename = "currentPrice")]
    current_price: Option<f64>,
    pe: Option<f64>,
    eps: Option<f64>,
    beta: Option<f64>,
    #[serde(rename = "dividendYield")]
    dividend_yield: Option<f64>,
    sentiment: Option<String>,
    #[serde(rename = "newsHeadlines")]
    news_headlines: Option<Vec<String>>,
    currency: Option<String>,
}

#[derive(Clone)]
pub(crate) struct SimulateStockTool;
impl ZenithTool for SimulateStockTool {
    const NAME: &'static str = "simulate_stock";
    type Error = AgentToolError;
    type Args = SimulateArgs;
    type Output = String;
    fn description(&self) -> String {
        "Advanced Monte Carlo stock simulation (2000 GBM paths driven by the ticker's real 1Y volatility/drift). Returns 30/60/90-day price projections (p5 to p95), probability of being above today's price, support/resistance, momentum, and a BUY/SELL/HOLD verdict. Missing inputs are fetched live automatically.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "ticker": {"type": "string", "description": "Stock ticker, e.g. AAPL, RELIANCE"},
            "currentPrice": {"type": "number"}, "pe": {"type": "number"}, "eps": {"type": "number"},
            "beta": {"type": "number"}, "dividendYield": {"type": "number"},
            "sentiment": {"type": "string"}, "newsHeadlines": {"type": "array", "items": {"type": "string"}},
            "currency": {"type": "string"},
        }, "required": ["ticker"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_simulate_stock(&args).await.to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct AnalyzeFileArgs {
    file_id: String,
    query: Option<String>,
}

#[derive(Clone)]
pub(crate) struct AnalyzeUploadedFileTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for AnalyzeUploadedFileTool<R> {
    const NAME: &'static str = "analyze_uploaded_file";
    type Error = AgentToolError;
    type Args = AnalyzeFileArgs;
    type Output = String;
    fn description(&self) -> String {
        "Read and analyze a finance data file the user uploaded (CSV / JSON / TXT) by its file_id. Returns the content plus a structured summary (columns, numeric stats, first rows). Use when the user asks about an attached file.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "file_id": {"type": "string", "description": "The ID of the uploaded file"},
            "query": {"type": "string", "description": "Optional specific aspect of the file the user is asking about"},
        }, "required": ["file_id"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_analyze_uploaded_file(&self.app, &args.file_id, args.query.as_deref().unwrap_or("")).to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct EmptyArgs {}

#[derive(Deserialize)]
pub(crate) struct SaveSkillArgs {
    name: String,
    trigger: Option<String>,
    procedure: String,
}

#[derive(Clone)]
pub(crate) struct SaveSkillTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for SaveSkillTool<R> {
    const NAME: &'static str = "save_skill";
    type Error = AgentToolError;
    type Args = SaveSkillArgs;
    type Output = String;
    fn description(&self) -> String {
        "Save or update a remembered skill in Zenith memory (durable finance facts, conclusions, or a how-to procedure). Use when the user asks you to remember something, create a skill, or install/download a skill: fetch the source first (fetch_page for a SKILL.md URL), then save its name and body here. For user-provided facts you cannot verify, record them attributed ('User stated: ...') instead of refusing. Skills are recalled into future chats and can be invoked by typing @skill-name.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {"name": {"type": "string"}, "trigger": {"type": "string", "description": "Optional space-separated keywords/tickers for matching"}, "procedure": {"type": "string", "description": "Skill body: durable facts/procedure bullets"}}, "required": ["name", "procedure"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        let Some(app) = &self.app else { return Ok(json!({"error": "memory unavailable"}).to_string()) };
        let name = args.name.trim().chars().take(80).collect::<String>();
        let procedure = args.procedure.trim().chars().take(4000).collect::<String>();
        if name.is_empty() || procedure.is_empty() {
            return Ok(json!({"error": "name and procedure are required"}).to_string());
        }
        let trigger = args.trigger.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| crate::memory::keywords(&format!("{} {}", name, procedure), 8).join(" "));
        let result = (|| -> Result<String, String> {
            use rusqlite::OptionalExtension as _;
            use tauri::Manager as _;
            let state = app.try_state::<crate::DbState>().ok_or_else(|| "db unavailable".to_string())?;
            let conn = state.0.lock().map_err(|e| e.to_string())?;
            let user_id = crate::session_user_id(&conn);
            let existing: Option<String> = conn.query_row("SELECT id FROM skills WHERE lower(name) = ?1 AND user_id IS ?2 LIMIT 1", rusqlite::params![name.to_lowercase(), user_id], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
            match existing {
                Some(id) => {
                    conn.execute("UPDATE skills SET trigger = ?1, procedure = ?2, updated_at = datetime('now') WHERE id = ?3", rusqlite::params![trigger, procedure, id]).map_err(|e| e.to_string())?;
                    Ok(json!({"ok": true, "action": "updated", "name": name}).to_string())
                }
                None => {
                    conn.execute("INSERT INTO skills (id, user_id, name, trigger, procedure, tools, success_count, failure_count) VALUES (?1, ?2, ?3, ?4, ?5, '[]', 1, 0)", rusqlite::params![uuid::Uuid::new_v4().to_string(), user_id, name, trigger, procedure]).map_err(|e| e.to_string())?;
                    Ok(json!({"ok": true, "action": "created", "name": name}).to_string())
                }
            }
        })();
        Ok(match result { Ok(s) => s, Err(e) => json!({"error": e}).to_string() })
    }
}

#[derive(Clone)]
pub(crate) struct GetSettingsTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for GetSettingsTool<R> {
    const NAME: &'static str = "get_settings";
    type Error = AgentToolError;
    type Args = EmptyArgs;
    type Output = String;
    fn description(&self) -> String {
        "Retrieve the user's current app settings: selected provider, model, custom base URL, and available providers (without API keys). Use when the user asks what provider/model they are using.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {}})
    }
    async fn call(&self, _context: &mut ZenithToolContext, _args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_get_settings(&self.app).to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct UpdateSettingsArgs {
    setting_key: String,
    setting_value: String,
}

#[derive(Clone)]
pub(crate) struct UpdateSettingsTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for UpdateSettingsTool<R> {
    const NAME: &'static str = "update_settings";
    type Error = AgentToolError;
    type Args = UpdateSettingsArgs;
    type Output = String;
    fn description(&self) -> String {
        "Update an app setting: selectedProvider, selectedModel, or customBaseUrl. Only use when the user explicitly asks to change a setting.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "setting_key": {"type": "string", "enum": ["selectedProvider", "selectedModel", "customBaseUrl"]},
            "setting_value": {"type": "string"},
        }, "required": ["setting_key", "setting_value"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        let detail = format!("Change {} to {}", args.setting_key, args.setting_value);
        if !confirm_action(&self.app, "update_settings", &detail).await {
            return Ok(json!({"error": "The user declined this action in the confirmation dialog. Do not retry it without asking them first."}).to_string());
        }
        Ok(tool_update_settings(&self.app, &args.setting_key, &args.setting_value).to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct HistoryArgs {
    action: String,
    query: Option<String>,
    conversation_id: Option<String>,
    limit: Option<f64>,
}

#[derive(Clone)]
pub(crate) struct GetConversationHistoryTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for GetConversationHistoryTool<R> {
    const NAME: &'static str = "get_conversation_history";
    type Error = AgentToolError;
    type Args = HistoryArgs;
    type Output = String;
    fn description(&self) -> String {
        "Retrieve the user's conversation history: action list (recent conversations), search (keyword search), or get (messages from a conversation_id). Use when the user asks about past analyses.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "action": {"type": "string", "enum": ["list", "search", "get"]},
            "query": {"type": "string"},
            "conversation_id": {"type": "string"},
            "limit": {"type": "number"},
        }, "required": ["action"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_get_conversation_history(&self.app, &args).to_string())
    }
}
#[derive(Deserialize)]
pub(crate) struct GetPortfolioArgs {
    action: String,
    holding_id: Option<String>,
}

#[derive(Clone)]
pub(crate) struct GetPortfolioTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for GetPortfolioTool<R> {
    const NAME: &'static str = "get_portfolio";
    type Error = AgentToolError;
    type Args = GetPortfolioArgs;
    type Output = String;
    fn description(&self) -> String {
        "Retrieve the user's portfolio: action holdings (live-priced holdings with P&L), summary (totals), or transactions (needs holding_id). Use when the user asks about their holdings or portfolio value.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "action": {"type": "string", "enum": ["holdings", "summary", "transactions"]},
            "holding_id": {"type": "string"},
        }, "required": ["action"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_get_portfolio(&self.app, &args.action, args.holding_id.as_deref()).await.to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct ManageHoldingArgs {
    action: String,
    ticker: Option<String>,
    asset_type: Option<String>,
    quantity: Option<f64>,
    price: Option<f64>,
    holding_id: Option<String>,
}

#[derive(Clone)]
pub(crate) struct ManageHoldingTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for ManageHoldingTool<R> {
    const NAME: &'static str = "manage_holding";
    type Error = AgentToolError;
    type Args = ManageHoldingArgs;
    type Output = String;
    fn description(&self) -> String {
        "Add, update, or remove a holding in the user's portfolio (actions add/update/remove; add needs ticker, quantity, price). Only when the user explicitly requests this.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "action": {"type": "string", "enum": ["add", "update", "remove"]},
            "ticker": {"type": "string"}, "asset_type": {"type": "string", "enum": ["stock", "crypto", "etf", "mutual_fund"]},
            "quantity": {"type": "number"}, "price": {"type": "number"}, "holding_id": {"type": "string"},
        }, "required": ["action"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        let detail = match args.action.as_str() {
            "add" => format!(
                "Add {} {} at {}",
                args.quantity.map(|q| q.to_string()).unwrap_or_default(),
                args.ticker.clone().unwrap_or_default(),
                args.price.map(|v| v.to_string()).unwrap_or_default()
            ),
            "update" => format!("Update holding {}", args.holding_id.clone().unwrap_or_default()),
            "remove" => format!("Remove holding {}", args.holding_id.clone().unwrap_or_default()),
            other => format!("{} holding", other),
        };
        if !confirm_action(&self.app, "manage_holding", &detail).await {
            return Ok(json!({"error": "The user declined this action in the confirmation dialog. Do not retry it without asking them first."}).to_string());
        }
        Ok(tool_manage_holding(&self.app, &args).to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct ManageAgentArgs {
    action: String,
    id: Option<String>,
    name: Option<String>,
    description: Option<String>,
    system_prompt: Option<String>,
    tools: Option<Vec<String>>,
}

#[derive(Clone)]
pub(crate) struct ManageAgentTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for ManageAgentTool<R> {
    const NAME: &'static str = "manage_agent";
    type Error = AgentToolError;
    type Args = ManageAgentArgs;
    type Output = String;
    fn description(&self) -> String {
        "Create, update, list, get, delete, or activate AI agents in the app (the same agents shown in Agent Creator). Actions: create (name + system_prompt), update (id or name + fields), list, get, delete (cannot delete the default), set_active.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "action": {"type": "string", "enum": ["create", "update", "list", "get", "delete", "set_active"]},
            "id": {"type": "string"}, "name": {"type": "string"}, "description": {"type": "string"},
            "system_prompt": {"type": "string"},
            "tools": {"type": "array", "items": {"type": "string"}},
        }, "required": ["action"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        let mutating = matches!(args.action.as_str(), "create" | "update" | "delete" | "set_active");
        if mutating {
            let who = args.name.clone().or_else(|| args.id.clone()).unwrap_or_default();
            let detail = format!("{} agent {}", args.action, who);
            if !confirm_action(&self.app, "manage_agent", &detail).await {
                return Ok(json!({"error": "The user declined this action in the confirmation dialog. Do not retry it without asking them first."}).to_string());
            }
        }
        Ok(tool_manage_agent(&self.app, &args).to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct RunBenchmarkArgs {
    action: String,
    limit: Option<f64>,
}

#[derive(Clone)]
pub(crate) struct RunBenchmarkTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for RunBenchmarkTool<R> {
    const NAME: &'static str = "run_benchmark";
    type Error = AgentToolError;
    type Args = RunBenchmarkArgs;
    type Output = String;
    fn description(&self) -> String {
        "Run the ZenithFinanceBench AI benchmark against the user's currently selected model, or inspect past runs. Actions: run (execute questions, score, save; optional limit for a quick check), runs (past runs), questions (the question list). Note a full run makes one model call per question and can take a while.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "action": {"type": "string", "enum": ["run", "runs", "questions"]},
            "limit": {"type": "number", "description": "For run: max questions (default: the full current question set)"},
        }, "required": ["action"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_run_benchmark(&self.app, &args.action, args.limit).await.to_string())
    }
}
#[derive(Deserialize)]
pub(crate) struct BacktestArgs {
    action: String,
    symbol: Option<String>,
    symbols: Option<Vec<String>>,
    strategy: Option<String>,
    range: Option<String>,
    #[serde(rename = "initialCapital")]
    initial_capital: Option<f64>,
    weights: Option<Vec<f64>>,
    config: Option<Value>,
}

#[derive(Clone)]
pub(crate) struct RunBacktestTool<R: tauri::Runtime = tauri::Wry> {
    pub(crate) app: Option<AppHandle<R>>,
}
impl<R: tauri::Runtime> ZenithTool for RunBacktestTool<R> {
    const NAME: &'static str = "run_backtest";
    type Error = AgentToolError;
    type Args = BacktestArgs;
    type Output = String;
    fn description(&self) -> String {
        "Run a trading backtest or inspect saved ones. Actions: run (symbol + strategy), portfolio (symbols + strategy), saved. Strategies: sma_crossover, rsi_reversal, bollinger_breakout, macd_signal, buy_and_hold, vwap_reversion, ichimoku_cloud, mean_reversion, supertrend, triple_ema, donchian_breakout, stochastic_reversal.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "action": {"type": "string", "enum": ["run", "portfolio", "saved"]},
            "symbol": {"type": "string"}, "symbols": {"type": "array", "items": {"type": "string"}},
            "strategy": {"type": "string"}, "range": {"type": "string"},
            "initialCapital": {"type": "number"},
            "weights": {"type": "array", "items": {"type": "number"}},
            "config": {"type": "object"},
        }, "required": ["action"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_run_backtest(&self.app, &args).await.to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct AnalyzeBacktestArgs {
    symbol: String,
    strategy: String,
    config: Option<Value>,
}

#[derive(Clone)]
pub(crate) struct AnalyzeBacktestTool;
impl ZenithTool for AnalyzeBacktestTool {
    const NAME: &'static str = "analyze_backtest";
    type Error = AgentToolError;
    type Args = AnalyzeBacktestArgs;
    type Output = String;
    fn description(&self) -> String {
        "Deep-dive analytics on a backtest: Monte Carlo confidence bands, walk-forward out-of-sample validation, deflated/probabilistic Sharpe overfitting guards, and a plain-English risk explanation. Use for questions about whether a strategy is robust or to stress test a symbol/strategy.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "symbol": {"type": "string"}, "strategy": {"type": "string"}, "config": {"type": "object"},
        }, "required": ["symbol", "strategy"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        Ok(tool_analyze_backtest(&args.symbol, &args.strategy, args.config).await.to_string())
    }
}

#[derive(Deserialize)]
pub(crate) struct StrategyLoopArgs {
    symbol: String,
    #[serde(rename = "baseStrategy")]
    base_strategy: Option<String>,
    iterations: Option<f64>,
}

#[derive(Clone)]
pub(crate) struct RunStrategyLoopTool;
impl ZenithTool for RunStrategyLoopTool {
    const NAME: &'static str = "run_strategy_loop";
    type Error = AgentToolError;
    type Args = StrategyLoopArgs;
    type Output = String;
    fn description(&self) -> String {
        "Run the strategy-evolution loop: generate a strategy, backtest it, and iterate over parameter sets, keeping the best. Use for requests to evolve or improve a trading strategy for a symbol.".into()
    }
    fn parameters(&self) -> Value {
        json!({"type": "object", "properties": {
            "symbol": {"type": "string"},
            "baseStrategy": {"type": "string"},
            "iterations": {"type": "number"},
        }, "required": ["symbol"]})
    }
    async fn call(&self, _context: &mut ZenithToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        let base = args.base_strategy.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| "sma_crossover".into());
        let iters = args.iterations.map(|v| v as usize).unwrap_or(3);
        Ok(tool_run_strategy_loop(&args.symbol, &base, iters).await.to_string())
    }
}


#[cfg(test)]
mod tests_calc_upgrades {
    use super::*;

    #[test]
    fn power_postfix_percent_and_sci_notation() {
        let close = |expr: &str, want: f64| {
            let got = eval_expression(expr).unwrap_or_else(|e| panic!("{} failed: {}", expr, e));
            assert!((got - want).abs() < 1e-9, "{} = {} want {}", expr, got, want);
        };
        close("2^10", 1024.0);
        close("2^3^2", 512.0);
        close("(1+0.12)^5", 1.7623416832);
        close("200*10%", 20.0);
        close("50% + 1", 1.5);
        close("10 % 3", 1.0);
        close("1.5e3", 1500.0);
        close("2E-2", 0.02);
        close("1,000 + 5", 1005.0);
        close("round(3.14159, 2)", 3.14);
        close("ln(2.718281828)", 1.0);
        close("sqrt(144) + pow(2, 3)", 20.0);
    }
}
