// Harness^2-style self-optimization (model weights frozen):
//   Propose - generate ONE candidate guardrail/guidance line for the active
//             agent prompt, based on recent failure episodes in memory.
//   Probe   - run the candidate against the current prompt on recent real
//             user prompts and score both with label-free intrinsic metrics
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

#[tauri::command]
pub(crate) async fn harness_optimize(state: State<'_, crate::DbState>) -> Result<Value, String> {
    let (pid, mdl, base, key, cands, agent_id, system_prompt, failures) = {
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
            "SELECT task, lesson FROM agent_episodes WHERE outcome = 'failure' AND (user_id IS ?1 OR user_id IS NULL) ORDER BY created_at DESC LIMIT 5",
        ).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![user_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
        let mut failures: Vec<(String, String)> = Vec::new();
        for r in rows { if let Ok(v) = r { failures.push(v); } }
        (r.0, r.1, r.2, r.3, c, agent_id, system_prompt, failures)
    };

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
    let proposed_raw = crate::llm::chat_complete_cascade_with(&pid, &base, &key, &mdl, &cands, propose_messages, 0.4, 512).await;
    let candidate = match proposed_raw {
        Ok((text, _, _)) => {
            let line = text.lines().map(|l| l.trim()).find(|l| !l.is_empty()).unwrap_or("").trim_matches('"').trim_matches('\'').trim_start_matches("- ").trim();
            let capped: String = line.chars().take(300).collect();
            if capped.chars().count() >= 20 { capped } else { heuristic_candidate(&failures) }
        }
        Err(_) => heuristic_candidate(&failures),
    };

    // ---- Probe ----
    let probes: Vec<String> = {
        let conn = lock_conn(&state)?;
        let mut stmt = conn.prepare(
            "SELECT content FROM messages WHERE role = 'user' ORDER BY created_at DESC LIMIT 6",
        ).map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0)).map_err(|e| e.to_string())?;
        let mut v: Vec<String> = Vec::new();
        for r in rows { if let Ok(s) = r { let t = s.trim().to_string(); if !t.is_empty() { v.push(t); } } }
        v
    };
    let probes = if probes.is_empty() {
        vec![
            "What is the P/E ratio of RELIANCE and is it cheap versus its own history?".to_string(),
            "Compute an SIP of 10000 monthly for 10 years at 12%.".to_string(),
            "Why is NIFTY falling today? Give the main drivers.".to_string(),
        ]
    } else { probes };
    let probe_one = |sys: &str, q: &str| {
        let messages = vec![
            json!({"role": "system", "content": sys}),
            json!({"role": "user", "content": q}),
        ];
        let (pid2, base2, key2, mdl2, cands2) = (pid.clone(), base.clone(), key.clone(), mdl.clone(), cands.clone());
        async move {
            crate::llm::chat_complete_cascade_with(&pid2, &base2, &key2, &mdl2, &cands2, messages, 0.3, 1024).await
        }
    };
    let mut cur_total = 0.0f64;
    let mut cand_total = 0.0f64;
    for q in &probes {
        let cur_ans = probe_one(&system_prompt, q).await.map(|(a, _, _)| a).unwrap_or_default();
        cur_total += score_probe_answer(q, &cur_ans);
        let cand_sys = format!("{}\n\n{}", system_prompt, candidate);
        let cand_ans = probe_one(&cand_sys, q).await.map(|(a, _, _)| a).unwrap_or_default();
        cand_total += score_probe_answer(q, &cand_ans);
    }
    let n = probes.len().max(1) as f64;
    let current_score = cur_total / n;
    let candidate_score = cand_total / n;

    // ---- Compose ----
    let composed = candidate_score > current_score + 3.0;
    let run_id = uuid::Uuid::new_v4().to_string();
    {
        let conn = lock_conn(&state)?;
        let user_id = crate::session_user_id(&conn);
        if composed {
            let new_prompt = format!("{}\n\n{}", system_prompt, candidate);
            conn.execute(
                "UPDATE agents SET system_prompt = ?1, updated_at = datetime('now') WHERE id = ?2",
                params![new_prompt, agent_id],
            ).map_err(|e| e.to_string())?;
        }
        conn.execute(
            "INSERT INTO harness_runs (id, user_id, agent_id, proposed, prev_system_prompt, current_score, candidate_score, probes, composed) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![run_id, user_id, agent_id, candidate, system_prompt, current_score, candidate_score, probes.len() as i64, if composed { 1 } else { 0 }],
        ).map_err(|e| e.to_string())?;
    }
    Ok(json!({
        "runId": run_id,
        "proposed": candidate,
        "currentScore": (current_score * 10.0).round() / 10.0,
        "candidateScore": (candidate_score * 10.0).round() / 10.0,
        "probes": probes.len(),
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
