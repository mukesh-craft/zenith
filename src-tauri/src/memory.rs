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

/// Record one episode and distill/update the matching skill. Deterministic
/// (no model call): the workflow is the actual tool sequence that ran, the
/// procedure is written from it, and repeated patterns reinforce the skill.
pub(crate) fn record_episode(conn: &Connection, user_id: Option<&str>, task: &str, tools: &[String], outcome: &str, lesson: &str) -> Result<(), String> {
    let episode_id = uuid::Uuid::new_v4().to_string();
    let workflow = tools.join(" -> ");
    conn.execute(
        "INSERT INTO agent_episodes (id, user_id, task, workflow, outcome, lesson) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![episode_id, user_id, task.chars().take(500).collect::<String>(), workflow, outcome, lesson.chars().take(300).collect::<String>()],
    ).map_err(|e| e.to_string())?;

    let mut unique_tools: Vec<String> = Vec::new();
    for t in tools { if !unique_tools.contains(t) { unique_tools.push(t.clone()); } }
    let name = if unique_tools.is_empty() { "Direct answer".to_string() } else { unique_tools.iter().take(3).cloned().collect::<Vec<_>>().join(" + ") };
    let trigger = keywords(task, 6).join(" ");
    if trigger.is_empty() { return Ok(()); }
    let mut steps: Vec<String> = Vec::new();
    for (i, t) in unique_tools.iter().enumerate() {
        steps.push(format!("{}. Use {} to gather/compute the evidence for this task.", i + 1, t));
    }
    if outcome == "success" {
        steps.push("Synthesize a direct answer with concrete numbers; verify figures before presenting.".to_string());
    } else if !lesson.trim().is_empty() {
        steps.push(format!("Avoid the last failure: {}", lesson.trim()));
    }
    let procedure = steps.join(" ");
    let tools_json = json!(unique_tools).to_string();
    let success = outcome == "success";
    let existing: Option<String> = conn.query_row(
        "SELECT id FROM skills WHERE name = ?1 AND trigger = ?2 AND user_id IS ?3",
        params![name, trigger, user_id],
        |r| r.get::<_, String>(0),
    ).optional().map_err(|e| e.to_string())?;
    match existing {
        Some(id) => {
            conn.execute(
                "UPDATE skills SET success_count = success_count + ?1, failure_count = failure_count + ?2, procedure = CASE WHEN length(?3) > length(procedure) THEN ?3 ELSE procedure END, tools = ?4, updated_at = datetime('now') WHERE id = ?5",
                params![if success { 1 } else { 0 }, if success { 0 } else { 1 }, procedure, tools_json, id],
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
        "SELECT s.id, s.name, s.trigger, s.procedure, s.tools, s.success_count, s.failure_count FROM skills_fts f JOIN skills s ON s.rowid = f.rowid WHERE skills_fts MATCH ?1 AND (s.user_id IS ?2 OR s.user_id IS NULL) AND s.success_count >= s.failure_count ORDER BY bm25(skills_fts), s.success_count DESC LIMIT ?3",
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
    let mut out = String::from("Learned skills from past successful workflows on this device (advisory — follow only when relevant to the current task):");
    for s in skills {
        let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let procedure = s.get("procedure").and_then(|v| v.as_str()).unwrap_or("");
        out.push_str(&format!("\n- {}: {}", name, procedure));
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
    fn episode_distills_to_skill_and_recalls() {
        let conn = temp_db();
        let tools = vec!["market_quote".to_string(), "calculate".to_string()];
        record_episode(&conn, Some("u1"), "Compute SIP returns for RELIANCE portfolio monthly", &tools, "success", "").unwrap();
        let (n, successes): (i64, i64) = conn.query_row("SELECT COUNT(*), COALESCE(SUM(success_count), 0) FROM skills", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(n, 1);
        assert_eq!(successes, 1);
        // Repeat of the same workflow reinforces the same skill (dedup).
        record_episode(&conn, Some("u1"), "Compute SIP returns for RELIANCE portfolio monthly", &tools, "success", "").unwrap();
        let (n2, s2): (i64, i64) = conn.query_row("SELECT COUNT(*), COALESCE(SUM(success_count), 0) FROM skills", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(n2, 1);
        assert_eq!(s2, 2);
        // Recall for a similar task finds it and formats into a prompt block.
        let skills = recall_skills(&conn, Some("u1"), "SIP returns for my RELIANCE portfolio", 3);
        assert!(!skills.is_empty(), "expected recalled skill");
        let text = format_skills_for_prompt(&skills);
        assert!(text.contains("calculate"), "prompt block should carry the procedure: {}", text);
        // Another user cannot see this user's skill.
        assert!(recall_skills(&conn, Some("u2"), "SIP returns RELIANCE portfolio", 3).is_empty());
        // Failure episodes are recorded without breaking recall.
        record_episode(&conn, Some("u1"), "Break down something completely different please", &["fetch_page".to_string()], "failure", "timed out").unwrap();
        let eps: i64 = conn.query_row("SELECT COUNT(*) FROM agent_episodes", [], |r| r.get(0)).unwrap();
        assert_eq!(eps, 3);
    }

    #[test]
    fn recall_survives_fts_syntax_in_query() {
        let conn = temp_db();
        let v = recall_skills(&conn, Some("u1"), "OR NEAR( \"unbalanced AND *", 3);
        assert!(v.is_empty());
    }
}
