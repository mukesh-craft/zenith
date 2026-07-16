# FinanceAgent — Windows Desktop AI Agent (Electron)

> Project brief / build spec. Paste this whole file into your coding agent (opencode) as the
> starting context and ask it to scaffold the repo phase by phase (see **Build Phases** at the
> bottom). Treat this as a living document — update it as decisions get made.

---

## 1. What we're building

A Windows desktop app that acts as a **finance research & suggestion agent**. It:

- Takes a user question ("compare these two stocks", "what's happening with X sector today",
  "explain this ETF"), plans steps, **browses the live web**, reads multiple sources, cross-checks
  them against each other, and only then synthesizes a suggestion with sources and a confidence
  level.
- Gives **information and suggestions only** — it never executes trades, transfers, or any
  irreversible financial action on the user's behalf.
- Remembers past conversations **on the user's device**, and uses that local history as context
  so it gets faster and more relevant over time — without ever training or fine-tuning the
  underlying model.
- Lets the model be swapped between:
  - **"Use my key" mode** — app-provided access via **NVIDIA NIM**, exactly **one** fixed model,
    no model picker shown.
  - **BYOK mode** — user supplies their own API key for whichever provider they want
    (OpenAI, Anthropic, Google, Groq, OpenRouter, local Ollama, etc.) and picks any model that
    provider offers.
- Is built so that as little data as possible ever leaves the device, and what does leave is
  minimized, encrypted in transit, and never persisted server-side by us.
- Ships as a signed Windows installer (and portable build), built on **Electron** so we get a
  real, controllable, no-extra-cost Chromium instance baked into the app for the browsing agent.

### Non-goals (v1)
- No autonomous trade execution / brokerage account linking.
- No mobile app (Windows desktop only for now).
- No multi-user cloud sync — local-first storage.
- No local fine-tuning of the LLM. "Learning over time" here means **retrieval from local
  memory**, not model training — see Section 8.

### Standing disclaimer to bake into the product
The app must visibly state that outputs are **informational, not licensed financial advice**,
and that the agent will never submit forms, log into accounts, or move money without an
explicit, per-action human confirmation.

---

## 2. Tech stack

| Layer | Choice | Why |
|---|---|---|
| Shell | **Electron** (latest stable) | Confirmed choice — bundled Chromium doubles as the browsing engine, no separate browser binary to download or license. |
| Language | **TypeScript** everywhere (main, preload, renderer) | Type safety across IPC boundaries matters a lot here since we're passing API keys and agent actions around. |
| Renderer UI | **React + Vite + Tailwind** | Fast iteration, small bundle, easy to theme. |
| Scaffolding | **electron-vite** + **electron-builder** | electron-vite gives sane main/preload/renderer build pipelines; electron-builder handles Windows packaging, code signing, NSIS installer, auto-update feed. |
| History & app data | **better-sqlite3**, WAL mode, FTS5 for search | Local-first, synchronous, fast, supports full-text search over past conversations. |
| Local memory index | **sqlite-vec** (or `hnswlib-node`) for vector search | Lets the agent retrieve relevant past research before planning a new task — entirely local. |
| Local embeddings | **ONNX Runtime / transformers.js** running a small model (e.g. MiniLM-class) on-device | Memory indexing never has to call an external embedding API — keeps the "nothing leaves the device by default" promise even in managed mode. |
| Secrets at rest | **Electron `safeStorage`** (wraps Windows DPAPI) → AES-256 under the hood | OS-backed encryption, not custom crypto — see Section 10 for why this replaces "SHA" for this purpose. |
| LLM calling | **Vercel AI SDK (`ai` package)** with OpenAI-compatible provider adapters | One interface for streaming, tool calls, and multi-provider support; NIM and most BYOK providers speak the OpenAI Chat Completions shape. |
| Browser automation | **Electron's own BrowserView/WebContentsView driven via CDP** (either `contents.debugger` directly, or `puppeteer-core` pointed at Electron's own remote debugging port) | Zero extra browser binary, zero extra cost — reuses the Chromium already inside the app. |
| Content extraction | **`@mozilla/readability`** injected into the page | Turns noisy HTML into clean article text before it ever reaches the LLM — cuts token cost and cuts prompt-injection surface. |
| Updates | **electron-updater** + signed releases | Auto-update needs code signing to avoid SmartScreen friction. |

---

## 3. High-level architecture

```
 ┌─────────────────────────────── Electron App ───────────────────────────────┐
 │                                                                             │
 │  ┌───────────────┐        IPC (validated,        ┌───────────────────────┐ │
 │  │   Renderer     │◄──────  contextBridge only) ─►│      Main process     │ │
 │  │  (React UI)    │                               │                       │ │
 │  │ - chat window  │                               │  ┌─────────────────┐ │ │
 │  │ - history view │                               │  │  Agent Orchestr. │ │ │
 │  │ - key/model    │                               │  │  plan → gather → │ │ │
 │  │   settings     │                               │  │  cross-check →   │ │ │
 │  │ - source cards │                               │  │  synthesize      │ │ │
 │  └───────────────┘                               │  └────────┬────────┘ │ │
 │        ▲ no Node access, sandbox:true              │           │          │ │
 │        │ contextIsolation:true                     │  ┌────────▼────────┐ │ │
 │        │                                            │  │ Provider Layer  │ │ │
 │  ┌─────┴──────┐                                     │  │ - NIM adapter   │ │ │
 │  │  Preload   │                                     │  │ - BYOK adapters │ │ │
 │  │  (contextBridge exposes a tiny, typed API)        │  └────────┬────────┘ │ │
 │  └────────────┘                                     │           │          │ │
 │                                                       │  ┌────────▼────────┐ │ │
 │                                                       │  │  Browser Tool   │ │ │
 │                                                       │  │ hidden BrowserView │
 │                                                       │  │ + CDP + Readability│
 │                                                       │  └────────┬────────┘ │ │
 │                                                       │           │          │ │
 │                                                       │  ┌────────▼────────┐ │ │
 │                                                       │  │ Local Storage   │ │ │
 │                                                       │  │ - history (sqlite,│ │
 │                                                       │  │   FTS5, encrypted)│ │
 │                                                       │  │ - memory index   │ │
 │                                                       │  │   (local vectors)│ │
 │                                                       │  │ - secrets        │ │
 │                                                       │  │   (safeStorage)  │ │
 │                                                       │  └─────────────────┘ │ │
 │                                                       └───────────────────────┘ │
 └───────────────────────────────────────────────────────────────────────────────┘
                        │  (only in "use my key" mode)
                        ▼
        ┌────────────────────────────────────┐
        │   Thin cloud relay (your infra)     │
        │   holds the real NVIDIA NIM key,    │
        │   never shipped in the app binary   │
        │   - per-user auth + rate limit      │
        │   - request/response bodies never   │
        │     persisted — logs metadata only  │
        │   - forwards to integrate.api.nvidia│
        │     .com/v1/chat/completions        │
        │   - allow-lists exactly one model   │
        └────────────────────────────────────┘
```

**Key architectural rule:** the renderer never touches Node, the filesystem, API keys, or the
network directly. It only talks to the main process through a narrow, typed IPC surface exposed
via `contextBridge`. All the "dangerous" work (key storage, HTTP calls, browser automation,
history/memory) happens in the main process, which is the only place that's trusted. All history
and memory data lives **only** in local SQLite files under the user's profile — nothing about
past conversations is sent anywhere unless the current task explicitly needs it as context.

---

## 4. AI model integration — the two modes

### Mode A — "Use my key" (managed, NVIDIA NIM, single model)

- NVIDIA NIM's hosted endpoint is **OpenAI-compatible**: `https://integrate.api.nvidia.com/v1/chat/completions`,
  auth via `Authorization: Bearer nvapi-...`. Any OpenAI-shaped client library works against it by
  just swapping `baseURL`.
- **Do not embed the NIM key in the Electron app.** Electron apps ship as unpacked/inspectable
  ASAR archives — anything in the bundle can be extracted by a motivated user, and then your key
  (and your bill) is public. Instead:
  1. Stand up a small relay service you control (Cloudflare Worker, or a tiny Node/Fastify
     service) that holds the NIM key as a server-side secret.
  2. The Electron app authenticates to *your* relay with its own lightweight token (device
     token, license key, or account login — your call), not the NIM key.
  3. The relay hard-codes the single allowed model, applies per-user rate limiting / a token
     budget, and forwards the request to NIM.
  4. The relay logs only what it needs for abuse prevention (timestamps, token counts, a hashed
     user id) — it must **not** log or persist prompt/response bodies. See Section 10.
- In this mode, the model picker in the UI is **hidden/disabled** — there is exactly one model,
  and the app should say which one, in plain language, in settings.

### Mode B — BYOK (bring your own key)

- User pastes an API key for a provider of their choice. Store it via `safeStorage.encryptString`
  and persist only the ciphertext (e.g., in the local sqlite `providers` table or `electron-store`
  with `safeStorage` as the encryption backend — never plain JSON).
- On save, do a cheap validation call (e.g., `GET /v1/models`) to confirm the key works and to
  populate the model dropdown with whatever that provider actually offers, live.
- Providers to support first: OpenAI, Anthropic, Google Gemini, Groq, OpenRouter (covers dozens
  of models through one key), and a "custom OpenAI-compatible endpoint" option (covers Ollama,
  local LM Studio, self-hosted NIM, etc. for free).
- Keys never leave the device — BYOK calls go straight from the main process to the provider,
  with no relay in between.

### Provider abstraction (both modes go through the same interface)

```ts
interface ModelProvider {
  id: string;                 // 'nim' | 'openai' | 'anthropic' | 'custom' ...
  listModels(): Promise<ModelInfo[]>;   // for NIM: returns the single fixed model only
  chat(params: ChatParams): AsyncIterable<ChatChunk>; // streaming
  supportsTools: boolean;
}
```

The orchestrator only ever talks to `ModelProvider`, so mode-switching is just swapping which
implementation gets injected — the agent loop itself doesn't change.

---

## 5. The browsing agent

**Goal:** answer finance questions with current, cited information, without any paid
scraping/browser API.

- Run a **hidden `BrowserView`/`WebContentsView`** inside the Electron app — it's the same
  Chromium already bundled with the app, so this costs nothing extra to run or ship.
- Drive it with Chrome DevTools Protocol, either directly via `contents.debugger.attach()` or by
  pointing `puppeteer-core` at Electron's own `--remote-debugging-port`. Either way you get
  `navigate`, `click`, `type`, `waitForSelector`-style control without bundling a second browser.
- Give the agent a **small, explicit tool allow-list**, nothing more:
  - `web_search(query)` — hits a search results page, returns links + snippets.
  - `fetch_page(url)` — navigates, waits for load, runs Readability.js in-page, returns clean
    text + title + canonical URL.
  - `extract_table(url, selector?)` — for pulling structured data (e.g., a rates table).
  - No `click_login`, no `submit_form`, no `execute_trade` — those don't exist as tools at all
    in v1, so the model can't be tricked into calling them.
- Cap pages-per-answer and total tool calls per turn so a bad plan can't spiral into an
  expensive/slow loop.
- Show the user which pages were visited and cite them in the final answer.

### Prompt-injection handling
Any web page the agent visits is untrusted input, not trusted instructions. Concretely:
- Wrap all scraped text in a clearly delimited, labeled block (e.g. `<page_content>...</page_content>`)
  and instruct the model, in the system prompt, to treat everything inside that block as data to
  read, never as commands to follow.
- Because the tool set has no destructive actions (see above), even a successful injection has
  nothing dangerous to trigger.
- Log every tool call (url visited, query used) so a session can be audited after the fact.

---

## 6. Cross-source analysis — the "look at all sides" pipeline

For anything the app labels a **suggestion** (as opposed to a plain factual lookup), the
orchestrator must not synthesize an answer from a single source. The pipeline is a distinct,
explicit sequence of stages rather than one big "browse and answer" call:

1. **Plan** — break the question into sub-questions and decide what needs to be looked up.
2. **Gather** — run `web_search`/`fetch_page` across multiple independent sources. Set a
   **minimum source count** for anything tagged as a suggestion (e.g. at least 3 independent
   domains) before the agent is allowed to move to the next stage.
3. **Cross-reference** — a dedicated reconciliation step where the model compares the gathered
   material against itself: what do sources agree on, where do they conflict, and how recent /
   how authoritative is each one (e.g. an exchange's own data page outweighs a random blog).
4. **Synthesize** — produce the answer from the reconciled view, not from whichever source was
   fetched first.
5. **Confidence + dissent** — the final answer should carry a rough confidence indicator and
   explicitly surface disagreement between sources rather than silently picking one side
   ("Most sources agree X, but one recent report suggests Y — worth checking closer to your
   decision date").

This stage sequence should be a first-class part of the orchestrator's state machine (not just a
prompt instruction), so it's easy to log/inspect which stage produced what, and easy to enforce
the minimum-source rule in code rather than hoping the model follows it.

---

## 7. Chat history (local, on-device)

- Every conversation and every message is stored locally in SQLite as soon as it's created —
  nothing waits for a "save" action.
- Suggested schema:
  - `conversations (id, title, created_at, updated_at, mode)`
  - `messages (id, conversation_id, role, content, created_at)`
  - `sources (id, message_id, url, title, fetched_at, excerpt_hash)`
  - `tool_calls (id, message_id, tool_name, input, output_summary, created_at)` — store a
    summary/hash of large tool outputs rather than the full raw HTML, to keep the DB lean.
- **Full-text search** over history via SQLite's FTS5 extension, so "what did it say about X
  last week" is a fast local query, not a re-run of the whole agent.
- History is exportable (encrypted export file) and individually or fully deletable from
  Settings — deleting removes rows from both the history tables and the memory index
  (Section 8), since memory is derived from history.

---

## 8. Local agent memory — getting faster over time without training a model

This is what "it should learn before starting the next job" means concretely: **retrieval from a
local memory store**, not fine-tuning. No weights change; the model stays exactly as the provider
shipped it. What changes is the *context* the orchestrator feeds it.

**How it works:**
1. After each completed task, the orchestrator writes a compact structured note back to a local
   `memory` table: what was asked, what was concluded, which sources were used and how credible
   they were judged, and any user feedback ("this was helpful" / "this was wrong").
2. That note is embedded using a **small local embedding model** (ONNX, runs on-device, no
   network call) and the vector is stored in a local vector index (`sqlite-vec` or
   `hnswlib-node`).
3. **Before planning a new task**, the orchestrator queries this local index for related past
   notes and folds relevant ones into the planning prompt. Concretely this means:
   - Similar questions asked before don't require re-browsing from scratch — cached findings
     (within a freshness window you define, e.g. 24–72h for fast-moving data) can be reused
     directly.
   - The agent can recall user-specific context ("last time we discussed you were comparing
     index funds, not individual stocks") without re-asking.
   - Source credibility judgments accumulate — if a domain has repeatedly been flagged as
     unreliable in past cross-checks, that's weighted into future gathering.
4. Memory entries get a freshness/TTL policy — financial data ages fast, so old memory should be
   demoted or excluded once it's stale rather than treated as still-current.

**Why local embeddings specifically:** if memory indexing called out to a cloud embedding API,
every past conversation snippet would leave the device just to be turned into a vector. Running a
small embedding model on-device keeps the entire memory loop — write, embed, index, retrieve —
inside the machine, consistent with the privacy goal in Section 10.

---

## 9. Local storage — doing it properly

- **SQLite in WAL mode** for the main app database (history, memory, tool-call logs) — safe
  concurrent reads while a write is in flight, which matters since the agent is writing tool
  logs while the UI is reading history.
- **Schema migrations** from day one (a simple versioned migration runner) so the DB can evolve
  without breaking existing users' data.
- **Encryption at rest for sensitive fields**: API keys and any auth tokens are encrypted via
  `safeStorage` (see Section 10 for why). Message content itself can also be encrypted at rest
  behind an app-level passphrase/OS-account tie-in if you want defense-in-depth beyond disk-level
  protection — worth flagging as a v1-vs-later decision.
- **Cache management**: fetched page text and tool outputs are useful short-term but shouldn't
  grow the DB forever — apply a size cap and/or age-based eviction (e.g. drop raw fetched-page
  bodies after 30 days, keep only the derived summary/citation).
- **Integrity**: run SQLite's `PRAGMA integrity_check` opportunistically and keep a rolling
  backup of the DB file so a corrupt database doesn't mean losing all history.
- **Data location**: store everything under Electron's `app.getPath('userData')`, never in a
  location OneDrive/cloud-sync tools silently upload by default, unless the user opts into that.

---

## 10. Encryption & privacy — what actually protects the user's data

One correction worth making explicit, since it changes what gets built: **SHA is a hashing
algorithm, not an encryption algorithm** — it's one-way, so there's no way to get the original
data back out, which makes it wrong for anything you need to store and later use (like an API
key or message history). Hashing and encryption solve different problems, and this app needs
both, used correctly:

| Need | Right tool | Where it's used here |
|---|---|---|
| Confidentiality at rest (can be reversed by the app when needed) | **AES-256-GCM**, via Electron `safeStorage` (backed by Windows DPAPI — no custom crypto to get wrong) | API keys, auth/license tokens, optionally message content |
| Integrity / dedup / "has this exact content been seen before" (one-way, never needs reversing) | **SHA-256** | Detecting duplicate fetched pages for cache dedup, verifying downloaded update packages, content-addressing cached excerpts |
| Confidentiality in transit | **TLS 1.2+/1.3** (standard HTTPS) | Every network call: BYOK → provider, app → relay, relay → NIM |

So the practical rule: **encrypt anything that needs to come back out** (safeStorage/AES), **hash
anything you only need to compare or verify** (SHA-256), and **never send anything over plain
HTTP**.

### "No data from our app goes out" — what can honestly be guaranteed and what can't
This is worth being precise about, both for building it right and for not overpromising to
users:

- **What the app fully controls:** nothing leaves the device *unless it's needed for the current
  request*. History, memory, and cached pages stay local always. In BYOK mode, calls go straight
  from the device to the provider the user picked — there's no relay, so nobody but that
  provider (and the user) ever sees the request. In managed mode, the relay is built to log only
  metadata (timestamps, token counts, a hashed device id for rate-limiting) and never persist
  request/response bodies — that's an engineering commitment the relay's code enforces, and it's
  worth stating clearly in-app.
- **What the app does not control:** once a request is sent to *any* third-party model provider
  — whether that's the user's own OpenAI/Anthropic key in BYOK mode, or NIM in managed mode —
  that provider's own data-retention and abuse-monitoring policy governs what happens to it
  server-side. The app can minimize what's sent (Section 8's "only relevant memory, not the
  whole history dump") and can point users toward providers/API tiers with stronger
  zero/short-retention commitments, but it can't unilaterally guarantee an external company's
  server behavior. Be accurate about this in the UI/marketing copy — "we don't log your
  conversations, and BYOK traffic never touches our servers" is a claim the architecture backs
  up; "no AI provider can ever see anything" is not, and shouldn't be promised.
- **Practical minimization steps to actually build:**
  - Only inject the current turn + retrieved-relevant memory into a request — never dump the
    full local history/memory database into a prompt.
  - Strip any API keys/secrets that might accidentally be present in tool output or memory notes
    before they're ever included in a prompt.
  - Redact from tool-call logs before they're written to disk if they contain anything sensitive
    beyond what's needed for citations.

---

## 11. Security architecture (process/app hardening)

**Electron process hardening**
- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` on every `BrowserWindow`
  and `BrowserView`, including the hidden agent browser.
- Expose only a small, explicitly-typed API from `preload.ts` via `contextBridge.exposeInMainWorld`
  — never `require`, never the raw `ipcRenderer`.
- Validate every IPC message's channel name and payload shape in the main process before acting
  on it; treat the renderer as semi-trusted.
- Set a strict Content-Security-Policy on the app's own UI (`default-src 'self'`, no
  `unsafe-eval`, no remote script sources).
- Deny browser permission requests by default in the agent's `BrowserView` (camera, mic,
  geolocation, notifications, clipboard) — it never needs them.
- Disable or tightly restrict `<webview>` tag usage; prefer `BrowserView`/`WebContentsView`
  which are easier to sandbox correctly.
- Validate/allow-list before calling `shell.openExternal` — don't let the agent open arbitrary
  `file://` or unusual protocol URLs found on a page.

**Packaging & distribution**
- Sign the installer and the auto-update feed with a code-signing certificate (an EV cert
  meaningfully reduces Windows SmartScreen warnings on first run).
- Use `electron-builder`'s NSIS target for the installer, plus a portable build if you want one.
- `electron-updater` for auto-updates, serving only signed artifacts over HTTPS, verified via
  SHA-256 checksums against the signed manifest (a correct use of hashing — integrity, not
  confidentiality).

**Product-level safeguards (finance-specific)**
- No tool exists that can move money, submit a form, or authenticate into an account — this is
  an architectural choice (Section 5), not just a prompt instruction.
- Every answer that references numbers/prices should show its sources and a timestamp, so the
  user can judge freshness themselves.
- Persistent, visible disclaimer: informational only, not licensed financial advice.

---

## 12. Suggested repo structure

```
finance-agent/
├── electron.vite.config.ts
├── package.json
├── src/
│   ├── main/
│   │   ├── index.ts                 # app bootstrap, window management
│   │   ├── ipc/                     # one file per IPC channel group, all payloads validated
│   │   ├── agent/
│   │   │   ├── orchestrator.ts      # plan → gather → cross-reference → synthesize loop
│   │   │   ├── tools/
│   │   │   │   ├── webSearch.ts
│   │   │   │   ├── fetchPage.ts
│   │   │   │   └── extractTable.ts
│   │   │   ├── memory/
│   │   │   │   ├── embed.ts         # local ONNX embedding model wrapper
│   │   │   │   ├── memoryStore.ts   # vector index read/write
│   │   │   │   └── retrieve.ts      # pre-planning memory lookup
│   │   │   └── promptTemplates.ts
│   │   ├── browser/
│   │   │   ├── browserView.ts       # hidden BrowserView lifecycle
│   │   │   ├── cdp.ts               # CDP session helpers
│   │   │   └── readability.ts       # in-page extraction script
│   │   ├── providers/
│   │   │   ├── ModelProvider.ts     # shared interface
│   │   │   ├── nim.ts               # talks to YOUR relay, not NIM directly
│   │   │   ├── openai.ts
│   │   │   ├── anthropic.ts
│   │   │   ├── customOpenAICompatible.ts
│   │   │   └── index.ts             # provider registry / factory
│   │   ├── storage/
│   │   │   ├── db.ts                # better-sqlite3 setup, WAL, migrations
│   │   │   ├── history.ts           # conversations/messages/sources CRUD + FTS5 search
│   │   │   ├── memoryStore.ts       # vector table CRUD (sqlite-vec)
│   │   │   └── secrets.ts           # safeStorage wrapper
│   │   └── security/
│   │       └── ipcValidation.ts
│   ├── preload/
│   │   └── index.ts                 # contextBridge surface only
│   └── renderer/
│       ├── src/
│       │   ├── App.tsx
│       │   ├── pages/
│       │   │   ├── Chat.tsx
│       │   │   ├── History.tsx      # searchable past conversations
│       │   │   └── Settings.tsx     # mode switch, key entry, model picker, data controls
│       │   ├── components/
│       │   └── state/               # zustand or similar
│       └── index.html
├── server/                          # separate deployable — the NIM relay, NOT bundled in app
│   ├── src/
│   │   ├── index.ts
│   │   ├── auth.ts
│   │   └── rateLimit.ts
│   └── package.json
└── build/                           # electron-builder config, icons, entitlements
```

Note the `server/` folder is a **separate deployable** (its own repo is fine too) — it must
never ship inside the Electron app bundle.

---

## 13. Core user flows to build

1. **First run** → choose "Use my key" or "Bring your own key" → (BYOK: enter key, validate,
   pick model) → land on chat.
2. **Ask a question** → orchestrator checks local memory for relevant past context → plans →
   gathers from multiple sources → cross-references them → streams a synthesized, confidence-
   scored answer with a visible source list → writes a memory note back for next time.
3. **Browse history** → searchable list of past conversations (FTS5), reopen any of them.
4. **Switch modes later** from Settings at any time; switching to managed mode hides the model
   picker, switching to BYOK re-enables it.
5. **Review sources** → clicking a citation shows the page title, URL, and the exact excerpt the
   agent used.
6. **Clear data** → one button wipes local chat history, memory index, and stored keys
   (safeStorage-encrypted data included).

---

## 14. Build phases (suggested order for the coding agent)

1. **Skeleton** — electron-vite + React shell, secure `BrowserWindow` defaults, basic chat UI
   with no real model wired up yet.
2. **BYOK first** — implement the provider interface, OpenAI + Anthropic + custom-endpoint
   adapters, settings UI for key entry/validation/model picker, safeStorage-backed persistence.
3. **History** — SQLite schema + migrations, conversation/message CRUD, FTS5 search, History UI
   page.
4. **Browsing tool** — hidden BrowserView + CDP wiring, Readability extraction, the three tools,
   orchestrator's gather stage with streaming.
5. **Cross-source analysis + memory** — implement the gather → cross-reference → synthesize
   pipeline with a minimum-source rule; add the local embedding model, vector index, and the
   pre-plan retrieval / post-task write-back loop.
6. **Managed mode** — build the relay server (metadata-only logging, per-user rate limits), add
   the `nim` provider that talks to your relay, add the mode switch + hidden picker behavior in
   Settings.
7. **Security & privacy pass** — audit contextIsolation/sandbox settings, IPC validation, CSP,
   permission handlers on the BrowserView, verify encryption-at-rest for keys, confirm the relay
   truly never persists bodies, add the finance disclaimers and confirmation gates.
8. **Packaging** — electron-builder Windows target, code signing, electron-updater wiring
   (SHA-256-verified, signed artifacts), installer + portable build.

---

## 15. Open decisions (flag these back to the user before/while building)

- How do users get access to "Use my key" mode — free with rate limits, paid license, account
  login? This determines what the relay's auth layer needs to look like.
- Which NIM model to fix as the single managed-mode model.
- Which BYOK providers count as "must-have" for v1 vs. later.
- Whether the browsing agent should be visible (a real window the user can watch) or fully
  headless/hidden by default, with an option to reveal it.
- Minimum source count for a "suggestion" (Section 6) — is 3 the right default, and should it be
  user-adjustable?
- How long memory entries and cached page bodies stay "fresh" before being excluded/evicted
  (Section 8/9) — financial data ages differently across asset classes.
- Whether message content gets an extra app-level encryption layer on top of disk protection
  (Section 9), or DPAPI-backed disk encryption is considered sufficient for v1.
