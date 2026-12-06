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
fn finance_facts(answer: &str) -> Vec<String> {
    let mut facts: Vec<String> = Vec::new();
    let has_finance_word = |s: &str| {
        let low = s.to_lowercase();
        FINANCE_TERMS.iter().any(|t| low.contains(t)) || low.contains("p/e") || low.contains('%') || low.contains('$') || low.contains('₹')
    };
    for chunk in answer.split(|c: char| c == '\n' || c == '.') {
        let s = chunk.trim().trim_start_matches(['-', '*', '#', ' ']);
        if s.len() < 25 || s.len() > 220 { continue; }
        let has_digit = s.chars().any(|c| c.is_ascii_digit());
        if has_digit && has_finance_word(s) && !facts.contains(&s.to_string()) {
            facts.push(s.to_string());
            if facts.len() >= 4 { break; }
        }
    }
    facts
}

/// Record one episode and distill/update the matching FINANCE skill.
/// Finance app rule: skills store finance knowledge (tickers, figures,
/// conclusions from the answer), never generic tool choreography. Sessions
/// with no finance signal record an episode but create no skill.
pub(crate) fn record_episode(conn: &Connection, user_id: Option<&str>, task: &str, tools: &[String], outcome: &str, lesson: &str, answer: &str) -> Result<(), String> {
    let episode_id = uuid::Uuid::new_v4().to_string();
    let workflow = tools.join(" -> ");
    conn.execute(
        "INSERT INTO agent_episodes (id, user_id, task, workflow, outcome, lesson) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![episode_id, user_id, task.chars().take(500).collect::<String>(), workflow, outcome, lesson.chars().take(300).collect::<String>()],
    ).map_err(|e| e.to_string())?;

    let mut tickers = extract_tickers(task);
    for t in extract_tickers(answer) { if !tickers.contains(&t) { tickers.push(t); } }
    let facts = finance_facts(answer);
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
        for f in &facts {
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
    let existing: Option<(String, String)> = if !tickers.is_empty() {
        conn.query_row(
            "SELECT id, trigger FROM skills WHERE user_id IS ?1 AND instr(trigger, ?2) > 0 ORDER BY success_count DESC, updated_at DESC LIMIT 1",
            params![user_id, tickers[0]],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        ).optional().map_err(|e| e.to_string())?
    } else {
        conn.query_row(
            "SELECT id, trigger FROM skills WHERE name = ?1 AND trigger = ?2 AND user_id IS ?3",
            params![name, trigger, user_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        ).optional().map_err(|e| e.to_string())?
    };
    match existing {
        Some((id, existing_trigger)) => {
            let mut merged: Vec<String> = existing_trigger.split_whitespace().map(|s| s.to_string()).collect();
            for w in trigger.split_whitespace() {
                if !merged.iter().any(|m| m.eq_ignore_ascii_case(w)) { merged.push(w.to_string()); }
            }
            let merged_trigger = merged.iter().take(16).cloned().collect::<Vec<_>>().join(" ");
            conn.execute(
                "UPDATE skills SET trigger = ?6, success_count = success_count + ?1, failure_count = failure_count + ?2, procedure = CASE WHEN length(?3) > length(procedure) THEN ?3 ELSE procedure END, tools = ?4, updated_at = datetime('now') WHERE id = ?5",
                params![if success { 1 } else { 0 }, if success { 0 } else { 1 }, procedure, tools_json, id, merged_trigger],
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

#[cfg(test)]
mod tests {
    use super::*;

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
