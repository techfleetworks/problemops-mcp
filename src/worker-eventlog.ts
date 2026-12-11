// The Workers-native event sink (ADR 0009): the edge analog of the Node file log
// (src/eventlog.ts). Workers has no filesystem, so appendFileSync cannot run there;
// this writes each event to a Cloudflare KV namespace instead, one key per event.
//
// It implements the same EventSink seam, so createMcpServer(ds, log) is unchanged: the
// server records calls through the seam and never learns which runtime it is on. The
// ADR 0005 contract holds here too — append never throws, never fails the tool call, and
// a persistently failing sink reports once per isolate, then stays silent.

import type { ToolEvent, EventSink, EventSource } from "./event.ts";

// Minimal structural slices of the Workers bindings used here, so this module builds
// and type-checks without a dependency on @cloudflare/workers-types. The real runtime
// objects (KVNamespace, ExecutionContext.waitUntil) satisfy these shapes.
export interface KvPut {
  put(key: string, value: string): Promise<unknown>;
}

// The read side of KV used by KvEventSource: list keys by prefix (paginated, cursor-based)
// and get a value. The real KVNamespace satisfies this too, so one binding is both the
// sink's writer and the source's reader.
export interface KvReader {
  list(options: { prefix: string; cursor?: string }): Promise<{ keys: { name: string }[]; list_complete: boolean; cursor?: string }>;
  get(key: string): Promise<string | null>;
}
export type WaitUntil = (promise: Promise<unknown>) => void;

// A reporter that reports the first failure to stderr, then stays silent — the ADR 0005
// anti-spam latch. The `warned` flag lives in the returned closure, so its SCOPE is
// whatever scope holds the closure: a module-level default (isolate scope) in production,
// or a fresh one per test. This is what makes "once per isolate" true even though a fresh
// KvEventSink is built per request — every per-request sink shares one isolate-scoped
// reporter by default.
export type WarnOnce = (err: unknown) => void;

export function makeWarnOnce(): WarnOnce {
  let warned = false;
  return (err) => {
    if (warned) return;
    warned = true;
    console.error(
      "event-log(kv): could not append event (further append failures this isolate are silent):",
      err,
    );
  };
}

// The isolate-scoped default reporter. Shared by every per-request KvEventSink in this
// isolate, so a persistently failing KV reports once per isolate, not once per request.
const warnOncePerIsolate: WarnOnce = makeWarnOnce();

export class KvEventSink implements EventSink {
  // waitUntil keeps the fire-and-forget write alive past the Response: without it, a
  // Worker cancels in-flight async work the moment the request returns, and the event
  // would be silently dropped. warn defaults to the isolate-scoped reporter; a test
  // injects its own so each case is isolated and the once-per-isolate contract can be
  // proven by sharing one reporter across several per-request sinks.
  constructor(
    private readonly kv: KvPut,
    private readonly waitUntil: WaitUntil,
    private readonly warn: WarnOnce = warnOncePerIsolate,
  ) {}

  append(e: ToolEvent): void {
    try {
      // Unique, time-ordered key: ISO timestamp + a random suffix. Every event gets its
      // own key, so KV's per-key write-rate limit never bites, and a later read path can
      // list by the "evt:" prefix to get events in rough chronological order.
      const key = `evt:${e.ts}:${randomSuffix()}`;
      // The KV put is started but never awaited by the caller. Its async rejection is
      // reported once via warn. The whole thing is handed to waitUntil, which keeps it
      // alive past the Response. Nothing here is awaited by — or can throw into — the
      // caller (ADR 0005).
      this.waitUntil(
        Promise.resolve(this.kv.put(key, JSON.stringify(e))).catch((err) => this.warn(err)),
      );
    } catch (err) {
      // A synchronous throw — from waitUntil, or from kv.put while its argument is being
      // evaluated (before Promise.resolve wraps it), or from JSON.stringify — is caught
      // here, so append can never turn a completed tool call into an error.
      this.warn(err);
    }
  }
}

// A sink that drops events. Used when no KV namespace is bound: telemetry is best-effort
// (ADR 0005), so a missing binding disables logging rather than failing requests.
export const NULL_EVENT_SINK: EventSink = { append() {} };

// The Workers read side of the log (ADR 0010): the edge analog of FileEventSource. It
// lists every "evt:" key (paginating by cursor) and reads each value back. A value that is
// missing (a key listed but since expired) or malformed is skipped, never thrown, so one
// bad record can't fail the whole analysis — the same best-effort read as the file source.
//
// Honest limits, stated: KV list is eventually consistent, so a very recent event may not
// appear yet, and this does one get() per key (fine for an occasional operator query, not a
// hot path). Analytics do not depend on exact ordering (ADR 0008 counts and replays).
export class KvEventSource implements EventSource {
  constructor(private readonly kv: KvReader) {}

  async read(): Promise<ToolEvent[]> {
    const out: ToolEvent[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.kv.list({ prefix: "evt:", cursor });
      for (const { name } of page.keys) {
        const value = await this.kv.get(name);
        if (value == null) continue; // listed but gone (expired between list and get)
        try { out.push(JSON.parse(value) as ToolEvent); }
        catch (err) { console.error(`event-log(kv): skipping malformed record ${name}:`, err); }
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return out;
  }
}

function randomSuffix(): string {
  // crypto.randomUUID is a Web Standard present on Workers and Node 20+. The fallback
  // keeps the sink working on any odd runtime without it (uniqueness is best-effort for
  // a telemetry key, not a security boundary).
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}
