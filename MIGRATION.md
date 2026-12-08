# Zenith Finance — migration & architecture decision log

Last verified against the code: 2026-12-08. This document records *why* the app is
built the way it is now. Day-to-day engineering notes from the migration were
compressed into the decision entries below; the git history keeps the full diary.

> The original Electron/NIM product brief (`finance-agent-app-spec.md`) has
> been **removed as superseded**: the shipped app is Tauri-based, BYOK/local-model
> only, with no managed relay mode. `docs/hermes-baseline.md` is retained as
> the historical Rig-era baseline, clearly marked as such.

## Strategy (final shape)

1. Native macOS-first desktop app, cross-platform builds via Tauri.
2. Rust core owns all privileged work: database, secrets, network, tools, browser.
3. The agent loop runs on a bundled Hermes runtime (pinned NousResearch
   hermes-agent revision), driven in-process; finance tools are Rust MCP tools.
4. BYOK cloud providers or local Ollama/LM Studio only — no managed tier, no relay.
5. Local-first storage: SQLCipher-encrypted database, OS-keychain secrets, no telemetry.

## Decision: Electron → Tauri (2026-12-06)

- Electron was deleted entirely (code, configs, dependencies). Reasons: a native
  WKWebView panel gives trusted-input browser automation on macOS that injected
  JavaScript in Chromium cannot; a single Rust core removes the IPC trust boundary
  problem (renderer never touches files/keys/network); and bundle size dropped
  materially (dev tree ~478 MB → ~375 MB at the time, shipped DMG ~88 MB).
- The renderer (React + TypeScript + Vite + Tailwind + Zustand) ported over largely
  intact and now talks to 100+ typed Tauri commands.
- App identity / data dir: `com.zenith.finance`. Window: 1440×900,
  min 1024×768, overlay titlebar, pure-black background.

## Decision: Rig → Hermes agent runtime (2026-12-07)

Rig (a Rust agent loop) was removed after the Hermes migration passed its acceptance
gate. The Rig-era failure classes that motivated the switch are recorded in
`docs/hermes-baseline.md` (composition freezes, narration-only endings,
leaked tool markup, stream death, token-cap starvation).

Final transport design, after empirical spikes:

- **Primary:** an in-process Python host script (`zenith_host.py`, rewritten
  into the managed home on spawn) driving Hermes' `AIAgent` directly.
- **Fallback:** Hermes gateway ACP sessions. Spikes showed gateway sessions register
  MCP servers but the turn agent does not surface their tools — hence the host script.
- `tools.tool_search.enabled: "off"` so Zenith's MCP tools are registered
  eagerly by exact name.

Historical bench parity at cutover (ZenithFinanceBench, small samples — directional
only): Rig 48.8% vs Hermes 50.6% (N=10); Hermes smoke run 51.6% (N=25).

## Decision: tools as a Rust MCP sidecar (2026-12-07)

- 31 tools implemented once in Rust (`agent.rs` +
  `agent/extra_tools.rs`), exposed by the `zenith-mcp` sidecar over
  MCP/stdio, delegating back to the Rust core over an authenticated Unix socket
  (per-spawn token in the child environment).
- The host enforces, per dispatch: per-tool authorization for mutating tools,
  120-second idempotency de-duplication, Local-Only refusals, and per-agent tool
  allow-lists (enforced host-side, not prompt-side).
- All web/tool results are wrapped as untrusted content before the model sees them.
- Browser tools execute host-side against the in-app panel; Hermes' native
  code-execution toolset is disabled in local mode (`run_code` replaces it).

## Decision: BYOK-only providers, provider-verbatim reasoning (2026-12-07/08)

The managed/NIM relay mode from the original brief was **removed**. Current model:

- Presets: OpenAI, Anthropic, Google Gemini, Groq, OpenRouter, Mistral AI,
  DeepSeek, Cohere, Custom OpenAI-compatible, Ollama (Local), LM Studio (Local).
- Keys in the OS keychain; DB stores a non-secret marker only; Hermes child gets
  keys via its environment + a 0600 managed-home `.env`, never
  `config.yaml`.
- Local endpoints auto-detect (`127.0.0.1:11434` /
  `127.0.0.1:1234/v1`); with nothing selected, local is tried first.
  **Local-Only mode** disables cloud providers *and* Yahoo market data.
- **Effort levels are provider-advertised only**, captured from provider metadata at
  model-fetch time (Anthropic Low→Max incl. Extra High; GPT-5-class up to Extra
  High; Tinsel models Max only). No invented tiers.
- **Context windows are provider-reported only** (prefetched/persisted; unknown
  provider ⇒ no Zenith-imposed cap). No hardcoded model tables, no loop budgets.
- tok/s is native: provider-reported output-token deltas ÷ active generation time,
  measured in the host script. Character-count estimates were deleted.
- Selected model is authoritative — never silently substituted. On provider failure,
  an explicitly configured **backup provider/model** retries, labelled in the footer.

## Chat UX invariants (2026-12-08)

- **Interleaved segment timeline** — backend-ordered segments (reasoning per tool
  step with timing, tool start/finish with pretty-printed output previews) persist
  on `messages.segments` and survive completion and reload; legacy rows fall
  back to plain rendering. Each thought header carries Copy-thinking.
- **Footer always shows** `model · duration · tok/s` when data exists; the
  send-result/chat-end race that dropped token fields was fixed so streamed results
  enrich the appended message.
- **Parallel chats + queue** — instant session registration with per-chat running
  indicators; messages typed mid-stream queue as chips and auto-send in order; stop
  clears the queue and takes a real cancel path (supervisor cancelled-set interrupts
  Hermes in both transports; cancelled turns skip distillation).
- **Scroll latch** — stick-to-bottom releases the moment the user scrolls up; a
  jump-to-latest button replaces auto-scroll instead of yanking.
- **Leak stripping** — Harmony tool markup (incl. spaced variants) and
  progress-narration paragraphs are stripped in the backend and renderer
  (`cleanChatText`); narration-only endings fall back to an evidence summary.
- **Fast-quote continuations** — a short single-figure follow-up about an
  already-discussed ticker ("and today?") is answered by one live quote (plus ratios
  if asked), stamped with current date/time; failures fall through to the full agent.
- **Identity invariant** — a fixed identity block is prepended to chat prompts and
  at runtime to agent prompts; creator questions ("who created Zenith Finance?") are
  answered deterministically without a model call: **created by mukesh-craft**
  (github.com/mukesh-craft/zenith). A seeded creator skill backs this up.
- Page-enter animation hooks must stay **above** the auth early returns in
  `App.tsx` — violating this caused a blank-screen rules-of-hooks crash,
  since fixed and audited.

## Data & security decisions

- **Encrypted app data:** SQLCipher (rusqlite `bundled-sqlcipher`); 32-byte
  key in the OS keychain (`com.zenith.finance` /
  `zenith-db-key-v1`, 0600 file fallback); DB file 0600; plaintext DBs
  migrate + verify on first launch.
- **Local accounts** are argon2-hashed; sessions are local only.
- **`run_code` sandbox:** isolated temp dir, scrubbed env, rlimits, Python
  audit hook blocking network/subprocess/ctypes/outside-file access, timeout kill,
  HITL confirmation gate. macOS `sandbox-exec` was evaluated and rejected
  (aborts arm64 binaries, exit 134).
- **Scheduled jobs** run through Hermes cron (managed-home `cron/jobs.json`)
  with a Settings UI (list/create/remove/run-now).

## Browser panel decisions

- One native child-webview surface (`browser-panel`) with a multi-tab
  registry; panel width capped at `min(75% window, window − sidebar − 540px)`;
  container-query reflow instead of media queries everywhere.
- macOS agent input uses trusted CoreGraphics events with a Safari-class UA;
  JavaScript dispatch is a flagged fallback only.
- Tracker/ad-host and popup blocking is native and always on (no settings toggle);
  suffix-lookalike hosts (`notdoubleclick.net`) must not match.
- Zoom persists per user; Recent list persists in localStorage and rehydrates after
  refresh; empty states are honest (no fabricated suggestion cards).

## Memory & skills decisions

- Capture requires a ticker or strong finance signal and rejects tool choreography;
  entries are dated, and stored prices are never quoted as current.
- Consolidation (`memory_consolidate`) merges/de-dupes with a backup snapshot
  and Undo (`memory_restore_backup`).
- Skills: `save_skill` tool + `@skill` composer palette; SKILL.md
  files can be fetched by URL and saved; user-stated facts are stored with
  attribution instead of refused.
- Harness² learning/probe judging covers at least the last 50 prompts/messages.

## Backtester & Benchmark

- Backtest math lives in Rust (`backtest.rs`) — runs, saved results,
  walk-forward, optimize/evolve/analyze. No Python mutation file.
- Benchmark: 107 questions (`src-tauri/assets/benchmark_questions.json`),
  graded exactly on the labelled model; datasets restricted to legally usable ones.

## Release engineering (2026-12-08)

- Tag-triggered workflow (`.github/workflows/release.yml`): macOS arm64 +
  x86_64, Ubuntu 22.04, Windows; `permissions: contents: write` so
  tauri-action can publish the GitHub Release. Node 22;
  `npm install --ignore-scripts` with one cache-clean retry.
- Hermes is fetched at the pinned, locally verified revision and installed with
  `uv sync` — fresh Hermes `main` currently has an unsatisfiable
  `pillow` pin conflict, so pinning is load-bearing.
- Staging uses the CI-portable `scripts/stage_copy.py` (no rsync, no heredoc).
- Hard-won CI lessons: GitHub's `bash -eo pipefail` kills scripts on
  assignment pipelines (an absent-path `ls` glob exited 2 on GNU, 1 on BSD,
  and silently killed staging right after the Python copy — guard with
  `|| true`); check-run annotations cap at 50 and long lines are dropped —
  diagnostics chunk at 180 chars.

## Verification status (2026-12-08)

- `cargo test`: **69 passed, 3 ignored** (real-Ollama gated; Ollama is not
  installed on the dev machine right now, so those tests skip).
- Frontend `vitest`: **2 files, 7 tests passed** (earlier counts included
  since-deleted Electron-main tests).

## Known limitations

- First fully-green cross-platform tag build is in flight; release assets publish as
  each CI platform completes.
- Kite broker sync is implemented (Keychain-only credentials, read-only) but live
  verification needs the account owner's own credentials.
- Release DMGs are unsigned; macOS Gatekeeper quarantine must be cleared manually
  (see README Troubleshooting).
