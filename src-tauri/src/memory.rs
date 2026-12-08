// Hermes-style procedural memory: successful agent workflows and failure
// lessons are distilled into reusable local skills, stored in SQLite with
// an FTS5 index (skills_fts, external-content like messages_fts), and
// recalled into future prompts when a new task matches the skill trigger.
// Everything lives on-device in the app database; nothing leaves the Mac.

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use tauri::State;

fn lock_conn<'a>(state: &'a State<'_, crate::DbState>) -> Result<std::sync::MutexGuard<'a, Connection>, String> {
    state.0.lock().map_err(|e| e.to_string())
}

const STOPWORDS: &[&str] = &[
    "what", "when", "where", "which", "with", "from", "that", "this", "about", "tell", "give", "show", "please", "does", "have", "will", "would", "should", "their", "there", "than", "then", "into", "over", "under", "about",
];

/// Meaningful keywords from free text, for skill triggers and FTS queries.
pub(crate) fn keywords(text: &str, max: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in text.to_lowercase().split(|c: char| !c.is_ascii_alphanumeric()) {
        if raw.len() > 3 && !STOPWORDS.contains(&raw) && !out.iter().any(|w| w == raw) {
            out.push(raw.to_string());
            if out.len() >= max { break; }
        }
    }
    out
}

const FINANCE_TERMS: &[&str] = &[
    "stock", "share", "shares", "price", "market", "portfolio", "invest", "sip", "emi", "return", "returns", "valuation", "revenue", "profit", "loss", "eps", "dividend", "bond", "yield", "ipo", "nifty", "sensex", "crypto", "bitcoin", "etf", "backtest", "trading", "option", "options", "bullish", "bearish", "target", "margin", "growth", "earnings", "quarterly",
];

/// Uppercase ticker-like tokens (RELIANCE, TCS, AAPL, RELIANCE.NS -> RELIANCE).
fn extract_tickers(text: &str) -> Vec<String> {
    const STOP: &[&str] = &["THE", "AND", "FOR", "USD", "EUR", "INR", "GBP", "JPY", "EPS", "PE", "EBITDA", "SIP", "IPO", "NSE", "BSE", "ETF", "NAV"];
    let mut out: Vec<String> = Vec::new();
    for raw in text.split(|c: char| c.is_whitespace()) {
        let token = raw.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '$');
        let token = token.strip_prefix('$').unwrap_or(token);
        let base = token.split('.').next().unwrap_or(token);
        if base.len() >= 2 && base.len() <= 12 && base.chars().all(|c| c.is_ascii_uppercase()) && !STOP.contains(&base) && !out.iter().any(|t| t == base) {
            out.push(base.to_string());
            if out.len() >= 6 { break; }
        }
    }
    out
}

/// Concrete finance facts from an answer: sentences/bullets carrying a
/// number plus a finance signal - the knowledge worth remembering.
fn finance_facts(answer: &str, max_facts: usize) -> Vec<String> {
    let mut facts: Vec<String> = Vec::new();
    let has_finance_word = |s: &str| {
        let low = s.to_lowercase();
        const STRONG: &[&str] = &["p/e", "market cap", "dividend", "eps", "nifty", "sensex", "yield", "margin", "index", "valuation", "revenue", "profit", "book value", "cagr", "sip", "emi", "interest", "corpus", "compounded"];
        STRONG.iter().any(|t| low.contains(t)) || !extract_tickers(s).is_empty()
    };
    let is_choreography = |s: &str| {
        let low = s.to_lowercase();
        const CHOREO: &[&str] = &["browser_read", "browser_navigate", "market_quote", "fetch_page", "web_search", "research_symbol", "tool_call", "let me fetch", "let me check", "let me verify", "calling the tool", "used the tool", "via the tool"];
        CHOREO.iter().any(|t| low.contains(t))
    };
    // Split into sentences on newlines and '. ' boundaries, but never
    // inside a decimal number (28.5, ₹260.65) — stored figures must
    // survive distillation intact.
    let mut sentences: Vec<String> = Vec::new();
    for line in answer.lines() {
        let mut cur = String::new();
        let chars: Vec<char> = line.chars().collect();
        for i in 0..chars.len() {
            let c = chars[i];
            if c == '.' {
                let prev_digit = i > 0 && chars[i - 1].is_ascii_digit();
                let next_digit = i + 1 < chars.len() && chars[i + 1].is_ascii_digit();
                if !(prev_digit && next_digit) {
                    sentences.push(std::mem::take(&mut cur));
                    continue;
                }
            }
            cur.push(c);
        }
        sentences.push(cur);
    }
    for chunk in &sentences {
        let mut s = chunk.trim().trim_start_matches(['-', '*', '#', ' ']);
        for pfx in ["user: ", "assistant: ", "system: "] {
            if let Some(r) = s.strip_prefix(pfx) { s = r.trim_start(); }
        }
        if s.len() < 25 || s.len() > 220 { continue; }
        let has_digit = s.chars().any(|c| c.is_ascii_digit());
        if has_digit && has_finance_word(s) && !is_choreography(s) && !facts.contains(&s.to_string()) {
            facts.push(s.to_string());
            if facts.len() >= max_facts { break; }
        }
    }
    facts
}
/// How many recent conversation messages the harness self-update
/// (distillation into skills) covers on every recorded turn.
pub(crate) const LEARNING_WINDOW_MESSAGES: usize = 50;

/// Last `limit` messages of a conversation as a labelled transcript
/// (chronological), feeding harness self-update distillation so skills
/// learn from the whole recent trajectory — not just the latest turn.
/// Per-message content is truncated to keep distillation cheap.
pub(crate) fn recent_transcript(conn: &Connection, conversation_id: &str, limit: usize) -> String {
    let mut stmt = match conn.prepare("SELECT role, content FROM messages WHERE conversation_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2") { Ok(s) => s, Err(_) => return String::new() };
    let rows = stmt.query_map(params![conversation_id, limit as i64], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)));
    let Ok(rows) = rows else { return String::new() };
    let mut msgs: Vec<(String, String)> = rows.flatten().collect();
    msgs.reverse();
    let mut out = String::new();
    for (role, content) in msgs {
        let snippet: String = content.chars().take(600).collect();
        out.push_str(&format!("{}: {}\n", role, snippet.trim()));
        if out.len() > 20000 { break; }
    }
    out
}
/// Record one episode and distill/update the matching FINANCE skill.
/// Finance app rule: skills store finance knowledge (tickers, figures,
/// conclusions from the answer), never generic tool choreography. Sessions
/// with no finance signal record an episode but create no skill.
pub(crate) fn record_episode(conn: &Connection, user_id: Option<&str>, task: &str, tools: &[String], outcome: &str, lesson: &str, answer: &str) -> Result<(), String> {
    record_episode_window(conn, user_id, task, tools, outcome, lesson, answer, "")
}

/// Same as record_episode, plus a transcript window of the last ~50
/// conversation messages that distillation also learns from. Window
/// tickers/facts merge into the matching skill (deduped, newest findings
/// kept), so self-updates compound over the recent trajectory.
pub(crate) fn record_episode_window(conn: &Connection, user_id: Option<&str>, task: &str, tools: &[String], outcome: &str, lesson: &str, answer: &str, window_context: &str) -> Result<(), String> {
    let episode_id = uuid::Uuid::new_v4().to_string();
    let workflow = tools.join(" -> ");
    conn.execute(
        "INSERT INTO agent_episodes (id, user_id, task, workflow, outcome, lesson) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![episode_id, user_id, task.chars().take(500).collect::<String>(), workflow, outcome, lesson.chars().take(300).collect::<String>()],
    ).map_err(|e| e.to_string())?;

    let mut tickers = extract_tickers(task);
    for t in extract_tickers(answer) { if !tickers.contains(&t) { tickers.push(t); } }
    for t in extract_tickers(window_context) { if !tickers.contains(&t) { tickers.push(t); } }
    let mut facts = finance_facts(answer, 4);
    for f in finance_facts(window_context, 8) { if !facts.contains(&f) { facts.push(f); } }
    let task_low = task.to_lowercase();
    let finance_relevant = !tickers.is_empty()
        || FINANCE_TERMS.iter().any(|t| task_low.contains(t))
        || !facts.is_empty();
    if !finance_relevant { return Ok(()); }

    let unique_tools: Vec<String> = {
        let mut v: Vec<String> = Vec::new();
        for t in tools { if !v.contains(t) { v.push(t.clone()); } }
        v
    };
    let name = if !tickers.is_empty() {
        let joined = tickers.iter().take(3).cloned().collect::<Vec<_>>().join(", ");
        format!("{} — key findings", joined)
    } else {
        let kw = keywords(task, 3);
        if kw.is_empty() { return Ok(()); }
        format!("{} — key findings", kw.join(" "))
    };
    let mut trigger_parts: Vec<String> = tickers.clone();
    for k in keywords(task, 6) { if !trigger_parts.contains(&k) { trigger_parts.push(k); } }
    let trigger = trigger_parts.join(" ");
    if trigger.is_empty() { return Ok(()); }
    let mut procedure = String::new();
    if facts.is_empty() {
        procedure.push_str("No concrete figures were captured in that session. Re-research the topic live before relying on any past conclusion; market figures go stale.");
    } else {
        procedure.push_str("Key findings from a past session (verify live figures before reuse):");
        for f in facts.iter().take(10) {
            procedure.push_str(&format!("\n- {}", f));
        }
    }
    if outcome != "success" && !lesson.trim().is_empty() {
        procedure.push_str(&format!("\nAvoid: {}", lesson.trim().chars().take(200).collect::<String>()));
    }
    let tools_json = json!(unique_tools).to_string();
    let success = outcome == "success";
    // Dedup key: the same ticker/topic reinforces ONE skill across phrasings
    // (merged trigger), so repeated chats on a topic compound its strength
    // instead of proliferating near-identical skills.
    let existing: Option<(String, String, String)> = if !tickers.is_empty() {
        conn.query_row(
            "SELECT id, trigger, procedure FROM skills WHERE user_id IS ?1 AND instr(trigger, ?2) > 0 ORDER BY success_count DESC, updated_at DESC LIMIT 1",
            params![user_id, tickers[0]],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
        ).optional().map_err(|e| e.to_string())?
    } else {
        conn.query_row(
            "SELECT id, trigger, procedure FROM skills WHERE name = ?1 AND trigger = ?2 AND user_id IS ?3",
            params![name, trigger, user_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
        ).optional().map_err(|e| e.to_string())?
    };
    match existing {
        Some((id, existing_trigger, existing_procedure)) => {
            let mut merged: Vec<String> = existing_trigger.split_whitespace().map(|s| s.to_string()).collect();
            for w in trigger.split_whitespace() {
                if !merged.iter().any(|m| m.eq_ignore_ascii_case(w)) { merged.push(w.to_string()); }
            }
            let merged_trigger = merged.iter().take(16).cloned().collect::<Vec<_>>().join(" ");
            // Merge findings across the learning window: prior bullets
            // survive, new facts append (deduped), newest 12 kept —
            // skills compound over the last-50-messages horizon instead
            // of being overwritten by the latest turn alone.
            let mut bullets: Vec<String> = existing_procedure.lines()
                .filter_map(|l| l.trim().strip_prefix("- ").map(|s| s.to_string()))
                .collect();
            for f in &facts { if !bullets.contains(f) { bullets.push(f.clone()); } }
            if bullets.len() > 12 { bullets = bullets.split_off(bullets.len() - 12); }
            let mut merged_procedure = String::new();
            if bullets.is_empty() {
                merged_procedure.push_str("No concrete figures were captured in that session. Re-research the topic live before relying on any past conclusion; market figures go stale.");
            } else {
                merged_procedure.push_str("Key findings from a past session (verify live figures before reuse):");
                for b in &bullets { merged_procedure.push_str(&format!("\n- {}", b)); }
            }
            if outcome != "success" && !lesson.trim().is_empty() {
                merged_procedure.push_str(&format!("\nAvoid: {}", lesson.trim().chars().take(200).collect::<String>()));
            }
            conn.execute(
                "UPDATE skills SET trigger = ?6, success_count = success_count + ?1, failure_count = failure_count + ?2, procedure = ?3, tools = ?4, updated_at = datetime('now') WHERE id = ?5",
                params![if success { 1 } else { 0 }, if success { 0 } else { 1 }, merged_procedure, tools_json, id, merged_trigger],
            ).map_err(|e| e.to_string())?;
        }
        None => {
            conn.execute(
                "INSERT INTO skills (id, user_id, name, trigger, procedure, tools, success_count, failure_count) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![uuid::Uuid::new_v4().to_string(), user_id, name, trigger, procedure, tools_json, if success { 1 } else { 0 }, if success { 0 } else { 1 }],
            ).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
/// Recall skills whose trigger/procedure match the query (FTS5 bm25),
/// restricted to this user's skills plus global ones, and only net-positive
/// skills (successes >= failures). Query terms are individually quoted so
/// user text can never break FTS5 syntax.
pub(crate) fn recall_skills(conn: &Connection, user_id: Option<&str>, query: &str, limit: usize) -> Vec<Value> {
    let terms = keywords(query, 8);
    if terms.is_empty() { return Vec::new(); }
    let fts_query = terms.iter().map(|t| format!("\"{}\"", t)).collect::<Vec<_>>().join(" OR ");
    let mut stmt = match conn.prepare(
        "SELECT s.id, s.name, s.trigger, s.procedure, s.tools, s.success_count, s.failure_count, s.updated_at FROM skills_fts f JOIN skills s ON s.rowid = f.rowid WHERE skills_fts MATCH ?1 AND (s.user_id IS ?2 OR s.user_id IS NULL) AND s.success_count >= s.failure_count ORDER BY bm25(skills_fts), s.success_count DESC LIMIT ?3",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows = stmt.query_map(params![fts_query, user_id, limit as i64], |r| {
        Ok(json!({
            "id": r.get::<_, String>(0)?,
            "name": r.get::<_, String>(1)?,
            "trigger": r.get::<_, String>(2)?,
            "procedure": r.get::<_, String>(3)?,
            "tools": r.get::<_, String>(4)?,
            "success_count": r.get::<_, i64>(5)?,
            "failure_count": r.get::<_, i64>(6)?,
            "updated_at": r.get::<_, String>(7)?,
        }))
    });
    match rows {
        Ok(rows) => rows.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

/// Format recalled skills for injection into an agent system prompt.
pub(crate) fn format_skills_for_prompt(skills: &[Value]) -> String {
    if skills.is_empty() { return String::new(); }
    let mut out = String::from("Learned finance knowledge from past sessions on this device, each stamped with when it was recorded. Stored prices, valuations and figures are HISTORICAL and change daily — never quote them as current; always re-fetch live data for present-day values and use memory only for context (past research, conclusions, preferences):");
    for s in skills {
        let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let procedure = s.get("procedure").and_then(|v| v.as_str()).unwrap_or("");
        let updated = s.get("updated_at").and_then(|v| v.as_str()).unwrap_or("");
        let stamp = if updated.len() >= 10 { &updated[..10] } else { updated };
        out.push_str(&format!("\n- {} (recorded {})\n{}", name, stamp, procedure));
    }
    out
}

#[tauri::command]
pub(crate) fn memory_list_skills(state: State<'_, crate::DbState>) -> Result<Value, String> {
    let conn = lock_conn(&state)?;
    let user_id = crate::session_user_id(&conn);
    let mut stmt = conn.prepare(
        "SELECT id, name, trigger, procedure, tools, success_count, failure_count, updated_at FROM skills WHERE user_id IS ?1 OR user_id IS NULL ORDER BY success_count DESC, updated_at DESC LIMIT 100",
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map(params![user_id], |r| {
        Ok(json!({
            "id": r.get::<_, String>(0)?,
            "name": r.get::<_, String>(1)?,
            "trigger": r.get::<_, String>(2)?,
            "procedure": r.get::<_, String>(3)?,
            "tools": r.get::<_, String>(4)?,
            "success_count": r.get::<_, i64>(5)?,
            "failure_count": r.get::<_, i64>(6)?,
            "updated_at": r.get::<_, String>(7)?,
        }))
    }).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows { out.push(r.map_err(|e| e.to_string())?); }
    Ok(json!(out))
}

#[tauri::command]
pub(crate) fn memory_delete_skill(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<bool, String> {
    let id = payload.as_ref().and_then(|p| p.get("id")).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let conn = lock_conn(&state)?;
    conn.execute("DELETE FROM skills WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub(crate) fn memory_clear_skills(state: State<'_, crate::DbState>) -> Result<bool, String> {
    let conn = lock_conn(&state)?;
    let user_id = crate::session_user_id(&conn);
    conn.execute("DELETE FROM skills WHERE user_id IS ?1", params![user_id]).map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM agent_episodes WHERE user_id IS ?1", params![user_id]).map_err(|e| e.to_string())?;
    Ok(true)
}


fn load_user_skills(conn: &Connection, user_id: Option<&str>) -> Result<Vec<Value>, String> {
    let mut stmt = conn.prepare(
        "SELECT id, name, trigger, procedure, tools, success_count, failure_count, updated_at FROM skills WHERE user_id IS ?1 ORDER BY success_count DESC, updated_at DESC LIMIT 100",
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map(params![user_id], |r| {
        Ok(json!({
            "id": r.get::<_, String>(0)?,
            "name": r.get::<_, String>(1)?,
            "trigger": r.get::<_, String>(2)?,
            "procedure": r.get::<_, String>(3)?,
            "tools": r.get::<_, String>(4)?,
            "success_count": r.get::<_, i64>(5)?,
            "failure_count": r.get::<_, i64>(6)?,
            "updated_at": r.get::<_, String>(7)?,
        }))
    }).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows { out.push(r.map_err(|e| e.to_string())?); }
    Ok(out)
}

fn replace_user_skills(conn: &Connection, user_id: Option<&str>, rows: &[Value]) -> Result<(), String> {
    conn.execute("DELETE FROM skills WHERE user_id IS ?1", params![user_id]).map_err(|e| e.to_string())?;
    for r in rows {
        let get_s = |k: &str| r.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        let id = { let v = get_s("id"); if v.is_empty() { uuid::Uuid::new_v4().to_string() } else { v } };
        conn.execute(
            "INSERT INTO skills (id, user_id, name, trigger, procedure, tools, success_count, failure_count) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, user_id, get_s("name"), get_s("trigger"), get_s("procedure"), get_s("tools"), r.get("success_count").and_then(|v| v.as_i64()).unwrap_or(1), r.get("failure_count").and_then(|v| v.as_i64()).unwrap_or(0)],
        ).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn backup_user_skills(conn: &Connection, user_id: Option<&str>, rows: &[Value]) -> Result<i64, String> {
    conn.execute("INSERT INTO memory_backups (user_id, payload) VALUES (?1, ?2)", params![user_id, json!(rows).to_string()]).map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// Hermes-style memory review: one model pass over every learned skill
/// merges duplicates, drops tool choreography/narration and undated
/// price levels, and keeps only durable finance facts. The previous
/// set is snapshotted to memory_backups so the user can undo.
#[tauri::command]
pub(crate) async fn memory_consolidate(state: State<'_, crate::DbState>) -> Result<Value, String> {
    let (skills, user_id) = {
        let conn = lock_conn(&state)?;
        let uid = crate::session_user_id(&conn);
        let rows = load_user_skills(&conn, uid.as_deref())?;
        (rows, uid)
    };
    let before = skills.len();
    if before <= 1 { return Ok(json!({"before": before, "after": before, "dropped": 0, "backupId": Value::Null})); }
    let (pid, mdl, base, key) = {
        let conn = lock_conn(&state)?;
        crate::llm::resolve_provider(&conn, None, None)
    };
    if mdl.is_empty() { return Err("No model available to summarize memory. Pick a provider/model first.".to_string()); }
    let compact: Vec<Value> = skills.iter().take(60).map(|s| json!({
        "name": s.get("name").cloned().unwrap_or(Value::Null),
        "trigger": s.get("trigger").cloned().unwrap_or(Value::Null),
        "procedure": s.get("procedure").and_then(|v| v.as_str()).map(|p| Value::String(p.chars().take(1200).collect::<String>())).unwrap_or(Value::Null),
    })).collect();
    let prompt = format!("You are consolidating an agent memory store. Merge these learned skills into at most 40 clean skills. Keep ONLY durable finance facts: tickers with dated findings, ratio/valuation conclusions, strategies, and user preferences. DELETE tool workflows and choreography, progress narration, duplicates, generic filler, and undated price levels (keep a price only together with its date). Each skill: name short (e.g. 'RELIANCE - key findings'), trigger = ticker + lowercase keywords separated by spaces, procedure = bullet lines each starting with '- '. Output ONLY a JSON array of objects with keys name, trigger, procedure. No prose outside the JSON.

Skills:
{}", json!(compact));
    let msgs = vec![
        json!({"role": "system", "content": "You consolidate memory stores. Reply with only the JSON array."}),
        json!({"role": "user", "content": prompt}),
    ];
    let raw = crate::llm::chat_complete_with(&pid, &mdl, &base, &key, msgs, 0.2, crate::llm::CHAT_MAX_TOKENS).await?;
    let start = raw.find('[').ok_or_else(|| "consolidation reply had no JSON array".to_string())?;
    let end = raw.rfind(']').ok_or_else(|| "consolidation reply had no JSON array".to_string())?;
    let parsed: Vec<Value> = serde_json::from_str(&raw[start..=end]).map_err(|e| format!("consolidation reply was not valid JSON: {}", e))?;
    let mut cleaned: Vec<Value> = Vec::new();
    for item in parsed {
        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let procedure = item.get("procedure").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if name.is_empty() || procedure.len() < 20 { continue; }
        let trigger = { let t = item.get("trigger").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(); if t.is_empty() { name.clone() } else { t } };
        let prev_success = skills.iter().filter(|s| s.get("name").and_then(|v| v.as_str()).map(|n| n.eq_ignore_ascii_case(&name)).unwrap_or(false)).map(|s| s.get("success_count").and_then(|v| v.as_i64()).unwrap_or(0)).max().unwrap_or(1);
        cleaned.push(json!({"name": name.chars().take(80).collect::<String>(), "trigger": trigger.chars().take(200).collect::<String>(), "procedure": procedure.chars().take(3000).collect::<String>(), "tools": "[]", "success_count": prev_success.max(1), "failure_count": 0}));
        if cleaned.len() >= 40 { break; }
    }
    if cleaned.is_empty() { return Err("consolidation produced no valid skills; memory unchanged".to_string()); }
    let after = cleaned.len();
    let conn = lock_conn(&state)?;
    let backup_id = backup_user_skills(&conn, user_id.as_deref(), &skills)?;
    replace_user_skills(&conn, user_id.as_deref(), &cleaned)?;
    Ok(json!({"before": before, "after": after, "dropped": before.saturating_sub(after), "backupId": backup_id}))
}

#[tauri::command]
pub(crate) fn memory_restore_backup(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<bool, String> {
    let id = payload.as_ref().and_then(|p| p.get("id")).and_then(|v| v.as_i64()).unwrap_or(0);
    let conn = lock_conn(&state)?;
    let user_id = crate::session_user_id(&conn);
    let text: String = conn.query_row("SELECT payload FROM memory_backups WHERE id = ?1", params![id], |r| r.get(0)).optional().map_err(|e| e.to_string())?.ok_or_else(|| "backup not found".to_string())?;
    let rows: Vec<Value> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let current = load_user_skills(&conn, user_id.as_deref())?;
    let _ = backup_user_skills(&conn, user_id.as_deref(), &current)?;
    replace_user_skills(&conn, user_id.as_deref(), &rows)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finance_facts_reject_choreography_and_ungrounded() {
        let facts = finance_facts("browser_read returned page 3 for AAPL stock price today. The market was up 2 percent in morning trade. AAPL P/E ratio is 28.5 with revenue growth of 11%.", 8);
        assert_eq!(facts.len(), 1, "{:?}", facts);
        assert!(facts[0].contains("P/E"));
    }

    fn temp_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        conn
    }

    #[test]
    fn finance_findings_distill_to_skill_and_recall() {
        let conn = temp_db();
        let tools = vec!["market_quote".to_string(), "calculate".to_string()];
        let answer = "RELIANCE future value is **232,339** after 10 years at 12% annual return. Its P/E ratio is 28.5 with revenue growth of 11% year on year.";
        record_episode(&conn, Some("u1"), "Compute SIP returns for RELIANCE portfolio monthly", &tools, "success", "", answer).unwrap();
        let (n, successes): (i64, i64) = conn.query_row("SELECT COUNT(*), COALESCE(SUM(success_count), 0) FROM skills", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(n, 1);
        assert_eq!(successes, 1);
        let (name, procedure): (String, String) = conn.query_row("SELECT name, procedure FROM skills", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert!(name.contains("RELIANCE"), "skill name should carry the finance topic: {}", name);
        assert!(procedure.contains("232,339"), "skill must store the finance figure, not tool steps: {}", procedure);
        assert!(!procedure.contains("gather/compute"), "generic tool choreography must not be stored: {}", procedure);
        // Repeat reinforces the same skill (dedup by name+trigger).
        record_episode(&conn, Some("u1"), "Compute SIP returns for RELIANCE portfolio monthly", &tools, "success", "", answer).unwrap();
        let (n2, s2): (i64, i64) = conn.query_row("SELECT COUNT(*), COALESCE(SUM(success_count), 0) FROM skills", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(n2, 1);
        assert_eq!(s2, 2);
        // Recall for a similar finance task finds it and formats into a prompt block.
        let skills = recall_skills(&conn, Some("u1"), "RELIANCE SIP returns portfolio", 3);
        assert!(!skills.is_empty(), "expected recalled finance skill");
        let text = format_skills_for_prompt(&skills);
        assert!(text.contains("232,339") && text.contains("RELIANCE"), "prompt block: {}", text);
        // Another user cannot see this user's knowledge.
        assert!(recall_skills(&conn, Some("u2"), "RELIANCE SIP returns portfolio", 3).is_empty());
        // Failure episodes are recorded without breaking recall.
        record_episode(&conn, Some("u1"), "Break down something completely different please", &["fetch_page".to_string()], "failure", "timed out", "").unwrap();
        let eps: i64 = conn.query_row("SELECT COUNT(*) FROM agent_episodes", [], |r| r.get(0)).unwrap();
        assert_eq!(eps, 3);
    }

    #[test]
    fn window_distillation_learns_from_last_50_messages() {
        let conn = temp_db();
        conn.execute("INSERT INTO conversations (id, title, mode, user_id) VALUES ('c1', 'T', 'byok', 'u1')", []).unwrap();
        for i in 0..55 {
            let (role, content) = if i == 10 {
                ("assistant", "RELIANCE trades at P/E 28.5 with revenue growth of 11% year on year.")
            } else if i % 2 == 0 {
                ("user", "tell me more about the outlook")
            } else {
                ("assistant", "Sure, here is more context on the sector trend.")
            };
            conn.execute("INSERT INTO messages (id, conversation_id, role, content) VALUES (?1, 'c1', ?2, ?3)", params![format!("m{}", i), role, content]).unwrap();
        }
        let window = recent_transcript(&conn, "c1", LEARNING_WINDOW_MESSAGES);
        assert_eq!(window.lines().count(), 50, "window must cover the last 50 messages");
        record_episode_window(&conn, Some("u1"), "continue", &["web_search".to_string()], "success", "", "Here is more context.", &window).unwrap();
        let procedure: String = conn.query_row("SELECT procedure FROM skills ORDER BY updated_at DESC LIMIT 1", [], |r| r.get(0)).unwrap_or_default();
        assert!(procedure.contains("28.5"), "window finding must be distilled into the skill: {}", procedure);
        // A later window accumulates: new fact merges, old fact survives.
        record_episode_window(&conn, Some("u1"), "RELIANCE peers?", &["web_search".to_string()], "success", "", "RELIANCE peers trade at EV/EBITDA 14.2 while RELIANCE earnings yield implies 18.9 today.", "").unwrap();
        let (n, procedure2): (i64, String) = conn.query_row("SELECT COUNT(*), COALESCE(MAX(procedure), '') FROM skills", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(n, 1, "same topic must keep reinforcing one skill");
        assert!(procedure2.contains("28.5") && procedure2.contains("14.2"), "skills must compound across windows: {}", procedure2);
    }
    #[test]
    fn non_finance_episode_creates_no_skill() {
        let conn = temp_db();
        record_episode(&conn, Some("u1"), "Write a poem about cats", &["web_search".to_string()], "success", "", "The cat sat quietly on the mat all day long in the sun.").unwrap();
        let skills: i64 = conn.query_row("SELECT COUNT(*) FROM skills", [], |r| r.get(0)).unwrap();
        assert_eq!(skills, 0, "non-finance sessions must not pollute finance memory");
        let eps: i64 = conn.query_row("SELECT COUNT(*) FROM agent_episodes", [], |r| r.get(0)).unwrap();
        assert_eq!(eps, 1);
    }

    #[test]
    fn recall_survives_fts_syntax_in_query() {
        let conn = temp_db();
        let v = recall_skills(&conn, Some("u1"), "OR NEAR( \"unbalanced AND *", 3);
        assert!(v.is_empty());
    }
}

#[cfg(test)]
mod tests_reinforce {
    use super::*;

    fn temp_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        conn
    }

    #[test]
    fn same_ticker_different_phrasings_reinforce_one_skill() {
        let conn = temp_db();
        let tools = vec!["research_symbol".to_string()];
        record_episode(&conn, Some("u1"), "RELIANCE valuation P/E today", &tools, "success", "", "RELIANCE trades at P/E 28.5 with revenue growth of 11%.").unwrap();
        record_episode(&conn, Some("u1"), "Is RELIANCE overvalued versus peers", &tools, "success", "", "RELIANCE peers trade at lower EV/EBITDA multiples than RELIANCE today.").unwrap();
        let (n, successes, trigger): (i64, i64, String) = conn.query_row("SELECT COUNT(*), COALESCE(SUM(success_count), 0), COALESCE(MAX(trigger), '') FROM skills", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(n, 1, "same ticker must reinforce one skill, trigger={}", trigger);
        assert_eq!(successes, 2);
        assert!(trigger.contains("overvalued"), "merged trigger keeps both phrasings: {}", trigger);
        // Recall formatting stamps the recorded date for staleness framing.
        let skills = recall_skills(&conn, Some("u1"), "RELIANCE valuation", 3);
        let text = format_skills_for_prompt(&skills);
        assert!(text.contains("recorded 20"), "dated recall expected: {}", text);
        assert!(text.contains("HISTORICAL"), "anti-stale instruction expected: {}", text);
    }
}
