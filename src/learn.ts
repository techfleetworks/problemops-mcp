// The learning loop (ADR 0008): turn the event log into the answers it was built to
// give. analyzeEvents and formatReport are pure (unit-tested); the CLI at the bottom
// reads the log and the dataset and prints. Two tiers kept apart: counts read straight
// from the recorded facts, and the failed-slot detail replayed from the args (ADR 0005
// stored observed facts, not derived detail, so the detail is recomputed here).

import { pathToFileURL } from "node:url";
import { loadDataset, type Dataset } from "./data.ts";
import { readEvents, DEFAULT_EVENT_LOG, type ToolEvent } from "./eventlog.ts";
import { assemble } from "./tools.ts";

export type Report = {
  totals: { events: number; malformed: number; byTool: Record<string, number>; byOutcome: Record<string, number> };
  editions: string[];
  validate: { bySlug: Array<{ slug: string; calls: number; rejected: number }> };
  assemble: {
    byDeliverable: Array<{ deliverable: string; calls: number; refused: number }>;
    refusedSlots: Array<{ slot: string; count: number }>;
    // The replay outcomes of refused assembles. They partition the refused count:
    // reproducedWithSlots + reproducedNoSlot + reproducedAsPass + skippedOtherEdition
    // + skippedError === (sum of assemble.byDeliverable.refused).
    replay: {
      reproducedWithSlots: number;   // refusal reproduced, a failing slot tallied
      reproducedNoSlot: number;      // refusal reproduced but no per-slot cause (e.g. unknown slot supplied)
      reproducedAsPass: number;      // replay now PASSES — the data changed under the same edition label
      skippedOtherEdition: number;   // logged under a different edition, not replayed
      skippedError: number;          // args no longer resolve (e.g. a slug removed since)
    };
  };
  latency: Array<{ tool: string; count: number; avgMs: number; maxMs: number }>;
};

// Null-prototype maps: a hostile key from the logged args (e.g. a slug of "constructor"
// or "toString") must not resolve to an inherited Object member and corrupt the tally.
function counts(): Record<string, number> { return Object.create(null); }
function inc(m: Record<string, number>, k: string, by = 1): void { m[k] = (m[k] ?? 0) + by; }
function rankDesc<T>(rows: T[], by: (r: T) => number): T[] { return [...rows].sort((a, b) => by(b) - by(a)); }

// A verdict is an outcome that reflects the tool's own decision about the input. "error"
// (a thrown call, e.g. a typo'd slug) and "not-applicable" are not verdicts, so they do
// not belong in a rejection-rate denominator.
function isVerdict(outcome: string): boolean { return outcome === "ok" || outcome === "rejected"; }

export function analyzeEvents(events: ToolEvent[], ds: Dataset): Report {
  const byTool = counts();
  const byOutcome = counts();
  const editions = new Set<string>();
  let malformed = 0;

  // validate: verdicts + rejections per target slug
  const vCalls = counts();
  const vRejected = counts();
  // assemble: verdicts + refusals per deliverable, and replayed failing slots
  const aCalls = counts();
  const aRefused = counts();
  const refusedSlots = counts();
  const replay = { reproducedWithSlots: 0, reproducedNoSlot: 0, reproducedAsPass: 0, skippedOtherEdition: 0, skippedError: 0 };
  // latency
  const latCount = counts();
  const latSum = counts();
  const latMax = counts();

  for (const e of events) {
    // A bad or old line (readEvents parses JSON but does not shape-check) must be skipped
    // and counted, never crash the whole report or poison a bucket with "undefined"/NaN.
    if (!e || typeof e.tool !== "string" || typeof e.outcome !== "string"
          || typeof e.edition !== "string" || typeof e.ms !== "number" || Number.isNaN(e.ms)) {
      malformed++;
      continue;
    }

    inc(byTool, e.tool);
    inc(byOutcome, e.outcome);
    editions.add(e.edition);
    inc(latCount, e.tool);
    inc(latSum, e.tool, e.ms);
    latMax[e.tool] = Math.max(latMax[e.tool] ?? 0, e.ms);

    const args = (e.args ?? {}) as { slug?: string; deliverable?: string; fills?: Record<string, unknown> };

    if (e.tool === "validate" && typeof args.slug === "string" && isVerdict(e.outcome)) {
      inc(vCalls, args.slug);
      if (e.outcome === "rejected") inc(vRejected, args.slug);
    }

    if (e.tool === "assemble" && typeof args.deliverable === "string") {
      if (isVerdict(e.outcome)) inc(aCalls, args.deliverable);
      if (e.outcome === "rejected") {
        inc(aRefused, args.deliverable);
        // the failed SLOT is not stored (ADR 0005): replay to recover it, but only
        // against the edition the call ran under, else the ontology may have changed.
        if (e.edition !== ds.edition) { replay.skippedOtherEdition++; continue; }
        try {
          const r = assemble(ds, args.deliverable, (args.fills ?? {}) as Record<string, unknown>);
          if (!r.assembled) {
            const failed = r.slots.filter((s) => !s.ok);
            if (failed.length) { for (const s of failed) inc(refusedSlots, s.slotName); replay.reproducedWithSlots++; }
            else replay.reproducedNoSlot++; // refused with no per-slot cause (e.g. unknown slot supplied)
          } else {
            replay.reproducedAsPass++; // same edition label, but it assembles now: the data diverged
          }
        } catch { replay.skippedError++; }
      }
    }
  }

  const vSlugs = new Set([...Object.keys(vCalls), ...Object.keys(vRejected)]);
  const aDelivs = new Set([...Object.keys(aCalls), ...Object.keys(aRefused)]);

  return {
    totals: { events: events.length, malformed, byTool, byOutcome },
    editions: [...editions].sort(),
    validate: {
      bySlug: rankDesc([...vSlugs].map((slug) => ({ slug, calls: vCalls[slug] ?? 0, rejected: vRejected[slug] ?? 0 })), (r) => r.rejected),
    },
    assemble: {
      byDeliverable: rankDesc([...aDelivs].map((d) => ({ deliverable: d, calls: aCalls[d] ?? 0, refused: aRefused[d] ?? 0 })), (r) => r.refused),
      refusedSlots: rankDesc(Object.entries(refusedSlots).map(([slot, count]) => ({ slot, count })), (r) => r.count),
      replay,
    },
    latency: rankDesc(Object.keys(latCount).map((tool) => ({
      tool, count: latCount[tool], avgMs: Math.round((latSum[tool] / latCount[tool]) * 10) / 10, maxMs: latMax[tool],
    })), (r) => r.count),
  };
}

export function formatReport(r: Report): string {
  const L: string[] = [];
  L.push(`ProblemOps event-log report — ${r.totals.events} call(s), edition(s): ${r.editions.join(", ") || "none"}`);
  if (r.totals.malformed) L.push(`(${r.totals.malformed} malformed line(s) skipped)`);
  L.push("");
  L.push("By tool:    " + Object.entries(r.totals.byTool).map(([k, v]) => `${k}=${v}`).join(", "));
  L.push("By outcome: " + Object.entries(r.totals.byOutcome).map(([k, v]) => `${k}=${v}`).join(", "));
  L.push("");
  L.push("validate — drafts rejected per object, of verdicts (most-rejected first):");
  for (const row of r.validate.bySlug.filter((x) => x.calls > 0))
    L.push(`  ${row.slug}: ${row.rejected}/${row.calls} rejected`);
  L.push("");
  L.push("assemble — refusals per deliverable, of verdicts:");
  for (const row of r.assemble.byDeliverable.filter((x) => x.calls > 0))
    L.push(`  ${row.deliverable}: ${row.refused}/${row.calls} refused`);
  if (r.assemble.refusedSlots.length) {
    L.push("assemble — slots that caused a refusal (replayed, most first):");
    for (const row of r.assemble.refusedSlots) L.push(`  ${row.slot}: ${row.count}`);
  }
  const rp = r.assemble.replay;
  const refused = rp.reproducedWithSlots + rp.reproducedNoSlot + rp.reproducedAsPass + rp.skippedOtherEdition + rp.skippedError;
  L.push(`  (replay of ${refused} refusal(s): ${rp.reproducedWithSlots} with slot cause, ${rp.reproducedNoSlot} no per-slot cause, `
    + `${rp.reproducedAsPass} now pass (data diverged), ${rp.skippedOtherEdition} other-edition, ${rp.skippedError} unresolvable)`);
  L.push("");
  L.push("latency (ms) by tool:");
  for (const row of r.latency) L.push(`  ${row.tool}: n=${row.count} avg=${row.avgMs} max=${row.maxMs}`);
  return L.join("\n");
}

// CLI: read the event log and the dataset, print the report (--json for raw numbers).
function main() {
  const path = process.env.PROBLEMOPS_EVENT_LOG ?? DEFAULT_EVENT_LOG;
  const events = readEvents(path);
  const report = analyzeEvents(events, loadDataset());
  if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else console.log(formatReport(report));
}

// Run only when invoked directly (tsx src/learn.ts), never when a test imports the
// pure functions — so importing this module reads no file and prints nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (e) { console.error("learn: failed:", e); process.exit(1); }
}
