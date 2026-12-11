// The tool-call event record and the append-only sink seam (ADR 0005, extended by
// ADR 0009 for the Workers port).
//
// This module is deliberately runtime-independent: it imports nothing from node:fs,
// node:crypto, or any Workers binding, so both the Node file log (src/eventlog.ts)
// and the Workers KV sink (src/worker-eventlog.ts) can implement the same seam, and
// the transport-independent server (src/mcp.ts) can depend on the seam, never a
// concrete sink. One owner of "what an event is" and "what a sink promises".

export type ToolEvent = {
  ts: string;        // ISO 8601
  edition: string;
  tool: string;
  args: unknown;     // what the caller sent (see ADR 0005 honest limits: stored in full)
  outcome: string;   // observed result class produced by classifyOutcome in tools.ts
                     // ("ok" | "rejected" | "not-applicable" | "error"). A plain string
                     // keeps this persistence seam tool-agnostic.
  ms: number;        // wall-clock duration
};

// The append-only sink. Dumb persistence: it appends one event and knows nothing about
// tools. The contract every implementation must hold (ADR 0005):
//   - append MUST NOT throw and MUST NOT fail the caller's tool call. The call is
//     already complete; telemetry must never turn a good result into an error.
//   - a persistently unwritable sink reports the failure once, then stays silent, so a
//     broken sink can't spam the log channel on every call.
// append returns void (fire-and-forget) even where the underlying store is async: an
// implementation over an async store (KV, D1, a queue) starts the write without awaiting
// it and swallows its own failure, so the contract holds on every runtime.
export interface EventSink {
  append(e: ToolEvent): void;
}

// The read side of the log, the counterpart to EventSink (ADR 0010). The learning-loop
// tool (src/learn-core.ts analytics, exposed over MCP) reads the whole log back through
// this seam, so the transport-independent server depends on the seam, never a concrete
// store: the Node file log and the Workers KV namespace each supply a reader.
//   - read is per-record best-effort: a malformed or missing individual record is skipped,
//     never thrown, so one bad line can't fail the whole analysis. A failure of the store
//     itself (an unreadable file, a KV list/get that rejects) does propagate — the caller
//     (the learn tool) records it as an error rather than reporting half a log as whole.
//   - it is async (the KV store is async); the Node file reader resolves synchronously.
//   - order is not promised (KV list is roughly chronological, not exact); the analytics
//     over the events do not depend on order.
export interface EventSource {
  read(): Promise<ToolEvent[]>;
}
