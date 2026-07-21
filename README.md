# Zenith Finance

> A Windows desktop AI agent for finance research and options analysis — built on Electron + Vite + React + TypeScript.

Zenith is a **local-first**, privacy-respecting finance research tool. You ask it questions like "compare these two ETFs" or "what's happening in the semiconductor sector today" — it browses the live web, cross-checks multiple sources, and gives you a synthesized answer with citations and a confidence level. It never executes trades or moves money.

---

## Features

- **AI-powered research agent** — plans, browses, cross-references, and synthesizes answers from multiple live web sources before responding
- **Two model modes** — use the app's built-in managed model (NVIDIA NIM, no key needed) or bring your own API key (OpenAI, Anthropic, Google Gemini, Groq, OpenRouter, Ollama, etc.)
- **Local memory** — past research is stored and indexed on-device; the agent retrieves relevant context before planning new tasks, getting faster and more relevant over time without any model fine-tuning
- **Full conversation history** — every session is saved locally in SQLite with full-text search
- **Cross-source analysis** — for any "suggestion", the agent is required to consult at least 3 independent sources, reconcile conflicts between them, and surface disagreements rather than silently picking one side
- **Privacy-first** — history, memory, and cached pages never leave your device; BYOK calls go directly from your machine to your chosen provider with no relay in between
- **Informational only** — the agent has no tools to execute trades, submit forms, or log into accounts; it is architecturally incapable of irreversible financial actions

---

## Tech Stack

| Layer | Technology |
|---|---|
| Shell | Electron (latest stable) |
| Language | TypeScript (main, preload, renderer) |
| UI | React + Vite + Tailwind CSS |
| Build tooling | electron-vite + electron-builder |
| Local database | better-sqlite3 (WAL mode, FTS5) |
| Vector memory | sqlite-vec / hnswlib-node |
| Local embeddings | ONNX Runtime / transformers.js (on-device, no API call) |
| Secrets at rest | Electron `safeStorage` (Windows DPAPI / AES-256) |
| LLM calling | Vercel AI SDK (`ai` package) with multi-provider adapters |
| Browser automation | Electron BrowserView + Chrome DevTools Protocol |
| Content extraction | `@mozilla/readability` |
| Updates | electron-updater + signed releases |

---

## Prerequisites

- **Node.js** v20 or later
- **Windows** (primary target — the app uses Windows DPAPI for secret storage and targets NSIS/portable Windows builds)
- Git

---

## Getting Started

### 1. Clone the repo

```bash
git clone https://github.com/shell-bay/zenith.git
cd zenith
```

### 2. Install dependencies

```bash
npm install
```

> Native dependencies (`better-sqlite3`, etc.) are rebuilt for Electron automatically via the `postinstall` script.

### 3. Run in development

```bash
npm run dev
```

This starts the Electron app with Vite's hot-reload for the renderer process.

### 4. Run tests

```bash
npm test
```

Tests use [Vitest](https://vitest.dev/) and run in a Node environment against `src/**/*.test.ts`.

---

## Building

### Development build (unpacked, for local inspection)

```bash
npm run build:unpack
```

### Windows installer (NSIS)

```bash
npm run build:win
```

### Windows portable (no install required)

```bash
npm run build:portable
```

Built artifacts are output to `dist/`. Code signing configuration (required to avoid Windows SmartScreen warnings) is set in `electron-builder.yml`.

---

## Project Structure

```
zenith/
├── src/
│   ├── main/           # Electron main process (Node.js, DB, agent, IPC handlers)
│   ├── preload/        # Preload script — typed contextBridge surface only
│   ├── renderer/       # React UI (no direct Node access)
│   └── shared/         # Types and constants shared across processes
├── scripts/            # Build/utility scripts
├── electron.vite.config.ts
├── electron-builder.yml
├── package.json
├── tsconfig.json
├── tsconfig.node.json
├── tsconfig.web.json
└── vitest.config.ts
```

**Key architectural rule:** the renderer process never touches Node.js, the filesystem, API keys, or the network directly. All privileged work (key storage, HTTP calls, browser automation, SQLite) happens in the main process. The preload script exposes only a narrow, typed IPC surface via `contextBridge`.

---

## AI Model Modes

### Mode A — Managed ("Use my key")

Uses a fixed model via NVIDIA NIM. The app authenticates to a relay service you control — the NIM API key is **never bundled in the app**. The model picker is hidden in this mode.

> ⚠️ The relay server (`server/`) is a **separate deployable** and must never be included in the Electron bundle. See `finance-agent-app-spec.md` Section 4 for relay architecture details.

### Mode B — BYOK (Bring Your Own Key)

Paste an API key for any supported provider. Keys are stored with `safeStorage` (AES-256 via Windows DPAPI) — never in plain JSON. Supported providers:

- OpenAI
- Anthropic
- Google Gemini
- Groq
- OpenRouter
- Any OpenAI-compatible endpoint (Ollama, LM Studio, self-hosted NIM)

BYOK calls go directly from the device to the provider. No relay involved.

---

## Local Memory

After each completed task, the agent writes a compact memory note to a local `memory` table. That note is embedded using a small on-device ONNX model (no network call) and indexed locally. Before planning a new task, the agent queries this index and folds relevant past notes into the planning prompt.

This means:
- Similar questions reuse cached findings (within a freshness window you configure)
- Source credibility judgments accumulate over time
- User-specific context is remembered between sessions

Memory is derived from history — deleting a conversation also removes its associated memory entries.

---

## Privacy & Encryption

| Need | Tool used |
|---|---|
| Secrets at rest (API keys, tokens) | `safeStorage` / AES-256 (Windows DPAPI) |
| Content deduplication / integrity | SHA-256 (one-way hash — not encryption) |
| Data in transit | TLS 1.2+ / HTTPS for all network calls |

**What we can guarantee:** nothing leaves the device unless it's needed for the current request. History, memory, and cached pages always stay local. In BYOK mode, no relay ever sees your requests.

**What we can't guarantee:** once a request reaches a third-party model provider, that provider's own data retention policy applies. We recommend using API tiers with zero/short-retention commitments for sensitive queries.

---

## Security Hardening

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` on all `BrowserWindow` and `BrowserView` instances
- Strict Content Security Policy on the renderer (`default-src 'self'`, no `unsafe-eval`, no remote scripts)
- All browser permissions (camera, mic, geolocation, notifications, clipboard) denied by default in the agent's `BrowserView`
- IPC message payloads validated in the main process before acting on them
- `shell.openExternal` calls validated against an allowlist
- The browsing agent has no `click_login`, `submit_form`, or `execute_trade` tools — these don't exist, so the model can't be tricked into calling them

---

## Disclaimer

Zenith outputs are **informational only and do not constitute licensed financial advice**. The agent will never submit forms, log into accounts, or move money. Always verify information with primary sources and consult a qualified financial advisor before making investment decisions.

---

## Roadmap / Build Phases

1. ✅ Electron-vite scaffold + secure BrowserWindow defaults + basic chat UI
2. 🔄 BYOK provider interface — OpenAI, Anthropic, custom endpoint adapters, safeStorage key persistence
3. ⬜ Local SQLite history — schema + migrations, FTS5 search, History UI
4. ⬜ Browsing agent — hidden BrowserView + CDP, Readability extraction, tool set
5. ⬜ Cross-source pipeline + local memory — gather → cross-reference → synthesize, vector index, pre-plan retrieval
6. ⬜ Managed mode — relay server, NIM provider, mode switch UI
7. ⬜ Security & privacy pass — audit IPC, CSP, sandbox, encryption, finance disclaimers
8. ⬜ Packaging — electron-builder Windows target, code signing, electron-updater

---

## Contributing

This project is in early development. See `finance-agent-app-spec.md` for the full technical specification, architecture decisions, and open questions that need resolution before certain phases can begin.

---

## License

MIT — see `LICENSE` for details.
