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
