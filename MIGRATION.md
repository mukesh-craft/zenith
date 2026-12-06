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
