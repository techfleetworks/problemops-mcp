// The read seam (ADR 0010): FileEventSource reads the JSONL the EventLog writes, and
// KvEventSource reads the KV the KvEventSink writes — both best-effort (skip malformed),
// the counterpart to the EventSink append tests.

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { EventLog, FileEventSource } from "../src/eventlog.ts";
import { KvEventSource, type KvReader } from "../src/worker-eventlog.ts";
import type { ToolEvent } from "../src/event.ts";

const ev = (over: Partial<ToolEvent>): ToolEvent =>
  ({ ts: "2026-12-07T00:00:00Z", edition: "v0.1.0-dev", tool: "list_objects", args: {}, outcome: "ok", ms: 1, ...over });

test("FileEventSource reads back what EventLog wrote", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "po-src-")), "events.jsonl");
  const log = new EventLog(path);
  log.append(ev({ tool: "validate", args: { slug: "goal" }, outcome: "rejected" }));
  log.append(ev({ tool: "list_objects" }));

  const events = await new FileEventSource(path).read();
  assert.equal(events.length, 2);
  assert.equal(events[0].tool, "validate");
  assert.equal(events[0].outcome, "rejected");
});

test("FileEventSource is empty (not an error) when the log does not exist yet", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "po-src-")), "never-written.jsonl");
  assert.deepEqual(await new FileEventSource(path).read(), []);
});

// A fake KV: paginates the listing across two pages and skips a value that went missing.
function fakeKv(records: Record<string, string | null>): KvReader {
  const names = Object.keys(records);
  return {
    async list({ cursor }) {
      // page 1: first key, not complete; page 2: the rest, complete.
      if (!cursor) return { keys: [{ name: names[0] }], list_complete: false, cursor: "c1" };
      return { keys: names.slice(1).map((name) => ({ name })), list_complete: true };
    },
    async get(key) { return records[key] ?? null; },
  };
}

test("KvEventSource lists across pages, reads values, and skips malformed/missing", async () => {
  const kv = fakeKv({
    "evt:a": JSON.stringify(ev({ tool: "assemble", args: { deliverable: "user-story" }, outcome: "rejected" })),
    "evt:b": "{ not valid json",                                  // malformed: skipped
    "evt:c": JSON.stringify(ev({ tool: "get_object", outcome: "ok" })),
    "evt:d": null,                                                // listed but gone: skipped
  });
  const events = await new KvEventSource(kv).read();
  assert.equal(events.length, 2, "two good records; the malformed and missing ones skipped");
  assert.deepEqual(events.map((e) => e.tool).sort(), ["assemble", "get_object"]);
});
