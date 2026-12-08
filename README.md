<div align="center">

<img src="./src-tauri/icons/128x128@2x.png" alt="Zenith Finance logo" width="110" height="110">

# Zenith Finance

**A local-first AI finance research agent for your desktop.**

Research questions answered with live market data, web sources, and your own
portfolio — in a native app where your history, memory, and API keys never leave
your device.

[Download](#download) · [Why Zenith?](#why-zenith) · [Features](#features) · [Tools](#tools) · [Providers](#providers-and-models) · [Build from source](#build-from-source)

![Version](https://img.shields.io/github/v/release/mukesh-craft/zenith?label=version&color=3CD1C6)
![Downloads](https://img.shields.io/github/downloads/mukesh-craft/zenith/total?label=downloads&color=3CD1C6)
![License](https://img.shields.io/badge/license-MIT-3CD1C6)
![Platforms](https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-3CD1C6)
![Local-first](https://img.shields.io/badge/local--first-SQLCipher%20encrypted-3CD1C6)

Created by [mukesh-craft](https://github.com/mukesh-craft)

</div>

<div align="center">
<img src="./docs/ads/demo.gif" alt="Zenith Finance live demo" width="860">
</div>

> **Disclaimer:** Zenith Finance is informational research tooling, not licensed
> financial advice. It never executes trades. Verify figures against the cited
> sources before acting on them.

## Contents

- [Why Zenith?](#why-zenith)
- [Get started](#get-started)
- [Features](#features)
- [Pages](#pages)
- [Tools](#tools)
- [Providers and models](#providers-and-models)
- [Browser panel](#browser-panel)
- [Memory and skills](#memory-and-skills)
- [Agents and scheduled jobs](#agents-and-scheduled-jobs)
- [Architecture](#architecture)
- [Privacy and security](#privacy-and-security)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Download](#download)
- [Build from source](#build-from-source)
- [Troubleshooting](#troubleshooting)
- [License](#license)

---

## Why Zenith?

**Can't a general agent like Claude Code do this with a finance skill?** Honestly —
yes, a capable general-purpose agent (Claude Code, Hermes, OpenCode, and friends)
*can* research finance questions, and with enough custom skills, MCP servers, and
scripts you can teach it backtesting, portfolio tracking, and news workflows.

Zenith exists so you don't have to build and maintain that stack. It is the
assembled, finance-first version of that idea, packaged as one native app:

| | **Zenith Finance** | **General agent + custom skill/tools** |
|---|---|---|
| **Time to first answer** | Download, add a key (or detect a local model), ask | Assemble harness, tools, skills, data sources, and prompt rules yourself |
| **Finance tools** | 31 built-in, tested tools: quotes, charts, ratios, news, portfolio, backtester, options, benchmark | You write and debug each one — Yahoo parsing, rate limits, CSV imports, strategy math |
| **Workspace** | Purpose-built pages: Market, News globe, Portfolio, Backtester, Benchmark, Options Lab | Terminal/chat transcripts; charts and portfolios are DIY |
| **Memory** | Dated on-device finance memory and skills; stored prices are never quoted as current | Generic context/history; staleness rules are up to you |
| **Browser** | Built-in multi-tab panel, trusted input on macOS, tracker/popup blocking | Headless browser you configure, secure, and babysit |
| **Guardrails** | Finance-scoped agent, no trade-execution tools, authorized + de-duplicated mutations, sandboxed code execution | General tools can run anything; every safeguard is yours to design |
| **Privacy** | SQLCipher-encrypted local database, OS-keychain secrets, Local-Only mode, no telemetry | Varies by harness; often cloud-stored history by default |
| **Cost** | Bring your own key or run local models — no subscription | Harness subscription and/or API usage bills |
| **Best for** | Answering finance questions daily, without a side project | Building custom automations and code, where you *are* the maintainer |

**What makes Zenith different in practice:**

- **Finance is the product, not a plugin.** Market pages, a news globe with related
  stories, portfolio tracking with broker sync, a Rust-math backtester, an options
  lab, and a 107-question benchmark ship in the box — no skill-writing weekend required.
- **It runs as an app, not a terminal session.** Parallel chats with queued
  follow-ups, an interleaved thought/tool/output timeline you can audit step by
  step, native token-speed footers, and ⌘K-searchable history.
- **Private by architecture.** Your questions, holdings, and keys stay on your
  device: encrypted database, keychain-stored secrets, BYOK or local models, and a
  Local-Only mode where nothing leaves the machine at all.
- **Honest limits.** Zenith deliberately does **not** execute trades, log into your
  brokerage to place orders, or act as a general coding agent. If you live in a
  codebase all day, Claude Code is the right tool. If you want finance answers
  without becoming the maintainer of a DIY agent stack, that's exactly this app.

## Get started

1. **Download** the macOS build from [Releases](#download), open the DMG, and drag
   Zenith Finance to Applications. (First launch: clear the Gatekeeper quarantine
   flag once — see [Troubleshooting](#troubleshooting).)
2. **Create your local account** (stored only on this Mac), then connect a model:
   paste a provider key in Settings, or click **Detect local AI** to use Ollama /
   LM Studio already running on your machine.
3. **Ask something real**, for example:

   - "What changed in Indian broking stocks today, and why?"
   - "Compare these two ETFs on cost, liquidity, and recent flows."
   - "What SIP reaches ₹1 crore in 15 years at 12%?"
   - "Backtest a 200-day EMA crossover on this symbol since 2020."

---

## Features

### Chat that shows its work

- **Interleaved turn timeline** — every turn renders Thought → Tool call → Tool
  output → Thought …, segmented per tool step. Each thought header has a
  **Copy thinking** button; each tool call shows its output directly underneath.
  The timeline persists after completion and across reloads.
- **Honest turn footer** — `model · duration · tok/s` on every finished
  answer, computed from real provider-reported tokens (never character estimates).
  If a rate-limit backup provider answered, the footer says so.
- **Parallel chats + message queue** — several conversations at once (each with a
  running indicator); keep typing while one streams and your message queues, then
  sends automatically in order.
- **No scroll hijacking** — auto-scroll latches off when you scroll up mid-stream;
  a jump-to-latest button appears instead.
- **Titles, search, shortcuts** — automatic conversation titles, ⌘K history
  search, ⌘N new chat (only one empty unsent chat may exist).
- **Slash and skill palette** — `/` for commands, `@skill-name`
  to inject a saved skill into the next message.
- **Attachments** — upload files into a chat for the agent to analyze.
- **Fast follow-ups** — "and today?" about a discussed ticker is answered from one
  fresh quote, stamped with the current date/time — no full re-research.

### Finance built in, not bolted on

- Live quotes, charts, ratios, and news; a portfolio you own (holdings,
  transactions, CSV import, optional read-only broker sync); a backtester whose
  math runs in Rust; an options lab; price alerts; and a benchmark that grades
  models on 107 finance questions.
- The agent is **finance-scoped**: research and calculation (including SIP/EMI/
  return math) are in; unrelated tasks get a polite decline; there is no tool that
  can move money, submit forms, or log into your accounts.

## Pages

| Page | What it does |
|---|---|
| **Chat** (Home) | The agent — research questions with full follow-up context, the interleaved tool timeline, queued/parallel chats. |
| **Market** | Indices, persisted watchlist, live quotes, and tight-scaled charts with gradient fill, crosshair, and a year axis on long ranges. |
| **News** | A globe of today's stories with links drawn between related items; *explain* reads the full source article and summarizes it in plain English. |
| **Portfolio** | Holdings and transactions, CSV import, live prices, exchange rates, optional read-only broker sync. |
| **Backtester** | Strategy backtests (Rust math): runs, saved results, walk-forward, optimization and evolution. |
| **Benchmark** | Runs the built-in 107-question ZenithFinanceBench against a labelled model; results are recorded. |
| **Agent Creator** | Create reusable agents with picked tool allow-lists; set one active for chat. |
| **Options Lab** | Option chains, pricing, and payoff diagrams. |
| **Alerts** | Price alerts you can create, toggle, and check. |
| **History** | Every conversation — full-text searchable, exportable, deletable. |
| **Settings** | Providers and keys, model picking, Local-Only mode, scheduled jobs, memory cleanup, account. |
| **Support** | Help and diagnostics. |

First launch walks you through a **local account** (argon2-hashed, on-device only)
and connecting a provider or local model.

## Tools

The agent can call exactly **31 tools** — no general shell, no hidden capabilities.
Custom agents (Agent Creator) receive a subset you pick; the restriction is enforced
by the Rust host at dispatch time, not merely requested in the prompt. Mutating tools
pass Rust-side authorization and are de-duplicated by idempotency key, so a retried
turn never double-applies a write.

### Market data and research

| Tool | What it does |
|---|---|
| `market_quote` | Live quote — price, change, day range, volume where available. |
| `market_chart` | Historical price series for a symbol and range. |
| `research_symbol` | Parallel multi-source brief (quote + news + fundamentals in one call). |
| `get_ratios` | Valuation and fundamental ratios. |
| `get_news` | Latest news for a symbol/topic; Google News RSS fallback when the primary source is unavailable. |
| `web_search` | Web search (DuckDuckGo HTML, then Bing, then Google News RSS). |
| `fetch_page` | Fetch a URL and extract readable article text. |
| `extract_table` | Structured tables from a page (e.g. a rates table). |
| `social_sentiment` | Social/news sentiment signals around a symbol. |
| `simulate_stock` | Monte-Carlo price-path simulation (geometric Brownian motion). |
| `calculate` | Safe arithmetic — powers, postfix %, scientific notation, thousands commas, `round(x, 2)`, `ln`. |

### Portfolio and workspace

| Tool | What it does |
|---|---|
| `get_portfolio` | Read holdings and transactions. |
| `manage_holding` | Add, update, or remove a holding (authorized + de-duplicated). |
| `get_settings` | Read settings the agent may see. |
| `update_settings` | Change allowed settings (authorized + de-duplicated). |
| `get_conversation_history` | Search earlier conversations for context. |

### In-app browser panel

| Tool | What it does |
|---|---|
| `browser_navigate` | Open a URL in the Zenith browser panel. |
| `browser_read` | Read the current page as clean article text. |
| `browser_snapshot` | Snapshot page structure/DOM for the agent. |
| `browser_click` | Click an element in the panel. |
| `browser_type` | Type into the panel like a real user (trusted input on macOS). |
| `browser_scroll` | Scroll the panel page. |

### Analysis and execution

| Tool | What it does |
|---|---|
| `create_chart` | Build a chart from data and show it in chat. |
| `run_backtest` | Run a strategy backtest (math in Rust, not a script). |
| `analyze_backtest` | Analyze a result — returns, drawdown, regime splits. |
| `run_benchmark` | Run ZenithFinanceBench questions against a model. |
| `run_strategy_loop` | Multi-step strategy optimize/evolve loops. |
| `run_code` | Sandboxed Python calculation behind a confirmation gate (see Security). |
| `analyze_uploaded_file` | Analyze a file attached to the chat. |

### Memory and agents

| Tool | What it does |
|---|---|
| `save_skill` | Save/update remembered skills and durable finance facts. |
| `manage_agent` | Create or update reusable agents from chat. |

## Providers and models

Zenith is **BYOK only** — bring your own key, or use a local model. There is no
managed cloud tier, no Zenith relay, and no account of ours in the path. Calls go
straight from your machine to the endpoint you configured (or to localhost).

Built-in presets: **OpenAI · Anthropic · Google Gemini · Groq · OpenRouter ·
Mistral AI · DeepSeek · Cohere · Custom OpenAI-compatible** (your base URL + key —
covers xAI, Together, self-hosted servers, and anything else OpenAI-shaped), plus
**Ollama (Local)** and **LM Studio (Local)**, which need no key at all.

- **Keys live in your OS keychain** (macOS Keychain, Windows Credential Manager, or
  the Linux secret service). The database stores only a non-secret marker that a key
  exists — never the secret itself, and never in a config file.
- **Live model lists.** Saving a key validates it and fetches the provider's real
  catalog. Pickers in Chat, Settings, and Benchmark are searchable, and models the
  provider prices at zero get a **FREE** badge.
- **Local auto-detection.** Ollama (`127.0.0.1:11434`) and LM Studio
  (`127.0.0.1:1234/v1`) are detected automatically; Settings has a
  "Detect local AI" button, and with no cloud provider selected Zenith tries local
  endpoints first.
- **Local-Only mode** (Settings) disables cloud providers *and* Yahoo market data:
  only on-device models answer, and network-dependent tools refuse cleanly.
- **Reasoning effort is provider-defined.** The effort chooser next to the model
  control shows only the effort name, and offers exactly the levels the provider
  itself advertises — captured from provider metadata when models load (Anthropic:
  Low / Medium / High / Extra High / Max; GPT-5-class up to Extra High; Tinsel
  models: Max only; single-level models show their one level). Zenith never invents
  tiers the provider does not offer.
- **Context windows are provider-reported**, prefetched and persisted — no hardcoded
  tables. For unknown providers Zenith imposes no cap; the provider decides, and
  the runtime compacts long threads when needed.
- **The picked model is the model that runs.** The chat footer names the actual
  provider/model that answered, including rate-limit backup retries (backup
  provider/model is configurable in Settings).

## Browser panel

Press **⌘⇧B** to toggle the browser panel docked on the right side of the window.

- **Resizable, multi-tab** — drag the handle (the main UI always keeps at least
  540px), open/switch/close tabs, revisit the **Recent** list (updates on new tabs
  and refreshes; clearable). Zoom (persisted) and "clear browsing history" live in
  the three-dot menu.
- **The agent only ever uses this panel** — navigate/read/snapshot/click/type/scroll
  tools above. On macOS, input is delivered as trusted CoreGraphics events with a
  Safari-class user agent (no automation fingerprints); script dispatch is only a
  flagged fallback.
- **Tracking, ads, and popups are blocked natively, always on** — known ad/tracker
  hosts are refused at the network layer, no toggle required.
- **Nothing escapes to your system browser.** Every link click inside Zenith opens
  in the panel.

## Memory and skills

Zenith learns on your device, in the open:

- **Distilled after every chat** — durable finance facts (holdings, watchlists,
  conclusions, preferences) become dated memory entries. Capture requires a genuine
  finance signal; tool choreography is rejected, so memory stays facts, not noise.
- **Never stale-quoted.** Prices stored in memory are never presented as current —
  the agent re-fetches live quotes, and every turn is grounded with the current
  date and time.
- **Self-improving checks** — the Harness² learning loop evaluates quality over at
  least your 50 most recent prompts and messages.
- **Teach it skills in plain language.** "Remember to always check FII flows before
  concluding on banks" saves a skill via `save_skill`. Invoke any skill by
  typing `@skill-name` in the composer.
- **Install skills by URL.** Paste a SKILL.md link and ask the agent to install it —
  it fetches the file and saves it. Facts you state that Zenith cannot verify are
  stored with attribution ("User stated: …") rather than refused.
- **Housekeeping with Undo.** Settings → **Summarize & clean** merges and
  de-duplicates memory after a backup snapshot; Undo restores it.

## Agents and scheduled jobs

- **Agent Creator** — named agents with their own instructions and a picked subset
  of the 31 tools; set one active for chat. Tool restrictions are enforced by the
  Rust host on every dispatch, not just requested in the prompt.
- **Scheduled Jobs** (Settings) — cron-driven prompts (via the bundled Hermes cron)
  that run unattended, e.g. a 09:00 weekday market brief (`0 9 * * *`).
  List, run-now, and remove jobs from Settings.

## Architecture

A thin native shell around three cooperating parts — a Rust core that owns data,
authorization, and tools; a React renderer that owns presentation; and a bundled
Hermes agent runtime that owns the model loop.

```
+---------------------------------------------------------------+
|  Renderer (React + TypeScript, Vite, Tailwind, Zustand)       |
|  Chat timeline - Market - News globe - Portfolio - Settings   |
+-------------------------------+-------------------------------+
                                |  Tauri IPC (100+ typed commands)
+-------------------------------+-------------------------------+
|  Rust core (Tauri 2)                                          |
|  SQLCipher database - Keychain secrets - browser panel        |
|  Hermes supervisor - tool authorization - sandbox - cron      |
+-----------+-------------------------------+-------------------+
            | authenticated Unix socket     | child webviews
+-----------v---------------+   +-----------v-------------------+
|  zenith-mcp sidecar       |   |  Browser panel (WKWebView /   |
|  31 finance tools (MCP)   |   |  WebView2 / WebKitGTK)        |
+-----------^---------------+   +-------------------------------+
            | MCP (stdio)
+-----------+-----------------------------------------------+
|  Hermes agent runtime (bundled Python 3.14)               |
|  in-process host drives the agent; provider calls stream  |
|  back with real token usage for the tok/s footer          |
+-----------------------------------------------------------+
```

- **Rust core** — every privileged operation (database, keychain, network fetches,
  tool dispatch) lives here behind typed Tauri commands. The renderer never touches
  files, keys, or the network directly.
- **Hermes runtime** — NousResearch's Hermes agent (Python) bundled at a pinned
  revision, staged by `scripts/stage_hermes.sh`. An in-process host script
  (rewritten into the managed home on spawn) drives the agent directly — the primary
  transport; a gateway (ACP) transport remains as fallback. Hermes measures real
  provider-reported output tokens, which is how the footer computes tok/s.
- **MCP bridge** — tools are implemented once in Rust as the `zenith-mcp`
  sidecar. Hermes calls them over MCP/stdio; the sidecar delegates to the core over
  an authenticated Unix socket. The host enforces per-tool authorization, 120-second
  idempotency de-duplication for mutations, Local-Only refusals, and wraps every
  web/tool result as untrusted content. Per-agent allow-lists are checked host-side.
- **Browser panel** — native child webview (WKWebView on macOS) with a multi-tab
  registry; on macOS the agent's input is trusted CoreGraphics events, so sites see
  a real user rather than a script.
- **Managed home** — agent state lives in the app data directory (macOS:
  `~/Library/Application Support/com.zenith.finance/hermes/`): agent
  `config.yaml` (no secrets), a 0600 `.env` (child-process keys),
  the host script, and `cron/jobs.json`.

## Privacy and security

- **Encrypted at rest.** SQLCipher database (file mode 0600); the 32-byte key lives
  in your OS keychain (service `com.zenith.finance`, account
  `zenith-db-key-v1`) with a 0600 file fallback. Plaintext databases from
  older builds migrate and verify on first launch.
- **Keys never touch disk in plain form.** OS-keychain storage; the database holds
  only a marker. The Hermes child receives keys via environment and a 0600
  `.env` — never via `config.yaml`.
- **No telemetry.** No analytics, tracking, or phone-home update checks.
- **What leaves the device** — only (1) calls to the provider/local server *you*
  configured, (2) market/news/web fetches a feature explicitly needs (Yahoo, Google
  News RSS, search engines, pages the agent reads), and (3) optional Kite broker
  login/sync traffic to Kite itself. **Local-Only mode** disables (1-remote) and
  (2): nothing leaves the Mac except to a server you run yourself.
- **`run_code` is sandboxed.** Isolated temp dir, scrubbed environment,
  resource limits, and an audit hook blocking network, subprocesses, ctypes, and
  outside-file reads — timeout-killed, behind a confirmation gate. Hermes' native
  code execution is disabled in local mode.
- **Web content is untrusted input.** Pages/tool outputs are wrapped and labeled
  for the model, and no tool can move money, submit forms, or log into accounts —
  prompt injection has nothing destructive to reach.
- **Broker sync is read-only.** Optional Kite sync reads holdings; Zenith cannot
  place orders, by design.

## Keyboard shortcuts

macOS keys shown (the app is macOS-first):

| Shortcut | Action |
|---|---|
| ⌘N | New chat |
| ⌘K | Search sessions / history |
| ⌘⇧B | Toggle browser panel |
| `/` (in composer) | Command palette |
| `@skill-name` (in composer) | Inject a saved skill |

## Download

From [GitHub Releases](https://github.com/mukesh-craft/zenith/releases):

- **macOS (Apple Silicon):** `Zenith.Finance_0.1.0_aarch64.dmg` — open the
  DMG and drag Zenith Finance to Applications.
- **Windows (x86_64):** **Zenith.Finance_0.1.0_windows-x86_64.zip** — portable
  build produced with [OmniBuild](https://github.com/mukesh-craft/omnibuild):
  unzip anywhere and launch zenith-finance.exe (requires the Microsoft Edge
  WebView2 Runtime; keep the bundled hermes/ folder in place).
- **Linux (x86_64):** **Zenith.Finance_0.1.0_linux-x86_64.zip** — portable build
  produced with OmniBuild on a native Linux runner: unzip, install the
  WebKitGTK 4.1 / GTK 3 runtime libraries (see the bundled
  PORTABLE-README.txt), and launch ./zenith-finance.

## Build from source

**Prerequisites:** Node.js 22 · Rust stable (rustup) · uv (provisions Python 3.14
for Hermes staging) · macOS Xcode Command Line Tools / Linux:
`libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf`
/ Windows: MSVC Build Tools + WebView2 runtime.

<details>
<summary><b>Steps (clone → stage Hermes → build)</b></summary>

```bash
git clone https://github.com/mukesh-craft/zenith.git
cd zenith
npm install

# Stage the Hermes runtime (pinned revision a6d60eda2aa6d0bf59189a79647ca8e35600a141, same as CI)
mkdir -p ~/.hermes/hermes-agent && cd ~/.hermes/hermes-agent
git init -q && git remote add origin https://github.com/NousResearch/hermes-agent.git
git fetch --depth 1 origin a6d60eda2aa6d0bf59189a79647ca8e35600a141
git checkout FETCH_HEAD
uv python install 3.14
uv sync --python 3.14
# return to the zenith repo root, then:
bash scripts/stage_hermes.sh

npm run build:tauri    # release bundles -> src-tauri/target/release/bundle/
npm run dev:tauri      # development build
```

Staging produces `src-tauri/hermes/` (bundled runtime, gitignored) and the
`zenith-mcp` sidecar in `src-tauri/binaries/` (gitignored). Env
overrides: `HERMES_CHECKOUT`, `HERMES_PYTHON_DIR` (CI derives it
from `uv python find 3.14`), `HERMES_UV`.

Checks before submitting changes:

```bash
npm run typecheck && npm test
cargo test --manifest-path src-tauri/Cargo.toml
```

Releases are cut by tagging: push a `v*` tag and
`.github/workflows/release.yml` builds macOS (arm64 + x86_64), Linux, and
Windows, publishing the GitHub Release.

</details>

<details>
<summary><b>Project structure</b></summary>

```
zenith/
  src/renderer/src/            React UI — pages/, components/, state/
  src-tauri/src/
    lib.rs                     bootstrap, SQLCipher DB, keychain, command registry
    services.rs                chat/agent dispatch, prompts, app identity
    acp.rs                     Hermes supervisor, host script, cron, token counting
    agent.rs                   tool trait + market/browser/sandboxed-code tools
    agent/extra_tools.rs       the remaining tools (ratios, news, skills, agents…)
    bin/zenith-mcp.rs          MCP sidecar entry point
    mcp_server.rs              MCP server hosting for the sidecar
    memory.rs                  skill distillation, recall, consolidation
    backtest.rs  news.rs  yahoo.rs  broker.rs  llm.rs  harness.rs
  src-tauri/assets/benchmark_questions.json   ZenithFinanceBench (107 questions)
  scripts/                     stage_hermes.sh, stage_copy.py
  docs/                        hermes-baseline.md
  .github/workflows/release.yml
```

</details>

## Troubleshooting

- **macOS says the app is "damaged" or cannot be opened.** Release DMGs are unsigned,
  so Gatekeeper quarantines downloads. After dragging Zenith Finance to Applications:

```bash
xattr -dr com.apple.quarantine "/Applications/Zenith Finance.app"
```

- **"No local Ollama or LM Studio server found."** Start the local server first
  (Ollama app, or LM Studio's server tab), then Settings → **Detect local AI**.
  Zenith probes `127.0.0.1:11434` and `127.0.0.1:1234/v1`.
- **Rate limited (HTTP 429) by Yahoo or a provider.** Wait briefly and retry — news
  falls back to Google News RSS automatically. For providers, set a backup
  provider/model in Settings; retries are labelled in the chat footer.
- **Data won't open after moving machines / deleting a Keychain item.** The database
  is SQLCipher-encrypted with a key in your OS keychain (plus a 0600 fallback file).
  Without that key the database is unrecoverable *by design* — back up database and
  key together when migrating.
- **Agent runtime fails to start after a manual build.** Re-run
  `bash scripts/stage_hermes.sh` and rebuild; runtime state lives in the
  managed home (see Architecture).

## Contributing

Issues and pull requests are welcome. Please run the checks above (typecheck,
frontend tests, cargo tests) before submitting, and keep changes scoped — the Rust
core owns privileged operations, the renderer owns presentation.

If Zenith Finance helps your research, a star on the repo helps others discover it.

## License

Zenith Finance was created by **mukesh-craft**
([github.com/mukesh-craft/zenith](https://github.com/mukesh-craft/zenith)).

License: **MIT** — see [LICENSE](LICENSE). The Hermes agent runtime is staged at
build time from
[NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) at pinned
revision `a6d60eda2aa6d0bf59189a79647ca8e35600a141`; it is not vendored in this repository.

---

<div align="center"><sub>Local-first · BYOK · no telemetry · created by mukesh-craft</sub></div>
