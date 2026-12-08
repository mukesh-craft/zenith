<p align="center">
  <img src="src-tauri/icons/icon.png" width="96" height="96" alt="Zenith Finance logo" />
</p>

<h1 align="center">Zenith Finance</h1>

<p align="center">
  A local-first AI finance research agent for macOS, Windows, and Linux.<br/>
  Ask questions in plain English - Zenith pulls live market data, news, and filings,
  cross-checks sources, and answers with numbers you can verify.<br/>
  It never executes trades or moves money.
</p>

<p align="center">
  <a href="https://github.com/mukesh-craft/zenith/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/mukesh-craft/zenith?style=flat-square" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
</p>

---

## Features

- **Research agent, not a chatbot** - plans, browses live sources, cross-checks
  figures, and synthesizes structured answers with named sources.
- **31 finance tools** - live quotes, charts, fundamentals, news, web search,
  full-page extraction, backtests, Monte Carlo simulation, portfolio access,
  and a sandboxed code runner (see Tools below).
- **Built-in browser panel** - a real, multi-tab WKWebView/Chromium surface on
  the right side of the app. The agent navigates it visibly (you watch the
  cursor move); ads, trackers, and popups are blocked natively, always on.
- **Local memory that compounds** - durable finance facts from your chats are
  distilled into searchable skills and recalled into future answers.
  Summarize & clean consolidates them on demand with one-click undo.
- **Bring your own key (or go fully local)** - OpenAI, Anthropic, Google
  Gemini, Groq, OpenRouter, DeepSeek, Cohere, Mistral, custom OpenAI-compatible
  endpoints, or on-device Ollama / LM Studio. Local-Only mode disables cloud
  providers and Yahoo entirely. Selected model is never silently substituted;
  if it rate-limits, a backup provider/model answers instead.
- **Chat that keeps up** - streamed answers with an interleaved
  thought/tool/output timeline, queued messages while a turn is running,
  parallel chats, @skill mentions, and slash commands.
- **Benchmarks & backtests** - a graded finance benchmark (107 questions),
  a walk-forward backtester with a typed Rust strategy spec, Black-Scholes
  options lab, and Monte Carlo simulation - all computed on-device.
- **Scheduled jobs** - cron-style prompts that run while the app is open and
  land in your chat history.
- **Read-only broker sync** - connect Zerodha Kite (credentials in the macOS
  Keychain / OS credential store, never in the database) to sync holdings.
  The connection cannot place orders.

## Pages

| Page | What it does |
|---|---|
| Chat | The agent: research, calculations, portfolio questions, file analysis. Persistent per-step thinking timeline with copyable reasoning and per-tool outputs. |
| Market | Live quotes, charts, watchlist (stocks, indices, crypto, currencies) with one-tap research. |
| News | A 3D globe of live news stories; click a point for the full article and an AI summary grounded in the source text. |
| Portfolio | Holdings with live P&L, allocation, CSV import, and broker sync. |
| Benchmark | Graded finance benchmark that runs your selected model and scores it. |
| Backtester | Strategy backtests with walk-forward folds and volatility-regime guards. |
| Options Lab | Black-Scholes pricing, live chains, Greeks, multi-leg payoffs. |
| Agent Creator | Build custom agents with their own system prompts and tool allowlists; test them live. |
| History | Every conversation, searchable, with running indicators. |
| Settings | Providers/models, API keys, memory, scheduled jobs, broker, data management. |
| Support | Help and contact. |

## Tools (31)

The agent can call these Zenith tools (via an MCP bridge into the Rust host;
mutating tools always ask for confirmation first):

- **Market & research:** `market_quote`, `market_chart`, `research_symbol`,
  `get_ratios`, `get_news`, `social_sentiment`
- **Web & browser:** `web_search`, `fetch_page`, `browser_navigate`,
  `browser_read`, `browser_click`, `browser_type`, `browser_scroll`,
  `browser_snapshot`, `extract_table`
- **Analysis:** `create_chart`, `calculate`, `simulate_stock`,
  `run_backtest`, `analyze_backtest`, `run_strategy_loop`,
  `run_code` (sandboxed Python)
- **Account & app:** `analyze_uploaded_file`, `get_portfolio`,
  `manage_holding`, `run_benchmark`, `manage_agent`,
  `get_settings`, `update_settings`, `get_conversation_history`,
  `save_skill`

## How it works

```text
React UI (streaming, timeline, approvals)
   |
   |  Tauri IPC + events
   v
Rust host (this repo, src-tauri)
   |- SQLite (SQLCipher-encrypted) + FTS5 memory/skills
   |- Finance tools (Yahoo data, calculations, backtests) - 31 tools
   |- Zenith MCP sidecar (stdio) - the agent's tool surface
   |- Browser panel control (multi-tab webviews, trusted input on macOS)
   |- run_code sandbox (isolated Python, no network, rlimits)
   ^
   |  local in-process host script (managed Hermes home)
Hermes agent runtime (bundled)
   - reasoning/planning loop, provider transports, skills loading
```

The Rust host owns data integrity, security, permissions, and finance
computation. The bundled agent runtime owns reasoning and tool selection.
Provider keys travel only to the provider you chose - there is no Zenith
server, relay, or telemetry.

## Privacy & security

- **Encrypted at rest:** the app database is SQLCipher-encrypted; the key
  lives in your OS keychain (0600 key-file fallback), never in the database.
- **Local-first defaults:** Ollama/LM Studio are auto-detected; cloud
  providers are strictly opt-in. Local-Only mode hard-disables cloud + Yahoo.
- **No silent model swaps:** the model you pick is the model that answers
  (rate-limit backup is explicit and shown in the message footer with
  duration and tokens/sec).
- **Confirmations:** holdings edits, settings changes, agent management,
  strategy loops, and code execution ask first.
- **Sandboxed code:** `run_code` executes in an isolated temp dir with a
  scrubbed environment, CPU/memory limits, and network/subprocess blocked.
- **Read-only broker:** Kite credentials live in the OS keychain; there is
  no order-placement capability anywhere in the app.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| ⌘K (Ctrl+K) | Open history search |
| ⌘N (Ctrl+N) | New chat |
| ⌘⇧B (Ctrl+Shift+B) | Toggle browser panel |
| / | Slash-command palette in the chat composer (`/model`, `/provider`, `/stop`, ...) |
| @ | Skill palette - insert `@skill-name` to invoke a remembered skill |

## Downloads

Grab the latest build for your OS from the
[Releases page](https://github.com/mukesh-craft/zenith/releases):

| Platform | Files |
|---|---|
| macOS (Apple Silicon + Intel) | `.dmg` installer |
| Windows | `.exe` (NSIS) and `.msi` installers |
| Linux | `.AppImage` and `.deb` |

Note: the visible-cursor browser automation uses trusted OS input on macOS;
on Linux/Windows the agent drives the same panel via page scripts instead.

## Build from source

### Prerequisites

- Node.js 20+, Rust (stable), and platform WebView deps
  (macOS: Xcode Command Line Tools; Linux: `libwebkit2gtk-4.1-dev` etc.;
  Windows: WebView2 runtime + MSVC)
- Python 3.14 (via `uv` recommended) and a Hermes agent checkout for
  staging the bundled runtime:
  `git clone https://github.com/NousResearch/hermes-agent ~/.hermes/hermes-agent`

### Commands

    npm install
    bash scripts/stage_hermes.sh   # bundles the Hermes runtime + zenith-mcp sidecar (uses HERMES_CHECKOUT / HERMES_PYTHON_DIR / HERMES_UV env overrides)
    npm run dev:tauri              # develop
    npm run build:tauri            # release bundles for your OS

Stage script knobs: `HERMES_CHECKOUT` (default `~/.hermes/hermes-agent`),
`HERMES_PYTHON_DIR`, `HERMES_UV`.

### Releases

Pushing a `v*` tag (e.g. `v0.1.0`) triggers `.github/workflows/release.yml`,
which builds macOS (arm64 + x86_64), Linux, and Windows installers on GitHub
runners and attaches them to a GitHub Release automatically. The workflow can
also be started manually from the Actions tab.

## Project structure

    src/renderer/src/     React UI (pages, store, components, utils)
    src-tauri/src/        Rust host: services, agent tools, MCP bridge,
                          Hermes supervisor, browser panel, memory, llm
    src-tauri/src/bin/    zenith-mcp sidecar binary
    scripts/              stage_hermes.sh (runtime bundling/slimming)
    docs/                 design baselines and acceptance notes
    MIGRATION.md          engineering log of the Tauri/Hermes migration

## Troubleshooting

- **Rate-limited model?** The agent automatically retries through a backup
  provider/model; the footer shows which model actually answered.
- **No local models found?** Start Ollama (`ollama serve`) or LM Studio,
  then use "Detect local AI" in Settings.
- **Browser panel misaligned after resizing?** It re-syncs on every layout
  change; resizing the window or toggling the sidebar also re-syncs it.

## License

MIT - see `LICENSE`.
