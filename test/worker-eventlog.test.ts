// Tests for the Workers KV event sink (ADR 0009). It must hold the ADR 0005 contract on
// the edge: one KV write per event, the write kept alive via waitUntil, append never
// throws, and a persistently failing sink reports once then stays silent.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { KvEventSink, NULL_EVENT_SINK, makeWarnOnce, type KvPut } from "../src/worker-eventlog.ts";
import type { ToolEvent } from "../src/event.ts";

const ev = (over: Partial<ToolEvent> = {}): ToolEvent => ({
  ts: new Date().toISOString(), edition: "test", tool: "get_object", args: { slug: "aspect" }, outcome: "ok", ms: 1, ...over,
});

// A fake KV namespace that records writes, plus a waitUntil that collects the background
// promises so a test can await them (a real isolate keeps them alive past the response).
function fakeKv() {
  const writes: Array<{ key: string; value: string }> = [];
  const kv: KvPut = { put: async (key, value) => { writes.push({ key, value }); } };
  const pending: Promise<unknown>[] = [];
  const waitUntil = (p: Promise<unknown>) => { pending.push(p); };
  const settle = () => Promise.allSettled(pending);
  return { writes, kv, waitUntil, settle };
}

test("append writes one KV entry per event, through waitUntil, round-tripping the event JSON", async () => {
  const { writes, kv, waitUntil, settle } = fakeKv();
  const sink = new KvEventSink(kv, waitUntil);

  sink.append(ev({ tool: "list_objects", args: {} }));
  sink.append(ev({ tool: "validate", outcome: "rejected" }));
  await settle();

  assert.equal(writes.length, 2, "one KV write per event");
  const keys = writes.map((w) => w.key);
  assert.ok(keys.every((k) => k.startsWith("evt:")), "keys are time-ordered under the evt: prefix");
  assert.equal(new Set(keys).size, 2, "each event gets its own unique key (no per-key write-rate clash)");
  const back = JSON.parse(writes[1].value) as ToolEvent;
  assert.equal(back.tool, "validate");
  assert.equal(back.outcome, "rejected");
});

test("append is fire-and-forget: it returns void synchronously and does not block on the write", () => {
  const { waitUntil } = fakeKv();
  let resolved = false;
  const slowKv: KvPut = { put: () => new Promise<void>((r) => setTimeout(() => { resolved = true; r(); }, 50)) };
  const sink = new KvEventSink(slowKv, waitUntil);
  assert.equal(sink.append(ev()), undefined, "append returns void immediately");
  assert.equal(resolved, false, "the caller did not wait for the KV write");
});

test("FAIL-SAFE: an async KV put rejection does not throw, reports once, then stays silent", async () => {
  const pending: Promise<unknown>[] = [];
  const badKv: KvPut = { put: async () => { throw new Error("KV down"); } };
  const sink = new KvEventSink(badKv, (p) => pending.push(p), makeWarnOnce()); // fresh latch, isolated from other tests
  const errSpy = mock.method(console, "error", () => {});
  try {
    assert.doesNotThrow(() => sink.append(ev()), "append must swallow a write failure");
    assert.doesNotThrow(() => sink.append(ev()));
    await Promise.allSettled(pending);
    assert.equal(errSpy.mock.callCount(), 1, "the failure is REPORTED once (not silently swallowed, not re-spammed)");
  } finally {
    errSpy.mock.restore();
  }
});

test("FAIL-SAFE: a synchronous throw from kv.put is swallowed and reported", () => {
  const syncThrowKv: KvPut = { put: () => { throw new Error("put threw synchronously"); } };
  const { waitUntil } = fakeKv();
  const sink = new KvEventSink(syncThrowKv, waitUntil, makeWarnOnce());
  const errSpy = mock.method(console, "error", () => {});
  try {
    assert.doesNotThrow(() => sink.append(ev()), "a sync throw from put must not reach the caller");
    assert.equal(errSpy.mock.callCount(), 1, "reported once");
  } finally {
    errSpy.mock.restore();
  }
});

test("FAIL-SAFE: a synchronous throw from waitUntil is swallowed and reported once", () => {
  const throwingWaitUntil = () => { throw new Error("no waitUntil in this context"); };
  const { kv } = fakeKv();
  const sink = new KvEventSink(kv, throwingWaitUntil, makeWarnOnce());
  const errSpy = mock.method(console, "error", () => {});
  try {
    assert.doesNotThrow(() => sink.append(ev()), "a sync throw from waitUntil must not reach the caller");
    sink.append(ev());
    assert.equal(errSpy.mock.callCount(), 1, "reported once, then latched silent");
  } finally {
    errSpy.mock.restore();
  }
});

test("WARN-ONCE PER ISOLATE: a fresh per-request sink built each request still reports only once", async () => {
  // Reproduces real usage: src/worker.ts builds a NEW KvEventSink every request, so a
  // per-instance latch would reset and re-spam. The latch must be isolate-scoped — proven
  // here by sharing ONE reporter across several fresh sinks, as the isolate default does.
  const isolateWarn = makeWarnOnce();
  const badKv: KvPut = { put: async () => { throw new Error("KV down"); } };
  const pending: Promise<unknown>[] = [];
  const errSpy = mock.method(console, "error", () => {});
  try {
    for (let request = 0; request < 5; request++) {
      new KvEventSink(badKv, (p) => pending.push(p), isolateWarn).append(ev());
    }
    await Promise.allSettled(pending);
    assert.equal(errSpy.mock.callCount(), 1, "five failing requests, five fresh sinks, ONE report — the latch is per isolate, not per request");
  } finally {
    errSpy.mock.restore();
  }
});

test("NULL_EVENT_SINK drops events without throwing (telemetry disabled when no KV is bound)", () => {
  assert.doesNotThrow(() => NULL_EVENT_SINK.append(ev()));
});
