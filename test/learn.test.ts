// Tests for the learning loop (ADR 0008): analyzeEvents + formatReport.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadDataset } from "../src/data.ts";
import { getObject } from "../src/tools.ts";
import { analyzeEvents, formatReport } from "../src/learn.ts";
import type { ToolEvent } from "../src/eventlog.ts";

const ds = loadDataset();
const ev = (over: Partial<ToolEvent>): ToolEvent =>
  ({ ts: "2026-12-06T00:00:00Z", edition: ds.edition, tool: "list_objects", args: {}, outcome: "ok", ms: 2, ...over });

function validFills() {
  return {
    persona: getObject(ds, "audience").example!,
    situation: "they first sign in",
    situational_goal: getObject(ds, "goal").example!,
    value_or_consequence: "they are oriented",
  };
}

// The replay counters must partition the refused count, with nothing lost or double-counted.
function refusedTotal(r: ReturnType<typeof analyzeEvents>): number {
  const rp = r.assemble.replay;
  return rp.reproducedWithSlots + rp.reproducedNoSlot + rp.reproducedAsPass + rp.skippedOtherEdition + rp.skippedError;
}

test("totals: counts by tool and by outcome", () => {
  const r = analyzeEvents([
    ev({ tool: "list_objects", outcome: "ok" }),
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "rejected" }),
    ev({ tool: "get_object", args: { slug: "nope" }, outcome: "error" }),
  ], ds);
  assert.equal(r.totals.events, 3);
  assert.equal(r.totals.byTool["validate"], 1);
  assert.equal(r.totals.byOutcome["ok"], 1);
  assert.equal(r.totals.byOutcome["rejected"], 1);
  assert.equal(r.totals.byOutcome["error"], 1);
});

test("validate: objects ranked by how often their drafts are rejected", () => {
  const r = analyzeEvents([
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "rejected" }),
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "rejected" }),
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "ok" }),
    ev({ tool: "validate", args: { slug: "audience" }, outcome: "rejected" }),
  ], ds);
  assert.equal(r.validate.bySlug[0].slug, "goal");
  assert.equal(r.validate.bySlug[0].rejected, 2);
  assert.equal(r.validate.bySlug[0].calls, 3);
});

test("validate: denominator counts only verdicts, not errored calls", () => {
  const r = analyzeEvents([
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "rejected" }),
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "ok" }),
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "error" }),         // a typo'd/thrown call
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "not-applicable" }), // no formula to check
  ], ds);
  // calls is 2 (ok + rejected), not 4: the rejection rate is not diluted by non-verdicts.
  assert.equal(r.validate.bySlug[0].calls, 2);
  assert.equal(r.validate.bySlug[0].rejected, 1);
});

test("assemble REPLAY: a refused assemble's failing slot is recovered from the args", () => {
  const fills = { ...validFills(), situational_goal: "wing it" }; // fails the goal formula
  const r = analyzeEvents([
    ev({ tool: "assemble", args: { deliverable: "user-story", fills }, outcome: "rejected" }),
  ], ds);
  assert.equal(r.assemble.replay.reproducedWithSlots, 1);
  assert.equal(r.assemble.byDeliverable[0].refused, 1);
  assert.ok(r.assemble.refusedSlots.some((s) => s.slot === "situational_goal"),
    "replay should identify situational_goal as the failing slot");
  assert.equal(refusedTotal(r), 1, "replay counters partition the refused count");
});

test("assemble REPLAY is skipped for a foreign edition (no guessing against changed data)", () => {
  const fills = { ...validFills(), situational_goal: "wing it" };
  const r = analyzeEvents([
    ev({ tool: "assemble", args: { deliverable: "user-story", fills }, outcome: "rejected", edition: "some-old-edition" }),
  ], ds);
  assert.equal(r.assemble.replay.skippedOtherEdition, 1);
  assert.equal(r.assemble.replay.reproducedWithSlots, 0);
  assert.equal(r.assemble.refusedSlots.length, 0, "no slot tallied from an un-replayable event");
  assert.equal(refusedTotal(r), 1);
});

test("assemble REPLAY counts an unresolvable arg as skipped, never crashes", () => {
  const r = analyzeEvents([
    ev({ tool: "assemble", args: { deliverable: "no-such-deliverable", fills: {} }, outcome: "rejected" }),
  ], ds);
  assert.equal(r.assemble.replay.skippedError, 1);
  assert.equal(r.assemble.replay.reproducedWithSlots, 0);
  assert.equal(refusedTotal(r), 1);
});

test("assemble REPLAY: a refusal with no per-slot cause is its own bucket, not a slot tally", () => {
  // An unknown slot supplied: assemble refuses but names no failing recipe slot.
  const r = analyzeEvents([
    ev({ tool: "assemble", args: { deliverable: "user-story", fills: { not_a_real_slot: "x" } }, outcome: "rejected" }),
  ], ds);
  assert.equal(r.assemble.replay.reproducedWithSlots + r.assemble.replay.reproducedNoSlot, 1,
    "the refusal is reproduced, in exactly one of the two reproduced buckets");
  assert.equal(refusedTotal(r), 1);
});

test("assemble REPLAY: a refusal that now passes is flagged as divergence, not a match", () => {
  // Same edition label but valid fills: assemble would succeed now. This signals the data
  // changed under a constant edition string, so it is counted as reproducedAsPass.
  const r = analyzeEvents([
    ev({ tool: "assemble", args: { deliverable: "user-story", fills: validFills() }, outcome: "rejected" }),
  ], ds);
  assert.equal(r.assemble.replay.reproducedAsPass, 1);
  assert.equal(r.assemble.replay.reproducedWithSlots, 0);
  assert.equal(r.assemble.refusedSlots.length, 0);
  assert.equal(refusedTotal(r), 1);
});

test("malformed events are skipped and counted, never crash the report", () => {
  const r = analyzeEvents([
    null as unknown as ToolEvent,
    { } as ToolEvent,
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "rejected", ms: Number.NaN }),
    ev({ tool: "list_objects", outcome: "ok" }),
  ], ds);
  assert.equal(r.totals.malformed, 3);
  assert.equal(r.totals.byTool["list_objects"], 1);
  assert.equal(r.totals.byTool["validate"] ?? 0, 0, "the NaN-latency validate line was skipped");
});

test("a hostile key in the args cannot corrupt the tally (no prototype pollution)", () => {
  const r = analyzeEvents([
    ev({ tool: "validate", args: { slug: "constructor" }, outcome: "rejected" }),
    ev({ tool: "validate", args: { slug: "toString" }, outcome: "rejected" }),
  ], ds);
  const ctor = r.validate.bySlug.find((x) => x.slug === "constructor");
  assert.ok(ctor, "the constructor row exists");
  assert.equal(ctor!.calls, 1);
  assert.equal(ctor!.rejected, 1); // a number, not a concatenated function source
  assert.equal(typeof ctor!.rejected, "number");
});

test("formatReport renders the key sections", () => {
  const text = formatReport(analyzeEvents([
    ev({ tool: "validate", args: { slug: "goal" }, outcome: "rejected" }),
  ], ds));
  assert.match(text, /By outcome:/);
  assert.match(text, /drafts rejected per object/);
  assert.match(text, /latency \(ms\)/);
});
