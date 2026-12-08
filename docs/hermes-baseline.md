# Phase 0 baseline — Rig agent reliability (pre-Hermes)

> **Historical record — superseded.** Recorded 2026-12-07 from live Zenith sessions
> on branch tauri-migration (HEAD pre-migration: 690c202), when the agent ran on Rig.
> Rig has since been **removed** and Hermes shipped as the primary runtime. Keep this
> file as the failure-mode catalogue that shaped the Hermes design; do not treat its
> numbers or its "Rig fallback" gate item as current state. Current verified numbers
> are in the next section (2026-12-08).

## Test-suite baseline

Rig era (2026-12-07, historical):

- cargo test: 51 passed / 5 ignored (real-Ollama gated)
- frontend (vitest): 22 passed; typecheck clean
- ZenithFinanceBench: 107 questions in src-tauri/assets/benchmark_questions.json

Current (verified 2026-12-08):

- cargo test: **69 passed / 3 ignored** (real-Ollama gated; Ollama not installed on
  the dev machine, so gated tests skip)
- frontend (vitest): **7 passed across 2 files** (the Rig-era count of 22 included
  Electron-main tests that were deleted with Electron)
- ZenithFinanceBench: still 107 questions, graded on the labelled model

Historical bench parity at Hermes cutover (small samples, directional only):
Rig 48.8% vs Hermes 50.6% (N=10); Hermes smoke run 51.6% (N=25).

## Observed failure modes (live Rig sessions) — and their status today

1. **Composition freeze (10+ min):** model finished research, then froze after
   emitting only the answer heading while hand-copying 300-char Google News redirect
   URLs demanded by the citation prompt. User saw a static heading for 5+ minutes;
   no completion, no error.
   *Status:* the in-process Hermes host transport plus evidence-based synthesis
   replaced this path; the app attaches source links itself and the model is
   instructed never to hand-copy URLs.
2. **Narration-only endings:** model emits progress text ("Let me fetch…") instead
   of an answer after tools ran; required evidence-digest forced synthesis to recover.
   *Status:* retained — backend + renderer strip narration paragraphs, with an
   evidence-summary fallback so a turn never ends on narration alone.
3. **Leaked tool markup:** models emit literal <tool_call> markup as text; had to be
   stripped at stream, backend, and renderer layers.
   *Status:* retained and extended (Harmony-style markers incl. spaced variants are
   stripped at all three layers).
4. **Stream death on free tiers:** provider streams die silently mid-turn; required
   drop-stream-before-followup + salvage machinery.
   *Status:* supervisor-side cancellation/salvage retained; provider failures now
   retry once on a configured backup provider/model, labelled in the chat footer.
5. **Direct-path starvation:** fixed token caps (512/1024) on direct completions
   starved reasoning models (hidden thinking consumes budget, content returns empty).
   Harness probes measured this: current prompt averaged 1.6/50 (most calls empty),
   candidate 0/50 — verdicts carried no signal until caps were removed and order
   alternated.
   *Status:* fixed — no Zenith-imposed caps; context/output budgets come from
   provider-reported windows, and unknown providers defer to the provider.
6. **Small-model loops:** tiny models looped 10 minutes on simple questions before
   stuck-detection + evidence salvage existed.
   *Status:* stuck detection and salvage live in the Rust host and remain active
   around the Hermes loop.
7. **Rate-limit ordering bias:** candidate prompt always evaluated second into
   exhausted rate budgets, scoring 0 regardless of quality.
   *Status:* Harness² probes judge fairly over at least the last 50 prompts/messages,
   failure-transparent.

## Latency reference (qualitative, not instrumented)

- Healthy Rig turns: first token in seconds; research turns dominated by tool
  round-trips (quote/news/fetch), each provider-dependent.
- Pathological turns: unbounded (freeze class above) until salvage fired.
- The Hermes host keeps the same shape: streaming first token quickly, research
  turns bounded by tool round-trips. No freeze class has been observed on the
  in-process transport since cutover.

## Acceptance gate for Hermes (original) — outcomes

- Complete streamed answers on research prompts (no freeze class) — **met** on the
  in-process host transport.
- No lost/duplicated/out-of-order UI events — **met** via ordered segment timeline
  persisted on messages.
- Cancel + resume of sessions without history corruption — **met** (real cancel path
  in both transports; cancelled turns skip distillation cleanly).
- No duplicate financial writes (idempotency) — **met** (120s host-side dedup).
- Every protected operation passes Rust authorization — **met** (MCP bridge enforces
  per-tool authorization and per-agent allow-lists at dispatch).
- Context overflow handled without silent loss of critical context — **met**
  (provider-reported windows; runtime compaction for long threads).
- Provider failure degrades gracefully (~~Rig fallback~~ or clean error) — **met as
  superseded**: Rig was removed; degradation is backup-provider retry or a clean,
  scrubbed error.
- Benchmark parity vs Rig on ZenithFinanceBench — **met directionally** at cutover
  (see small-sample numbers above).

Reproduce current counts:

```bash
cargo test --manifest-path src-tauri/Cargo.toml   # 69 passed / 3 ignored (2026-12-08)
npm test                                          # vitest: 7 passed, 2 files
```
