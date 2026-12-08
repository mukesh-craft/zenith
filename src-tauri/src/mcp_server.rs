// Zenith MCP server (stdio) — the protocol endpoint Hermes spawns per
// session. Tool EXECUTION is delegated to the Zenith host process over
// the authenticated Unix socket (single implementation path in
// acp.rs tool.call dispatch: authorization, idempotency dedup, source
// capture, Local-Only enforcement). This binary only speaks MCP.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
#[cfg(unix)]
type HostStream = std::os::unix::net::UnixStream;
#[cfg(windows)]
type HostStream = std::net::TcpStream;

#[cfg(unix)]
pub(crate) fn host_connect(sock: &str) -> std::io::Result<HostStream> {
    std::os::unix::net::UnixStream::connect(sock)
}

/// On Windows there is no std UnixStream: the host listens on a loopback
/// TCP port it publishes into the sock file (see acp::start_host_socket).
#[cfg(windows)]
pub(crate) fn host_connect(sock: &str) -> std::io::Result<HostStream> {
    let port_text = std::fs::read_to_string(sock)?;
    let port: u16 = port_text
        .trim()
        .parse::<u16>()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e.to_string()))?;
    std::net::TcpStream::connect(("127.0.0.1", port))
}

pub(crate) const LOCAL_ONLY_BLOCKED: &[&str] = &[
    "market_quote", "market_chart", "get_news", "web_search", "fetch_page",
    "research_symbol", "get_ratios", "social_sentiment", "extract_table",
    "browser_navigate", "browser_read", "browser_click", "browser_type",
    "browser_scroll", "browser_snapshot", "run_benchmark",
];

struct ToolDef {
    name: &'static str,
    description: String,
    input_schema: Value,
}

fn tool_defs() -> Vec<ToolDef> {
    use crate::agent::extra_tools as x;
    use crate::agent::*;
    fn def<T>(t: &T) -> ToolDef
    where
        T: crate::agent::ZenithTool,
    {
        ToolDef { name: T::NAME, description: t.description(), input_schema: t.parameters() }
    }
    let s = new_sources();
    let at = new_attempts();
    vec![
        def(&MarketQuoteTool { sources: s.clone() }),
        def(&MarketChartTool),
        def(&WebSearchTool { sources: s.clone(), attempts: at.clone() }),
        def(&FetchPageTool { sources: s.clone(), attempts: at.clone() }),
        def(&ExecuteCodeTool::<tauri::Wry> { app: None }),
        def(&x::SaveSkillTool::<tauri::Wry> { app: None }),
        def(&BrowserNavigateTool::<tauri::Wry> { sources: s.clone(), app: None, attempts: at.clone() }),
        def(&BrowserReadTool::<tauri::Wry> { sources: s.clone(), app: None }),
        def(&BrowserClickTool::<tauri::Wry> { sources: s.clone(), app: None }),
        def(&BrowserTypeTool::<tauri::Wry> { sources: s.clone(), app: None }),
        def(&BrowserScrollTool::<tauri::Wry> { app: None }),
        def(&BrowserSnapshotTool::<tauri::Wry> { app: None }),
        def(&x::GetNewsTool { sources: s.clone() }),
        def(&ResearchSymbolTool { sources: s.clone() }),
        def(&x::GetRatiosTool),
        def(&x::SocialSentimentTool { sources: s.clone() }),
        def(&x::ExtractTableTool),
        def(&x::CreateChartTool),
        def(&x::CalculateTool),
        def(&x::SimulateStockTool),
        def(&x::AnalyzeUploadedFileTool::<tauri::Wry> { app: None }),
        def(&x::GetSettingsTool::<tauri::Wry> { app: None }),
        def(&x::UpdateSettingsTool::<tauri::Wry> { app: None }),
        def(&x::GetConversationHistoryTool::<tauri::Wry> { app: None }),
        def(&x::GetPortfolioTool::<tauri::Wry> { app: None }),
        def(&x::ManageHoldingTool::<tauri::Wry> { app: None }),
        def(&x::ManageAgentTool::<tauri::Wry> { app: None }),
        def(&x::RunBenchmarkTool::<tauri::Wry> { app: None }),
        def(&x::RunBacktestTool::<tauri::Wry> { app: None }),
        def(&x::AnalyzeBacktestTool),
        def(&x::RunStrategyLoopTool),
    ]
}

fn call_tool(sock: &str, token: &str, conv: &str, local_only: bool, name: &str, arguments: Value) -> (String, bool) {
    if local_only && LOCAL_ONLY_BLOCKED.contains(&name) {
        return (format!("Tool {} is unavailable in Local-Only mode (no cloud/web data). Use local files and calculations instead.", name), true);
    }
    if sock.is_empty() { return ("Zenith host socket unavailable".into(), true); }
    let mut stream = match host_connect(sock) {
        Ok(s) => s,
        Err(e) => return (format!("host unavailable: {}", e), true),
    };
    let read_half = match stream.try_clone() {
        Ok(s) => s,
        Err(e) => return (format!("host unavailable: {}", e), true),
    };
    let req = json!({"token": token, "op": "tool.call", "args": {"conv": conv, "name": name, "arguments": arguments}});
    if stream.write_all(req.to_string().as_bytes()).is_err() || stream.write_all(b"\n").is_err() {
        return ("host write failed".into(), true);
    }
    let _ = stream.flush();
    let mut reader = BufReader::new(read_half);
    let mut line = String::new();
    match reader.read_line(&mut line) {
        Ok(_) => match serde_json::from_str::<Value>(&line) {
            Ok(r) if r.get("ok").and_then(|o| o.as_bool()) == Some(true) => {
                let text = r.get("result").and_then(|x| x.as_str()).unwrap_or("").to_string();
                (text, false)
            }
            Ok(r) => (r.get("error").and_then(|e| e.as_str()).unwrap_or("tool failed").to_string(), true),
            Err(_) => ("bad host reply".into(), true),
        },
        Err(e) => (format!("host read failed: {}", e), true),
    }
}

pub fn run_mcp_server_main() {
    let sock = std::env::var("ZENITH_HOST_SOCK").unwrap_or_default();
    let token = std::env::var("ZENITH_HOST_TOKEN").unwrap_or_default();
    let conv = std::env::var("ZENITH_CONV_ID").unwrap_or_default();
    let local_only = std::env::var("ZENITH_LOCAL_ONLY").unwrap_or_default() == "1";
    let defs = tool_defs();
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in BufReader::new(stdin).lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if line.is_empty() { continue; }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
        let id = v.get("id").cloned();
        let reply: Option<Value> = match method.as_str() {
            "initialize" => {
                let pv = v.get("params").and_then(|p| p.get("protocolVersion")).cloned().unwrap_or_else(|| json!("2025-03-26"));
                Some(json!({"jsonrpc": "2.0", "id": id, "result": {"protocolVersion": pv, "capabilities": {"tools": {}}, "serverInfo": {"name": "zenith-mcp", "version": "0.1.0"}}}))
            }
            "notifications/initialized" | "notifications/cancelled" => None,
            "ping" => Some(json!({"jsonrpc": "2.0", "id": id, "result": {}})),
            "tools/list" => {
                let tools: Vec<Value> = defs.iter().map(|d| json!({"name": d.name, "description": d.description, "inputSchema": d.input_schema})).collect();
                Some(json!({"jsonrpc": "2.0", "id": id, "result": {"tools": tools}}))
            }
            "tools/call" => {
                let params = v.get("params").cloned().unwrap_or_else(|| json!({}));
                let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
                let arguments = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                let (text, is_err) = call_tool(&sock, &token, &conv, local_only, &name, arguments);
                Some(json!({"jsonrpc": "2.0", "id": id, "result": {"content": [{"type": "text", "text": text}], "isError": is_err}}))
            }
            _ => id.map(|id| json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "method not found"}})),
        };
        if let Some(r) = reply {
            let _ = writeln!(stdout, "{}", r.to_string());
            let _ = stdout.flush();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_defs_cover_all_zenith_tools() {
        let defs = tool_defs();
        let names: Vec<&str> = defs.iter().map(|d| d.name).collect();
        for expected in ["market_quote", "research_symbol", "browser_navigate", "calculate", "manage_holding", "run_backtest", "run_strategy_loop"] {
            assert!(names.contains(&expected), "missing tool {} in {:?}", expected, names);
        }
        assert_eq!(defs.len(), 31, "tool count drifted: {:?}", names);
        for d in &defs {
            assert!(!d.description.is_empty(), "empty description for {}", d.name);
            assert!(d.input_schema.get("type").is_some(), "schema needs type for {}", d.name);
        }
    }

    #[test]
    fn local_only_blocks_cloud_tools() {
        let (text, is_err) = call_tool("", "", "", true, "market_quote", json!({"symbol": "AAPL"}));
        assert!(is_err);
        assert!(text.contains("Local-Only"), "{}", text);
    }

    #[test]
    fn malformed_lines_do_not_kill_server() {
        use std::io::{BufRead, BufReader, Write};
        use std::process::{Command, Stdio};
        use std::sync::mpsc;
        use std::time::Duration;
        let exe = std::env::current_exe().unwrap();
        let mut bin: Option<std::path::PathBuf> = None;
        for anc in exe.ancestors() {
            let cand = anc.join("zenith-mcp");
            let exec_ok = std::fs::metadata(&cand).map(|m| m.len() > 100_000).unwrap_or(false);
            if cand.is_file() && exec_ok { bin = Some(cand); break; }
        }
        let bin = bin.expect("zenith-mcp binary built by cargo test");
        let mut child = Command::new(bin)
            .env("ZENITH_HOST_SOCK", "/nonexistent-zenith-host.sock")
            .env("ZENITH_HOST_TOKEN", "t")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .spawn().expect("spawn zenith-mcp");
        let (tx, rx) = mpsc::channel::<String>();
        let mut stdout = child.stdout.take().unwrap();
        std::thread::spawn(move || {
            let mut r = BufReader::new(&mut stdout);
            loop {
                let mut line = String::new();
                match r.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => { if tx.send(line).is_err() { break; } }
                }
            }
        });
        let mut stdin = child.stdin.take().unwrap();
        let mut send = |s: &str| { writeln!(stdin, "{}", s).ok(); stdin.flush().ok(); };
        send("this is not json{{{");
        send(&json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}).to_string());
        send(&json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"no_such_tool","arguments":{}}}).to_string());
        send(&json!({"jsonrpc":"2.0","id":3,"method":"ping","params":{}}).to_string());
        let mut replies: Vec<Value> = Vec::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(15);
        while replies.len() < 3 && std::time::Instant::now() < deadline {
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(line) => { if let Ok(v) = serde_json::from_str::<Value>(&line) { replies.push(v); } }
                Err(_) => break,
            }
        }
        let _ = child.kill();
        assert_eq!(replies.len(), 3, "expected init+error+ping replies, got {:?}", replies);
        let unknown = replies.iter().find(|r| r.get("id").and_then(|i| i.as_i64()) == Some(2)).expect("unknown tool reply");
        assert_eq!(unknown.get("result").and_then(|r| r.get("isError")).and_then(|b| b.as_bool()), Some(true), "{}", unknown);
    }

}
