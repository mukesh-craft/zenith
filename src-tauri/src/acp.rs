// Hermes ACP supervisor + client (Hermes migration Phase 1/3).
//
// Zenith owns UI, secrets, browser and finance data. Hermes (spawned as
// the "hermes acp" sidecar process) owns the agent loop via the Agent
// Client Protocol over stdio. This module:
//   - resolves the hermes binary (bundled / managed install / PATH),
//   - writes a managed Hermes home (config + SOUL) from the user's
//     selected provider/model (keys travel in process env only),
//   - speaks ACP JSON-RPC, translating notifications onto Zenith's
//     existing frontend events (chat-chunk / chat-reasoning /
//     chat-tool-activity / agent-status),
//   - maps ACP sessions 1:1 to Zenith conversations (SQLite stays the
//     UI source of truth; the ACP session id is stored per conversation),
//   - hosts the MCP callback socket used by the Rust MCP server for
//     browser ops, source registration and write authorization.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Silence (no ACP notification at all) that marks a prompt as stalled.
/// Healthy runs stream notifications constantly.
const STALL_SECS: u64 = 180;

// ---------------------------------------------------------------------------
// Binary resolution + managed home + provider mapping
// ---------------------------------------------------------------------------

fn path_exists(p: &Path) -> bool { p.is_file() }

/// Locate the hermes executable: explicit env override, bundled runtime
/// (app Resources), managed install dir, ~/.local/bin, then PATH.
pub(crate) fn resolve_hermes_bin(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(p) = std::env::var("ZENITH_HERMES_BIN") {
        let pb = PathBuf::from(&p);
        if path_exists(&pb) { return Some(pb); }
    }
    if let Ok(res) = app.path().resource_dir() {
        for rel in ["hermes/bin/hermes", "hermes-runtime/bin/hermes", "hermes/hermes"] {
            let cand = res.join(rel);
            if path_exists(&cand) { return Some(cand); }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for cand in [
                dir.join("../Resources/hermes/bin/hermes"),
                dir.join("hermes/bin/hermes"),
                dir.join("hermes"),
            ] {
                if path_exists(&cand) { return Some(cand); }
            }
        }
    }
    if let Some(home) = std::env::var_os("HOME") {
        let cand = PathBuf::from(home).join(".local/bin/hermes");
        if path_exists(&cand) { return Some(cand); }
    }
    if let Ok(path) = std::env::var("PATH") {
        for dir in path.split(':') {
            if dir.is_empty() { continue; }
            let cand = PathBuf::from(dir).join("hermes");
            if path_exists(&cand) { return Some(cand); }
        }
    }
    None
}

/// Locate the Zenith MCP server binary (sibling of the app executable,
/// env override, or bundled resource).
pub(crate) fn resolve_mcp_bin(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(p) = std::env::var("ZENITH_MCP_BIN") {
        let pb = PathBuf::from(&p);
        if path_exists(&pb) { return Some(pb); }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in ["zenith-mcp", "zenith-mcp-aarch64-apple-darwin", "zenith-mcp-x86_64-apple-darwin"] {
                let cand = dir.join(name);
                if path_exists(&cand) { return Some(cand); }
            }
        }
    }
    if let Ok(res) = app.path().resource_dir() {
        for rel in ["zenith-mcp", "mcp/zenith-mcp"] {
            let cand = res.join(rel);
            if path_exists(&cand) { return Some(cand); }
        }
    }
    None
}

/// App-managed Hermes home (config, SOUL, skills, session state).
pub(crate) fn managed_hermes_home(app: &AppHandle) -> PathBuf {
    let base = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir());
    let home = base.join("hermes");
    let _ = std::fs::create_dir_all(&home);
    home
}

/// Map a Zenith provider to Hermes (provider name, base_url override,
/// env var carrying the API key). Pure function — unit-tested.
pub(crate) fn hermes_provider_for(provider_id: &str, base_url: &str) -> (String, Option<String>, Option<&'static str>) {
    let base = base_url.trim().trim_end_matches('/');
    let base_opt = if base.is_empty() { None } else { Some(base.to_string()) };
    match provider_id {
        "anthropic" => ("anthropic".into(), None, Some("ANTHROPIC_API_KEY")),
        "google" => ("gemini".into(), None, Some("GEMINI_API_KEY")),
        "ollama" => ("ollama".into(), Some(base.trim_end_matches("/v1").to_string()), None),
        _ => ("custom".into(), base_opt, Some("OPENAI_API_KEY")),
    }
}

/// Hermes reasoning word for a Zenith effort tier (global
/// agent.reasoning_effort knob). None = leave provider default.
pub(crate) fn hermes_reasoning_effort(tier: &str) -> Option<&'static str> {
    match tier {
        "low" => Some("low"),
        "medium" => Some("medium"),
        "high" => Some("high"),
        "deep" | "xhigh" => Some("xhigh"),
        "max" => Some("max"),
        _ => None,
    }
}

fn write_if_changed(path: &Path, content: &str) {
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    if existing != content {
        if let Ok(mut f) = std::fs::File::create(path) { let _ = f.write_all(content.as_bytes()); }
    }
}

fn yaml_escape(s: &str) -> String { s.replace('\\', "\\\\").replace('"', "\\\"") }

/// MCP bridge registration handed to the supervisor: binary path plus
/// host callback coordinates (per-launch socket + token).
pub(crate) struct McpCfg {
    pub bin: PathBuf,
    pub sock: String,
    pub token: String,
    pub local_only: bool,
}

fn write_hermes_config(home: &Path, provider_id: &str, model: &str, base_url: &str, effort_tier: &str, system_prompt: &str, mcp: Option<&McpCfg>) {
    let (provider, base, _key_env) = hermes_provider_for(provider_id, base_url);
    let mut cfg = String::from("model:\n");
    cfg.push_str(&format!("  provider: \"{}\"\n", yaml_escape(&provider)));
    cfg.push_str(&format!("  default: \"{}\"\n", yaml_escape(model)));
    if let Some(b) = &base { cfg.push_str(&format!("  base_url: \"{}\"\n", yaml_escape(b))); }
    if let Some(eff) = hermes_reasoning_effort(effort_tier) {
        cfg.push_str(&format!("agent:\n  reasoning_effort: \"{}\"\n", eff));
    }
    // Config-registered MCP server: the gateway starts it at boot and ACP
    // sessions receive its tools (deferred behind tool_search by Hermes).
    // Editor-attached mcpServers register but do not reach the canonical
    // turn agent in Hermes 0.23.x, so config registration is the path.
    if let Some(m) = mcp {
        cfg.push_str("mcp_servers:\n  zenith:\n");
        cfg.push_str(&format!("    command: \"{}\"\n", yaml_escape(&m.bin.to_string_lossy())));
        cfg.push_str("    args: []\n    env:\n");
        cfg.push_str(&format!("      ZENITH_HOST_SOCK: \"{}\"\n", yaml_escape(&m.sock)));
        cfg.push_str(&format!("      ZENITH_HOST_TOKEN: \"{}\"\n", yaml_escape(&m.token)));
        cfg.push_str(&format!("      ZENITH_LOCAL_ONLY: \"{}\"\n", if m.local_only { "1" } else { "0" }));
    }
    write_if_changed(&home.join("config.yaml"), &cfg);
    // Zenith's system prompt becomes the Hermes soul for managed runs.
    write_if_changed(&home.join("SOUL.md"), system_prompt);
}

// ---------------------------------------------------------------------------
// Session sink: per-prompt collection + live event projection
// ---------------------------------------------------------------------------

pub(crate) struct SessionSink {
    pub text: Mutex<String>,
    pub reasoning: Mutex<String>,
    pub activities: Mutex<Vec<Value>>,
    pub sources: Mutex<Vec<Value>>,
    pub starts: Mutex<HashMap<String, Instant>>,
    pub first_text_ms: Mutex<Option<i64>>,
    pub last_event: Mutex<Instant>,
    pub run_start: Mutex<Option<Instant>>,
    pub conv_tag: Option<String>,
}

impl Default for SessionSink {
    fn default() -> Self {
        Self {
            text: Mutex::new(String::new()),
            reasoning: Mutex::new(String::new()),
            activities: Mutex::new(Vec::new()),
            sources: Mutex::new(Vec::new()),
            starts: Mutex::new(HashMap::new()),
            first_text_ms: Mutex::new(None),
            last_event: Mutex::new(Instant::now()),
            run_start: Mutex::new(None),
            conv_tag: None,
        }
    }
}

impl SessionSink {
    fn new(conv_tag: Option<String>) -> Self {
        Self { conv_tag, ..Default::default() }
    }
    fn touch(&self) { if let Ok(mut t) = self.last_event.lock() { *t = Instant::now(); } }
}

fn emit_status(app: &AppHandle, phase: &str, message: &str, conv: Option<&str>) {
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    let mut payload = json!({"phase": phase, "message": message, "detail": "", "ts": ts});
    if let Some(c) = conv { payload["conversationId"] = json!(c); }
    let _ = app.emit("agent-status", payload);
}

fn emit_chat_text(app: &AppHandle, conv: Option<&str>, text: &str) {
    match conv {
        Some(c) => { let _ = app.emit("chat-chunk", json!({"text": text, "conversationId": c})); }
        None => { let _ = app.emit("chat-chunk", text.to_string()); }
    }
}

fn emit_chat_reasoning(app: &AppHandle, conv: Option<&str>, text: &str) {
    match conv {
        Some(c) => { let _ = app.emit("chat-reasoning", json!({"text": text, "conversationId": c})); }
        None => { let _ = app.emit("chat-reasoning", text.to_string()); }
    }
}

fn emit_activity(app: &AppHandle, call_id: &str, name: &str, arguments: &Value, status: &str, duration_ms: i64, conv: Option<&str>) {
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    let mut payload = json!({"callId": call_id, "name": name, "arguments": arguments, "status": status, "durationMs": duration_ms, "ts": ts});
    if let Some(c) = conv { payload["conversationId"] = json!(c); }
    let _ = app.emit("chat-tool-activity", payload);
}

fn content_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(items) => items.iter().filter_map(|it| {
            it.get("text").and_then(|t| t.as_str()).map(|s| s.to_string())
                .or_else(|| it.get("content").and_then(|c| c.as_str()).map(|s| s.to_string()))
        }).collect::<Vec<_>>().join(""),
        Value::Object(_) => content.get("text").and_then(|t| t.as_str()).unwrap_or("").to_string(),
        _ => String::new(),
    }
}

/// Apply one ACP tool_call / tool_call_update to the activity list.
/// Returns the activity name for event emission. Unit-tested.
fn apply_tool_update(activities: &mut Vec<Value>, starts: &mut HashMap<String, Instant>, id: &str, title: Option<&str>, raw_input: Option<&Value>, status: Option<&str>, preview: &str) -> String {
    let st = status.unwrap_or("");
    let done = st == "completed" || st == "failed";
    let status_s = if st == "failed" { "error" } else if done { "done" } else { "running" };
    let duration_ms = if done {
        starts.get(id).map(|t| t.elapsed().as_millis() as i64).unwrap_or(0)
    } else { 0 };
    if let Some(a) = activities.iter_mut().find(|a| a.get("id").and_then(|v| v.as_str()) == Some(id)) {
        a["status"] = json!(status_s);
        a["durationMs"] = json!(duration_ms);
        if title.is_some() { a["name"] = json!(title.unwrap()); }
        if !preview.is_empty() { a["resultPreview"] = json!(preview.chars().take(240).collect::<String>()); }
        return a.get("name").and_then(|v| v.as_str()).unwrap_or("tool").to_string();
    }
    let name = title.unwrap_or("tool").to_string();
    let mut rec = json!({"id": id, "name": name, "arguments": raw_input.cloned().unwrap_or_else(|| json!({})), "status": status_s, "durationMs": duration_ms});
    if !preview.is_empty() { rec["resultPreview"] = json!(preview.chars().take(240).collect::<String>()); }
    activities.push(rec);
    name
}

fn route_update(app: &AppHandle, sink: &Arc<SessionSink>, update: &Value) {
    sink.touch();
    let kind = update.get("sessionUpdate").and_then(|v| v.as_str()).unwrap_or("");
    let conv = sink.conv_tag.as_deref();
    match kind {
        "agent_message_chunk" => {
            let text = content_text(&update.get("content").cloned().unwrap_or(Value::Null));
            if !text.is_empty() {
                let mut ft_set = false;
                if let Ok(mut ft) = sink.first_text_ms.lock() {
                    if ft.is_none() {
                        if let Ok(rs) = sink.run_start.lock() {
                            if let Some(t0) = *rs { *ft = Some(t0.elapsed().as_millis() as i64); ft_set = true; }
                        }
                    }
                }
                let _ = ft_set;
                if let Ok(mut g) = sink.text.lock() { g.push_str(&text); }
                emit_chat_text(app, conv, &text);
            }
        }
        "agent_thought_chunk" => {
            let text = content_text(&update.get("content").cloned().unwrap_or(Value::Null));
            if !text.is_empty() {
                if let Ok(mut g) = sink.reasoning.lock() { g.push_str(&text); }
                emit_chat_reasoning(app, conv, &text);
            }
        }
        "tool_call" | "tool_call_update" => {
            let id = update.get("toolCallId").and_then(|v| v.as_str()).unwrap_or("tool").to_string();
            let title = update.get("title").and_then(|v| v.as_str());
            let status = update.get("status").and_then(|v| v.as_str());
            let raw_input = update.get("rawInput");
            let preview = content_text(&update.get("content").cloned().unwrap_or(Value::Null));
            let name = {
                let mut starts = sink.starts.lock().unwrap();
                if !starts.contains_key(&id) { starts.insert(id.clone(), Instant::now()); }
                let mut acts = sink.activities.lock().unwrap();
                apply_tool_update(&mut acts, &mut starts, &id, title, raw_input, status, &preview)
            };
            let st = status.unwrap_or("");
            let status_s = if st == "failed" { "error" } else if st == "completed" { "done" } else { "running" };
            emit_activity(app, &id, &name, &json!({}), status_s, 0, conv);
            emit_status(app, "tool", &format!("{} {}", if status_s == "error" { "Failed" } else if status_s == "done" { "Ran" } else { "Running" }, name), conv);
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Supervisor: process lifecycle + JSON-RPC plumbing
// ---------------------------------------------------------------------------

pub(crate) struct AcpSupervisor {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<std::process::ChildStdin>>,
    pending: Arc<Mutex<HashMap<i64, tokio::sync::oneshot::Sender<Value>>>>,
    next_id: Mutex<i64>,
    by_session: Arc<Mutex<HashMap<String, Arc<SessionSink>>>>,
    by_conv: Arc<Mutex<HashMap<String, Arc<SessionSink>>>>,
    fingerprint: Mutex<String>,
}

impl AcpSupervisor {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            child: Mutex::new(None),
            stdin: Mutex::new(None),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: Mutex::new(1),
            by_session: Arc::new(Mutex::new(HashMap::new())),
            by_conv: Arc::new(Mutex::new(HashMap::new())),
            fingerprint: Mutex::new(String::new()),
        })
    }

    pub(crate) fn sink_for_conv(&self, conv: &str) -> Option<Arc<SessionSink>> {
        self.by_conv.lock().ok().and_then(|m| m.get(conv).cloned())
    }

    /// Sink for a conversation, falling back to any in-flight sink.
    /// Config-registered MCP servers have no per-session env, so source
    /// registration arrives without a conv id and routes here.
    pub(crate) fn sink_for_conv_or_any(&self, conv: &str) -> Option<Arc<SessionSink>> {
        if !conv.is_empty() {
            if let Some(s) = self.sink_for_conv(conv) { return Some(s); }
        }
        if let Ok(m) = self.by_conv.lock() {
            if let Some(s) = m.values().next() { return Some(s.clone()); }
        }
        if let Ok(m) = self.by_session.lock() {
            if let Some(s) = m.values().next() { return Some(s.clone()); }
        }
        None
    }

    pub(crate) fn is_running(&self) -> bool {
        if let Ok(mut g) = self.child.lock() {
            match g.as_mut() {
                Some(c) => c.try_wait().map(|s| s.is_none()).unwrap_or(false),
                None => false,
            }
        } else { false }
    }

    fn write_line(&self, line: &str) -> Result<(), String> {
        let mut guard = self.stdin.lock().map_err(|e| e.to_string())?;
        let stdin = guard.as_mut().ok_or_else(|| "hermes process not running".to_string())?;
        stdin.write_all(line.as_bytes()).and_then(|_| stdin.write_all(b"\n")).and_then(|_| stdin.flush()).map_err(|e| e.to_string())
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.write_line(&json!({"jsonrpc": "2.0", "method": method, "params": params}).to_string())
    }

    fn request_raw(&self, method: &str, params: Value) -> Result<(i64, tokio::sync::oneshot::Receiver<Value>), String> {
        let id = {
            let mut g = self.next_id.lock().map_err(|e| e.to_string())?;
            let v = *g; *g += 1; v
        };
        let (tx, rx) = tokio::sync::oneshot::channel::<Value>();
        {
            let mut m = self.pending.lock().map_err(|e| e.to_string())?;
            m.insert(id, tx);
        }
        if let Err(e) = self.write_line(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string()) {
            if let Ok(mut m) = self.pending.lock() { m.remove(&id); }
            return Err(e);
        }
        Ok((id, rx))
    }

    async fn request(&self, method: &str, params: Value, timeout_s: u64) -> Result<Value, String> {
        let (_id, mut rx) = self.request_raw(method, params)?;
        match tokio::time::timeout(Duration::from_secs(timeout_s), &mut rx).await {
            Ok(Ok(v)) => {
                if let Some(err) = v.get("__error") { Err(format!("hermes {} failed: {}", method, err)) } else { Ok(v) }
            }
            Ok(Err(_)) => Err(format!("hermes connection closed during {}", method)),
            Err(_) => Err(format!("hermes {} timed out after {}s", method, timeout_s)),
        }
    }

    fn kill_child(&self) {
        if let Ok(mut g) = self.stdin.lock() { let _ = g.take(); }
        if let Ok(mut g) = self.child.lock() {
            if let Some(mut c) = g.take() { let _ = c.kill(); let _ = c.wait(); }
        }
        if let Ok(mut fp) = self.fingerprint.lock() { fp.clear(); }
    }

    /// Ensure the sidecar is running with the requested provider config.
    /// Respawns when the fingerprint (bin/provider/model/base) changes.
    pub(crate) async fn ensure_started(self: &Arc<Self>, app: &AppHandle, bin: &Path, provider_id: &str, model: &str, base_url: &str, api_key: &str, effort_tier: &str, system_prompt: &str, mcp: Option<&McpCfg>) -> Result<(), String> {
        let home = managed_hermes_home(app);
        write_hermes_config(&home, provider_id, model, base_url, effort_tier, system_prompt, mcp);
        let fp = format!("{}|{}|{}|{}|{}", bin.display(), provider_id, model, base_url,
            mcp.map(|m| format!("{}|{}|{}|{}", m.bin.display(), m.sock, m.token, m.local_only)).unwrap_or_default());
        let current = self.fingerprint.lock().map(|g| g.clone()).unwrap_or_default();
        if current == fp && self.is_running() { return Ok(()); }
        self.kill_child();

        let log_path = home.join("acp-stderr.log");
        let log_file = std::fs::OpenOptions::new().create(true).append(true).open(&log_path)
            .map_err(|e| format!("hermes log: {}", e))?;

        let mut cmd = Command::new(bin);
        cmd.arg("acp")
            .env_clear()
            .env("PATH", std::env::var("PATH").unwrap_or_default())
            .env("HERMES_HOME", &home)
            .env("TERM", "xterm-256color")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::from(log_file));
        if let Some(home_dir) = std::env::var_os("HOME") { cmd.env("HOME", home_dir); }
        let (_prov, _base, key_env) = hermes_provider_for(provider_id, base_url);
        if let Some(k) = key_env {
            let val = if api_key.is_empty() { "zenith-local" } else { api_key };
            cmd.env(k, val);
            if k == "GEMINI_API_KEY" { cmd.env("GOOGLE_API_KEY", val); }
        }
        let mut child = cmd.spawn().map_err(|e| format!("spawn hermes: {}", e))?;
        let stdin = child.stdin.take().ok_or_else(|| "hermes stdin unavailable".to_string())?;
        let stdout = child.stdout.take().ok_or_else(|| "hermes stdout unavailable".to_string())?;
        {
            let mut g = self.stdin.lock().map_err(|e| e.to_string())?;
            *g = Some(stdin);
        }
        {
            let mut g = self.child.lock().map_err(|e| e.to_string())?;
            *g = Some(child);
        }
        if let Ok(mut g) = self.fingerprint.lock() { *g = fp; }

        // Reader thread: NDJSON lines -> responses / notifications / requests.
        let sup = Arc::clone(self);
        let app_r = app.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let line = line.trim();
                if line.is_empty() { continue; }
                sup.handle_line(&app_r, line);
            }
            // EOF: process died — fail pending and clear state for restart.
            if let Ok(mut m) = sup.pending.lock() { m.clear(); }
            if let Ok(mut g) = sup.stdin.lock() { let _ = g.take(); }
            if let Ok(mut g) = sup.child.lock() { let _ = g.take(); }
            if let Ok(mut fp) = sup.fingerprint.lock() { fp.clear(); }
        });

        // Handshake.
        let _init = self.request("initialize", json!({
            "protocolVersion": 1,
            "clientCapabilities": {},
            "clientInfo": {"name": "zenith-finance", "version": "0.1.0"}
        }), 60).await?;
        let _ = self.notify("notifications/initialized", json!({}));
        Ok(())
    }

    fn handle_line(self: &Arc<Self>, app: &AppHandle, line: &str) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return };
        let method = v.get("method").and_then(|m| m.as_str()).map(|s| s.to_string());
        let id = v.get("id").and_then(|i| i.as_i64());
        match (method.as_deref(), id) {
            (Some(m), Some(req_id)) => {
                // Agent -> client request.
                if m.contains("permission") {
                    let params = v.get("params").cloned().unwrap_or(Value::Null);
                    let app2 = app.clone();
                    let sup = Arc::clone(self);
                    tauri::async_runtime::spawn(async move {
                        let resp = permission_response(&app2, &params).await;
                        sup.write_line(&json!({"jsonrpc": "2.0", "id": req_id, "result": resp}).to_string()).ok();
                    });
                } else {
                    let _ = self.write_line(&json!({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": "unsupported client method"}}).to_string());
                }
            }
            (Some(m), None) if m == "session/update" => {
                let params = v.get("params").cloned().unwrap_or(Value::Null);
                let sid = params.get("sessionId").and_then(|s| s.as_str()).unwrap_or("").to_string();
                let sink = self.by_session.lock().ok().and_then(|mp| mp.get(&sid).cloned());
                if let Some(sink) = sink {
                    if let Some(update) = params.get("update") { route_update(app, &sink, update); }
                }
            }
            (None, Some(resp_id)) => {
                let payload = if let Some(err) = v.get("error") {
                    json!({"__error": err.to_string()})
                } else {
                    v.get("result").cloned().unwrap_or(Value::Null)
                };
                if let Ok(mut m) = self.pending.lock() {
                    if let Some(tx) = m.remove(&resp_id) { let _ = tx.send(payload); }
                }
            }
            _ => {}
        }
    }
}

async fn permission_response(app: &AppHandle, params: &Value) -> Value {
    let tool_call = params.get("toolCall");
    let title = tool_call.and_then(|t| t.get("title")).and_then(|t| t.as_str()).unwrap_or("tool call").to_string();
    let detail_raw = tool_call.and_then(|t| t.get("rawInput")).map(|r| r.to_string()).unwrap_or_default();
    let detail: String = detail_raw.chars().take(400).collect();
    let approved = crate::confirm_with_user(app, &title, &detail).await;
    if !approved {
        return json!({"outcome": {"outcome": "cancelled"}});
    }
    let option_id = params.get("options").and_then(|o| o.as_array())
        .and_then(|opts| opts.iter().find(|o| o.get("kind").and_then(|k| k.as_str()).map(|k| k.contains("allow")).unwrap_or(false))
            .or_else(|| opts.first()))
        .and_then(|o| o.get("optionId")).and_then(|v| v.as_str()).unwrap_or("allow").to_string();
    json!({"outcome": {"outcome": "selected", "optionId": option_id}})
}

// ---------------------------------------------------------------------------
// Session mapping (SQLite remains the UI source of truth)
// ---------------------------------------------------------------------------

fn load_acp_session_id(state: &crate::DbState, conv_id: &str) -> Option<String> {
    let conn = state.0.lock().ok()?;
    match conn.query_row("SELECT hermes_session_id FROM conversations WHERE id = ?1", rusqlite::params![conv_id], |r| r.get::<_, Option<String>>(0)) {
        Ok(Some(s)) if !s.trim().is_empty() => Some(s),
        _ => None,
    }
}

fn store_acp_session_id(state: &crate::DbState, conv_id: &str, sid: &str) {
    if let Ok(conn) = state.0.lock() {
        let _ = conn.execute("UPDATE conversations SET hermes_session_id = ?1 WHERE id = ?2", rusqlite::params![sid, conv_id]);
    }
}

fn cwd_string(app: &AppHandle) -> String {
    app.path().app_data_dir().map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().to_string())
}

/// MCP server registration for a session (Rust finance bridge). Empty
/// array when the MCP binary or host socket is unavailable.
fn local_only_from_db(state: &crate::DbState) -> bool {
    match state.0.lock() {
        Ok(conn) => crate::llm::scoped_setting(&conn, "localOnlyMode").map(|v| v == "true").unwrap_or(false),
        Err(_) => false,
    }
}

fn mcp_server_config(_app: &AppHandle, _conv_id: &str, _state: &crate::DbState) -> Value {
    // No per-session MCP servers: Hermes 0.23.x registers editor-attached
    // servers but they do not reach the canonical turn agent. The
    // config-registered "zenith" server (see write_hermes_config) is the
    // reliable path; its tools arrive deferred behind tool_search.
    json!([])
}

fn transcript_prefix(history: &[Value], latest: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    for m in history.iter().rev().take(16) {
        let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("user");
        let content = m.get("content").and_then(|v| v.as_str()).unwrap_or("");
        if content.trim().is_empty() { continue; }
        lines.push(format!("{}: {}", role, content.chars().take(600).collect::<String>().trim()));
    }
    lines.reverse();
    if lines.is_empty() { return latest.to_string(); }
    let mut transcript = lines.join("\n");
    let n = transcript.chars().count();
    if n > 12000 { transcript = transcript.chars().skip(n - 12000).collect(); }
    format!("[Earlier conversation in this chat]\n{}\n\n[Latest user message]\n{}", transcript, latest)
}

/// Hermes is the default runtime when available; setting
/// agentRuntime=rig forces the legacy Rig loop (fallback/rollback).
pub(crate) fn hermes_enabled(app: &AppHandle, state: &crate::DbState) -> bool {
    let runtime = (|| -> Option<String> {
        let conn = state.0.lock().ok()?;
        crate::llm::scoped_setting(&conn, "agentRuntime")
    })();
    match runtime.as_deref().map(|s| s.trim().to_lowercase()) {
        Some(r) if r == "rig" => false,
        _ => resolve_hermes_bin(app).is_some(),
    }
}

/// Run one chat turn through Hermes ACP. Return shape mirrors
/// agent::run_rig_chat so services.rs can swap runtimes behind one call:
/// (content, sources, used_model, reasoning, activities, thinking_ms).
pub(crate) async fn run_acp_chat(
    app: AppHandle,
    state: &crate::DbState,
    pid: &str, mdl: &str, base: &str, key: &str,
    system_prompt: &str,
    history: &[Value],
    prompt_text: &str,
    conv_tag: Option<String>,
    effort: crate::llm::EffortConfig,
) -> Result<(String, Vec<Value>, String, String, Vec<Value>, i64), String> {
    let bin = resolve_hermes_bin(&app).ok_or_else(|| "hermes runtime not found".to_string())?;
    let sup: Arc<AcpSupervisor> = app.state::<Arc<AcpSupervisor>>().inner().clone();
    let mcp_cfg = resolve_mcp_bin(&app).and_then(|mbin| {
        app.try_state::<ZenithHostState>().map(|h| McpCfg {
            bin: mbin,
            sock: h.sock_path.to_string_lossy().to_string(),
            token: h.token.clone(),
            local_only: local_only_from_db(state),
        })
    });
    sup.ensure_started(&app, &bin, pid, mdl, base, key, effort.tier, system_prompt, mcp_cfg.as_ref()).await?;

    let conv_id = conv_tag.clone().unwrap_or_default();
    let mcp_servers = mcp_server_config(&app, &conv_id, state);
    let mut fresh = false;
    let session_id = match load_acp_session_id(state, &conv_id).filter(|_| !conv_id.is_empty()) {
        Some(sid) => {
            match sup.request("session/load", json!({"sessionId": sid, "cwd": cwd_string(&app), "mcpServers": mcp_servers}), 30).await {
                Ok(_) => sid,
                Err(_) => {
                    fresh = true;
                    new_acp_session(&sup, &app, mcp_servers).await?
                }
            }
        }
        None => {
            fresh = true;
            new_acp_session(&sup, &app, mcp_servers).await?
        }
    };
    if !conv_id.is_empty() { store_acp_session_id(state, &conv_id, &session_id); }

    // Zenith MCP authorization is the approval gate; silence Hermes-side
    // edit prompts to avoid double prompting.
    let _ = sup.request("session/set_config_option", json!({"sessionId": session_id, "configId": "edit_approval_policy", "value": "session"}), 10).await;

    let sink = Arc::new(SessionSink::new(conv_tag.clone()));
    if let Ok(mut t) = sink.run_start.lock() { *t = Some(Instant::now()); }
    if let Ok(mut m) = sup.by_session.lock() { m.insert(session_id.clone(), Arc::clone(&sink)); }
    if !conv_id.is_empty() {
        if let Ok(mut m) = sup.by_conv.lock() { m.insert(conv_id.clone(), Arc::clone(&sink)); }
    }

    emit_status(&app, "thinking", "Thinking…", conv_tag.as_deref());
    let prompt_payload = if fresh { transcript_prefix(history, prompt_text) } else { prompt_text.to_string() };
    let (_req_id, mut rx) = sup.request_raw("session/prompt", json!({
        "sessionId": session_id,
        "prompt": [{"type": "text", "text": prompt_payload}]
    }))?;

    let mut prompt_err: Option<String> = None;
    loop {
        match tokio::time::timeout(Duration::from_millis(250), &mut rx).await {
            Ok(Ok(v)) => {
                if let Some(e) = v.get("__error") {
                    prompt_err = Some(format!("hermes prompt failed: {}", e));
                } else if let Some(sr) = v.get("stopReason").and_then(|s| s.as_str()) {
                    if sr != "end_turn" { prompt_err = Some(format!("hermes stopped: {}", sr)); }
                }
                break;
            }
            Ok(Err(_)) => { prompt_err = Some("hermes connection closed during prompt".into()); break; }
            Err(_) => {
                let silent = sink.last_event.lock().map(|t| t.elapsed()).unwrap_or_default();
                if silent >= Duration::from_secs(STALL_SECS) {
                    let _ = sup.notify("session/cancel", json!({"sessionId": session_id}));
                    prompt_err = Some("hermes stalled (no events); cancelled".into());
                    break;
                }
            }
        }
    }

    if let Ok(mut m) = sup.by_session.lock() { m.remove(&session_id); }
    if !conv_id.is_empty() {
        if let Ok(mut m) = sup.by_conv.lock() { m.remove(&conv_id); }
    }

    let text = sink.text.lock().map(|g| g.clone()).unwrap_or_default();
    let reasoning = sink.reasoning.lock().map(|g| g.clone()).unwrap_or_default();
    let sources = sink.sources.lock().map(|g| g.clone()).unwrap_or_default();
    let mut activities = sink.activities.lock().map(|g| g.clone()).unwrap_or_default();
    let run_start = sink.run_start.lock().ok().and_then(|g| *g).unwrap_or_else(Instant::now);
    let thinking_ms = sink.first_text_ms.lock().ok().and_then(|g| *g).unwrap_or_else(|| run_start.elapsed().as_millis() as i64);
    for a in activities.iter_mut() {
        if a.get("status").and_then(|v| v.as_str()) == Some("running") {
            a["status"] = json!("done");
            if let Some(id) = a.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()) {
                if let Ok(starts) = sink.starts.lock() {
                    if let Some(t0) = starts.get(&id) { a["durationMs"] = json!(t0.elapsed().as_millis() as i64); }
                }
            }
        }
    }
    if text.trim().is_empty() {
        return Err(prompt_err.unwrap_or_else(|| "empty response from model".into()));
    }
    Ok((text, sources, mdl.to_string(), reasoning, activities, thinking_ms))
}

async fn new_acp_session(sup: &Arc<AcpSupervisor>, app: &AppHandle, mcp_servers: Value) -> Result<String, String> {
    let v = sup.request("session/new", json!({"cwd": cwd_string(app), "mcpServers": mcp_servers}), 30).await?;
    v.get("sessionId").and_then(|s| s.as_str()).map(|s| s.to_string())
        .ok_or_else(|| "hermes session/new returned no sessionId".to_string())
}

// ---------------------------------------------------------------------------
// Host callback socket for the Rust MCP server
// (browser panel ops, source registration, write authorization)
// ---------------------------------------------------------------------------

pub(crate) struct ZenithHostState {
    pub sock_path: PathBuf,
    pub token: String,
    /// Idempotency dedup for mutating tool calls: key -> (when, result text).
    pub dedup: Mutex<std::collections::HashMap<String, (Instant, String)>>,
}

fn err_reply(msg: &str) -> String { json!({"ok": false, "error": msg}).to_string() }
fn ok_reply(result: Value) -> String { json!({"ok": true, "result": result}).to_string() }

pub(crate) fn start_host_socket(app: AppHandle) {
    let token = uuid::Uuid::new_v4().to_string();
    let sock_path = std::env::temp_dir().join(format!("zenith-host-{}.sock", std::process::id()));
    let _ = std::fs::remove_file(&sock_path);
    let listener = match std::os::unix::net::UnixListener::bind(&sock_path) {
        Ok(l) => l,
        Err(_) => return,
    };
    app.manage(ZenithHostState { sock_path: sock_path.clone(), token: token.clone(), dedup: Mutex::new(std::collections::HashMap::new()) });
    std::thread::spawn(move || {
        for conn in listener.incoming() {
            let Ok(mut stream) = conn else { continue };
            let app2 = app.clone();
            let token2 = token.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(match stream.try_clone() { Ok(s) => s, Err(_) => return });
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() { return; }
                let reply = tauri::async_runtime::block_on(handle_host_op(app2, token2, line));
                let _ = stream.write_all(reply.as_bytes());
                let _ = stream.write_all(b"\n");
                let _ = stream.flush();
            });
        }
    });
}

async fn handle_host_op(app: AppHandle, token: String, line: String) -> String {
    let Ok(v) = serde_json::from_str::<Value>(&line) else { return err_reply("bad json"); };
    if v.get("token").and_then(|t| t.as_str()) != Some(token.as_str()) { return err_reply("unauthorized"); }
    let op = v.get("op").and_then(|o| o.as_str()).unwrap_or("").to_string();
    let args = v.get("args").cloned().unwrap_or_else(|| json!({}));
    match op.as_str() {
        "sources.add" => {
            let conv = args.get("conv").and_then(|c| c.as_str()).unwrap_or("").to_string();
            let sup: Arc<AcpSupervisor> = app.state::<Arc<AcpSupervisor>>().inner().clone();
            if let Some(sink) = sup.sink_for_conv_or_any(&conv) {
                if let Some(items) = args.get("sources").and_then(|s| s.as_array()) {
                    if let Ok(mut g) = sink.sources.lock() { g.extend(items.iter().cloned()); }
                }
            }
            ok_reply(json!(true))
        }
        "authorize" => {
            let tool = args.get("tool").and_then(|t| t.as_str()).unwrap_or("tool").to_string();
            let detail = args.get("detail").and_then(|d| d.as_str()).unwrap_or("").chars().take(400).collect::<String>();
            let approved = crate::confirm_with_user(&app, &tool, &detail).await;
            ok_reply(json!({"approved": approved}))
        }
        "tool.call" => tool_call_op(&app, &args).await,
        "browser.navigate" | "browser.read" | "browser.snapshot" | "browser.click" | "browser.type" | "browser.scroll" => {
            browser_op(&app, &op, args).await
        }
        _ => err_reply("unknown host op"),
    }
}

/// Tools that mutate user/financial state: host authorization + idempotency.
const MUTATING_TOOLS: &[&str] = &["manage_holding", "update_settings", "manage_agent", "run_strategy_loop"];
/// Cloud/web-backed tools refused under Local-Only mode (host-side mirror
/// of the MCP binary check).
const LOCAL_ONLY_BLOCKED: &[&str] = &[
    "market_quote", "market_chart", "get_news", "web_search", "fetch_page",
    "research_symbol", "get_ratios", "social_sentiment", "extract_table",
    "browser_navigate", "browser_read", "browser_click", "browser_type",
    "browser_scroll", "browser_snapshot", "run_benchmark",
];

async fn tool_call_op(app: &AppHandle, args: &Value) -> String {
    use rig::tool::Tool;
    let name = args.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
    let conv = args.get("conv").and_then(|c| c.as_str()).unwrap_or("").to_string();
    let arguments = args.get("arguments").cloned().unwrap_or_else(|| json!({}));
    if name.is_empty() { return err_reply("missing tool name"); }

    // Local-Only enforcement (host-side, independent of the MCP binary).
    let local_only = app.state::<crate::DbState>().0.lock()
        .map(|conn| crate::llm::scoped_setting(&conn, "localOnlyMode").map(|v| v == "true").unwrap_or(false))
        .unwrap_or(false);
    if local_only && LOCAL_ONLY_BLOCKED.contains(&name.as_str()) {
        return err_reply("Local-Only mode: cloud/web tools are disabled");
    }

    let mutating = MUTATING_TOOLS.contains(&name.as_str());
    let dedup_key = format!("{}:{}", name, arguments.to_string());
    if mutating {
        if let Some(host) = app.try_state::<ZenithHostState>() {
            if let Ok(mut m) = host.dedup.lock() {
                if let Some((when, text)) = m.get(&dedup_key) {
                    if when.elapsed() < Duration::from_secs(120) {
                        return ok_reply(json!(text.clone()));
                    }
                }
            }
        }
        let detail: String = arguments.to_string().chars().take(400).collect();
        let approved = crate::confirm_with_user(app, &format!("{} tool", name), &detail).await;
        if !approved { return err_reply("denied by user"); }
    }

    let sup: Arc<AcpSupervisor> = app.state::<Arc<AcpSupervisor>>().inner().clone();
    let host_sources = crate::agent::new_sources();
    let attempts = crate::agent::new_attempts();
    let mut ctx = rig::tool::ToolContext::default();
    macro_rules! call_tool {
        ($tool:expr, $args_ty:ty) => {
            match serde_json::from_value::<$args_ty>(arguments.clone()) {
                Ok(a) => $tool.call(&mut ctx, a).await.map_err(|e| e.to_string()),
                Err(e) => Err(format!("bad args: {}", e)),
            }
        };
    }
    let hs = host_sources.clone();
    let result: Result<String, String> = match name.as_str() {
        "market_quote" => call_tool!(crate::agent::MarketQuoteTool { sources: hs }, crate::agent::SymbolActionArgs),
        "market_chart" => call_tool!(crate::agent::MarketChartTool { sources: hs }, crate::agent::ChartArgs),
        "web_search" => call_tool!(crate::agent::WebSearchTool { sources: hs, attempts }, crate::agent::QueryArgs),
        "fetch_page" => call_tool!(crate::agent::FetchPageTool { sources: hs, attempts }, crate::agent::UrlArgs),
        "browser_navigate" => call_tool!(crate::agent::BrowserNavigateTool { sources: hs, app: Some(app.clone()), attempts }, crate::agent::UrlArgs),
        "browser_read" => call_tool!(crate::agent::BrowserReadTool { sources: hs, app: Some(app.clone()) }, crate::agent::extra_tools::EmptyArgs),
        "browser_snapshot" => call_tool!(crate::agent::BrowserSnapshotTool { app: Some(app.clone()) }, crate::agent::extra_tools::EmptyArgs),
        "browser_click" => call_tool!(crate::agent::BrowserClickTool { sources: hs, app: Some(app.clone()) }, crate::agent::BrowserClickArgs),
        "browser_type" => call_tool!(crate::agent::BrowserTypeTool { sources: hs, app: Some(app.clone()) }, crate::agent::BrowserTypeArgs),
        "browser_scroll" => call_tool!(crate::agent::BrowserScrollTool { app: Some(app.clone()) }, crate::agent::BrowserScrollArgs),
        "get_news" => call_tool!(crate::agent::extra_tools::GetNewsTool { sources: hs }, crate::agent::extra_tools::GetNewsArgs),
        "research_symbol" => call_tool!(crate::agent::ResearchSymbolTool { sources: hs }, crate::agent::SymbolArgs),
        "get_ratios" => call_tool!(crate::agent::extra_tools::GetRatiosTool, crate::agent::extra_tools::SymbolOnlyArgs),
        "social_sentiment" => call_tool!(crate::agent::extra_tools::SocialSentimentTool { sources: hs }, crate::agent::extra_tools::QueryOnlyArgs),
        "extract_table" => call_tool!(crate::agent::extra_tools::ExtractTableTool, crate::agent::extra_tools::ExtractTableArgs),
        "create_chart" => call_tool!(crate::agent::extra_tools::CreateChartTool, crate::agent::extra_tools::CreateChartArgs),
        "calculate" => call_tool!(crate::agent::extra_tools::CalculateTool, crate::agent::extra_tools::CalculateArgs),
        "simulate_stock" => call_tool!(crate::agent::extra_tools::SimulateStockTool, crate::agent::extra_tools::SimulateArgs),
        "analyze_uploaded_file" => call_tool!(crate::agent::extra_tools::AnalyzeUploadedFileTool { app: Some(app.clone()) }, crate::agent::extra_tools::AnalyzeFileArgs),
        "get_settings" => call_tool!(crate::agent::extra_tools::GetSettingsTool { app: Some(app.clone()) }, crate::agent::extra_tools::EmptyArgs),
        "update_settings" => call_tool!(crate::agent::extra_tools::UpdateSettingsTool { app: Some(app.clone()) }, crate::agent::extra_tools::UpdateSettingsArgs),
        "get_conversation_history" => call_tool!(crate::agent::extra_tools::GetConversationHistoryTool { app: Some(app.clone()) }, crate::agent::extra_tools::HistoryArgs),
        "get_portfolio" => call_tool!(crate::agent::extra_tools::GetPortfolioTool { app: Some(app.clone()) }, crate::agent::extra_tools::GetPortfolioArgs),
        "manage_holding" => call_tool!(crate::agent::extra_tools::ManageHoldingTool { app: Some(app.clone()) }, crate::agent::extra_tools::ManageHoldingArgs),
        "manage_agent" => call_tool!(crate::agent::extra_tools::ManageAgentTool { app: Some(app.clone()) }, crate::agent::extra_tools::ManageAgentArgs),
        "run_benchmark" => call_tool!(crate::agent::extra_tools::RunBenchmarkTool { app: Some(app.clone()) }, crate::agent::extra_tools::RunBenchmarkArgs),
        "run_backtest" => call_tool!(crate::agent::extra_tools::RunBacktestTool { app: Some(app.clone()) }, crate::agent::extra_tools::BacktestArgs),
        "analyze_backtest" => call_tool!(crate::agent::extra_tools::AnalyzeBacktestTool, crate::agent::extra_tools::AnalyzeBacktestArgs),
        "run_strategy_loop" => call_tool!(crate::agent::extra_tools::RunStrategyLoopTool, crate::agent::extra_tools::StrategyLoopArgs),
        _ => Err(format!("unknown tool: {}", name)),
    };

    // Register collected sources on the active session sink.
    if let Ok(g) = host_sources.lock() {
        if !g.is_empty() {
            if let Some(sink) = sup.sink_for_conv_or_any(&conv) {
                if let Ok(mut s) = sink.sources.lock() { s.extend(g.iter().cloned()); }
            }
        }
    }

    match result {
        Ok(text) => {
            if mutating {
                if let Some(host) = app.try_state::<ZenithHostState>() {
                    if let Ok(mut m) = host.dedup.lock() {
                        m.insert(dedup_key, (Instant::now(), text.clone()));
                    }
                }
            }
            ok_reply(json!(text))
        }
        Err(e) => err_reply(&e),
    }
}

async fn browser_op(app: &AppHandle, op: &str, args: Value) -> String {
    use rig::tool::Tool;
    let mut ctx = rig::tool::ToolContext::default();
    let result: Result<String, String> = match op {
        "browser.navigate" => {
            let tool = crate::agent::BrowserNavigateTool { sources: crate::agent::new_sources(), app: Some(app.clone()), attempts: crate::agent::new_attempts() };
            match serde_json::from_value::<crate::agent::UrlArgs>(args) {
                Ok(a) => tool.call(&mut ctx, a).await.map_err(|e| e.to_string()),
                Err(e) => Err(format!("bad args: {}", e)),
            }
        }
        "browser.read" => {
            let tool = crate::agent::BrowserReadTool { sources: crate::agent::new_sources(), app: Some(app.clone()) };
            tool.call(&mut ctx, crate::agent::extra_tools::EmptyArgs {}).await.map_err(|e| e.to_string())
        }
        "browser.snapshot" => {
            let tool = crate::agent::BrowserSnapshotTool { app: Some(app.clone()) };
            tool.call(&mut ctx, crate::agent::extra_tools::EmptyArgs {}).await.map_err(|e| e.to_string())
        }
        "browser.click" => {
            let tool = crate::agent::BrowserClickTool { sources: crate::agent::new_sources(), app: Some(app.clone()) };
            match serde_json::from_value::<crate::agent::BrowserClickArgs>(args) {
                Ok(a) => tool.call(&mut ctx, a).await.map_err(|e| e.to_string()),
                Err(e) => Err(format!("bad args: {}", e)),
            }
        }
        "browser.type" => {
            let tool = crate::agent::BrowserTypeTool { sources: crate::agent::new_sources(), app: Some(app.clone()) };
            match serde_json::from_value::<crate::agent::BrowserTypeArgs>(args) {
                Ok(a) => tool.call(&mut ctx, a).await.map_err(|e| e.to_string()),
                Err(e) => Err(format!("bad args: {}", e)),
            }
        }
        "browser.scroll" => {
            let tool = crate::agent::BrowserScrollTool { app: Some(app.clone()) };
            match serde_json::from_value::<crate::agent::BrowserScrollArgs>(args) {
                Ok(a) => tool.call(&mut ctx, a).await.map_err(|e| e.to_string()),
                Err(e) => Err(format!("bad args: {}", e)),
            }
        }
        _ => Err("unknown browser op".into()),
    };
    match result {
        Ok(text) => ok_reply(json!(text)),
        Err(e) => err_reply(&e),
    }
}

// ---------------------------------------------------------------------------
// Status command
// ---------------------------------------------------------------------------

#[tauri::command]
pub(crate) fn acp_status(app: AppHandle) -> Value {
    let bin = resolve_hermes_bin(&app);
    let running = app.try_state::<Arc<AcpSupervisor>>()
        .map(|s| s.inner().is_running())
        .unwrap_or(false);
    json!({
        "available": bin.is_some(),
        "bin": bin.map(|p| p.to_string_lossy().to_string()),
        "running": running,
        "mcpBin": resolve_mcp_bin(&app).map(|p| p.to_string_lossy().to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_mapping_is_sane() {
        assert_eq!(hermes_provider_for("anthropic", "https://api.anthropic.com/v1").0, "anthropic");
        assert_eq!(hermes_provider_for("google", "https://generativelanguage.googleapis.com/v1beta/openai").0, "gemini");
        let (p, b, k) = hermes_provider_for("openrouter", "https://openrouter.ai/api/v1");
        assert_eq!(p, "custom");
        assert_eq!(b.as_deref(), Some("https://openrouter.ai/api/v1"));
        assert_eq!(k, Some("OPENAI_API_KEY"));
        let (p2, b2, _) = hermes_provider_for("ollama", "http://localhost:11434/v1");
        assert_eq!(p2, "ollama");
        assert_eq!(b2.as_deref(), Some("http://localhost:11434"));
        assert_eq!(hermes_reasoning_effort("deep"), Some("xhigh"));
        assert_eq!(hermes_reasoning_effort("default"), None);
        assert_eq!(hermes_reasoning_effort("max"), Some("max"));
    }

    #[test]
    fn tool_update_reducer_tracks_lifecycle() {
        let mut acts: Vec<Value> = Vec::new();
        let mut starts: HashMap<String, Instant> = HashMap::new();
        let n = apply_tool_update(&mut acts, &mut starts, "c1", Some("market_quote"), Some(&json!({"symbol": "RELIANCE.NS"})), Some("in_progress"), "");
        assert_eq!(n, "market_quote");
        assert_eq!(acts[0].get("status").and_then(|v| v.as_str()), Some("running"));
        starts.insert("c1".into(), Instant::now());
        apply_tool_update(&mut acts, &mut starts, "c1", None, None, Some("completed"), "price 2600");
        assert_eq!(acts[0].get("status").and_then(|v| v.as_str()), Some("done"));
        assert_eq!(acts[0].get("resultPreview").and_then(|v| v.as_str()), Some("price 2600"));
        assert_eq!(acts.len(), 1, "same call id updates one row");
        apply_tool_update(&mut acts, &mut starts, "c2", Some("fetch_page"), None, Some("failed"), "boom");
        assert_eq!(acts[1].get("status").and_then(|v| v.as_str()), Some("error"));
    }
}
