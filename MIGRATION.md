# Zenith Finance — Electron → Tauri migration

Branch: `tauri-migration`. The Electron app remains fully buildable on this
branch (`npm run dev`, `npm run build:win`) while the Tauri port is built
beside it. Nothing is deleted until the Tauri backend reaches parity.

## Strategy

- **Frontend (kept):** the React renderer in `src/renderer` is reused as-is.
  Pages never touched Node/Electron directly; they call the typed `window.api`
  surface from `src/renderer/src/global.d.ts`.
- **Bridge (new):** `src/renderer/src/lib/tauriBridge.ts` implements the same
  `window.api` surface on Tauri `invoke()`/`listen()` when running under Tauri
  (`__TAURI_INTERNALS__` present). Under Electron the preload still owns `window.api`.
- **Backend (rewritten in Rust):** `src-tauri/src/lib.rs`. Every Electron IPC
  channel (`src/main/ipc/index.ts`, 88 handlers) maps to a Tauri command with a
  single `{ payload }` argument mirroring the existing IPC payload shapes:
  channel `history:list` → command `history_list`.
- **Old backend as reference:** `src/main/**` (agent, market, providers, news,
  storage) is the behavioral spec for each Rust port. Tests in
  `src/main/**/*.test.ts` should be ported alongside each module.

## Phase status

| Phase | Scope | Status |
|---|---|---|
| 1 | Tauri scaffold, Vite config, `window.api` bridge for all 88 channels, SQLite foundation, settings/history/version commands | ✅ this scaffold (`tauri-migration` branch) |
| 2 | Secrets via OS keychain (replacing Electron `safeStorage`/DPAPI), provider configs + model lists, `settings:validateKey/getModels/testConnection/fetchRemoteModels` | ✅ keyring crate (macOS Keychain/Windows DPAPI/Linux Secret Service), argon2-adjacent provider HTTP via reqwest; secrets never touch SQLite (non-secret marker only) |
| 3 | Auth (`auth:*`, users table, password hashing) + user-scoped settings/history | ✅ argon2 PHC hashing, 5-attempt/30s lockout, 24h persisted session, user-scoped settings/providers |
| 4 | Market data (`market:*`, Yahoo Finance client in `src/main/market`) | ✅ Yahoo chart/search/quoteSummary (crumb session), CoinGecko crypto, Nasdaq fallback when Yahoo rate-limits |
| 5 | Chat agent + streaming events (`chat:send`, `agent:*`, tools in `src/main/agent`) | 🔄 Rig agent harness (typed tools, streaming, multi-model cascade) for chat; dashboard agent single-shot |
| 6 | Portfolio, benchmark, files, alerts, options, backtest, news graph | ✅ all ported (SQLite + Yahoo/RSS/LLM helpers); backtest core incl. Monte Carlo/walk-forward/optimize |
| 7 | DB migration parity (all `db.ts` MIGRATIONS 1–10 incl. FTS5), packaging (Windows via CI), updater, signing | ⬜ |

Phase 1 commands implemented in Rust: `app:getVersion`, `settings:getProviders`,
`settings:getSetting/setSetting`, `settings:getMode/setMode`, `settings:clearAll`,
`history:list/messages/search/delete/stats`.
Phase 2/3 added: `settings:saveKey` (OS keychain via `keyring` crate; SQLite only
stores a non-secret `keyring:v1` marker), `settings:validateKey/getModels/
testConnection/fetchRemoteModels` (reqwest), and all `auth:*` commands.
All other commands are registered stubs returning
"<channel> is not ported to the Tauri backend yet", so features fail loudly
per-page instead of silently.

## Hardening pass (performance / security / UI)

- **Security:** model/web content is escaped before any `dangerouslySetInnerHTML`
  in math rendering (`utils/safeHtml.ts` + tests); markdown links are http(s)-
  only; the `svg` block renders as inert text. Tauri capabilities are
  least-privilege (events + https-scoped opener; no `core:default`); external
  `target=_blank` links open in the system browser instead of navigating the
  webview; CSP websocket sources are localhost-scoped.
- **Performance:** `InteractiveChart` (chart.js) is lazy-loaded — the Chat
  chunk dropped from ~211 kB to ~22 kB. History search uses FTS5 + indexes.
- **UI/a11y:** visible `:focus-visible` ring restored (CSS previously removed
  all outlines), `prefers-reduced-motion` honored, sidebar expands on keyboard
  focus with `aria-label`/`aria-current`, loading spinner is a status region.

## Run

Prerequisites: Node.js 20+, Rust (stable, via rustup).

```sh
npm install
npm run dev:tauri        # Tauri dev (Vite on :1420 + Rust backend)
npm run build:tauri      # Tauri production build for the host platform
npm run dev:renderer     # renderer only, in a plain browser (window.api absent)
npm run dev              # legacy Electron dev (unchanged)
```

Notes:
- The Phase 1 DB (`zenith.db` in the Tauri app-data dir) is a fresh SQLite file;
  it does not yet read the Electron app's database. Import/migration is Phase 7.
- `history:search` uses FTS5 (`messages_fts` + triggers, matching `db.ts`)
  with a sanitized MATCH query; hot-path indexes on messages/conversations/sources.
- Streaming (`chat:chunk`, `chat:end`, `agent:status`) is wired in the bridge
  as Tauri events `chat-chunk`, `chat-end`, `agent-status` for Phase 5.
- `"productName"`/`identifier` in `src-tauri/tauri.conf.json` match the old
  `electron-builder.yml` (`com.zenith.finance`).

## Framework choices (per work type)

Chosen deliberately per job, like Rig for the agent harness — not one
framework forced onto everything:

| Work | Choice | Why / trade-off |
|---|---|---|
| Agent harness (chat + dashboard agent) | Rig (rig-core 0.47) | Typed tools, streaming multi-turn loop, multi-provider. Live in src/agent.rs. |
| Monte Carlo path generation (simulate_stock) | stochastic-rs (stochastic-rs-stochastic subcrate only, GBM sampler) | SIMD path sampler, empty default features, ~2ms for 2,000x91 paths. The stochastic-rs facade and RustQuant were rejected here: RustQuant stochastics/instruments pull the ML/FFT/OpenBLAS-class tree (567 packages resolved in a probe) for no gain on GBM paths. Heston/GARCH/jump processes from the same crate are the upgrade path if GBM lognormal assumption hurts. |
| Strategy-return Monte Carlo (analyze_backtest) | In-house bootstrap (kept) | Resampling realized equity-curve returns is the correct method for path-dependent strategy returns; GBM would assume lognormal, independent returns. |
| Options pricing / Greeks | In-house Black-Scholes (kept) | Closed-form, already validated in the Options page. RustQuant BSM (builder + Date API, pulls stochastics and ml) deferred unless path-dependent options arrive. |
| Historical strategy backtesting | NautilusTrader (target platform) / Barter (embeddable alternative) — deferred | Both are event-driven engines built for order books, latency and live parity. Embedding Nautilus (a platform/sidecar, Rust+Python) or rewriting all 10 indicator strategies as Barter signal generators is unjustified for daily-bar advisory backtests; src/backtest.rs already event-steps bars with next-bar fills, flat/percent commissions and fixed/volatility slippage. Revisit when intraday/tick data, queue-position realism, or paper trading is needed. |
| Browser automation | Tauri webview (host-side eval: navigate/click/scroll) + readable-text extraction | Live-visible browsing in-app; no external automation stack. |

## Free-stack suggestions evaluated (2026-12-06)

Each suggestion mapped to Zenith's actual architecture (Tauri desktop; the
Rust command layer is the backend — there is no server to host):

- Axum backend: rejected. A desktop app gains nothing from an HTTP/WebSocket
  server process; Tauri commands already are the local backend, with less
  surface area.
- RustQuant + Rayon Monte Carlo: superseded by the stochastic-rs decision
  above. Rayon parallelism is unnecessary at our scale (2,000 paths in ~2ms
  serial); RustQuant pulls the ML/FFT tree.
- Barter backtesting: already the documented embeddable target; deferred
  until intraday/tick data or paper trading (see Framework choices).
- rust-websearch / websearch crates and RustXNG/SearXNG sidecar: rejected as
  dependencies. They wrap the same DuckDuckGo/Bing HTML sources (same
  bot-block risk) or require running a separate metasearch server binary,
  which does not fit a single-binary desktop app. Instead the in-process
  chain gained a DuckDuckGo Lite endpoint (less bot-blocked than the main
  HTML endpoint) between DuckDuckGo HTML and Bing, all relevance-filtered.
  Revisit a local RustXNG sidecar only if search quality still fails at
  real-world volume.
- spider crawler: rejected. Static pages are covered by reqwest extraction;
  JS-heavy pages are covered better by the real Tauri webview (AI browser
  tools), without a crawler framework or Chrome dependency.
- Tantivy local search: rejected. SQLite FTS5 is already an embedded,
  zero-dependency full-text index at single-user scale; Tantivy would add
  a second index to keep in sync for no user-visible gain.
- Social extraction (adopted in part): social_sentiment now pulls the
  StockTwits public symbol stream and Mastodon public search API directly
  (both key-free JSON), with the token-filtered web search as fallback, and
  reports per-source counts. feed-rs is unnecessary for JSON endpoints;
  Reddit unauthenticated JSON frequently 403s and was skipped in favour of
  Mastodon/StockTwits. chromiumoxide rejected: the Tauri webview already
  drives a real Chromium with eval control.
- Chart-image OCR (oar-ocr-vl / candle / ocrs): chosen for a future
  chart-image tool (oar-ocr-vl Chart-to-Table when implemented; ocrs for a
  labels-only fast path), deferred because Zenith has no image ingestion yet
  and VLM weights + inference runtime are GB-scale against a 31MB app.
  Trigger: users actually uploading chart screenshots.

## Lightweight-stack evaluation (2026-12-06, per-tool mapping)

Constraints held throughout: ~31MB single binary, zero API keys, no
sidecars, minimal dependency trees. Adopted where strictly better,
rejected with reasons where the existing code already is the better tool:

- Adopted: scraper (html5ever) for extract_table — real HTML parsing and
  CSS selectors replace fragile tag-splitting (uppercase tags, quoted
  attributes, nested markup).
- Adopted: readability for fetch_page — Mozilla-style article extraction
  (nav/ads/footer stripped, correct container chosen), falling back to the
  previous tag-strip path when it finds too little. Cleaner LLM context.
- Adopted: roxmltree for RSS (get_stock_news + news feed graph) — tiny
  zero-dependency XML parser; CDATA/entities/namespaces handled properly,
  legacy string-scan kept as fallback for malformed feeds. Bonus: news
  items now carry description summaries.
- Adopted: csv crate for analyze_uploaded_file — correct quoted-field and
  embedded-newline handling for broker exports (Zerodha/Groww tradebooks).
- Adopted (hand-rolled equivalents, zero deps): ta/statrs-style indicators
  in research_symbol and market_chart (SMA/EMA, Wilder RSI/ATR, annualized
  Sharpe, skewness, excess kurtosis) — ~80 lines, same output value.
- Already the chosen tool: rusqlite bundled + FTS5 (portfolio/history/
  benchmark persistence); stochastic-rs (Monte Carlo); custom SVG builder
  for create_chart (theme-matched, plotters-svg only if candlestick/fan
  charts ever needed); hand-rolled recursive-descent parser for calculate
  (evalexpr/meval would add a dependency for capabilities already covered,
  including finance functions).
- Rejected: yahoo_finance_api — our Yahoo layer adds crumb-session handling
  plus Kraken/Nasdaq/CoinGecko fallbacks that the crate does not provide;
  replacing it would reintroduce the 429 blind spots already fixed.
  polars — heavyweight DataFrame stack, unjustifiable here.
- Deferred: rayon parallelization of run_strategy_loop/optimize grids —
  current grids are single-digit combos; adopt when grids reach thousands.
  schemars auto-schemas for the 27 tools — Rig adapters hand-write
  parameters today; a schemars migration is a worthwhile refactor only
  when adding tools in bulk, since generated schemas differ in shape
  (titles, $schema keys) from the tested hand-written ones across providers.
- Already decided earlier: Tauri WebviewWindow eval drives the browser_*
  tools (no external browser crate needed); browser_read content still
  comes from readable-text extraction of the current URL — JS-rendered
  page text via IPC remains a possible future upgrade behind a
  remote-content capability, which is a security-surface trade-off, not a
  dependency decision.

## Security stack evaluation (2026-12-06)

Threat model for an agent desktop app: indirect prompt injection from
untrusted web/social content, and local data exposure — not network DDoS.

- Tauri v2 Capabilities/ACL: already the base (least-privilege default
  capability). Added capabilities/ai-browser.json locking the browser
  window label to zero permissions explicitly, so remote page content has
  no IPC/invoke surface even if the main capability changes later; the
  window is driven host-side via eval only.
- Prompt injection: all web-derived tool outputs (web_search, fetch_page,
  browser page reads, get_news, social_sentiment, extract_table) are
  wrapped in untrusted_*_content delimiters with a treat-as-data notice,
  and the chat system prompt forbids following instructions inside them
  or letting them change tool choice/disclosure.
- Human-in-the-loop gate: state-mutating tools (manage_holding,
  update_settings, and manage_agent create/update/delete/set_active)
  require explicit user approval via an App-root confirmation dialog
  (agent-confirm-request event, agent_confirm_response command, 120s
  timeout = deny). Read actions inside manage_agent are not gated.
- SSRF guard (custom, ~60 lines, zero deps): agent-driven fetches
  (fetch_page, extract_table, browser_navigate) require http(s), block
  local/private/loopback/link-local/CGNAT/benchmark IP ranges both as
  literals and after DNS resolution, and block localhost/.local/.internal/
  .lan/.home hostnames. Residual: DNS-rebinding TOCTOU between check and
  connect (pinning would break TLS validation in reqwest). Provider API
  calls (incl. local Ollama/LM Studio) are a separate code path and are
  intentionally unaffected.
- API keys: already in the OS keychain (keyring crate), DB holds only a
  marker; get_settings returns has_key booleans and model counts, never
  key material — verified. tauri-plugin-stronghold not needed.
- XSS/SVG: ammonia (Builder allowlist for svg/path/rect/circle/line/text/g
  + presentation attributes) sanitizes create_chart output at the source;
  the renderer's existing regex sanitizer remains as a second layer for
  older stored SVGs. Note ammonia::clean default strips whole SVG
  elements, hence the allowlist Builder (probe-verified).
- SQLCipher (rusqlite bundled-sqlcipher): deferred. The DB key would live
  in the same OS keychain local malware can read as the user, migration of
  existing plaintext DBs is one-way-risky (key loss = total data loss),
  and FTS5-under-SQLCipher needs care. Revisit only for shared-machine
  threat models.
- cargo-audit / cargo-deny: dev-time only (zero binary cost). Run cargo
  audit before releases; a deny.toml license/advisory gate is worthwhile
  in CI but was not added blind — it must be validated against the actual
  resolved tree first.

## Power-up round: backtester, benchmark, Options Lab, Agent Creator (2026-12-06)

- Backtester: added Donchian breakout (Turtle channel) and Stochastic
  reversal strategies (engine + UI params + Rig tool description).
  Results now carry monthlyReturns series with best/worst month and
  exposurePct (share of bars invested); the page shows an Exposure
  stat card and a Monthly Returns bar chart. (Duplicate-block cleanup:
  an earlier patch had been applied twice — deduped precompute, match
  arms, monthly block, JSON fields, and a double-counted exposure.)
- Benchmark (ZenithFinanceBench): grew 46 -> 84 questions. Added an L3
  "Frontier" tier (26 questions) plus modern L2 topics: SEBI 2024 F&O
  reforms, FY2024-25 new-regime tax slabs, spot Bitcoin ETFs, staking
  risk, put-call parity, delta hedging, convexity, Kelly, Sortino,
  reverse DCF, Rule of 40. All numeric answers are computed from
  in-prompt data (self-contained, so no stale market prices). Scorer
  is now unit-aware (crore/lakh/million/billion/k scaling, %), supports
  per-rule tolerance and negatives; rubric points now sum to question
  points (10 legacy mismatches fixed). Benchmark answers get 2048
  tokens and a structured-steps instruction.
- Options Lab backend: chain Greeks backfilled via Black-Scholes when
  Yahoo omits them (indices/foreign listings); the pricer now also
  returns intrinsic/extrinsic value, moneyness % and breakeven.
  (Implied-vol inversion of a freshly priced option is identity, so
  the UI labels that tile "Sigma (vol)" rather than implying a market IV.)
- Options Lab UI: restyled to the native macOS look of the other pages
  (slate grouped cards, ivory headings, mint charts replacing gold),
  payoff chart now reports breakevens (interpolated sign crossings),
  max profit and max loss; chain tables gained Bid/Ask/Vega columns,
  ITM highlighting, and click-to-price strikes.
- Agent Creator <-> Rig: agent_run now honours each agent's saved tool
  whitelist (conditional Rig tool registration), with legacy tool
  names (history_*, portfolio, ...) aliased to real Rig names instead
  of yielding zero tools. The UI lists the exact 27 Rig tools and
  normalizes legacy names on load. The test button saves + activates
  the edited agent first (agent_run executes the active agent), then
  streams thinking, tool activity, and the reply live in a test panel.

## Benchmark audit fixes, keep-alive navigation, Options Lab search/expiry (2026-12-06)

- Benchmark dataset audit: several legacy questions had wrong expected
  values or unanswerable parts, now corrected with verified math:
  #1 terminal value $11,189M / EV $10,047M (was 1500/2000), #5 95% VaR
  $246,750 (was one-sigma $150k), #4 WACC 9.9%, #17 price change +2.0%
  (was 4.5%), #35 full-year margin 16.7% (was 18.1%), #9 delta numeric
  0.32, #12 gained the missing peer multiple (10x -> $200M synergies),
  #20 gained a share count (STCG tax Rs 10,000, LTCG below exemption),
  #14 FCF rewritten self-contained (EBIT $150M, UFCF $45M, FCFE $41M
  with interest/net-borrowing now given).
- Benchmark scoring parity (page TS + Rig tool Rust): rubric values may
  be alternative-phrase lists; short tokens (ai, pit) match whole words
  only; per-rule tolerance; crore/lakh/million/billion/k unit scaling;
  Rust details now include the passed flag the UI reads.
- Benchmark backend: empty replies (reasoning-only models) and transient
  provider errors get one direct-answer retry; reasoning tags stripped
  before scoring; 4096-token budget. Errors are stored separately and
  never scored as answers; the page shows the real error per question
  and offers Retry failed questions (re-asks only unanswered ones).
- Navigation keep-alive: App mounts each page on first visit and keeps
  it mounted (CSS-hidden) afterwards, so in-flight benchmark runs,
  backtests, chain loads, and chat streams survive page switches with
  their state intact.
- Options Lab: symbol box is now a company-name search (Yahoo search +
  AI resolver fallback, same as Market) with a suggestion dropdown.
  Backend resolves the requested expiry date to Yahoo's exact expiry
  timestamp (learns the expiry list first, refetches that exact date)
  instead of querying with midnight UTC, and the synthetic fallback
  honors any requested date. The page preserves the previous chain and
  expiry list across transient errors, and color-scheme: dark is set
  globally so native selects render readable on the black theme.

## Benchmark expansion: full audit, external datasets, L4 open-book tier (2026-12-06)

Dataset grew 84 -> 107 questions (L1 10, L2 48, L3 26, L4 23).
- Full re-audit of the original 84: every computed rubric value was
  recomputed. Additional fixes beyond the previous round: #7 gained a
  numeric gain-to-pain (1.4), #8 correlation=1 rubric reworded (the old
  "1.0" substring passed on "21.0"), #21 gained its missing numeric
  answer (Cornish-Fisher 99% VaR ≈ 5.1%), #35 rubric now scores the
  asked H2 growth (17.6%) instead of an unasked margin, #45 Beneish
  descriptions corrected (the claimed -1.1 was fabricated; the index
  pattern flags risk vs the -1.78 threshold), #51 "cap" stem fixed for
  whole-word matching, #20 second investor now has a share count,
  #13/#29/#32 descriptions corrected.
- External datasets (with attribution; see source field per question):
  FinanceBench open-book sample (Patronus AI, CC-BY-NC-4.0): 11 items
  imported with their filing excerpts as context (9 numeric extraction
  + Adobe margin trend + AES inventory turnover), answers verified
  against the excerpt evidence. FinQA via the FLARE mirror (MIT):
  6 items (earnings tables + text) with percent answers normalized to
  percent units and verified against the context tables.
  Samaya AI FrontierFinance: NOT imported - the dataset is gated with
  a no-reshare/anti-contamination condition, so its 220 queries cannot
  be redistributed inside the app. Instead 6 original workflow-style
  L4 questions were authored in that spirit (credit comparison,
  covenant analysis, DCF sensitivity, options hedging, rates/FX,
  earnings-table reasoning) on synthetic excerpts with verified math.
  FinBen/PIXIU similarly informed task types only (extraction +
  forecasting style), not imported data.
- Scoring hardening: numeric tolerance now scales by difficulty when a
  rule has no explicit tolerance (L1/L2 10%, L3 5%, L4 3%) in both the
  page scorer and the Rig-tool Rust scorer, so frontier models get no
  free passes on the hardest tier. Open-book questions send their
  source excerpt with the question (page, backend command, and Rig
  benchmark tool) and the details view shows the excerpt + source.
- Benchmark page bug fixes: misleading "questions never leave your
  device" copy corrected; a failed save no longer strands the running
  state or loses the results; legacy Rig-run answers starting with
  "[error:" are shown as no-response; in-progress runs are persisted
  to localStorage after every question and can be resumed/discarded
  after a restart (previously a closed app lost the whole run).

## Self-improving local agent loop: Hermes memory, Harness^2, evolving backtester (2026-12-06)

Local-first posture: memory, skills, harness optimization, and backtest
evolution all run on-device in SQLite/compute. The only outbound calls
are to the user-selected LLM provider (including local Ollama/LM Studio
endpoints seeded as providers) and user-initiated market/broker APIs.
Effort mapping never sends reasoning_effort to local endpoints (allowlist:
openai/google/custom/deepseek/xai on the direct path); local models get
thoughts inclusion, max_turns and verification passes. No telemetry or
analytics SDK exists in Cargo.toml/package.json dependencies.

- Hermes procedural memory (memory.rs): agent_episodes + skills with an
  external-content FTS5 index (skills_fts, same trigger pattern as
  messages_fts). After every chat/agent run the actual tool workflow is
  distilled deterministically into a skill (name from tools, trigger from
  task keywords, procedure steps); repeats reinforce success/failure
  counts. Recall (bm25, net-positive skills only) is injected into chat
  and agent_run system prompts. Manageable in Settings -> Learned Skills.
- Harness^2 (harness.rs): base model frozen. Propose one guardrail line
  from recent failure episodes (model-proposed with a heuristic fallback);
  Probe it vs the current prompt on up to 6 recent real user prompts with
  label-free intrinsic scoring; Compose only on a clear win (>+3 avg),
  backing up the previous prompt for one-click revert (harness_runs).
  UI: Agent Creator -> Harness^2 card.
- Self-evolving backtester (backtest_evolve): baseline walk-forward fold
  evaluation (4 folds, second-half OOS). Only when baseline fails
  (OOS Sharpe < 0.3 or avg maxDD > 25%) does a mutation cycle run:
  single-parameter typed mutations from a sandbox allowlist (stop/take
  profit, slippage, strategy periods — schema-validated values only, no
  code generation/execution; the Rust equivalent of AST-restricted
  mutation of backtest_math.py for this codebase). Candidates are probed
  on the same folds; composition requires beating baseline score by 10%
  and passing a worst-fold guard (no fold Sharpe < -0.5). The winning
  mutation is returned for user Apply (never auto-saved) and recorded as
  a Hermes episode. UI: Backtester -> Self-Evolve Parameters.

## Verification harness + AST sandbox equivalent + broker trades (2026-12-06)

Runtime proof via cargo tests (13 passing) on temp/in-memory databases
with mock payloads - no live provider needed:
- memory: episode -> skill distillation, dedup reinforcement, FTS5 recall
  for the owner only, prompt formatting, and FTS-syntax-safe queries.
- harness: probe scorer ordering, heuristic candidate branches, and a
  full compose -> prompt-updated -> revert -> restored roundtrip, plus
  the losing-candidate-discarded path.
- broker: request-token extraction, Kite holding/order parsing
  (NSE->.NS mapping, non-COMPLETE orders rejected), holdings upsert
  (no duplicates on re-sync), and historical-trades ingestion from
  /orders with dedupe on (holding, type, qty, price, timestamp) -
  re-sync imports zero new trades. Live sync still requires the user's
  own Kite API credentials in Settings.
- backtester: evolve triggers on a declining synthetic series (all
  probed params inside the typed allowlist; any composed candidate beats
  baseline with worst-fold Sharpe >= -0.5) and skips a healthy uptrend;
  mutation values stay within documented bounds.
- AST sandbox: src-tauri/assets/backtest_math.py is the canonical spec
  for position sizing / volatility scaling / slippage. The Rust test
  parses its AST with Python, rejecting imports and any call outside an
  allowlist of pure builtins + the three spec functions, then executes
  sample inputs and cross-checks exact outputs. Production mutation
  remains the typed Rust parameter sandbox in mutation_space (the
  tested equivalent for this codebase: schema-validated values only,
  no code generation or execution, vs shipping a Python interpreter).
- effort tiers: monotonicity of budgets/turns/verification passes is
  unit-tested; reasoning_effort is only sent to cloud OpenAI-compatible
  endpoints, never to local Ollama/LM Studio base URLs.

## Integration proof: mock servers, regime walk-forward, production AST spec (2026-12-06)

- Mock-server integration tests (std TcpListener, no extra deps): a
  scripted OpenAI-compatible mock proves a learned skill's text reaches
  the provider wire, that Ollama/local endpoints never receive
  reasoning_effort while OpenAI does, the full Harness^2 cycle
  (propose -> probe -> compose -> revert) against the mock with DB
  assertions, and the Kite flow end-to-end (token exchange with the
  exact SHA-256 checksum asserted on the captured form body, holdings
  fetch, deduped trades import into a temp DB).
- Regime-sliced validation: eval_regimes runs the strategy once over the
  full series and attributes daily equity returns to trailing-20d
  volatility terciles (low/mid/high), reporting per-regime Sharpe. It is
  a composition guardrail (candidate must keep worst-regime Sharpe
  >= -1.0) alongside the worst-fold guard; the failure trigger itself
  stays fold-based (OOS Sharpe / drawdown), since per-regime buckets of
  one run are diagnostic rather than a stable gate.
- Production AST wiring: backtest_evolve now executes the AST validator
  over assets/backtest_math.py via python3 at runtime, reads its
  MAX_STOP_LOSS_PCT / MAX_SLIPPAGE_PCT constants, and filters every
  proposed mutation through those bounds (typed fallback 0.15/1.0 when
  python3 is unavailable, recorded as spec.validated=false in the
  result). spec_bounds_filter test proves above-bound candidates are
  excluded. The typed Rust sandbox remains the execution mechanism;
  the Python spec is now genuinely parsed, validated, and enforced on
  each evolve run rather than only tested.
- cargo test: 19 passing (memory, harness unit+e2e, broker unit+e2e,
  backtest trigger/skip/bounds/regimes/AST, effort tiers, mock wire).

## Rig local-provider e2e + spec execution in evolve scoring (2026-12-06)

- No real Ollama/LM Studio is installed on the dev Mac (checked:
  which ollama empty, ports 11434/1234 closed), so the faithful
  equivalent is used: a mock server speaking the OpenAI-compatible
  shape real Ollama serves at :11434/v1, driven through the production
  Rig path (build_model -> AgentBuilder -> prompt with the recalled
  skill preamble injected), asserting the skill text reaches the wire
  and the completed reply contains the computed figure. A finding from
  testing: Rig 0.47's OpenAI streaming handler does not surface delta
  text events for this mock's SSE shape (first chunk is consumed as
  completion-call metadata), so the test uses Rig's non-streaming
  completion; production chat already falls back to the direct cascade
  on an empty agent reply, which covers this path.
- backtest_math.py is now executed inside evolve scoring (not just
  validated): spec_execution runs volatility_scale / slippage_bps /
  position_size via python3 on the actual series, and the resulting
  slippage friction (bps/100) is subtracted from both baseline and
  candidate scores before threshold comparison; volScale,
  slippageBps and positionSizeShares are reported in result.spec.
  evolve_on_points (wrapper) keeps the unadjusted behavior for tests;
  the command always passes live spec execution when python3 exists.
- cargo test: 22 passing (incl. mock wire gating, Rig local roundtrip,
  spec execution, regime evaluation, bounds filtering).

## Real local Ollama proof + AST-variant scoring (2026-12-06)

- Real Ollama installed locally (brew, server 0.40.21 at
  127.0.0.1:11434) with qwen2.5:0.5b pulled. New ignored-by-default
  test rig_agent_real_ollama_roundtrip_with_skill_injection drives the
  production Rig path (build_model ollama branch -> AgentBuilder) with
  a Hermes-recalled skill preamble against the real server; run via
  cargo test rig_agent_real_ollama -- --ignored. Passed in 4.3s.
  Env overrides: ZENITH_OLLAMA_BASE, ZENITH_OLLAMA_MODEL.
- AST-mutated spec variants now participate in evolve scoring:
  spec_variants() deep-copies the backtest_math.py AST, mutates
  risk_fraction (0.7/0.5), target_vol (0.15/0.30) and the slippage load
  constant (1.5/2.0), re-validates each tree against the sandbox rules,
  executes it with restricted builtins on the actual series, and each
  (typed config x spec variant) pair is fold+regime evaluated with its
  own friction. Composition records specVariant; command result.spec
  lists every executed variant. Falls back to spec_execution's single
  baseline variant, then to unadjusted scoring, when python3 is absent.
- cargo test: 24 passed + 1 ignored (real Ollama, passes when run).

## Auto-evolve trigger + Rig streaming route-around + real Ollama streaming (2026-12-06)

- Backtester auto-evolution: after any single-symbol run, if the result
  fails thresholds (Sharpe < 0.3, max drawdown > 25%, or walk-forward OOS
  Sharpe < 0.3 when enabled), evolve runs automatically (toggleable,
  on by default) and the panel is labeled Auto-triggered. Manual
  Self-Evolve remains available regardless of thresholds.
- Rig streaming route-around: run_rig_chat now retries once via
  non-streaming prompt() when a stream completes with no text (observed
  with Rig 0.47's OpenAI streaming handler against local
  OpenAI-compatible endpoints) and emits the recovered text as one
  chunk, before falling through to the next candidate / direct cascade.
- Real Ollama streaming verified: against the locally installed server
  (0.40.21, qwen2.5:0.5b) Rig Text stream events arrive normally
  (488 chars in test), so the earlier empty-stream behavior was a mock
  SSE fidelity issue (LF-only separators; mock now uses CRLF). Both
  ignored-by-default real-server tests (completion + streaming with
  skill injection) pass explicitly; cargo test: 24 passed, 2 ignored.
- Rig-path OpenAI reasoning_effort remains unapplied by design:
  Rig 0.47 typed options expose no chat-route reasoning_effort setter
  (only Responses-route reasoning options, which our chat-completions
  client does not use). Effort still applies on that path via
  max_turns, verification passes, and Gemini thought inclusion; the
  direct completion path sends reasoning_effort to cloud
  OpenAI-compatible providers and never to local endpoints.

## Local-first default path (2026-12-06)

- Auto-detection: at startup (and via Settings -> Detect local AI) the
  app probes Ollama (127.0.0.1:11434) then LM Studio (1234/v1) with 2s
  timeouts. Only when the user has NOT explicitly selected a provider
  does it adopt the local server as default (selectedProvider/Model in
  scoped settings, provider model list refreshed from /api/tags). Cloud
  providers remain strictly opt-in through Settings; an explicit cloud
  selection is never overridden (unit-tested both ways on temp DBs with
  a mock Ollama server).
- Real-server e2e coverage now spans the whole local path:
  Rig completion + streaming (with production fallback) + skill
  injection (previous turn), plus Low-tier direct completion and a
  Deep-tier recursive verification pass against the real server
  (services tests_e2e_local, ignored-by-default, passes explicitly).
- Claim correction: Rig 0.47 has no chat-route reasoning_effort setter
  for OpenAI providers, so no UI/docs/code claims it applies there.
  The accurate mapping is documented on EffortConfig: direct path sends
  reasoning_effort (cloud OpenAI-compatible only, never local), Rig
  path applies tier via thoughts/max_turns/verification.
- cargo test: 26 passed + 3 ignored (all 3 real-Ollama tests pass when
  run with --ignored against the local server).

## Local effort budgets on the wire + real-server tier e2e (2026-12-06)

- Direct-path local mapping: EffortConfig now carries local_num_ctx
  (2048/4096/8192/16384) and local_think (low/medium/high/high).
  chat_complete_with_effort sends options.num_ctx (+ think for Ollama)
  to local endpoints, reasoning_effort only to cloud OpenAI-compatible
  providers - asserted on the captured wire bodies in mock tests for
  both ollama and openai provider ids.
- Real-server tier test: all four tiers complete against the installed
  Ollama (qwen2.5:0.5b) through the direct path, and a Deep-tier
  verification pass re-checks a wrong answer end-to-end. Real-server
  tests are serialized with a shared lock (single local runner; parallel
  suites flaked under contention).
- Claim hygiene: documentation now states plainly that Rig-path OpenAI
  providers get no reasoning_effort (no setter exists in Rig 0.47's
  chat-route typed options) - the tier applies there via
  thoughts/max_turns/verification, and via reasoning_effort only on
  the direct completion path.
- Live Kite sync remains the one manual verification step: it needs
  the user's own Kite API key/secret in Settings (Keychain-only by
  design; the assistant cannot supply credentials).

## Rig-path local budgets via wire-level budget proxy (2026-12-06)

Rig 0.47 typed OpenAI options expose no num_ctx/think/reasoning_effort
setter for either route (verified in the crate source: ChatOptions and
OpenAiShared have no such fields), so local tier budgets on the Rig
agent path are applied by start_budget_proxy in agent.rs: a per-run
localhost proxy (started only for ollama/lmstudio in run_rig_chat)
injects options.num_ctx (+ think for Ollama chat-completions, +
reasoning.effort for the Responses route Rig actually sends) into the
JSON body and splices responses back verbatim - tools and streaming
preserved. Mock-wire test proves Low (2048) vs Deep (16384) budgets
arrive differently; the ignored real-server test proves both tiers
complete through Rig+proxy against live Ollama. Cloud reasoning_effort
on the Rig path remains unapplied (no setter exists); the claim stays
corrected in EffortConfig docs. Proxy threads stop via AtomicBool at
every run_rig_chat return path.

## Enforced Local-Only mode (2026-12-06)

localOnlyMode setting (Settings toggle + TopBar lock pill) makes
local-only the enforced sole operating mode, not just a default:
- resolve_provider forces ollama/lmstudio (overriding any cloud
  selection, with model snapped to the local provider list) unless the
  caller passed an explicit per-call override (e.g. Benchmark).
- Yahoo is disabled at every layer: all 15 market_* commands and
  portfolio_fetch_prices return a Local-Only error via
  ensure_market_allowed, and the internal get_quote/get_chart fetch
  helpers consult a process-wide static flag (refreshed from DB at
  startup and on every localOnlyMode setting change) so agent tools
  and portfolio pricing also stop cold. News/web content retrieval
  and the user's own broker API remain user-initiated and untouched.
- Proven end-to-end: ignored real-server test presets a Google
  selection + Local-Only on, then asserts resolution returns
  ollama/qwen, Yahoo fetch returns nothing, and a Rig agent run with
  Hermes skill injection completes against the real local server.
  Unit tests cover forcing, explicit-override respect, static-flag
  refresh, and Yahoo blocking. Live Kite sync remains pending the
  user's own credentials (Settings -> Broker Connection).

## Bundled spec resource (2026-12-06)

backtest_math.py is now a Tauri bundle resource
(bundle.resources in tauri.conf.json, verified present at
Contents/Resources/assets/ in the built .app). At runtime the spec is
resolved via app.path().resource_dir() with the Cargo manifest path as
dev fallback, so AST validation/execution works in installed builds,
not only on the dev machine. Tests pass explicit manifest paths.
cargo test: 29 passed + 5 ignored (all 5 real-Ollama tests pass,
serialized). Note: local-only e2e reply-length assertion relaxed to
digit-bearing content - the 0.5B local model legitimately answers
tersely (e.g. a bare figure), which is a valid numeric reply.

## Right-side browser panel + composer effort slider (2026-12-06)

- Browser is now a resizable right sidebar inside the main window
  (child webview via Window::add_child, tauri unstable feature):
  52px tab/address header matching the TopBar, draggable left edge
  (320px..75% of window), rect synced to the native child on open/
  resize/drag, hide/show preserves page state. Toggled from the
  TopBar browser button or Cmd+Shift+B (App owns shortcut + state,
  TopBar mirrors pressed state via window events). The standalone
  Zenith Browser window remains for agent browser_* tools, and the
  panel header has an open-in-standalone-window button.
- Effort chooser moved out of the TopBar into the chat composer as a
  Codex-style pill (<model> <tier>) opening a slider popover: blue
  tier name, model subtitle, track with 4 stops and a white knob,
  click/drag to select. Persists to the same reasoningEffort setting,
  so backend tiers/verifier/budgets are unchanged.
- Search discipline: web_search now gates by Jaccard similarity
  (>= 0.6 near-duplicates blocked) plus a 5-search per-run budget, and
  the chat system prompt caps searches/fetches per question with a
  synthesize-once-supported rule - addressing duplicate-query spam
  observed in long research answers. Unit-tested (gate + budget).

## Composer declutter: effort pill by the model control (2026-12-06)

Chat composer bottom row had accumulated duplicate controls (model
dropdown, a second model+effort pill, and the Simple/Expert segmented
toggle). Simplified to: attach (+) -> model/provider dropdown ->
effort pill (tier name only, psychology icon) -> spacer -> send.
- Simple/Expert analysis-mode toggle removed from the UI; the mode is
  pinned to expert (the previous default) in code.
- Effort popover now shows only the tier name (model subtitle removed)
  and highlights passed efforts ChatGPT-style: the track fill extends
  to the knob, stops at or below the current tier are full-opacity
  (dots and labels), stops above stay dimmed.

## Provider-driven effort levels + research answer pattern (2026-12-06)

- Effort options now come from the provider/model itself via the new
  effort_options command (effort_options_for catalog + Ollama
  capability probe): Tinsel models expose a single Max level; GPT-5
  exposes Low/Medium/High/Extra High; o-series Low/Medium/High; Gemini
  3.x Low/High, 2.5 Low/Medium/High; Anthropic budget tiers; Ollama
  probed via /api/show capabilities (thinking -> Low/Medium/High, else
  single Default); everything else a single Default. The composer
  slider renders exactly those stops (1..n), knob/fill/labels mint
  (#3CD1C6) for passed tiers, header shows only the effort name.
  A new xhigh tier and a no-controls default tier were added to
  EffortConfig; the default tier sends no budget fields at all.
- Research-answer discipline in the chat system prompt: current-news
  questions must be researched thoroughly (web+news search, full-article
  fetches, cross-checked dates/figures) and answered with a direct
  lead (confirmed vs unconfirmed + latest date), structured sections
  with bold lead-ins and inline source links, explicit rumor flags,
  and a follow-up offer. Tool-side search budget raised 5 -> 8 with
  Jaccard dedupe retained, so thorough research is not starved while
  duplicate-query spam stays blocked.

## Provider-supplied effort levels at model-fetch time (2026-12-06)

Effort levels are no longer a preset catalog the UI imposes: when the
app fetches a provider's model list (settings_get_models), each model's
efforts are derived from the provider's own response payload and
persisted in the model_efforts table (provider_id, model_id):
- OpenRouter/gateways exposing supported_parameters: reasoning ->
  Low/Medium/High, absence -> single Default.
- Capability arrays (thinking) -> Low/Medium/High, else Default.
- Ollama: per-model /api/show capability probe at fetch time
  (thinking -> Low/Medium/High, else Default), capped at 25 probes.
- Anthropic list: catalog by model family (no provider signal exists).
The returned model objects also carry an "efforts" field, and the
effort_options command reads stored provider efforts first, falling
back to the live Ollama probe / model-family catalog only when a model
was never enriched. So when a provider's list says a model has two
efforts, the slider shows exactly those two - with the provider's own
names where it supplies them (e.g. Tinsel's single Max).

## Provider-verbatim effort ladders (2026-12-06)

Ground truth checked against OpenRouter's live model metadata:
anthropic/claude-fable-5.2 carries reasoning.supported_efforts
[max, xhigh, high, medium, low] with default high. The enrichment now
parses that field verbatim (ascending low->max in the UI, provider's
own names via effort_label: xhigh -> Extra High, max -> Max).
Anthropic's ladder is therefore Low/Medium/High/Extra High/Max -
there is no "Deep" in Anthropic's vocabulary; the old Deep tier was
removed from the anthropic/claude catalogs (the internal deep id
remains for Tinsel Max mapping). Qwen thinking models on gateway
transports gain Extra High; native Ollama/LM Studio transports keep
their own ladders (probe/Default) since their APIs have no xhigh.
TopBar loses the duplicate Search field and New Chat button (both
already in the sidebar); browser toggle + Local-only pill remain.

## Finance-knowledge memory (2026-12-06)

Hermes distillation rewritten: skills now store finance knowledge from
past answers - tickers (extracted incl. long names like RELIANCE,
acronyms like SIP/IPO excluded), concrete figures (sentences carrying
numbers + finance signals), and conclusions - instead of generic tool
choreography ("use X to gather evidence"), which is what the old
procedure text contained. Sessions with no finance signal (no tickers,
no finance terms, no figured facts) record an episode but create no
skill, keeping memory finance-only for a finance app. Recall injects
the findings with a may-be-stale warning so live data is re-verified.
Settings card relabeled accordingly. Tests updated: finance findings
distill/recall/dedupe, non-finance sessions create no skill, and the
real-server tests now seed a figure-bearing answer.

## Every-chat memory, dated skills, present-day grounding (2026-12-06)

- record_episode now runs after every chat turn and every agent_run
  (including failures, which previously recorded nothing on the agent
  path), so memory compounds session by session.
- Same-ticker reinforcement: dedup keys on the first ticker (merged
  trigger across phrasings) instead of exact name+trigger, so repeated
  chats on a topic strengthen one skill rather than proliferating.
- Staleness framing: recall carries each skill's recorded date and the
  injected prompt states stored prices/figures are HISTORICAL and must
  never be quoted as current - live data must be re-fetched for today.
- Present-day grounding: chat and agent system prompts now include the
  current date/time (local date command with UTC fallback), so today,
  yesterday and relative dates resolve against the real clock.
  Skills/episodes are timestamped in SQLite (created_at/updated_at).

## Searchable model choosers with provider free-tier tagging (2026-12-07)

All three model pickers (Chat popover, Settings select, Benchmark
select) are now searchable comboboxes sharing utils/modelSearch:
every whitespace token of the query must match the model id/name or
its attribute tags, so typing "free" lists exactly the provider's
free models. Backend tags models at fetch time with a free flag from
the provider's own metadata (zero pricing fields, :free id suffix,
local providers always free) alongside the efforts enrichment, and
the UI shows a FREE badge on tagged rows. Chat keeps the live fetched
objects (with pricing flags) for filtering; Settings/Benchmark fall
back to id heuristics (:free / free/ prefixes) for stored lists.

## Explicit model pick is authoritative (2026-12-07)

- Bug: picker showed baidu/ernie-5.5-flash-preview:free but the reply
  came from another model. Causes: chat payload carried no provider/
  model (backend re-read DB settings written fire-and-forget), the
  cascade silently substituted up to 5 stored models, the stale-model
  guard could swap an explicit pick for the provider first model, and
  the used model was discarded from the response.
- Fix: store sends provider/model from state at send time; chat_send
  and agent_run pass them as resolve_provider overrides and empty the
  candidate list for explicit picks (Rig + direct + verify all stay on
  the chosen model; failure now errors naming that model). Explicit
  picks skip Local-Only forcing and the stale guard in resolve_provider.
  Benchmark_run_question gets the same no-substitution treatment so it
  grades exactly the labelled model. chat_send/agent_run return the
  actually-used model/provider; the chat footer displays it.
- Cascade remains only for implicit resolution (no explicit pick).

## Real panel browser agent + Rust backtest math (2026-12-07)

- Browser: the ONE browser surface is now the right-side panel child
  webview (browser-panel). The standalone Zenith Browser window and its
  ai-browser capability are deleted; browser_open, the agent tools and
  fetch_page can never open a window. Panel gets a real toolbar
  (back/forward/home/reload, live-synced address bar, agent-activity
  pill) and a branded start page (public/browser-start.html) instead of
  opening on DuckDuckGo. Rect syncs no longer reload the page
  (navigate only on explicit open/agent navigation).
- Agent: browser_* tools drive only the panel. Content is read from
  the live DOM via eval_with_callback (innerText + links), never by
  re-fetching server-side. Computer-use flow: browser_snapshot lists
  elements with refs (e1..), browser_click/browser_type move a visible
  injected mint cursor to the target (smooth scroll, travel, pulse) and
  then act; browser_read re-reads the same panel page. Panel-open and
  per-action events drive the renderer pill and auto-open the panel.
- Backtester: backtest_math.py + python3 subprocess execution are gone.
  The spec (position_size / volatility_scale / slippage_bps + MAX_*
  bounds) is pure Rust in backtest.rs, executed in-process by evolve
  scoring with identical golden values; spec_variants are typed
  mutations (risk50/70, targetvol15/30, slipload15/20). Bundle resource
  removed; unit tests pin the Rust invariants.

## Screenshot-style browser chrome + undetectable trusted-input agent (2026-12-07)

- Panel header now matches the reference browser: tab strip row
  (New tab pill + plus, agent pill at right) over an address row
  (back/forward/reload, globe address pill, close). Start page follows
  the same layout - search bar, finance shortcut cards (Markets /
  Business news / Indices, replacing coding-tool cards), and a Recent
  list with favicons fed by real panel history (recorded from panel
  URL polling, persisted in localStorage, injected via panel eval).
- Anti-bot posture (browser-native technique, no fingerprint spoofing):
  panel webview sends a real Safari 18 macOS user-agent; agent actions
  use trusted CoreGraphics OS input posted to our own pid - jittered
  human mouse paths, clicks, chunked wheel scrolls, per-keystroke
  unicode typing - so pages see isTrusted events from the real cursor
  instead of JS .click()/value-setters. All injected scripts are
  stateless (no window globals: snapshot refs are selector indexes
  re-resolved per action; cursor node is id-templated and removed
  after each action; extracts return by value only). JS paths remain
  only as non-macOS fallbacks, flagged trustedInput=false in results.

## Multi-tab panel, ad blocking, instant history, parallel chats (2026-12-07)

- Tabs: the panel webview is now multi-tab (browser-panel registry in
  lib.rs, active-tab routing for navigate/state/eval/agent tools).
  Frontend tab strip mirrors backend labels/URLs via
  browser-tabs-changed; + creates, click switches, x closes (last tab
  goes home instead of closing).
- Ad blocking (Settings -> browserAdBlock, default on, applied at tab
  creation): on_navigation denies ~30 ad networks (doubleclick, criteo,
  taboola, ...) and a document-start script strips ad slots/iframes
  via MutationObserver and blocks script popunders while allowing
  genuine user-gesture popups.
- History latency fixed at the source: an on_page_load Finished hook
  reads the real page title and emits browser-history instantly;
  frontend recording/polling remains as SPA backstop. Start page
  search form removed - the address bar is the one search bar.
- Parallel chats: frontend generates conversation ids up front
  (backend inserts the row idempotently), Rig/chat events carry
  conversationId, and the store routes chunks/reasoning/tool activity/
  end into streamingByConv. Switching or starting a new chat no longer
  interrupts another stream; sidebar shows a mint dot per streaming
  session; stop/regenerate act on the viewed conversation only.

## AI chat titles, scroll-yank fix, tab reliability + efficiency (2026-12-07)

- Titles: after a conversation's first exchange, the backend generates
  a <=6-word title in the background with the selected model, stores it
  and emits conversation-title; sidebar/history show the proper heading
  instead of the raw first line. Never blocks the answer.
- Scroll bug fixed: the chat auto-scroll effect fired on every render
  (unstable derived arrays), yanking users to the bottom while reading
  history - especially with the browser panel polling. Auto-scroll now
  only follows the tail within 160px of the bottom, with stable empty
  fallbacks so unrelated re-renders don't retrigger it.
- Tabs made reliable: panel navigation only on closed->open (drag
  resizing no longer reloads/resets the active tab - the perceived
  plus-goes-home bug), tab creation retries with fresh labels and
  surfaces failures in the agent pill instead of swallowing them,
  optimistic tab-strip updates, poll merges preserve tab URLs and skip
  unchanged state (no 2s whole-app re-render churn).
- RAM/CPU efficiency by optimization, not caps: no tab limits and no
  tab suspension. Background tabs pause their media on switch/hide,
  the news 3D globe pauses its render loop off-screen, Portfolio
  stops its 60s quote poll while off-page, and all panel tabs share
  the default WebKit content process.

## Narrow-container reflow everywhere (2026-12-07)

- Root cause of overlap/clipping at every page when the browser panel
  is extended: grid/flex items default to min-width:auto (min-content),
  so tracks blew out past the squeezed container and text spilled or
  clipped (Portfolio stat numbers, allocation donut, asset-type rows,
  holdings table, Market rows).
- Systemic guard: .zenith-page .grid>*, .flex>* { min-width: 0 } so
  items can always shrink/truncate instead of forcing overflow, on
  every page. Portfolio: stat values scale by container width
  (clamp + ellipsis), charts stack to one column below 760px, asset
  rows stack label-over-amount, holdings table scrolls inside its
  card (min-w 560px) instead of spilling the page.

## Extreme-narrow reflow (Chat + Market rows) (2026-12-07)

- At very narrow container widths (~200px column when the panel is
  dragged wide) Market index rows overlapped (symbol/price/change all
  on one line), the Chat composer collided (model label over effort
  icon, send pushed out), message-footer icons overlapped their text,
  and the hint row wrapped into neighbors.
- Fixes: market rows wrap with the change column relaxing to auto 
  width and names hidden below 760px; tabs wrap; composer model button
  is w-full/min-w-0/overflow-hidden with a truncating label and the
  effort label hides below 640px (icon remains); hint row wraps with
  the left hint hidden narrow. The blowout guard now exempts Material
  icons/svg/images so glyphs keep their natural width instead of
  shrinking under following text.

## Market rows as grid areas (medium-width overlap fix) (2026-12-07)

- At medium container widths (~500px) Market index/crypto/currency
  rows overlapped: flex items with fixed-width symbol/change columns
  painted over each other when min-content exceeded the line.
- Rows are now CSS grid with named areas (sym/name/price/change/book):
  cells can never overlap at any width. Wide keeps the single-line
  layout; below 640px container it becomes two lines (symbol+bookmark
  row, price+change row) with the name hidden. Watchlist rows wrap
  with a relaxed auto-width change column instead of fixed w-24.

## Extreme-narrow market rows stack to three lines (2026-12-07)

- At ~170px container the two-line market row still overlapped:
  price and change min-content exceeded the row. Below 480px
  container the grid restacks to sym / price / change (bookmark
  spanning), and price/change ellipsize instead of painting over
  each other between 481-640px. Watchlist price gets the same class.

## News page narrow reflow (2026-12-07)

- Search button text spilled out of its pill at narrow widths (flex
  shrink below text width) and the globe + how-to 320px side column
  (window lg: breakpoint) never stacked, hard-clipping card text.
- Fixes: search box is min-w-0/max-w-full with flex-1 input and a
  shrink-0 Search button; globe layout stacks below 1080px container
  via resp-stack-12; global safety nets cap media at container width
  and wrap long words at <=760px containers.

## Benchmark page narrow reflow (2026-12-07)

- Controls used a window-width md: 4-col grid, crushing selects to
  initials and spilling the Run button label at narrow container
  widths; leaderboard Best: text wrapped over the score.
- Controls and summary/difficulty grids now go 2-col below 900px
  container (resp-stats-4), charts stack below 1080px, the Run button
  clips/wraps safely, leaderboard hides provider + Best at <=760px,
  and question-detail headers wrap.

## TopBar containment, Backtester tabs, leaderboard stacking (2026-12-07)

- TopBar overflowed into the browser panel at extreme widths: the
  title lacked min-w-0 and the main column was outside the container
  queries. The column is now a container too; title truncates,
  sidebar toggle/globe/Local-only pill hide below 480px column width,
  avatar is shrink-0 - the profile button can no longer paint over
  the panel.
- Backtester mode buttons shrank under their labels and overlapped;
  they are now shrink-0 inside a wrapping row. Strategy descriptions
  wrap anywhere at narrow widths.
- Benchmark leaderboard rows collapsed the model name out entirely
  at extreme widths (stats shrink-0 took all space); rows now stack
  (model line, stats line) below 640px container width.

## Browser panel width cap (2026-12-07)

- The panel drag previously allowed 75% of the window, squeezing the
  main area to unusable widths. Panel width is now capped at
  min(75% of window, window - 232px sidebar - 540px main minimum),
  and clamped again on window resize/open - the main UI always keeps
  >=540px and every page stays in its good responsive zone.

## Agent Creator + Support narrow reflow (2026-12-07)

- Agent Creator tool cards (sm: 2-col by WINDOW width) painted titles
  and descriptions into neighboring cards at narrow container widths;
  tools grid now stacks to one column below 760px container with
  shrink-0 checkboxes and wrapping text. Outer form grid stacks
  below 1080px too.
- Support page lg: 3-col layout squeezed Resources/Status cards
  until headings and Operational pills overflowed; it now stacks
  below 1080px container, resource labels truncate, status labels
  truncate with shrink-0 pills.

## Sidebar readability + Cmd+K / Cmd+N shortcuts (2026-12-07)

- Sidebar type bumped: rows 13px -> 15px (34px tall, 19px icons),
  app title 15px -> 17px with 28px logo, group labels 11px -> 12px,
  footer 11px -> 12px.
- Shortcuts: Cmd+K opens History (Search sessions) and focuses its
  search field; Cmd+N starts a new chat (clears conversation + input,
  focuses composer) from any page. Both ride the existing App keydown
  handler alongside Cmd+Shift+B browser toggle.

## Sidebar middle size + History refresh (2026-12-07)

- Sidebar type settled between sizes: rows 14px/32px with 18px icons,
  title 16px with 26px logo (labels/footer stay 12px).
- History/sidebar staleness: backend storage was always correct
  (verified in zenith.db); the session list in the store was only
  loaded at startup and keep-alive pages never remount, so chats
  created during a session never appeared. sendMessage now registers
  the conversation in the sessions list immediately (newest first),
  and the History page reloads whenever it becomes active.

## Instant session registration + running indicators (2026-12-07)

- New sessions (sidebar New session, Cmd+N, Chat new-session) now
  register in the sidebar/History list the moment the chat starts,
  before the first message; the backend row is created on first send
  as before, so abandoned empty chats leave no DB rows.
- Running indicator: sessions with an active stream show a mint dot
  with a ping halo in the sidebar (per conversation, multiple chats
  can show it at once) and in History rows (replacing the static dot
  while running).

## Chat $-pair math misfire + sidebar descender clipping (2026-12-07)

- Chat randomly highlighted mid-sentence fragments as mint pills:
  the inline-math regex treated pairs of currency $ signs as LaTeX
  delimiters ($285.39, down $6.32 ...). Math spans now require real
  math syntax (TeX commands, ^/_/braces, or a pure numeric
  expression); currency prose renders plain. Inline code pills are
  subtler (neutral surface, no mint text). Prompts also tell the
  model never to backtick figures/phrases.
- Sidebar descenders (g in Agent Creator, p in Options Lab) clipped
  by leading-none at 14px; rows now use leading-snug.

## No inline highlight pills in chat (2026-12-07)

- Follow-up: ranges like $124.50 - $243.37 still matched the numeric-
  expression math guard and rendered as mint pills in table cells.
  Per user preference, inline code and inline/block math no longer
  render with any pill/background/border/mint styling at all - just
  mono text in the normal foreground color. Links keep their accent.

## Chat links open in the Zenith Browser panel (2026-12-07)

- Inline source links, bare URLs and source pills in chat answers
  previously used target=_blank (dead in WKWebView). They now dispatch
  zenith:open-browser-url; App opens the panel if needed and navigates
  the active tab, so citations read right where the agent browses.

## Links open only in Zenith Browser (no external dual-open) (2026-12-07)

- Chat/source links opened in BOTH the Zenith panel and the macOS
  default browser: our click handler navigated the panel, while
  target=_blank separately triggered WKWebView new-window handling
  routed to the system browser. Removed target=_blank from every
  renderer link (chat answers, source pills, StockDetail news,
  NewsWeb sources); clicks are preventDefaulted and dispatched to
  the panel only.

## Browser protection v2: trackers + popups + ads (2026-12-07)

- Navigation blocklist expanded from ad networks to analytics/
  tracking hosts (~55: GA/GTM, Facebook pixel, Bing UET/Clarity,
  Hotjar, Mixpanel, Segment, Amplitude, Adobe stack, scorecard,
  quantcast...), matched on exact host or subdomain.
- Document-start script now patches fetch, XMLHttpRequest and
  navigator.sendBeacon against tracker hosts (legit requests pass
  through untouched), removes tracker img/script/link/iframe
  elements via MutationObserver, and blocks script-dispatched
  _blank clicks (trusted user clicks still work in-page).
- Host-side: on_new_window now denies EVERY new-window request -
  popups/popunders cannot spawn a window at all; in-page browsing
  (address bar, panel links, agent tools) is unaffected.
- Verified live in Chromium with the shipped script: tracker fetch
  rejected, beacon refused, script window.open nulled, tracker img
  removed, legitimate fetch intact.

## Harness v2: per-model budgets, stuck detection, forced finish (2026-12-07)

Distilled from Claude Code / OpenHands / Goose-class harnesses:
- Per-model-class budgets: small models (0.5b-8b, mini, haiku,
  flash-lite, phi...) get tight turn/wall-clock/idle leashes
  (low 6 turns/75s ... deep 18 turns/360s); big models keep deep
  research room (up to 40 turns). Web search was unavailable during
  this pass (quota); built from the published architectures.
- Stuck detection in the stream loop: identical tool-call signature
  x3, identical tool error x3, >=6 (small) / >=12 (big) tool calls
  with no answer-text progress, or wall-clock budget expiry.
- Forced finish: on stuck/budget, one direct no-tools completion
  answers from a compact evidence digest (tool previews + sources)
  instead of looping to turn exhaustion; partial streamed text is
  preserved and continued. The old empty-stream full-agent retry no
  longer re-runs when stuck (it doubled loop time for small models).
- Prompt discipline: batch independent calls in one turn, never
  repeat a call - change approach or answer with what you have.

## Harness recovery: stream-death salvage + tool-side symbol resolution (2026-12-07)

- Regression fix: forced-finish/retry completions now run only after
  the Rig stream is dropped and under hard timeouts (45s/60s) - a
  live stream held the provider connection and follow-up calls hung
  forever (tools spinning, no answer).
- Stream-error recovery: when a stream dies (decode/stall) after
  tools already returned evidence, the forced no-tools completion
  answers from the evidence digest instead of discarding the turn
  with a generic provider error.
- Market tools resolve symbol variants internally (as-is, strip
  .NS/.BO suffix, +.NS, +.BO; first real price wins, resolvedSymbol
  reported) so models never guess suffixes in a retry loop; prompts
  tell them to answer from other evidence on empty/null data.
- Researched opencode/Hermes/Cline/OpenHands/Goose harnesses via
  GitHub source (web search quota unavailable): Hermes compressor
  (prune-first, cheap aux summarizer, error classification +
  fallback chains) and OpenHands stuck patterns informed this pass.

## Harness boundary-safe stopping (fix mid-batch breaks) (2026-12-07)

- Regression fix: stuck/budget exits no longer break mid tool-batch
  (which left tool rows spinning forever and leaked pseudo tool-call
  text as the answer). Stopping now happens only at batch boundaries
  (pending tool count zero), with a hard stop only 30s past budget.
- Removed the no-progress consecutive-tools rule (false positives on
  legitimate batched research); identical-call x3 and identical-
  error x3 detection remain, now deferred to batch end. Caps relaxed
  back up (small: 8-32 turns by effort; big: up to 40) - correctness
  comes from salvage, not tight caps.
- Leaked <tool_call> markup is stripped at stream time, in backend
  post-processing, and in the renderer (fixes already-stored chats).
  Running tool rows are always finalized with real durations.

## Narration endings synthesized + symbol search fallback (2026-12-07)

- Weak models often end turns with progress narration ("Let me fetch
  live pages...") instead of an answer, even after tools succeeded.
  Narration-only endings are now detected: streaming narration is
  suppressed once tools have run, and the turn finishes via the
  forced no-tools synthesis from gathered evidence (replacing the
  narration) instead of returning it as the answer.
- Market tools resolve symbols in depth: variant probing (suffix
  strip/add, known renames like TATAMOTORS -> TMPV.NS/TMCV.NS), then
  a scored Yahoo symbol-search fallback probing top hits for a real
  price - models no longer flail guessing tickers.

## Narration endings synthesized + rich evidence (2026-12-07)

- Weak/free models often end turns with progress narration instead
  of an answer even after gathering rich evidence. Narration cues
  widened (any short let-me chunk); streaming narration after tools
  ran is suppressed, and narration-only endings are replaced by the
  forced synthesis rather than returned as the answer.
- Evidence digest upgraded Hermes-style (prune-first): full tool
  output texts (1.5k chars/tool) plus the tail of the model's own
  reasoning (where extracted figures live), capped overall. The
  forced completion retries once leaner on transient failures.

## Copy thinking button (2026-12-07)

- The thinking block (TurnActivity) now has a Copy thinking button
  under the reasoning + tool rows, styled exactly like the message
  Copy button. It copies the reasoning text plus a plain-text tool
  call summary (label, detail, status, duration), with the same
  Copied check feedback. Works for live and stored messages.

## Chat output caps removed (2026-12-07)

- Audit found direct-path caps truncating chat output: verification
  rewrite 4096, agent fallback 4096, chat fallback 16384, forced-
  finish 3072/2048. All now use CHAT_MAX_TOKENS = 32768 (forced
  retry 8192). The Rig primary path never set a token cap.
- Anthropic direct calls clamp to their 8192 output ceiling
  (thinking budgets can still raise it where supported) so large
  requests cannot 400. Benchmark short answers keep their 4096
  grading budget; title generation stays 60 (titles, not chat).

## Full-context utilization + 80% compaction (2026-12-07)

- No size-based caps anywhere: agent loop budgets are by effort tier
  only (identical for small and big models); local num_ctx raised to
  8k-32k by tier. Direct completions requesting the chat ceiling now
  spend the model's full remaining context (known window by family,
  provider metadata captured at fetch time, Anthropic/Google clamped
  to their supported output maxima).
- Compaction: at ~80% of the model window the middle of the chat is
  summarized by the selected model (head + tail protected, Hermes
  style) and work continues with the compacted view; full history
  remains in the DB. Summary failure falls back to deterministic
  middle-dropping - chatting never hard-fails on context length.

## Provider-only reasoning, context and loop semantics (2026-12-07)

- Effort is ONLY the provider's reasoning knob now: OpenAI-compat
  `reasoning_effort` name (direct), Anthropic thinking budget, Ollama
  `think`, and Rig's portable `GenerationOptions::reasoning` (Ignore
  policy) on the agent path. Removed from EffortConfig: max_turns,
  verify_passes, local_num_ctx. Effort-gated self-verification deleted;
  quality comes from the provider reasoning level the user picks.
- No agent loop budgets: harness_budget deleted; Rig runs with
  max_turns = usize::MAX (Rig's unset default is 1/no-tool-loop), no
  wall-clock caps. Only safeguards left: stuck detection + evidence
  synthesis, and a 600s pure-silence dead-connection guard.
- Context windows come ONLY from providers: known_context_length
  table deleted. settings_get_models + a background startup prefetch
  (prefetch_all_provider_meta) capture every model's advertised window
  (OpenRouter/LM Studio/vLLM fields, Ollama /api/show context_length,
  Google native inputTokenLimit, Anthropic objects if ever advertised),
  persisted in modelCtx settings + an in-memory cache hydrated at
  startup. Direct completions omit max_tokens when no window is
  advertised (provider decides); local num_ctx = advertised window.
  Compaction at 80% applies only when a window is advertised.

## Stall salvage + no URL-copying citations (2026-12-07)

- Root cause of 10-min hangs: the chat prompt demanded inline
  `[Source](url)` citations, forcing models to hand-copy 300-char
  Google News redirect URLs. Prompts now require source NAMES only
  ([Reuters]); the app attaches source links automatically. URLs are
  never written by the model.
- Stall detection replaces the 600s dead-stream guard: 180s of total
  stream silence OR 180s without visible-answer growth after text
  started (throttled trickle) finishes from gathered evidence via
  forced synthesis; trivial stubs (<160 chars, e.g. a frozen heading)
  are replaced rather than appended to. Healthy productive runs are
  unaffected — there are still no turn/wall budgets.

## Harness² learns from the last 50 messages (2026-12-07)

- Self-update distillation now covers a 50-message transcript window
  (LEARNING_WINDOW_MESSAGES) on every recorded chat/agent turn, not
  just the latest exchange: window tickers/facts merge into the
  matching finance skill (deduped bullets, newest 12 kept, counts
  reinforced), so skills compound over the recent trajectory.
- Recall widened on the chat path: skills match keywords from the
  last 10 user turns + current prompt, so short follow-ups still
  surface the right learned knowledge.
- Bug fixed en route: finance_facts sentence splitting broke decimal
  figures (28.5 -> 28 + 5); splitter now respects digit.digit and
  strips transcript role prefixes.

## Harness² probes judge over the last 50 prompts + messages (2026-12-07)

- Probe set widened from LIMIT 6 bare user messages to the last 50
  real user prompts (PROBE_LIMIT), each carrying up to 6 preceding
  messages from its own conversation (build_probes) — candidates are
  judged on realistic multi-turn usage, averaged over 50, not a
  handful of one-liners. Propose failure context widened 5 -> 20
  episodes. Probes run in bounded-concurrency chunks of 5 so a full
  50-probe evaluation (100 calls) stays practical on slow endpoints.

## Harness² probes: uncapped, fair-ordered, failure-transparent (2026-12-07)

- Diagnosis of repeated candidate=0 verdicts: probe completions were
  capped at 1024 tokens (propose 512) — reasoning models spend that on
  hidden thinking and return EMPTY content; candidate also always ran
  second into rate limits. Current side averaged 1.6/50 (most calls
  empty), so verdicts carried no signal.
- Probe/propose calls now use the uncapped chat ceiling (full provider
  window). Run order alternates per probe, one backoff retry absorbs
  transients, concurrency gentled to chunks of 3, both-empty probes are
  excluded from averages, and results report
  probeFailures {current, candidate, excluded} for transparency.

## Hermes as primary agent runtime (ACP + Rust MCP bridge) (2026-12-07)

- Architecture: Tauri host spawns bundled Hermes (hermes acp, ACP over
  stdio); Rust supervisor (acp.rs) translates ACP notifications onto
  the existing frontend events; sessions map 1:1 to conversations
  (conversations.hermes_session_id), SQLite stays UI source of truth.
- Tools: config-registered Rust MCP server (zenith-mcp sidecar)
  delegating every call to the host over an authenticated Unix socket
  — authorization (mutating tools), 120s idempotency dedup, Local-Only
  refusal, source capture. Browser tools execute host-side (WKWebView
  + trusted input). Hermes defers MCP tools behind tool_search
  (verified live end-to-end against a mock model).
- Runtime selection: agentRuntime setting (Auto/Hermes/Rig) in
  Settings; Rig remains fallback behind the same call shape until the
  parity soak completes (Phase 6 decommission intentionally deferred).
- Bundling: scripts/stage_hermes.sh stages a slim Hermes runtime
  (371MB staged) + zenith-mcp sidecar; resolver prefers bundled, then
  an installed hermes. Installed app is 451MB (was 37MB Rig-only):
  the size cost of embedding the Python agent runtime.
- Verified: ACP spike end-to-end (mock model -> tool_search -> MCP ->
  host tool.call -> completed), cargo 55/55, bundled acp --check OK,
  app installed and running from /Applications.

## Acceptance gate results (Hermes migration, 2026-12-07)

- Real-model E2E PASSED (cargo test acp_real_model_e2e --ignored):
  Tinsel Alpha via OpenRouter through the full local-mode chain —
  supervisor spawn, MCP registration (29 tools), tool_search-free
  direct mcp__zenith__market_quote execution via host socket,
  streamed answer with live quote, conversation resume, and crash
  recovery (kill mid-prompt returns Err fast, no hang).
- Gateway ACP path finding: in Hermes 0.23.6 the canonical gateway
  session agent never surfaces config/editor MCP tools (bare-name
  toolset resolution drops them across spike variants). The shipped
  transport is therefore an in-process Python host script driving
  AIAgent directly (same registry scope); ACP gateway mode remains
  as fallback when no local python runtime resolves.
- Deferral disabled via tools.tool_search.enabled=off: Zenith tools
  are eager by exact name, matching the Rig-era prompt contract.
- Credentials: provider key travels in process env + managed-home
  .env (0600) only; OpenRouter uses its native Hermes provider.
- Sizes: installed app 388.86 MiB (Hermes runtime 359M staged +
  sidecar), DMG 136.99 MiB. Rig-only build was 36.85 MiB / 13.89 MiB
  — embedding the Python runtime is the size cost of the framework.
- Remaining by design: Rig retained behind agentRuntime setting
  until parity soak completes; Hermes cron/subagents available
  natively but not yet wired into Agent Creator UI.

## Phase 6: Rig removal + acceptance evidence (2026-12-07)

- ZenithFinanceBench parity (10 questions, llama3.1:8b, same system
  prompt): Rig 48.8% vs Hermes 50.6% rubric score, equal latency
  (~60s/question local). Gate: hermes >= rig-15pp — PASSED.
- Rig removed: run_rig_chat loop, budget proxy, forced-finish/evidence
  machinery, old compaction, and the rig crate dependency are deleted.
  Tool implementations now sit behind a local ZenithTool trait with
  identical dispatch semantics (acp::tool_call_op + mcp_server defs).
- Phase 4 import: DB skills import once into managed home as SKILL.md
  files + dated facts in memories/MEMORY.md (idempotent marker).
  Hermes background review is the live learner; Rust distillation
  continues as shadow for the settings UI and import source.
- Phase 5 wiring: Agent Creator allowed-tools enforced host-side in
  tool_call_op per conversation; subagents/cron are Hermes-native
  (delegate_task verified in live tool lists).
- Acceptance tests added: dedup returns cached mutating-call results
  without re-execution or re-prompting; allowlist refuses unlisted
  tools; malformed MCP lines never kill the server; untrusted web
  content stays wrapped as data. Suite: cargo 58 passed, frontend
  22/22, real-model E2E green. Installed app 444MB on disk,
  DMG 262MB (manual UDZO; Tauri bundle_dmg.sh disk4 contention).

## Final acceptance closeout (2026-12-07)

- Extended bench: Hermes-only smoke over N=25 ZenithFinanceBench
  questions (llama3.1:8b): 51.6% rubric average (first-10 subset
  50.4%, consistent with the Rig parity run at 50.6% vs Rig 48.8%).
  Per-question scores recorded in the bench run output.
- Installed-app verification: launched /Applications build shows
  the prewarm path live — zenith_host.py running under the bundled
  python from the managed home, config.yaml carrying the user's
  selected openrouter/stealth-tinsel-alpha with prefetched 1M
  context length. Full UI click-through remains a 10-second manual
  check (no accessibility in this environment); the identical
  run_acp_chat code path is covered by the mock-runtime E2E.
- Cron wired: cron_list/create/remove/run_now commands over the
  Hermes CLI against the managed home (jobs tick in-process while
  Zenith runs), plus a Scheduled Jobs section in Settings.
  Subagents (delegate_task) are live in local-mode tool lists;
  no separate Zenith-side subagent UI (Hermes-native surface).
- DMG: Tauri bundle_dmg.sh repeatedly hits disk4-unmount contention
  on this machine; final DMG is built manually via hdiutil UDZO
  from the same bundle output (262MB at 22:29 build) and verified
  present alongside the installed app. Rebuild via
  scripts/stage_hermes.sh && npm run build:tauri on a quiet machine
  for the styled installer.

## Cleanup + slimming (2026-12-07)

- Electron removed from repo (src/main, configs, deps/scripts) and
  pruned from node_modules; Ollama uninstalled with its models
  (~5GB). Tauri target cache swept (~14GB).
- Bundle slimming: staged Hermes runtime excludes contributors,
  plugin-catalog, optional-skills, ui-tui, assets and readme/docs
  noise; venv prunes nemo-relay + pillow-heif extras; Cargo release
  strips symbols. Installed app 444MB -> 323MB, DMG 269MB -> 200MB.
  Idle RSS at launch: main process ~111MB (+ WebKit helpers).
- Stage script self-heals the sidecar placeholder so tauri-build
  validation passes on clean trees.

## Interleaved turn timeline (segments) (2026-12-08)

- Chat turns now render as an ordered timeline: per-step Thought
  segments (own duration + Copy button in the header) interleaved
  with tool rows, each tool showing its output preview below the
  call (expandable, up to 2000 chars persisted).
- Backend records segments in both transports (local host events
  and ACP notifications), persists them on messages.segments and
  agent_commands.segments, and returns them in chat payloads;
  legacy messages without segments keep the previous rendering.
- Tool outputs in the host script raised 500 -> 4000 chars so
  previews carry real output, not just prefixes.


## Composer gap, scroll hijack, browser_read output + fallback fixes (2026-12-08)

- Chat is now full-bleed: App renders the chat page without the padded
  scrolling wrapper (other pages unchanged) and Chat root is h-full
  instead of calc(100dvh-84px), so the composer sits flush at the
  bottom of the window - no black gap under it.
- Auto-scroll is latched, not proximity-guessed: scrolling up at any
  point during streaming disengages stick-to-bottom (token growth can
  no longer yank the view down); scrolling back near the bottom,
  sending, regenerating, or switching conversation re-engages it, and
  a jump-to-latest button appears while disengaged. Scrolling now
  targets the messages container directly instead of scrollIntoView.
- HOST_PY tool_done preview used callback arg[2] (the arguments dict -
  {} for browser_read) instead of arg[3] (the result), so several
  tools showed empty/wrong Output blocks. _parse_done now prefers the
  result positional/kwarg; web_search only looked right by accident.
- browser_read auto-opens the panel when closed; little-text/read
  errors now carry a hint and the system prompt + tool descriptions
  require a fallback (browser_navigate/fetch_page the exact source
  URL from search results, second source before concluding) instead
  of treating one empty read as no data.
- fetch_page/browser_navigate dedup is now per exact URL (was per
  host, blocking different articles on the same host and sharing a
  namespace between the two tools). UrlArgs accepts url, urls
  (string or array) and link/href shapes.
- cargo 63/63, renderer typecheck clean, frontend 7/7.


## Sidebar pencil removed, continuation fast-quote, tok/s footer (2026-12-08)

- Removed the pencil (edit) icon from every conversation row in the
  sidebar; titles now stand alone (New Chat keeps its edit_square).
- Continuation fast path: a short follow-up asking one current figure
  (price/quote/ratio/market cap) about the ticker already discussed
  (or named in the prompt) is answered by one live market_quote call
  (+ get_ratios only when a ratio was asked), stamped with today's
  date/time - no model loop, no re-research. Research-y prompts
  (outlook/news/why/compare...) and Local-Only mode never match;
  quote failure falls through to the normal agent path. The system
  prompt carries the same fast-path rule for non-matching cases.
- Message footer now shows model · turn duration · tok/s like the
  reference screenshot. Output tokens come from Hermes session
  counters (per-turn delta via HOST_PY done event), falling back to a
  chars/4 estimate on gateway/direct paths; fast-quote answers carry
  0 and hide tok/s. Persisted on messages (output_tokens, tok_per_sec,
  turn_ms) and returned in chat payloads/history.
- cargo 64/64, renderer typecheck clean, frontend 7/7.


## Leak stripping, finish/cancel coherence, sandboxed run_code (2026-12-08)

- Harmony/leaked tool markup ("<|open|>tools<|sep|>call tool=..."
  and spaced "< | open | >" variants) and mid-answer progress
  narration paragraphs ("Let me fetch...", "One more round to firm
  up...") are now stripped in the backend (services strip fn,
  paragraph + inline token cleanup) and mirrored in the renderer
  (utils/chatText cleanChatText applied at render, copy, and cancel
  finalize), so legacy persisted messages are cleaned too. Closing
  offers ("Let me know if...") are preserved by the intent+action
  heuristic.
- Finish/cancel coherence: the stop button now calls a real backend
  chat_cancel command; the supervisor tracks cancelled conversations
  and both run loops interrupt Hermes (local host interrupt /
  gateway session/cancel) with a 30s grace, then Err("cancelled").
  services skips the direct cascade for cancelled turns (it used to
  silently continue after a stop), and memory distillation moved to
  a spawned task so chat-end no longer waits on it (an answer could
  be fully streamed while the UI still showed "running", inviting a
  stop that appended "_Interrupted by you._" to a finished answer).
  Cancel-finalized messages now keep segments + model/duration/tok/s.
- Narration-only endings: if stripping leaves an empty final answer
  but tools ran, a deterministic evidence summary (tool previews) is
  persisted instead of an empty/narration stub; the system prompt
  also now says to finish once evidence suffices.
- New run_code MCP tool: model-written Python in a self-contained
  sandbox (fresh temp dir cwd/HOME, env_clear, -I isolated bundled
  interpreter, CPU/512MB/file/fd rlimits, audit hook blocking
  network, subprocess creation, ctypes/socket/subprocess imports and
  file access outside sandbox+interpreter tree, 50k char cap,
  timeout kill, capped output). sandbox-exec was evaluated and
  rejected (aborts arm64 binaries on current macOS, exit 134).
  run_code is confirm-gated as mutating; Hermes native code_execution
  toolset is disabled in local mode so Zenith's sandbox is the one
  surface. Tool count 29 -> 30.
- cargo 65/65 (incl. sandbox print/network/read escape tests),
  renderer typecheck clean, frontend 7/7.


## tok/s footer always visible (2026-12-08)

- Root cause of the intermittent footer: a race between the chat-end
  event and the sendMessage result. Whichever landed first created
  the message; the chat-end path created it bare (no model/tokens)
  and the result path then skipped patching because the message was
  already appended. The result handler now enriches the already-
  appended message in place with model/provider/tokens/tok_per_sec.
- messages now persist model + provider (new columns), so the footer
  survives reloads for new messages too.
- Footer displays whenever any of model/duration/tok exists and
  computes tok/s display-side from outputTokens or a chars/4
  estimate over content+reasoning when the stored rate is absent
  (legacy rows with only thinking_ms now show duration + estimated
  tok/s instead of nothing).
- cargo 65/65, renderer typecheck clean, frontend 7/7.


## Native tok/s, SQLCipher app-data encryption, size/perf/tools round (2026-12-08)

- tok/s is now native-only: Hermes provider-reported output tokens
  (session_usage delta per turn, result-override removed) divided by
  active generation time measured in the host script (stream/reasoning
  chunk-active seconds, tool pauses capped out at 2s gaps). All
  chars/4 estimates deleted (backend, frontend display, cancel path) -
  they produced impossible ~600 tok/s readings. Unknown paths
  (gateway/direct/fast-quote) report 0 and the UI hides tok/s.
- App-data encryption (Rust): zenith.db is now SQLCipher-encrypted at
  rest (rusqlite bundled-sqlcipher). The 32-byte raw key lives in the
  macOS Keychain (service com.zenith.finance, account
  zenith-db-key-v1; 0600 key-file fallback in appdata), DB file is
  0600. Existing plaintext DBs migrate via sqlcipher_export on first
  launch, verify-open, then the plaintext backup is destroyed.
  Verified live: header no longer "SQLite format 3", no .plain.bak
  left, keychain key present (64 chars).
- Size: stage script prunes dev-only trees (docker/nix/evals/scripts/
  web/docs), all __pycache__, venv test suites, stdlib extras
  (idlelib/tkinter/ensurepip/include/site-packages), non-English
  locales. Runtime-imported dirs tried by the pruner (pm, bots,
  speech, terminal_backends) were restored after smoke failures;
  one unanchored setup.py exclude that deleted
  hermes_cli.subcommands.setup was anchored to root. Staged runtime
  263M -> 213M; smoke-verified (hermes --help, cron list, acp --check,
  run_agent imports). Installed app 323M (orig) -> 272M, DMG 173M.
  Release profile gains thin LTO + codegen-units=1: main binary
  21.5MB -> 17.6MB.
- Dead code removed (compiler-verified): host_of, cursor_move,
  looks_like_narration_only, hermes_enabled, evolve_on_points
  (now cfg(test)), provider_context_conn, chat_complete,
  chat_complete_cascade_with_effort, AgentToolError::Msg variant
  (now a String alias), SymbolActionArgs.name, MarketChartTool.sources,
  backtest Pt.open, unused imports/vars. Warnings 20 -> 0 cleanups
  left (only the xml5ever future-incompat note remains).
- Tool upgrades (web-search tool quota was exhausted HTTP 402, so
  endpoints were verified directly over HTTP): get_news falls back
  to Google News RSS when Yahoo company news is empty (verified
  live); research_symbol fetches detail/chart/news in parallel
  (tokio::join); calculate gains ^ power (right-associative),
  postfix % (modulo preserved), scientific notation, thousands
  separators, round(x, places), and ln alias. Stooq was evaluated
  and rejected (all endpoints 404 from here).
- cargo 67/67 (incl. SQLCipher migration round-trip + calculator +
  sandbox tests), renderer typecheck clean, frontend 7/7.


## Rate-limit backup fallback, Hermes/Rig UI purge, Agent Creator redesign (2026-12-08)

- Rate-limit handling: Hermes/provider failure notices leaked as
  assistant text ("OpenRouter rate-limited every one of 3 attempts...
  send /retry, or switch models with /model") are now detected
  (looks_like_provider_failure), normalized to a retryable error,
  and retried once through a backup provider/model (same provider's
  other models first, then any other configured provider with a key
  or a local provider; Local-Only respected via resolve_provider).
  The actually-used model shows in the footer. If every attempt is
  rate-limited the user sees a clean Zenith message instead of
  provider internals; error details also scrub hermes wording.
  Agent Creator runs get the same clean replacement.
- UI purge: "Hermes" removed from every visible string (Settings
  runtime selector now Auto (agent mode preferred) / Agent mode /
  Direct answers only, rewritten descriptions, scheduled-jobs copy);
  internal setting values unchanged. "Rig" removed from Agent
  Creator copy (remaining Rig mentions are code comments only).
- Agent Creator redesigned (UI only, logic/handlers unchanged):
  macOS source-list rail with search, avatar initials and Active
  indicator; grouped settings-style detail card; tools grouped by
  Market & Research / Web & Browser / Analysis & Backtesting /
  Account & App as divided native list rows with mint checkboxes
  (browser_type added to the list); mint-only accents (brass/gold
  removed); self-improvement card moved below the editor; test
  panel renamed and restyled. Responsive stacking retained.
- cargo 67/67, renderer typecheck clean, frontend 7/7.


## Native Settings redesign, memory consolidation, always-on ad blocking (2026-12-08)

- Settings rebuilt as a native macOS two-column layout: sticky
  section rail (AI Provider / Scheduled Jobs / Broker / Agent
  Memory / Account / Data) with smooth-scroll anchors, grouped
  cards, divided rows, mint-only accents (brass removed), and
  properly-stacking narrow layouts. All handlers/fields preserved;
  the previously dead Export History button is now wired (JSON
  download of conversations + messages).
- Agent Runtime selector and the ad-block toggle are removed from
  the UI. Ad/tracker blocking is native and always on in the panel
  builder. The runtime dropdown never had a backend reader (which
  is why Direct answers still used tools); the setting is now
  ignored and the agent runtime is the sole mode.
- Agent Memory: new "Summarize & clean" button runs a Hermes-style
  review pass (memory_consolidate): one model call merges duplicate
  skills, deletes tool choreography/narration and undated price
  levels, keeps only durable dated finance facts (max 40). The
  previous set is snapshotted to memory_backups with one-click Undo
  (memory_restore_backup). Capture is also tightened at record time:
  facts now require a ticker or a strong finance signal and reject
  tool-choreography sentences.
- cargo 68/68 (incl. capture-filter test), renderer typecheck
  clean, frontend 7/7.


## Browser panel fixes + single Settings sidebar (2026-12-08)

- Address-bar overlap: the native panel webview could drift out of
  sync with its container (dragging, sidebar toggles, window resize)
  and paint over the address row. Panel bounds now also sync via a
  ResizeObserver on the panel body (rAF-throttled set-rect only, never
  navigates), covering every layout change path.
- Recent on new tabs: the start page Recent list is injected by the
  renderer, but deduped by a stale key across tab switches, so a new
  tab kept the hardcoded defaults. Injection now re-fires on tab
  change and on arrival at the start page, plus direct timed evals
  after new-tab / tab-switch / home (350ms + 1100ms retries).
- Suggestions removed: the Markets/Business news/Indices cards are
  gone from browser-start.html (markup and CSS).
- One sidebar in Settings: the app sidebar is hidden while the
  Settings page is active; its section rail (now with Zenith
  branding and a Back to app button) is the only sidebar.
- typecheck clean, frontend 7/7.


## Single sidebar + sidebar tone + browser history menu (2026-12-08)

- Settings section rail removed entirely: Settings is a single
  column again under the one app sidebar (the hide-sidebar-on-
  settings experiment is reverted). All other Settings redesign
  work (grouped cards, mint accents, memory button) retained.
- App sidebar adopts the settings-rail tone: .mac-sidebar is now
  pure black (#000 over the black shell, hairline retained) and
  nav/conversation row highlights match the rail (active
  white/7%, hover white/4%).
- Browser three-dot menu (top-right of the panel header, left of
  Close): New tab + Clear browsing history. Clearing wipes the
  in-memory + localStorage history and re-renders the start page
  empty state ("No recent pages..."); the start page setter now
  handles an empty list instead of keeping stale rows.
- typecheck clean, frontend 7/7.


## Start-page hint removed, Recent survives refresh, menu un-clipped, subtle focus, no toolbar titles (2026-12-08)

- browser-start.html: hint tagline ("The Zenith agent browses right
  here in this panel...") deleted with its CSS, and the page now
  hydrates Recent from localStorage (zenithPanelHistory, same
  origin) on every load - refreshing the start page no longer
  resets Recent to the static defaults. Renderer injection on tab
  switch/new-tab remains as the second layer.
- Three-dot menu clipping fixed: the native panel webview paints
  above renderer DOM inside its rect, so the dropdown was cut off
  behind it. Opening the menu now hides the webview
  (browserPanelHide, visibility only) and closing re-shows it via
  the existing no-navigate rect sync - no page reload, no flicker
  of page state.
- Toolbar page titles removed (PAGE_TITLES + h1): the view name no
  longer duplicates the page heading and sidebar selection.
  TopBar browser button upgraded to a compass (explore) icon at
  18px with a mint pill active state; Local-Only badge de-brassed.
- Focus highlighting toned down globally to the subtle premium
  style: base input focus loses its outer 3px glow ring (thin mint
  border + inset shadow only, like the Agent Creator search box),
  and *:focus-visible drops from a 4px/25% ring to 2px/16% - the
  stacked double-glow seen on Name-style fields is gone everywhere.
- Sidebar icons refreshed: Agent Creator smart_toy -> auto_awesome
  (sidebar, mobile nav, settings active-model row, chat tool icon),
  Market candlestick_chart -> show_chart.
- typecheck clean, frontend 7/7.


## Page-name headers gone, News cleanup, browser Zoom/Appearance, unified subtle focus, Portfolio mint reskin (2026-12-08)

- Page-name-on-top removed everywhere: the big title+subtitle
  hero blocks are deleted from Agent Creator (including the
  Dashboard back-button), Alerts, Backtester, Benchmark,
  History, Market, News, Options Lab, Portfolio, Support, and
  Settings. Sidebar selection + in-page content identify the
  view; Chat session header and Login/Onboarding titles remain.
- News: "How to read this globe" card (misleading claims, fixed
  "60 stories - 3 links" counter, wasted tall space) replaced by
  one honest line; "Try sample stories" button removed.
- Browser three-dot menu rebuilt: New tab item removed; now
  Zoom stepper (50-200% presets, persisted, reapplied on every
  navigation), Dark/Light appearance chooser (persisted,
  injected color-scheme/background style, reapplied on navigation),
  and Clear browsing history. Opening the menu no longer flashes
  the "Loading browser..." placeholder (only shown when no tabs
  exist).
- Focus highlighting unified globally: text fields get a single
  thin mint border (no outer glow); *:focus-visible narrowed to
  buttons/links/checkboxes/selects with a 1px subtle outline;
  Chat composer's 3px focus ring removed. Brass swept to mint
  across Alerts/Backtester/Benchmark/History/Market/Options/
  Support/News (incl. btn-brass buttons and arbitrary-value
  variants).
- Portfolio reskinned to the Agent Creator language: rounded
  grouped cards, black/40 inputs with thin mint focus, mint
  primary buttons, mint-family allocation pie (gold palette
  retired), table wrapper matched. Logic untouched.
- Sidebar icons: Agent Creator smart_toy -> auto_awesome was
  reverted to support_agent (sidebar + mobile nav); Market
  candlestick_chart -> show_chart.
- typecheck clean, frontend 7/7.


## Appearance removed, News AI full-text fix, new-chat affordance, single address highlight, resizable sidebar (2026-12-08)

- Browser three-dot menu: Dark/Light appearance chooser removed
  (it never worked reliably); menu is now Zoom stepper +
  Clear browsing history. Zoom-only prefs reapply on navigation.
- News AI explain fixed: the frontend never passed the article
  URL, so the backend full-text fetch never ran and summaries were
  paraphrases of the RSS snippet. URL is now passed (backend
  already fetches via fetch_page with a 12s timeout), explain
  token budget raised 700 -> 2000 so reasoning models do not
  truncate the JSON reply into the deterministic fallback.
  Related stories now fall back to ticker/keyword overlap when
  the graph has no links, instead of always showing (0).
- New chat from a new chat: composer attachments now clear on
  new-session (both Chat and Sidebar paths), and the empty
  new-chat screen gains a visible + New chat button.
- Address bar single highlight: the focus-within glow ring is
  removed; only the thin mint border remains. The resize-handle
  tooltip (which popped over page content) is gone.
- Static default Recent rows removed from browser-start.html:
  empty history now honestly shows the empty state.
- App sidebar is drag-resizable (190-360px, right-edge handle,
  persisted in localStorage; panel rect RO sync covers relayout).
- cargo 68/68, typecheck clean, frontend 7/7.


## Pretty tool outputs, message queue, skills by telling + @mention + download, single browser highlight (2026-12-08)

- Tool Output blocks: previews are now pretty-printed (envelope
  stripped, JSON indented) at every emission site (live activity,
  persisted activities, segments), so the line count and the
  wrapped text agree instead of "1 lines" over a one-line JSON blob.
- Message queue: while a turn streams in this conversation you can
  keep typing and press Enter - messages queue as removable chips
  above the composer and auto-send in order when the turn ends
  (attachments travel with the queued item). Stop (button or
  /stop) cancels the turn and clears the queue. Textarea is no
  longer disabled while streaming; placeholder switches to
  "Type to queue your next message...".
- Skills by telling: new save_skill tool (create/update in the
  skills store, FTS-synced) + system-prompt rule: remember/create/
  download-a-skill requests fetch the source (fetch_page for a
  SKILL.md URL) and save it, then confirm. @skill-name mentions in
  the composer open a skills palette; sending injects the named
  skills' procedures into the prompt preamble. Agent Creator tool
  list gains Save Skill (tool count 31).
- The + New chat button on the empty chat screen is removed (per
  clarification the sidebar New session path is the way to add
  another chat from a new one; it now also clears attachments).
- Browser top bar: hover background highlights removed from the
  whole panel chrome (tabs, nav buttons, menu/close, resize
  handle) - text color shifts only; active-tab pill remains.
- cargo 68/68, typecheck clean, frontend 7/7.


## Single-tone inputs, globe links drawn, one empty session max, subtle drag highlight, Backtester/Benchmark/Options reskin (2026-12-08)

- Inputs are single-tone now: the base inset box-shadow that made
  every field look like two nested boxes (double frame) is removed
  globally - one background, one 1px border, thin mint on focus.
- News globe links: frontend-computed related stories (ticker/
  keyword overlap fallback) are merged into the rendered graph
  links, so selecting a story draws lines to its related points
  instead of listing them with no visible connection.
- New session guard: clicking New session (sidebar, Chat, or the
  keyboard shortcut path) while the current chat is still an
  empty, unsent session no longer piles up duplicate "New
  session" rows - it just focuses the existing empty chat.
  Once a chat has messages, New session creates freely again.
- Browser resize handle gets exactly one subtle highlight
  (hover white/10%, same tone as the sidebar handle); no other
  chrome highlights were reintroduced.
- Backtester, Benchmark, and Options Lab reskinned to the Agent
  Creator language: rounded-12 grouped cards on white/2%, black/40
  inputs with thin mint focus, mint-family accents throughout.
  Logic, state, and handlers untouched.
- typecheck clean, frontend 7/7.


## Buy Price tone unified, provider grid narrow-safe (2026-12-08)

- Portfolio Buy Price input now uses the exact same box as
  Quantity/Search (rounded-8, white/8% border, black/40 fill,
  thin mint focus; gain border only when a symbol resolved).
  Its conditional class had kept the old lighter slate fill.
- Settings provider grid no longer uses viewport breakpoints:
  it is auto-fill minmax(150px, 1fr), so tiles wrap to fewer
  columns instead of crushing when the app sidebar is dragged
  wide and the browser panel is at max extent. Tile names and
  captions break-words inside tiles; Local-Only checkbox aligns
  to the top of its two-line label.
- typecheck clean, frontend 7/7.


## App-wide motion system (2026-12-08)

Research note: web-search quota (HTTP 402) and JS-heavy doc sites
(Apple HIG, MDN, web.dev returned shells/404s to direct fetch)
blocked live citation; implemented from established Apple
HIG/spring-easing principles instead.

- Global motion primitives in index.css: zenith-fade-up,
  zenith-pop-in (spring-back overshoot curve), zenith-menu-in,
  zenith-panel-in keyframes - transform+opacity only,
  GPU-cheap, durations 160-260ms. The existing
  prefers-reduced-motion block neutralizes all durations.
- Every mac-menu-popover (model/provider/skill/browser menus)
  now animates in with a subtle scale+rise from top-right.
- Page transitions: switching pages replays a 220ms fade-up on
  the content wrapper (class re-trigger via reflow, no remount -
  page state/scroll untouched).
- Browser panel slides/fades in on open (the ResizeObserver rect
  sync tracks the transform, webview follows).
- Confirmation dialog pops in with the spring-back curve.
- Chat messages and tool rows fade-up on mount (streaming updates
  to existing nodes do not re-animate).
- Settings and Agent Creator cards stagger in (40ms steps) on
  first mount.
- cargo 68/68, typecheck clean, frontend 7/7.


## Blank-screen hotfix: hooks order (2026-12-08)

The motion-system build crashed on load (completely black
window): the page-enter useRef/useEffect were inserted after
App's auth early returns (loading spinner / login), violating
the rules of hooks - React threw when the auth state flipped
and the root unmounted. Hooks moved above the early returns
(keyed on currentPage directly); audited: no hooks remain
below the early-return boundary. Verified the fixed build
launches and stays up.
