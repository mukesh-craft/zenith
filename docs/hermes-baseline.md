# Phase 0 baseline — Rig agent reliability (pre-Hermes)

Recorded 2026-12-07 from live Zenith sessions on branch tauri-migration
(HEAD pre-migration: 690c202). This is the bar Hermes must beat.

## Test-suite baseline

- cargo test: 51 passed / 5 ignored (real-Ollama gated)
- frontend (vitest): 22 passed; typecheck clean
- ZenithFinanceBench: 107 questions in src-tauri/assets/benchmark_questions.json

## Observed failure modes (live sessions)

1. **Composition freeze (10+ min):** model finished research, then froze
   after emitting only the answer heading while hand-copying 300-char
   Google News redirect URLs demanded by the citation prompt. User saw a
   static heading for 5+ minutes; no completion, no error.
2. **Narration-only endings:** model emits progress text ("Let me fetch…")
   instead of an answer after tools ran; required evidence-digest forced
   synthesis to recover.
3. **Leaked tool markup:** models emit literal <tool_call> markup as text;
   had to be stripped at stream, backend, and renderer layers.
4. **Stream death on free tiers:** provider streams die silently mid-turn;
   required drop-stream-before-followup + salvage machinery.
5. **Direct-path starvation:** fixed token caps (512/1024) on direct
   completions starved reasoning models (hidden thinking consumes budget,
   content returns empty). Harness probes measured this: current prompt
   averaged 1.6/50 (most calls empty), candidate 0/50 — verdicts carried
   no signal until caps were removed and order alternated.
6. **Small-model loops:** tiny models looped 10 minutes on simple questions
   before stuck-detection + evidence salvage existed.
7. **Rate-limit ordering bias:** candidate prompt always evaluated second
   into exhausted rate budgets, scoring 0 regardless of quality.

## Latency reference (qualitative, not instrumented)

- Healthy Rig turns: first token in seconds; research turns dominated by
  tool round-trips (quote/news/fetch), each provider-dependent.
- Pathological turns: unbounded (freeze class above) until salvage fired.

## Acceptance gate for Hermes (must pass all)

- Complete streamed answers on research prompts (no freeze class)
- No lost/duplicated/out-of-order UI events
- Cancel + resume of sessions without history corruption
- No duplicate financial writes (idempotency)
- Every protected operation passes Rust authorization
- Context overflow handled without silent loss of critical context
- Provider failure degrades gracefully (Rig fallback or clean error)
- Benchmark parity vs Rig on ZenithFinanceBench

