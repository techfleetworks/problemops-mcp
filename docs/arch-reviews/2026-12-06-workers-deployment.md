# Architecture review — Cloudflare Workers deployment (ADR 0009)

- Date: 2026-12-06
- Change ref: branch `workers-port` (off `main`, PR #8 merged)
- Reviewer: fresh-context subagent (did not write the change) + judge
- Standard: the four questions + security + ADRs 0003/0005/0007/0009

## Scope

New: `src/dataset-core.ts` (fs-free Dataset shape + `buildDataset`), `src/event.ts`
(`ToolEvent` + `EventSink` seam), `src/worker-dataset.ts` (bundled-JSON loader),
`src/worker-eventlog.ts` (`KvEventSink`), `src/worker.ts` (Workers entry + auth/rate-
limit/body-size), `src/json-modules.d.ts`, `wrangler.jsonc`, `test/worker-dataset.test.ts`,
`test/worker-eventlog.test.ts`, `test/worker.test.ts`, `docs/adr/0009`.
Changed: `src/data.ts` (now a thin fs loader re-exporting the core), `src/eventlog.ts`
(`implements EventSink`, re-exports `ToolEvent`), `src/mcp.ts` (depends on `EventSink`),
`package.json`, `README.md`.

## Dependency grep battery (run)

- `rg 'node:(fs|path|crypto|url)' src` → node:fs/path/url only in `data.ts`, `eventlog.ts`,
  `http.ts`, `learn.ts`; node:crypto only in `http.ts` and `scripts/lib/compile-core.ts`.
  **None is in the Worker graph.** Traced: `worker.ts` → `mcp.ts` (imports `type Dataset`
  from data.ts — `import type`, erased), `worker-dataset.ts`, `worker-eventlog.ts`,
  `event.ts`. `mcp.ts` value-imports only `tools.ts` + `prompts.ts`; `tools.ts` value-
  imports only `checkFormula.ts` (no node:); `prompts.ts`/`closure.ts`/`types.ts` are
  type-only. So no node: builtin leaks into the Worker bundle as a value import — the ADR
  0009 "fs-free by construction, no nodejs_compat" claim is backed.
- Single-owner index build: `buildDataset` (dataset-core.ts) is the only index build; both
  `loadDataset` (data.ts) and `workerDataset` (worker-dataset.ts) extract the same
  `RawDataset` shape and call it. `test/worker-dataset.test.ts` asserts deep-equality of
  both adjacency maps for every slug. No second copy.
- `createMcpServer(ds, log)` call-shape unchanged: now typed to `EventSink`; stdio/http/
  worker all pass a sink (`src/mcp.ts:16`, `server.ts:12`, `http.ts:73`, `worker.ts`).

## Matrix (file × question)

Q1 boundary · Q2 ownership · Q3 dependency · Q4 error-handling (+ @security on worker.ts)

| File | Q1 | Q2 | Q3 | Q4 |
|---|---|---|---|---|
| src/dataset-core.ts | cleared | cleared (sole index-build owner) | cleared (type-only imports) | n/a |
| src/data.ts | cleared | cleared (re-exports core, one build) | cleared (fs isolated here) | cleared |
| src/event.ts | cleared (seam = one contract) | cleared | cleared (no node:, no bindings) | cleared (contract stated) |
| src/eventlog.ts | cleared | cleared | cleared | cleared |
| src/mcp.ts | cleared | cleared | cleared (`import type` Dataset, erased) | cleared |
| src/worker-dataset.ts | cleared | cleared (calls buildDataset, no 2nd build) | cleared (imports dataset-core, not data) | cleared |
| src/worker-eventlog.ts | cleared | cleared | cleared | **F1 fixed** (warn-once latch was per-instance) |
| src/worker.ts | cleared (auth/routing/transport in edge layer; tools unaware) | cleared (per-request server; injected sink) | cleared (fail-closed 500, no leak) | cleared |
| src/worker.ts @security | constant-time bearer (double-HMAC, Web Crypto; no length leak), fail-closed, 1 MiB body cap, optional rate-limit, optional DNS-rebind allowlist | — | — | — |
| tests, wrangler.jsonc, package.json, README, ADR 0009 | cleared (accurate; limits named) | — | — | — |

## Finding (found by the fresh-context reviewer, then fixed)

- **F1 (blocking) — KvEventSink's warn-once latch was per-instance, but the sink is built
  per request, so a persistently down KV would log on every request (not once per isolate,
  as ADR 0009/0005 claim).** The Node path holds the contract only because `EventLog` is
  constructed once at module scope; the port lost that. **Fix:** the warn-once latch is now
  an injected `WarnOnce` reporter (`makeWarnOnce()`) whose default is a module-level,
  isolate-scoped reporter shared by every per-request `KvEventSink`
  (`src/worker-eventlog.ts`). The reviewer also noted the original test only proved
  once-per-*instance*; added `WARN-ONCE PER ISOLATE` (five fresh sinks sharing one
  reporter → one `console.error`) which fails against a per-instance latch, plus a
  sync-throw-from-`put()` case. `npm run check` green after the fix (87 tests).

## Honest limits (not covered here)

- The reviewer did not execute `wrangler deploy`/`--dry-run` (no Cloudflare creds in the
  review environment); the bundle graph was checked statically and `npm run check` was run
  locally (green). A real `wrangler deploy --dry-run` should confirm the bundle before the
  first production deploy.
- `src/json-modules.d.ts` types any `*.json` import as `unknown` globally — safe today
  (only `worker-dataset.ts` imports JSON), slightly broad; left as-is (non-blocking).

## Verdict

PASS after F1 fixed. The full matrix is observed clean; the one blocking finding was
corrected and is covered by a test that detects its regression.
