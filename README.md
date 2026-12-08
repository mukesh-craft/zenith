# Zenith Finance

**A local-first AI finance research agent for your desktop.**

Zenith Finance answers finance questions by planning research steps, reading live market
data and web sources, cross-checking them, and synthesizing an answer with evidence —
while your history, memory, portfolio, and API keys stay on your device. It ships as a
native Tauri app (Rust core + React UI) with the Hermes agent runtime bundled inside,
so there is no account, no cloud relay, and no telemetry between you and your models.

Created by **mukesh-craft** — [github.com/mukesh-craft/zenith](https://github.com/mukesh-craft/zenith)

![Version](https://img.shields.io/badge/version-0.1.0-3CD1C6) ![License: MIT](https://img.shields.io/badge/license-MIT-3CD1C6) ![Platform](https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-3CD1C6) ![Local-first](https://img.shields.io/badge/local--first-SQLCipher%20encrypted-3CD1C6)

> **Disclaimer:** Zenith Finance is informational research tooling, not licensed
> financial advice. It never executes trades. Verify figures against the cited
> sources before acting on them.

---

## What Zenith does

- **Ask in plain English** — "compare these two stocks", "what changed in the broking
  sector today", "what SIP gets me to ₹1 crore in 15 years at 12%?" — and Zenith plans
  the research, gathers live data, and answers with sources.
- **Finance-first agent** — the agent is scoped to finance work (quotes, news, ratios,
  portfolio, backtests, calculations) and politely declines unrelated tasks. Short
  computations (SIP/EMI/returns) are allowed; it is not a general-purpose code runner
  for your machine — code execution, when enabled, is sandboxed (see Security).
- **Your model, your key** — bring your own key for cloud providers, or run fully
  local models through Ollama / LM Studio auto-detection. There is no managed cloud
  tier and no Zenith account.
- **Remembers — on your device** — durable finance facts, conclusions, and reusable
  skills are distilled into local memory after chats and recalled into future ones.
  You can teach it skills in plain language ("remember to always check FII flows
  before concluding anything about banks") or install a SKILL.md by URL.
- **Built-in browser panel** — research happens in a resizable multi-tab browser
  docked inside the app (WKWebView on macOS), with tracking and popup blocking always
  on. Links never open an external browser.

## The chat experience

- **Interleaved turn timeline** — every turn renders as Thought → Tool call → Tool
  output → Thought …, segmented per tool step. Each thought header has a **Copy
  thinking** button; each tool call shows its output directly underneath (expandable).
  The timeline persists after the turn finishes and across app reloads.
- **Honest turn footer** — every finished answer shows `model · duration · tok/s`
  whenever the provider reports usage. tok/s is measured from real provider-reported
  output tokens over generation time — never estimated from character counts.
- **Parallel chats + message queue** — run several conversations at once (each shows
  a running indicator), and type your next message while one is still streaming:
  queued messages send automatically, in order, when the current turn ends.
- **No scroll hijacking** — auto-scroll latches off the moment you scroll up during
  streaming; a jump-to-latest button appears instead of yanking you back down.
- **Titles, search, shortcuts** — conversations are titled automatically, history is
  searchable (⌘K), and ⌘N starts a new chat. Only one empty, unsent chat may exist.
- **Slash & skill palette** — type `/` for commands or `@skill-name` to inject a
  saved skill into the next message.
- **Attachments** — upload files into a chat; the agent can analyze them
  (`analyze_uploaded_file`).
- **Rate-limit backup** — if your provider rate-limits mid-turn, Zenith retries on a
  backup provider/model you configure, and the footer shows what actually answered.
  The model you pick is the model that gets called — no silent substitutions.

## Pages

| Page | What it does |
|---|---|
| **Chat** (Home) | The agent: research questions, follow-ups with full context, interleaved tool timeline, queued/parallel chats. |
| **Market** | Indices, watchlist (persisted), live quotes, and charts with tight-scaled linear points, gradient fill, crosshair, and a year axis on long ranges. |
| **News** | A globe of today's stories with links drawn between related items; "explain" has the agent read the full source article and summarize it in plain English. |
| **Portfolio** | Holdings and transactions, CSV import, live prices, exchange rates, and optional read-only broker sync. |
| **Backtester** | Strategy backtests with Rust-side math: runs, saved results, walk-forward, optimization and evolution of strategies. |
| **Benchmark** | Runs the built-in 107-question ZenithFinanceBench against a labelled model and records graded results. |
| **Agent Creator** | Create reusable agents with picked tool allow-lists; set one active for chat. |
| **Options Lab** | Option chains, pricing, and payoff diagrams. |
| **Alerts** | Price alerts you can create, toggle, and check. |
| **History** | Every conversation, full-text searchable, exportable, deletable. |
| **Settings** | Providers & keys, model picking, Local-Only mode, scheduled jobs, memory cleanup, account. |
| **Support** | Help and diagnostics. |

First launch walks you through creating a **local account** (argon2-hashed, stored
only on-device) and connecting a provider or local model in Onboarding.

## Tools (31)

The agent can call exactly these 31 tools — no general shell, no hidden capabilities.
Custom agents (Agent Creator) get a subset you pick; the restriction is enforced by
the Rust host at dispatch time, not merely requested in the prompt. Mutating tools
(add holding, change settings, save skill) pass Rust-side authorization and are
de-duplicated by idempotency key, so a retried turn can never double-apply a write.

### Market data & research

| Tool | What it does |
|---|---|
| `market_quote` | Live quote for a symbol — price, change, day range, volume where available. |
| `market_chart` | Historical price series for a symbol and range. |
| `research_symbol` | Parallel multi-source brief for a symbol (quote + news + fundamentals in one call). |
| `get_ratios` | Valuation and fundamental ratios for a symbol. |
| `get_news` | Latest news for a symbol or topic; falls back to Google News RSS when the primary source is unavailable. |
| `web_search` | Web search (DuckDuckGo HTML, then Bing, then Google News RSS). |
| `fetch_page` | Fetch a URL and extract readable article text. |
| `extract_table` | Extract structured tables from a page (e.g. a rates table). |
| `social_sentiment` | Social/news sentiment signals around a symbol. |
| `simulate_stock` | Monte-Carlo price-path simulation (geometric Brownian motion). |
| `calculate` | Safe arithmetic evaluator — powers, postfix %, scientific notation, thousands commas, `round(x, 2)`, `ln`. |

### Portfolio & workspace

| Tool | What it does |
|---|---|
| `get_portfolio` | Read your holdings and transactions. |
| `manage_holding` | Add, update, or remove a holding (authorized + de-duplicated). |
| `get_settings` | Read settings the agent is allowed to see. |
| `update_settings` | Change allowed settings (authorized + de-duplicated). |
| `get_conversation_history` | Search earlier conversations for context. |

### In-app browser panel

| Tool | What it does |
|---|---|
| `browser_navigate` | Open a URL in the Zenith browser panel. |
| `browser_read` | Read the current page as clean article text. |
| `browser_snapshot` | Snapshot the page structure/DOM for the agent. |
| `browser_click` | Click an element in the panel. |
| `browser_type` | Type into the panel like a real user (trusted input on macOS). |
| `browser_scroll` | Scroll the panel page. |

### Analysis & execution

| Tool | What it does |
|---|---|
| `create_chart` | Build a chart from data and show it in chat. |
| `run_backtest` | Run a strategy backtest (math in Rust, not a script). |
| `analyze_backtest` | Analyze a backtest result — returns, drawdown, regime splits. |
| `run_benchmark` | Run ZenithFinanceBench questions against a model. |
| `run_strategy_loop` | Run multi-step strategy optimize/evolve loops. |
| `run_code` | Sandboxed Python for calculations, behind a confirmation gate (see Security). |
| `analyze_uploaded_file` | Analyze a file you attached to the chat. |

### Memory & agents

| Tool | What it does |
|---|---|
| `save_skill` | Save or update a remembered skill or durable finance fact. |
| `manage_agent` | Create or update reusable agents from chat. |

## Providers, models & reasoning effort

Zenith is **BYOK only** — bring your own key, or use a local model. There is no
managed cloud tier, no Zenith relay, and no account of ours in the path. Calls go
straight from your machine to the endpoint you configured (or to localhost).

Built-in provider presets: **OpenAI · Anthropic · Google Gemini · Groq · OpenRouter ·
Mistral AI · DeepSeek · Cohere · Custom OpenAI-Compatible** (your base URL + key —
covers xAI, Together, self-hosted servers, and anything else OpenAI-shaped), plus
**Ollama (Local)** and **LM Studio (Local)**, which need no key at all.

- **Keys live in your OS keychain** (macOS Keychain, Windows Credential Manager, or
  the Linux secret service). The database stores only a non-secret marker that a key
  exists — never the secret itself, and never in a config file.
- **Live model lists.** Saving a key validates it and fetches the provider's real
  model catalog. Pickers in Chat, Settings, and Benchmark are searchable, and models
  the provider prices at zero get a **FREE** badge.
- **Local auto-detection.** Ollama (`127.0.0.1:11434`) and LM Studio
  (`127.0.0.1:1234/v1`) are detected automatically; Settings has a
  "Detect local AI" button, and with no cloud provider selected Zenith tries local
  endpoints first.
- **Local-Only mode** (Settings) disables cloud providers *and* Yahoo market data:
  only on-device models answer, and network-dependent tools refuse cleanly.
- **Reasoning effort is provider-defined.** The effort chooser next to the model
  control shows only the effort name, and offers exactly the levels the provider
  itself advertises — captured from provider metadata when models load (for example
  Anthropic: Low / Medium / High / Extra High / Max; GPT-5-class models up to Extra
  High; Tinsel models: Max only; single-level models show their one level). Zenith
  never invents tiers that the provider does not offer.
- **Context windows are provider-reported**, prefetched and persisted — there is no
  hardcoded table. For unknown providers Zenith imposes no cap of its own; the
  provider decides, and the agent runtime compacts long threads when needed.
- **The picked model is the model that runs.** The chat footer names the actual
  provider/model that answered, including when a rate-limit backup provider/model
  (configurable in Settings) handled a retry.

## Browser panel

Press **⌘⇧B** to toggle the browser panel docked on the right side of the window.

- **Resizable, multi-tab** — drag the handle (the main UI always keeps at least
  540px), open/switch/close tabs, and revisit the **Recent** list, which updates on
  new tabs and refreshes and can be cleared. Zoom (persisted) and "clear browsing
  history" live in the three-dot menu.
- **The agent only ever uses this panel** — navigate/read/snapshot/click/type/scroll
  tools above. On macOS, input is delivered as trusted CoreGraphics events with a
  Safari-class user agent (no automation fingerprints); script dispatch is only a
  flagged fallback.
- **Tracking, ads, and popups are blocked natively, always on** — known ad/tracker
  hosts are refused at the network layer, no toggle required.
- **Nothing escapes to your system browser.** Every link click inside Zenith opens
  in the panel.

## Memory & skills

Zenith learns on your device, in the open:

- **Distilled after every chat** — durable finance facts (holdings, watchlists,
  conclusions, preferences) become dated memory entries. Capture requires a genuine
  finance signal; tool choreography is rejected, so memory stays facts, not noise.
- **Never stale-quoted.** Prices stored in memory are never presented as current —
  the agent re-fetches live quotes when you ask about today's numbers, and every
  turn is grounded with the current date and time.
- **Self-improving checks** — the Harness² learning loop evaluates quality over at
  least your 50 most recent prompts and messages, so improvements are judged on your
  real usage, not a fixed script.
- **Teach it skills in plain language.** "Remember to always check FII flows before
  concluding on banks" or "create a skill for earnings previews" saves a skill via
  `save_skill`. Invoke any skill by typing `@skill-name` in the composer.
- **Install skills by URL.** Paste a SKILL.md link and ask the agent to install it —
  it fetches the file and saves it as a skill. Facts you state that Zenith cannot
  verify are stored with attribution ("User stated: …") rather than refused.
- **Housekeeping with Undo.** Settings → **Summarize & clean** merges and de-duplicates
  memory after taking a backup snapshot; Undo restores the snapshot.

## Agents & scheduled jobs

- **Agent Creator** — build named agents with their own instructions and a picked
  subset of the 31 tools, then set one active for chat. Per-agent tool restrictions
  are enforced by the Rust host on every dispatch, not just requested in the prompt.
- **Scheduled Jobs** (Settings) — cron-driven prompts (via the bundled Hermes cron)
  that run unattended, e.g. a 09:00 weekday market brief
  (`0 9 * * *`). List, run-now, and remove jobs from Settings.

## Architecture

Zenith is a thin native shell around three cooperating parts — a Rust core that owns
data, authorization, and tools; a React renderer that owns presentation; and a
bundled Hermes agent runtime that owns the model loop.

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
- **Hermes runtime** — Zenith bundles NousResearch's Hermes agent (Python) at a
  pinned revision, staged into the app by `scripts/stage_hermes.sh`. An
  in-process host script (rewritten into the managed home on spawn) drives the agent
  directly — that is the primary transport. A gateway (ACP) transport is retained as
  fallback. Hermes measures real provider-reported output tokens, which is how the
  chat footer computes tok/s.
- **MCP bridge** — finance tools are implemented once in Rust as the
  `zenith-mcp` sidecar. Hermes calls them over MCP (stdio); the sidecar
  delegates to the Rust core over an authenticated Unix socket. The host enforces
  per-tool authorization, 120-second idempotency de-duplication for mutating tools,
  Local-Only refusals, and wraps every web/tool result as untrusted content before
  the model sees it. Per-agent tool allow-lists are checked host-side on dispatch.
- **Browser panel** — a native child webview surface (WKWebView on macOS) with a
  multi-tab registry; on macOS the agent's input is trusted CoreGraphics events, so
  sites see a real user rather than a script.
- **Managed home** — per-user agent state lives outside the database in the app data
  directory (macOS:
  `~/Library/Application Support/com.zenith.finance/hermes/`): agent
  `config.yaml` (no secrets), a 0600 `.env` (provider keys for the
  child process), the host script, and `cron/jobs.json` for scheduled jobs.

## Privacy & security

- **Encrypted at rest.** The app database is SQLCipher-encrypted (file mode 0600).
  The 32-byte database key lives in your OS keychain (service
  `com.zenith.finance`, account `zenith-db-key-v1`) with a 0600
  file fallback. Plaintext databases from older builds migrate and verify on first
  launch.
- **Keys never touch disk in plain form.** Provider keys are stored in the OS
  keychain; the database holds only a marker. The Hermes child process receives keys
  through its environment and a 0600 `.env` — never through
  `config.yaml`.
- **No telemetry.** Zenith ships no analytics, tracking, or phone-home update checks.
- **What leaves the device** — only: (1) calls to the model provider or local server
  *you* configured, (2) market/news/web fetches the feature explicitly needs (Yahoo,
  Google News RSS, search engines, pages the agent reads), and (3) optional Kite
  broker login/sync traffic to Kite itself. **Local-Only mode** disables (1-remote)
  and (2): nothing leaves the Mac except to a server you run yourself.
- **`run_code` is sandboxed.** Python runs in an isolated temp directory with a scrubbed
  environment, resource limits, and an audit hook that blocks network, subprocesses,
  ctypes, and reads outside the sandbox — killed on timeout, and every run passes a
  confirmation gate first. Hermes' own native code execution is disabled in local mode.
- **Web content is untrusted input.** Pages and tool outputs are wrapped and labeled
  before reaching the model, and there is simply no tool that can move money, submit
  forms, or log into your accounts — prompt injection has nothing destructive to reach.
- **Broker sync is read-only.** Optional Kite sync reads holdings; Zenith cannot place
  orders, by design.

## Keyboard shortcuts

macOS keys shown (the app is macOS-first):

| Shortcut | Action |
|---|---|
| ⌘N | New chat |
| ⌘K | Search sessions / history |
| ⌘⇧B | Toggle browser panel |
| `/` (in composer) | Command palette |
| `@skill-name` (in composer) | Inject a saved skill |

## Downloads

Grab builds from [GitHub Releases](https://github.com/mukesh-craft/zenith/releases):

- **macOS (Apple Silicon):** `Zenith.Finance_0.1.0_aarch64.dmg` — open the
  DMG and drag Zenith Finance to Applications.
- **macOS (Intel), Linux (.AppImage / .deb), Windows (.exe / .msi):** built by the
  release workflow on every version tag; assets appear on the GitHub release as each
  platform finishes.

## Build from source

### Prerequisites

- **Node.js 22** and **npm**
- **Rust stable** (via rustup) with your target platform installed
- **uv** (used to provision Python 3.14 and the Hermes venv during staging)
- Platform libraries: macOS — Xcode Command Line Tools; Linux —
  `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf`;
  Windows — MSVC Build Tools + the WebView2 runtime

### Steps

1. Clone and install the frontend:

```bash
git clone https://github.com/mukesh-craft/zenith.git
cd zenith
npm install
```

2. Stage the Hermes runtime. Zenith bundles NousResearch's hermes-agent at a pinned
revision (`a6d60eda2aa6d0bf59189a79647ca8e35600a141`) — the same revision CI uses:

```bash
mkdir -p ~/.hermes/hermes-agent && cd ~/.hermes/hermes-agent
git init -q && git remote add origin https://github.com/NousResearch/hermes-agent.git
git fetch --depth 1 origin a6d60eda2aa6d0bf59189a79647ca8e35600a141
git checkout FETCH_HEAD
uv python install 3.14
uv sync --python 3.14
# return to the zenith repo root, then:
bash scripts/stage_hermes.sh
```

The staging script produces `src-tauri/hermes/` (the bundled runtime — a
few hundred MB, gitignored) and the `zenith-mcp` sidecar in
`src-tauri/binaries/` (also gitignored). It honours the env overrides
`HERMES_CHECKOUT`, `HERMES_PYTHON_DIR`, and `HERMES_UV`;
CI sets `HERMES_PYTHON_DIR` from `uv python find 3.14`.

3. Build, run, test:

```bash
npm run build:tauri    # release bundles -> src-tauri/target/release/bundle/
npm run dev:tauri      # development build
npm run typecheck && npm test
cargo test --manifest-path src-tauri/Cargo.toml
```

Releases are cut by tagging: push a `v*` tag and
`.github/workflows/release.yml` builds macOS (arm64 + x86_64), Linux, and
Windows, publishing the GitHub Release via tauri-action.

## Project structure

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

## Troubleshooting

- **macOS says the app is "damaged" or cannot be opened.** Release DMGs are unsigned,
  so Gatekeeper quarantines downloaded apps. After dragging Zenith Finance to
  Applications, clear the quarantine flag once:

```bash
xattr -dr com.apple.quarantine "/Applications/Zenith Finance.app"
```

- **"No local Ollama or LM Studio server found."** Start the local server first
  (the Ollama app, or LM Studio's server tab), then use Settings → **Detect local
  AI**. Zenith probes `127.0.0.1:11434` and `127.0.0.1:1234/v1`.
- **Rate limited (HTTP 429) by Yahoo or a provider.** Wait briefly and retry — news
  automatically falls back to Google News RSS. For model providers, configure a
  backup provider/model in Settings; retries are labelled in the chat footer.
- **My data won't open after moving machines / deleting a Keychain item.** The
  database is SQLCipher-encrypted with a key held in your OS keychain (plus a 0600
  fallback key file). Without that key the encrypted database is unrecoverable *by
  design* — back up the database and its key together when migrating.
- **Agent runtime fails to start after a manual build.** Re-run
  `bash scripts/stage_hermes.sh` and rebuild. Runtime state (config, cron
  jobs, host script) lives in the managed home described under Architecture.

## Identity & license

Zenith Finance was created by **mukesh-craft**
([github.com/mukesh-craft/zenith](https://github.com/mukesh-craft/zenith)).

License: **MIT** — see [LICENSE](LICENSE). The Hermes agent runtime is staged at
build time from [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent)
at pinned revision `a6d60eda2aa6d0bf59189a79647ca8e35600a141`; it is not vendored in this repository.

---

*Local-first · BYOK · no telemetry · created by mukesh-craft*
