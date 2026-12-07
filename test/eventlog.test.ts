// Unit tests for the append-only event log (ADR 0005).

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog, readEvents, type ToolEvent } from "../src/eventlog.ts";

function tmpLog() {
  const dir = mkdtempSync(join(tmpdir(), "po-evt-"));
  return join(dir, "nested", "events.jsonl"); // nested dir is created on first append
}
const ev = (over: Partial<ToolEvent> = {}): ToolEvent => ({
  ts: new Date().toISOString(), edition: "test", tool: "get_object", args: { slug: "aspect" }, outcome: "ok", ms: 1, ...over,
});

test("append writes one JSONL line per event, in order, and readEvents round-trips", () => {
  const path = tmpLog();
  const log = new EventLog(path);
  log.append(ev({ tool: "list_objects", args: {} }));
  log.append(ev({ tool: "validate", args: { slug: "x", text: "y" }, outcome: "rejected" }));

  const lines = readFileSync(path, "utf-8").trimEnd().split("\n");
  assert.equal(lines.length, 2, "one line per event");

  const back = readEvents(path);
  assert.equal(back.length, 2);
  assert.equal(back[0].tool, "list_objects");
  assert.equal(back[1].tool, "validate");
  assert.equal(back[1].outcome, "rejected");
});

test("readEvents on a path that was never written returns []", () => {
  assert.deepEqual(readEvents(join(tmpdir(), "po-evt-does-not-exist", "nope.jsonl")), []);
});

test("readEvents reports and skips a malformed line rather than throwing", () => {
  const path = tmpLog();
  new EventLog(path).append(ev());         // one good line (also creates the dir)
  writeFileSync(path, readFileSync(path, "utf-8") + "{not json}\n");
  const back = readEvents(path);
  assert.equal(back.length, 1, "the good line survives; the bad one is skipped");
});

test("FAIL-SAFE: an un-writable path does not throw, reports once, then stays silent", () => {
  // make a FILE, then use it as if it were a directory: mkdirSync/appendFileSync fail.
  const dir = mkdtempSync(join(tmpdir(), "po-evt-"));
  const asFile = join(dir, "a-file");
  writeFileSync(asFile, "x");
  const log = new EventLog(join(asFile, "events.jsonl")); // parent is a file -> ENOTDIR
  const errSpy = mock.method(console, "error", () => {});
  try {
    assert.doesNotThrow(() => log.append(ev()), "append must swallow its own I/O failure");
    assert.equal(errSpy.mock.callCount(), 1, "the failure must be REPORTED to stderr (not silently swallowed)");
    log.append(ev());
    assert.equal(errSpy.mock.callCount(), 1, "a second failure must not re-spam stderr (one-time latch)");
  } finally {
    errSpy.mock.restore();
  }
});
