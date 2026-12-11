# Architecture review — learning loop as a read-only MCP tool (ADR 0010)

- Date: 2026-12-07
- Change ref: branch `learn-tool` (off `main` after #10 merged)
- Reviewer: fresh-context subagent (did not write the change) + judge
- Standard: the four questions + ADRs 0005/0007/0008/0009/0010 + verifiable-quality-gates

## Scope

New/changed: `src/learn-core.ts` (new — pure analytics moved out of learn.ts), `src/learn.ts`
(reduced to CLI + re-export), `src/event.ts` (EventSource seam), `src/eventlog.ts`
(FileEventSource), `src/worker-eventlog.ts` (KvReader + KvEventSource), `src/mcp.ts` (learn
tool, async wrap, string-passthrough ok), `src/server.ts` / `src/http.ts` / `src/worker.ts`
(wire a source), `test/learn-tool.test.ts` + `test/event-source.test.ts` +
`test/worker-fsfree.test.ts` (new), `test/server.test.ts` (tool-list + end-to-end learn),
`docs/adr/0010` (new), `README.md`.

## Dependency grep battery (run by the reviewer)

- `rg -n "node:(fs|url|path|crypto)" src/` → value-import hits only in `data.ts`,
  `eventlog.ts`, `http.ts`, `learn.ts` — none of which are in the Workers value-import graph
  (`worker.ts → mcp.ts → learn-core.ts → tools.ts/event.ts`). `learn-core.ts` imports
  `type Dataset`/`type ToolEvent` (erased) + `assemble` (value); `tools.ts` value-imports
  only `checkFormula.ts`, which has no imports. Confirmed fs-free.
- `npm run typecheck` → exit 0. Focused tests → 14/14. Confirmed observed, not inferred.

## Matrix (file × question)

Q1 boundary · Q2 ownership · Q3 dependency · Q4 error-handling

| File | Q1 | Q2 | Q3 | Q4 |
|---|---|---|---|---|
| src/event.ts (EventSource) | cleared (seam only) | cleared (counterpart to EventSink) | cleared (type-only, runtime-independent) | F4 fixed (contract wording) |
| src/eventlog.ts (FileEventSource) | cleared | cleared (wraps readEvents, one owner) | cleared (Node-only, not in worker graph) | cleared (per-line skip) |
| src/worker-eventlog.ts (KvEventSource) | cleared | cleared (same KV as sink) | cleared (type-only import) | cleared (null→skip, parse err→report+skip; store error propagates) |
| src/learn-core.ts (moved analytics) | cleared (pure domain) | cleared (reuses real assemble + analyzeEvents; sole owner) | **cleared — the crux, grep-proven fs-free** | cleared (replay catch → skippedError, reported in output) |
| src/learn.ts (CLI + re-export) | cleared (thin CLI) | cleared (re-exports, no 2nd copy) | cleared (Node CLI, not in worker graph) | cleared (main catch) |
| src/mcp.ts (learn tool, async wrap, ok) | cleared (handler thin) | F2 fixed (comment) | cleared (imports learn-core, not learn) | cleared (async wrap preserves throw path) |
| src/server.ts / http.ts / worker.ts | cleared | cleared (one log path / one env.EVENTS → sink + source) | cleared | cleared (absent source when no binding) |
| test/*, README, ADR 0010 | cleared | cleared | cleared | cleared (covers malformed/missing/pagination/absent-source) |

## Findings and resolutions

- **F1 (med, dependency-direction):** the "Workers bundle imports no `node:*` as a value"
  invariant — which this change leans on by importing the analytics into `mcp.ts` — was
  enforced only by comments and an eventual `wrangler deploy` error, off the CI `check` path
  (`test/worker.test.ts` runs the worker *in Node*, where `node:fs` resolves, so a regression
  would merge green). **Resolved:** added `test/worker-fsfree.test.ts`, a fitness function
  that walks the value-import graph from `worker.ts` and fails on any `node:*` value import,
  plus a guard-the-guard asserting the scanner flags a planted `node:fs` import and spares the
  type-only form. Mutation-proven: planting `import { readFileSync } from "node:fs"` in
  `learn-core.ts` turns the gate red (and caught a real bug in the first scanner — a
  `[\s\S]*?` regex spanned an `export type` line and masked the violation; fixed with a
  line-anchored match). Wired into `npm run check` via the test glob.
- **F2 (low, doc):** `mcp.ts` comment said the analytics live in `src/learn.ts`; they moved to
  `src/learn-core.ts`. **Resolved:** comment corrected.
- **F3 (low, doc):** `event.ts` comment said "src/learn.ts analytics". **Resolved:** corrected
  to `src/learn-core.ts`.
- **F4 (low, error-handling wording):** the EventSource contract read "never thrown", but a
  failure of the store itself (an unreadable file, a KV list/get rejection) does propagate —
  which is correct (the learn call is then recorded as an error, not reported as a partial
  log). **Resolved:** the `event.ts` contract now says per-record best-effort with
  whole-store failure propagating; ADR 0010 adds the propagation note and the Node
  synchronous large-log read caveat.

## Cleared adversarially (not assumed)

- async `wrap` does not change sync-tool error behavior: a sync `fn()` throw still lands in
  the same `try`, records `error`, and re-throws a non-`ToolError`.
- the `ok` string-passthrough fires only for `learn` text — no other tool returns a string.
- `classifyOutcome("learn", …)` → `ok` for both the Report and the string; a throw → `error`.
- KvEventSource pagination terminates (`list_complete` or an undefined cursor), proven by the
  two-page fake-KV test; shape validation is not duplicated (both sources only `JSON.parse`;
  the semantic check lives once in `analyzeEvents`).
- the learn call records itself after the read, so it never appears in its own report.

## Gate result

`npm run typecheck` clean · `npm test` 96/96 · `npm run shacl` OK (1615 subjects) ·
`npm run verify:data` OK. The new fs-free guard is mutation-proven. No ontology or `data/`
change.

## Verdict

**PASS** — all four findings resolved; matrix complete, every cell cleared or n/a with evidence.

## Honest limits carried forward

Read-only (reports, changes nothing). `KvEventSource` is one `get` per key over an
eventually-consistent `list`, and `FileEventSource` reads the whole JSONL synchronously — both
fit an occasional operator query, not a hot path; a materialized summary is the answer if that
changes. The fs-free guard assumes single-line imports (the repo's style); a multi-line import
would need the matcher widened.
