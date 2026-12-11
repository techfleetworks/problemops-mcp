# 10. Expose the learning loop as a read-only MCP tool

- Status: accepted
- Date: 2026-12-07
- Deciders: Morgan Denner

## Context

ADR 0008 built the learning loop as `analyzeEvents` + `formatReport` plus a `npm run learn`
CLI, and closed with: "Exposing the summary as an MCP tool is possible later but is not in
this slice." This is that slice. An agent connected to the server can read the ontology,
validate, and assemble, but to see the analytics it has to leave the protocol and run the
CLI on the box that holds the log. A `learn` tool lets the same agent (or an operator's
client) ask for the report over MCP.

The blocker was the read path. The event log has an append-only write seam — `EventSink`
(ADR 0005), with a Node file sink and a Workers KV sink (ADR 0009) — but no read seam. The
CLI reads with `readEvents` (a `node:fs` read of the local JSONL), which cannot run on
Workers and does not belong in the transport-independent server.

## Decision

Add a read seam and register one tool behind it.

**`EventSource` — the read counterpart to `EventSink`** (in `src/event.ts`, the
runtime-independent module). `read(): Promise<ToolEvent[]>` returns every recorded event,
best-effort (a malformed or missing record is skipped, never thrown), unordered. Two
implementations, one per runtime, matching the two sinks:
- `FileEventSource` (`src/eventlog.ts`) wraps `readEvents` over the same JSONL the
  `EventLog` writes — "how a JSONL log is read" keeps one owner.
- `KvEventSource` (`src/worker-eventlog.ts`) lists the `evt:` keys (paginating by cursor)
  and reads each value from the same KV namespace the `KvEventSink` writes to.

**The `learn` tool** is registered in the shared `createMcpServer` (ADR 0007), which now
takes an optional `source?: EventSource`. When a source is wired, the server exposes
`learn(format?: "text" | "json")`; when it is not, the tool is simply absent (no runtime
failure). The handler runs through the same `wrap` as every other tool, so the `learn` call
is itself recorded (ADR 0005). It reuses `analyzeEvents`/`formatReport` unchanged, so the
tool and the CLI can never disagree about what the numbers mean.

**Split the analytics from the CLI.** The pure functions moved from `src/learn.ts` to
`src/learn-core.ts`, which imports only the pure `assemble` and types — no `node:fs`,
`node:url`, `loadDataset`, or `readEvents`. This is the same split ADR 0009 made for the
dataset (`dataset-core.ts` vs `data.ts`): it is what lets `src/mcp.ts`, and therefore the
Workers bundle, import the analytics without dragging the Node filesystem in. `src/learn.ts`
keeps the CLI and re-exports the pure functions, so existing imports and `npm run learn` are
unchanged.

**Wiring.** The stdio and Node-HTTP entries build a `FileEventSource` over the same
`logPath` their `EventLog` uses (one owner of the path). The Workers entry builds a
`KvEventSource` over the bound `EVENTS` namespace when present; the binding type widened to
`KvPut & KvReader` so one namespace is both writer and reader.

## Consequences

- `learn` is available on every transport that has a log to read: stdio and Node HTTP
  always, Workers when the `EVENTS` KV is bound. An agent gets the same report the CLI
  prints, as text, or `format: "json"` for the structured numbers.
- Tests: the two sources read back what their sinks wrote (`FileEventSource` over a temp
  file; `KvEventSource` over a fake KV with cursor pagination and a malformed record
  skipped); the tool is present with a source and absent without one, over an in-memory
  transport; and a stdio end-to-end run calls `validate` then `learn` and sees the first
  call reflected in the report. The tool-list assertion in the server integration test adds
  `learn`.
- **Honest limits.** (1) It is read-only — it reports and changes nothing; acting on the
  insight stays a human decision (ADR 0008). (2) `KvEventSource` does one `get` per key and
  KV `list` is eventually consistent, so a very recent event may not appear and a large log
  is a slow read; `FileEventSource` reads the whole JSONL synchronously (`readFileSync`) on
  each call, which blocks the event loop while a large log is parsed — both are fine for an
  occasional operator query, not a hot path. A materialized summary would be the answer if
  that ever matters. (3) The read is per-record best-effort (a malformed or missing record
  is skipped), but a failure of the store itself propagates and the `learn` call is recorded
  as an error — it does not report a partial log as if it were whole. (4) The `learn` call
  records itself, so repeated calls show up in the tool's own counts (honest, not hidden).
