// The append-only tool-call event log (ADR 0005).
//
// Dumb persistence: it knows how to append one JSON object per line and read the
// lines back. It knows nothing about tools — src/server.ts builds each event and
// decides what to record. Writing telemetry here never touches the compiled data/
// files (ADR 0001/0003: the ontology read path stays read-only).

import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolEvent, EventSink, EventSource } from "./event.ts";

// Re-exported so existing callers keep importing the event type from here (ADR 0009
// moved its definition to the runtime-independent src/event.ts, but the import path
// stays stable).
export type { ToolEvent } from "./event.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_EVENT_LOG = join(HERE, "..", "logs", "events.jsonl");

// The Node filesystem sink: appends JSONL to a local file. One of two EventSink
// implementations (the other is the Workers KV sink, src/worker-eventlog.ts).
export class EventLog implements EventSink {
  private warned = false;
  constructor(private readonly path: string) {}

  // Append one event as a JSONL line. A write failure is reported to stderr and
  // then swallowed FOR THE CALLER on purpose (ADR 0005): the tool call is already
  // complete, and logging must never turn a good result into an error. The failure
  // is reported only once — a permanently unwritable path must not spam stderr (the
  // MCP log channel) on every call.
  append(e: ToolEvent): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, JSON.stringify(e) + "\n");
    } catch (err) {
      if (!this.warned) {
        this.warned = true;
        console.error(`event-log: could not append to ${this.path} (further append failures this session are silent):`, err);
      }
    }
  }
}

// The Node read side of the log (ADR 0010): the EventSource over the same JSONL file the
// EventLog writes. One of two EventSource implementations (the other is the Workers KV
// reader, src/worker-eventlog.ts). It wraps readEvents, so "how a JSONL log is read" has
// one owner.
export class FileEventSource implements EventSource {
  constructor(private readonly path: string) {}
  async read(): Promise<ToolEvent[]> { return readEvents(this.path); }
}

// Read the log back (used by FileEventSource and by tests). A malformed line is
// reported and skipped rather than failing the whole read.
export function readEvents(path: string): ToolEvent[] {
  if (!existsSync(path)) return [];
  const out: ToolEvent[] = [];
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as ToolEvent); }
    catch (err) { console.error(`event-log: skipping malformed line in ${path}:`, err); }
  }
  return out;
}
