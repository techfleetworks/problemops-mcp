// The append-only tool-call event log (ADR 0005).
//
// Dumb persistence: it knows how to append one JSON object per line and read the
// lines back. It knows nothing about tools — src/server.ts builds each event and
// decides what to record. Writing telemetry here never touches the compiled data/
// files (ADR 0001/0003: the ontology read path stays read-only).

import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type ToolEvent = {
  ts: string;        // ISO 8601
  edition: string;
  tool: string;
  args: unknown;     // what the caller sent (see ADR 0005 honest limits: stored in full)
  outcome: string;   // observed result class; produced by classifyOutcome in tools.ts
                     // ("ok" | "rejected" | "not-applicable" | "error"). Kept a plain
                     // string here so this persistence layer stays tool-agnostic.
  ms: number;        // wall-clock duration
};

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_EVENT_LOG = join(HERE, "..", "logs", "events.jsonl");

export class EventLog {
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

// Read the log back (for tests and, later, the learning loop). A malformed line is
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
