// Harness^2-style self-optimization (model weights frozen):
//   Propose - generate ONE candidate guardrail/guidance line for the active
//             agent prompt, based on recent failure episodes in memory.
//   Probe   - run the candidate against the current prompt on the last 50
//             real user prompts (with their conversation messages) and score
//             both with label-free intrinsic metrics
//             (completion, formatting discipline, no narration, numeric care).
//   Compose - only if the candidate clearly beats the current prompt on the
//             probe set is the line appended to the saved agent prompt
//             (previous prompt backed up for one-click revert).
// No ground-truth labels are used; the base model and its tools are never
// modified - only this one guidance line in surrounding prompt text.

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use tauri::State;

fn lock_conn<'a>(state: &'a State<'_, crate::DbState>) -> Result<std::sync::MutexGuard<'a, Connection>, String> {
    state.0.lock().map_err(|e| e.to_string())
}

const NARRATION_MARKERS: &[&str] = &[
    "let me check", "i will search", "i'll search", "first, i", "step 1:", "i'll retry", "trying again",
];

/// Probe set size: candidates are judged over at least the last 50 real
/// user prompts (with conversation context), never a handful — small
/// samples reject good guidance and compose lucky noise.
const PROBE_LIMIT: usize = 50;
/// Preceding messages per probe prompt carried as conversation context.
const PROBE_CONTEXT_MESSAGES: usize = 6;
/// Label-free intrinsic quality score (0-100) for a probe answer.
pub(crate) fn score_probe_answer(prompt: &str, answer: &str) -> f64 {
    let a = answer.trim();
    if a.is_empty() { return 0.0; }
    let lower = a.to_lowercase();
    let mut score: f64 = 30.0;
    if !lower.starts_with("api error") && !lower.contains("[error:") { score += 20.0; }
    let len = a.chars().count();
    if (120..=6000).contains(&len) { score += 15.0; } else if len >= 40 { score += 5.0; }
    if !NARRATION_MARKERS.iter().any(|m| lower.contains(m)) { score += 10.0; }
    let prompt_has_number = prompt.chars().any(|c| c.is_ascii_digit());
    let answer_has_number = a.chars().any(|c| c.is_ascii_digit());
    if prompt_has_number && answer_has_number { score += 15.0; } else if !prompt_has_number { score += 5.0; }
    if a.contains("**") || a.contains("##") || a.contains("- ") { score += 10.0; }
    score.min(100.0)
}

fn heuristic_candidate(failures: &[(String, String)]) -> String {
    let joined = failures.iter().map(|(t, l)| format!("{} {}", t, l)).collect::<Vec<_>>().join(" ").to_lowercase();
    if joined.contains("429") || joined.contains("rate") {
        "Respect rate limits: never repeat a failed or rate-limited call; fall back to cached or alternate data sources instead.".to_string()
    } else if joined.contains("number") || joined.contains("calc") || joined.contains("sip") || joined.contains("emi") {
        "Verify every number with the calculate tool before presenting it, and show the short formula used.".to_string()
    } else {
        "Answer directly with verified figures; if a data point cannot be verified with tools, say so plainly instead of estimating.".to_string()
    }
}


/// Compose step (pure DB logic): append the candidate line only on a clear
/// probe win; always record the run with the previous prompt as backup.
pub(crate) fn compose_candidate(conn: &Connection, user_id: Option<&str>, agent_id: &str, prev_prompt: &str, candidate: &str, current_score: f64, candidate_score: f64, probes: usize) -> Result<(String, bool), String> {
    let composed = candidate_score > current_score + 3.0;
    let run_id = uuid::Uuid::new_v4().to_string();
    if composed {
        let new_prompt = format!("{}\n\n{}", prev_prompt, candidate);
        conn.execute(
            "UPDATE agents SET system_prompt = ?1, updated_at = datetime('now') WHERE id = ?2",
            params![new_prompt, agent_id],
        ).map_err(|e| e.to_string())?;
    }
    conn.execute(
        "INSERT INTO harness_runs (id, user_id, agent_id, proposed, prev_system_prompt, current_score, candidate_score, probes, composed) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![run_id, user_id, agent_id, candidate, prev_prompt, current_score, candidate_score, probes as i64, if composed { 1 } else { 0 }],
    ).map_err(|e| e.to_string())?;
    Ok((run_id, composed))
}

/// Revert one composed run: restore its backed-up prompt (pure DB logic).
pub(crate) fn revert_run(conn: &Connection, id: &str) -> Result<bool, String> {
    let found: Option<(String, String)> = conn.query_row(
        "SELECT agent_id, prev_system_prompt FROM harness_runs WHERE id = ?1", params![id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
    ).optional().map_err(|e| e.to_string())?;
    let Some((agent_id, prev_prompt)) = found else { return Ok(false); };
    conn.execute(
        "UPDATE agents SET system_prompt = ?1, updated_at = datetime('now') WHERE id = ?2",
        params![prev_prompt, agent_id],
    ).map_err(|e| e.to_string())?;
    conn.execute("UPDATE harness_runs SET composed = 0 WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
    Ok(true)
}
/// Last `limit` real user prompts, each with up to
/// PROBE_CONTEXT_MESSAGES preceding messages from its own conversation
/// (chronological, ending with the prompt itself), newest prompt first.
fn build_probes(conn: &Connection, limit: usize) -> Vec<Vec<Value>> {
    let mut stmt = match conn.prepare(
        "SELECT conversation_id, content, rowid, created_at FROM messages WHERE role = 'user' ORDER BY created_at DESC, rowid DESC LIMIT ?1",
    ) { Ok(s) => s, Err(_) => return Vec::new() };
    let rows = stmt.query_map(params![limit as i64], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, String>(3)?)));
    let Ok(rows) = rows else { return Vec::new() };
    let mut picked: Vec<(String, String, i64, String)> = Vec::new();
    for r in rows {
        if let Ok(v) = r {
            let txt = v.1.trim().to_string();
            if !txt.is_empty() { picked.push((v.0, txt, v.2, v.3)); }
        }
    }
    let mut out: Vec<Vec<Value>> = Vec::new();
    for (conv_id, content, rowid, created_at) in picked {
        let mut hist: Vec<(String, String)> = Vec::new();
        if let Ok(mut ctx_stmt) = conn.prepare(
            "SELECT role, content FROM messages WHERE conversation_id = ?1 AND role IN ('user', 'assistant') AND (created_at < ?2 OR (created_at = ?2 AND rowid < ?3)) ORDER BY created_at DESC, rowid DESC LIMIT ?4",
        ) {
            if let Ok(rs) = ctx_stmt.query_map(params![conv_id, created_at, rowid, PROBE_CONTEXT_MESSAGES as i64], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))) {
                hist = rs.flatten().collect();
            }
        }
        hist.reverse();
        let mut msgs: Vec<Value> = hist.iter().map(|(role, c)| json!({"role": role, "content": c})).collect();
        msgs.push(json!({"role": "user", "content": content}));
        out.push(msgs);
    }
    out
}
#[tauri::command]
pub(crate) async fn harness_optimize(state: State<'_, crate::DbState>) -> Result<Value, String> {
    let (pid, mdl, base, key, cands, agent_id, system_prompt, failures, user_id) = {
        let conn = lock_conn(&state)?;
        let r = crate::llm::resolve_provider(&conn, None, None);
        let c = crate::llm::provider_models(&conn, &r.0);
        let active_id = crate::db_setting(&conn, "active_agent_id").unwrap_or_default();
        let found = conn.query_row(
            "SELECT id, system_prompt FROM agents WHERE id = ?1", params![active_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        ).optional().map_err(|e| e.to_string())?;
        let (agent_id, system_prompt) = match found {
            Some(v) => v,
            None => {
                let row = conn.query_row(
                    "SELECT id, system_prompt FROM agents ORDER BY is_default DESC, created_at ASC LIMIT 1",
                    [],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                ).optional().map_err(|e| e.to_string())?.unwrap_or_default();
                row
            }
        };
        let user_id = crate::session_user_id(&conn);
        let mut stmt = conn.prepare(
            "SELECT task, lesson FROM agent_episodes WHERE outcome = 'failure' AND (user_id IS ?1 OR user_id IS NULL) ORDER BY created_at DESC LIMIT 20",
        ).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![user_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
        let mut failures: Vec<(String, String)> = Vec::new();
        for r in rows { if let Ok(v) = r { failures.push(v); } }
        (r.0, r.1, r.2, r.3, c, agent_id, system_prompt, failures, user_id)
    };

    let probes = {
        let conn = lock_conn(&state)?;
        build_probes(&conn, PROBE_LIMIT)
    };
    let probes = if probes.is_empty() {
        vec![
            vec![json!({"role": "user", "content": "What is the P/E ratio of RELIANCE and is it cheap versus its own history?"})],
            vec![json!({"role": "user", "content": "Compute an SIP of 10000 monthly for 10 years at 12%."})],
            vec![json!({"role": "user", "content": "Why is NIFTY falling today? Give the main drivers."})],
        ]
    } else { probes };
    harness_cycle(&state, user_id.as_deref(), &pid, &base, &key, &mdl, &cands, &agent_id, &system_prompt, &failures, &probes).await
}

/// One uncapped probe completion (system + message tail) with a single
/// backoff retry on error/empty, so transient rate limits do not zero a
/// probe. Returns the answer text ("" when the provider gave nothing).
async fn probe_call(pid: &str, base: &str, key: &str, mdl: &str, cands: &[String], sys: &str, tail: &[Value]) -> String {
    let mut messages = vec![json!({"role": "system", "content": sys})];
    messages.extend(tail.iter().cloned());
    match crate::llm::chat_complete_cascade_with(pid, base, key, mdl, cands, messages.clone(), 0.3, crate::llm::CHAT_MAX_TOKENS).await {
        Ok((a, _, _)) if !a.trim().is_empty() => a,
        _ => {
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
            crate::llm::chat_complete_cascade_with(pid, base, key, mdl, cands, messages, 0.3, crate::llm::CHAT_MAX_TOKENS).await.map(|(a, _, _)| a).unwrap_or_default()
        }
    }
}
/// Core Propose -> Probe -> Compose cycle with the base model frozen.
/// Provider params + probe prompts are injected so tests can drive the
/// cycle against a local mock OpenAI-compatible server on a temp DB.
pub(crate) async fn harness_cycle(state: &crate::DbState, user_id: Option<&str>, pid: &str, base: &str, key: &str, mdl: &str, cands: &[String], agent_id: &str, system_prompt: &str, failures: &[(String, String)], probes: &[Vec<Value>]) -> Result<Value, String> {
    // ---- Propose ----
    let failure_text = if failures.is_empty() {
        "(no recent failures recorded)".to_string()
    } else {
        failures.iter().enumerate().map(|(i, (t, l))| format!("{}. Task: {} | Lesson: {}", i + 1, t.chars().take(200).collect::<String>(), l.chars().take(200).collect::<String>())).collect::<Vec<_>>().join("\n")
    };
    let propose_messages = vec![
        json!({"role": "system", "content": "You optimize the system prompt of a finance AI agent. Propose exactly ONE short imperative guardrail line (max 280 characters) that would prevent the failures below. Output only that line, no preamble, no quotes, no markdown."}),
        json!({"role": "user", "content": format!("Recent failures:\n{}\n\nCurrent system prompt (truncated):\n{}", failure_text, system_prompt.chars().take(3500).collect::<String>())}),
    ];
    let proposed_raw = crate::llm::chat_complete_cascade_with(&pid, &base, &key, &mdl, &cands, propose_messages, 0.4, crate::llm::CHAT_MAX_TOKENS).await;
    let candidate = match proposed_raw {
        Ok((text, _, _)) => {
            let line = text.lines().map(|l| l.trim()).find(|l| !l.is_empty()).unwrap_or("").trim_matches('"').trim_matches('\'').trim_start_matches("- ").trim();
            let capped: String = line.chars().take(300).collect();
            if capped.chars().count() >= 20 { capped } else { heuristic_candidate(failures) }
        }
        Err(_) => heuristic_candidate(&failures),
    };

    // ---- Probe ----
    // Each probe is a full message list (recent conversation context +
    // the user prompt), called UNCAPPED (full provider window, like
    // chat): a fixed small max_tokens starves reasoning models — hidden
    // thinking eats the budget and content comes back empty. Run order
    // alternates per probe so rate limiting cannot systematically
    // disadvantage the side that happens to run second, and probes where
    // BOTH sides came back empty are excluded from the averages (the
    // provider simply gave no signal). Chunks keep concurrency gentle.
    let cand_sys_full = format!("{}\n\n{}", system_prompt, candidate);
    let mut cur_total = 0.0f64;
    let mut cand_total = 0.0f64;
    let mut valid_probes = 0usize;
    let (mut cur_empty, mut cand_empty, mut excluded) = (0usize, 0usize, 0usize);
    let mut probe_start = 0usize;
    for chunk in probes.chunks(3) {
        let mut futs = Vec::new();
        for (off, msgs) in chunk.iter().enumerate() {
            let idx = probe_start + off;
            let q = msgs.last().and_then(|m| m.get("content")).and_then(|v| v.as_str()).unwrap_or("").to_string();
            let sys_cur = system_prompt.to_string();
            let sys_cand = cand_sys_full.clone();
            let msgs_cur = msgs.clone();
            let msgs_cand = msgs.clone();
            let (pid_s, base_s, key_s, mdl_s) = (pid.to_string(), base.to_string(), key.to_string(), mdl.to_string());
            let cands_s: Vec<String> = cands.to_vec();
            let cand_first = idx % 2 == 1;
            futs.push(async move {
                let (cur_ans, cand_ans) = if cand_first {
                    let c = probe_call(&pid_s, &base_s, &key_s, &mdl_s, &cands_s, &sys_cand, &msgs_cand).await;
                    let u = probe_call(&pid_s, &base_s, &key_s, &mdl_s, &cands_s, &sys_cur, &msgs_cur).await;
                    (u, c)
                } else {
                    let u = probe_call(&pid_s, &base_s, &key_s, &mdl_s, &cands_s, &sys_cur, &msgs_cur).await;
                    let c = probe_call(&pid_s, &base_s, &key_s, &mdl_s, &cands_s, &sys_cand, &msgs_cand).await;
                    (u, c)
                };
                (q, cur_ans, cand_ans)
            });
        }
        probe_start += chunk.len();
        for (q, cur_ans, cand_ans) in futures::future::join_all(futs).await {
            let ce = cur_ans.trim().is_empty();
            let ke = cand_ans.trim().is_empty();
            if ce { cur_empty += 1; }
            if ke { cand_empty += 1; }
            if ce && ke { excluded += 1; continue; }
            valid_probes += 1;
            cur_total += score_probe_answer(&q, &cur_ans);
            cand_total += score_probe_answer(&q, &cand_ans);
        }
    }
    let n = valid_probes.max(1) as f64;
    let current_score = cur_total / n;
    let candidate_score = cand_total / n;

    // ---- Compose ----
    let (run_id, composed) = {
        let conn = state.0.lock().map_err(|e| e.to_string())?;
        compose_candidate(&conn, user_id, agent_id, system_prompt, &candidate, current_score, candidate_score, probes.len())?
    };
    Ok(json!({
        "runId": run_id,
        "proposed": candidate,
        "currentScore": (current_score * 10.0).round() / 10.0,
        "candidateScore": (candidate_score * 10.0).round() / 10.0,
        "probes": probes.len(),
        "probeFailures": {"current": cur_empty, "candidate": cand_empty, "excluded": excluded},
        "composed": composed,
    }))

}

#[tauri::command]
pub(crate) fn harness_runs(state: State<'_, crate::DbState>) -> Result<Value, String> {
    let conn = lock_conn(&state)?;
    let mut stmt = conn.prepare(
        "SELECT id, agent_id, proposed, current_score, candidate_score, probes, composed, created_at FROM harness_runs ORDER BY created_at DESC LIMIT 20",
    ).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| {
        Ok(json!({
            "id": r.get::<_, String>(0)?,
            "agent_id": r.get::<_, String>(1)?,
            "proposed": r.get::<_, String>(2)?,
            "current_score": r.get::<_, f64>(3)?,
            "candidate_score": r.get::<_, f64>(4)?,
            "probes": r.get::<_, i64>(5)?,
            "composed": r.get::<_, i64>(6)?,
            "created_at": r.get::<_, String>(7)?,
        }))
    }).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows { out.push(r.map_err(|e| e.to_string())?); }
    Ok(json!(out))
}

#[tauri::command]
pub(crate) fn harness_revert(state: State<'_, crate::DbState>, payload: Option<Value>) -> Result<bool, String> {
    let id = payload.as_ref().and_then(|p| p.get("id")).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let conn = lock_conn(&state)?;
    revert_run(&conn, &id)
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
    fn probe_scoring_rewards_clean_answers() {
        let good = score_probe_answer(
            "Compute SIP of 10000 at 12%",
            "## Result\n\nThe future value is **232,339** after 10 years.\n\n- Monthly investment: 10,000\n- Assumed return: 12%",
        );
        let bad = score_probe_answer(
            "Compute SIP of 10000 at 12%",
            "Let me check, I'll search for this. Step 1: I will try to find the formula and then maybe compute it later on.",
        );
        assert!(good > bad + 15.0, "good {} should beat bad {}", good, bad);
        assert_eq!(score_probe_answer("anything", ""), 0.0);
        assert!(score_probe_answer("anything", "API Error (429): rate limited") < 50.0);
    }

    #[test]
    fn heuristic_candidate_branches() {
        assert!(heuristic_candidate(&[("q".into(), "429 rate limit".into())]).contains("rate limits"));
        assert!(heuristic_candidate(&[("sip calc".into(), "numeric error".into())]).contains("calculate"));
    }

    #[test]
    fn build_probes_covers_last_50_prompts_with_context() {
        let conn = temp_db();
        conn.execute("INSERT INTO conversations (id, title, mode, user_id) VALUES ('c1', 'T', 'byok', 'u1')", []).unwrap();
        for i in 0..55 {
            conn.execute("INSERT INTO messages (id, conversation_id, role, content) VALUES (?1, 'c1', 'user', ?2)", params![format!("u{}", i), format!("question number {}", i)]).unwrap();
            conn.execute("INSERT INTO messages (id, conversation_id, role, content) VALUES (?1, 'c1', 'assistant', ?2)", params![format!("a{}", i), format!("answer number {}", i)]).unwrap();
        }
        let probes = build_probes(&conn, PROBE_LIMIT);
        assert_eq!(probes.len(), 50, "probes must cover the last 50 prompts");
        let newest = &probes[0];
        assert_eq!(newest.last().unwrap().get("content").and_then(|v| v.as_str()), Some("question number 54"), "newest prompt first");
        assert!(newest.len() > 1, "probe must carry preceding conversation messages: {:?}", newest.len());
        assert_eq!(newest.first().unwrap().get("role").and_then(|v| v.as_str()), Some("user"));
        assert_eq!(newest[newest.len() - 2].get("content").and_then(|v| v.as_str()), Some("answer number 53"), "context must immediately precede the prompt");
    }
    #[test]
    fn compose_and_revert_roundtrip() {
        let conn = temp_db();
        conn.execute(
            "INSERT INTO agents (id, name, description, system_prompt, tools, is_default) VALUES ('a1', 'A', '', 'BASE PROMPT', '[]', 1)",
            [],
        ).unwrap();
        let (run_id, composed) = compose_candidate(&conn, Some("u1"), "a1", "BASE PROMPT", "Always verify numbers with calculate.", 50.0, 80.0, 6).unwrap();
        assert!(composed);
        let prompt: String = conn.query_row("SELECT system_prompt FROM agents WHERE id = 'a1'", [], |r| r.get(0)).unwrap();
        assert!(prompt.contains("Always verify numbers"));
        assert!(revert_run(&conn, &run_id).unwrap());
        let prompt2: String = conn.query_row("SELECT system_prompt FROM agents WHERE id = 'a1'", [], |r| r.get(0)).unwrap();
        assert_eq!(prompt2, "BASE PROMPT");
        // A losing candidate is not composed.
        let (_, composed2) = compose_candidate(&conn, Some("u1"), "a1", "BASE PROMPT", "Weak line", 80.0, 50.0, 6).unwrap();
        assert!(!composed2);
    }
}

#[cfg(test)]
mod tests_e2e {
    use super::*;
    fn run_async<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap().block_on(f)
    }

    #[test]
    fn harness_cycle_e2e_mock_provider_compose_and_revert() {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        conn.execute(
            "INSERT INTO agents (id, name, description, system_prompt, tools, is_default) VALUES ('a1', 'A', '', 'BASE PROMPT', '[]', 1)",
            [],
        ).unwrap();
        let state = crate::DbState(std::sync::Mutex::new(conn));
        let (port, bodies) = crate::llm::test_support::start_mock(|_path, body| {
            let content = if body.contains("Propose exactly ONE") {
                "Always verify every figure with the calculate tool before answering."
            } else if body.contains("Always verify every figure") {
                "## Result\n\nThe future value is **232,339**.\n\n- Monthly investment: 10,000\n- Assumed return: 12% per year"
            } else {
                "Let me check, I'll search for this step by step and then maybe compute an answer later."
            };
            json!({"choices": [{"message": {"content": content}}]}).to_string()
        });
        let base = format!("http://127.0.0.1:{}/v1", port);
        let failures = vec![("Why is NIFTY falling today".to_string(), "429 rate limit".to_string())];
        let probes = vec![
            vec![json!({"role": "user", "content": "Compute SIP of 10000 monthly at 12%"})],
            vec![json!({"role": "user", "content": "What is the RELIANCE P/E ratio?"})],
        ];
        let result = run_async(harness_cycle(
            &state, Some("u1"), "openai", &base, "", "mock-model", &["mock-model".to_string()],
            "a1", "BASE PROMPT", &failures, &probes,
        )).unwrap();
        assert_eq!(result.get("composed").and_then(|v| v.as_bool()), Some(true), "result: {}", result);
        assert!(result.get("candidateScore").and_then(|v| v.as_f64()).unwrap() > result.get("currentScore").and_then(|v| v.as_f64()).unwrap());
        assert!(bodies.lock().unwrap().len() >= 5, "expected propose + 2x2 probe calls");
        let run_id = result.get("runId").and_then(|v| v.as_str()).unwrap().to_string();
        let conn = state.0.lock().unwrap();
        let prompt: String = conn.query_row("SELECT system_prompt FROM agents WHERE id = 'a1'", [], |r| r.get(0)).unwrap();
        assert!(prompt.contains("Always verify every figure"));
        assert!(revert_run(&conn, &run_id).unwrap());
        let prompt2: String = conn.query_row("SELECT system_prompt FROM agents WHERE id = 'a1'", [], |r| r.get(0)).unwrap();
        assert_eq!(prompt2, "BASE PROMPT");
    }

    #[test]
    fn harness_cycle_reports_probe_failures_and_excludes_both_empty() {
        let conn = Connection::open_in_memory().unwrap();
        crate::init_db(&conn).unwrap();
        conn.execute(
            "INSERT INTO agents (id, name, description, system_prompt, tools, is_default) VALUES ('a1', 'A', '', 'BASE PROMPT', '[]', 1)",
            [],
        ).unwrap();
        let state = crate::DbState(std::sync::Mutex::new(conn));
        let (port, _bodies) = crate::llm::test_support::start_mock(|_path, body| {
            let content = if body.contains("Propose exactly ONE") {
                "Always verify every figure with the calculate tool before answering."
            } else if body.contains("Always verify every figure") {
                "" // candidate-system calls always come back empty
            } else {
                "## Result\n\nThe future value is **232,339**.\n\n- Monthly investment: 10,000"
            };
            json!({"choices": [{"message": {"content": content}}]}).to_string()
        });
        let base = format!("http://127.0.0.1:{}/v1", port);
        let probes = vec![
            vec![json!({"role": "user", "content": "Compute SIP of 10000 monthly at 12%"})],
            vec![json!({"role": "user", "content": "What is the RELIANCE P/E ratio?"})],
        ];
        let result = run_async(harness_cycle(
            &state, Some("u1"), "openai", &base, "", "mock-model", &["mock-model".to_string()],
            "a1", "BASE PROMPT", &[], &probes,
        )).unwrap();
        assert_eq!(result.get("composed").and_then(|v| v.as_bool()), Some(false), "result: {}", result);
        let pf = result.get("probeFailures").expect("failure counts reported");
        assert_eq!(pf.get("candidate").and_then(|v| v.as_u64()), Some(2), "both candidate calls empty: {}", pf);
        assert_eq!(pf.get("current").and_then(|v| v.as_u64()), Some(0), "current calls succeeded: {}", pf);
        assert_eq!(pf.get("excluded").and_then(|v| v.as_u64()), Some(0));
    }
}
