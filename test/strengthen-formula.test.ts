// Discriminating test for the strengthened checkFormula (ADR 0011): order (R2),
// multiplicity (R1), and no-unfilled-placeholder (R3). The old gate — distinct fixed
// phrase present once, any order — passed every draft below. These assertions fail if
// the check is neutralized (e.g. missingFixedPhrases made to return []), so the gate is
// proven non-vacuous, not just present (verifiable-quality-gates).

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadDataset } from "../src/data.ts";
import { validate, assemble } from "../src/tools.ts";
import { missingFixedPhrases, fixedPhrases } from "../scripts/lib/checkFormula.ts";

const ds = loadDataset();
const ok = (slug: string, text: string) => (validate(ds, slug, text) as any).ok === true;

// ---- R1: multiplicity — a one-link root must NOT stand in for the 5-why chain ----
test("R1 multiplicity: one-link root is rejected; the full five-link chain passes", () => {
  const oneLink =
    "X is a problem for Y because Z. The root of the problem is that W.";
  assert.equal(ok("root-of-the-problem", oneLink), false, "one link must fail");

  const fiveLinks =
    "Lacking required experience is a problem for new graduates because their applications are auto-rejected. " +
    "Being auto-rejected is a problem for new graduates because they never reach an interview. " +
    "Reaching no interviews is a problem for new graduates because they cannot start a career. " +
    "Not starting a career is a problem for new graduates because their debt keeps growing. " +
    "Growing debt is a problem for new graduates because their financial footing collapses. " +
    "The root of the problem is that new graduates' financial stability is put at risk.";
  assert.equal(ok("root-of-the-problem", fiveLinks), true, "five links must pass");

  // the formula itself depicts the link five times — extraction must preserve that
  const links = fixedPhrases(ds.objects.get("root-of-the-problem")!.formula!)
    .filter((f) => f === "is a problem for").length;
  assert.equal(links, 5, "formula must contribute five 'is a problem for' links");
});

// ---- R2: order — the fixed phrases must appear in the formula's sequence ----
test("R2 order: out-of-order story is rejected; in-order passes", () => {
  const reversed =
    "to solve because reasons, it matters. This is a meaningful problem for them anyway.";
  assert.equal(ok("story-of-the-problem", reversed), false, "reversed order must fail");

  const inOrder =
    "This is a meaningful problem for new graduates to solve because, in their words, " +
    "every silent rejection makes them question whether their degree was worth the debt.";
  assert.equal(ok("story-of-the-problem", inOrder), true, "in-order must pass");
});

// ---- R3: no unfilled placeholder ----
test("R3 placeholders: a draft with a leftover [slot] is rejected", () => {
  const withBracket =
    "The audience is described as [demographical segments] from downtown who commute and who want speed";
  const res = missingFixedPhrases(ds.objects.get("audience")!.formula!, withBracket);
  assert.ok(res.some((m) => m.includes("unfilled placeholder")), "leftover bracket must be reported");
  assert.equal(ok("audience", withBracket), false);

  const filled =
    "The audience is described as salaried adults 25 to 45 from downtown who commute and who want speed";
  assert.equal(ok("audience", filled), true, "the filled form must pass");
});

// ---- the real work still composes end to end under the strengthened gate ----
test("a conforming formal-problem-statement still assembles", () => {
  const r = assemble(ds, "formal-problem-statement", {
    root:
      "Lacking required experience is a problem for new graduates because their applications are auto-rejected. " +
      "Being auto-rejected is a problem for new graduates because they never reach an interview. " +
      "Reaching no interviews is a problem for new graduates because they cannot start a career. " +
      "Not starting a career is a problem for new graduates because their debt keeps growing. " +
      "Growing debt is a problem for new graduates because their financial footing collapses. " +
      "The root of the problem is that new graduates' financial stability is put at risk.",
    aspect:
      "Today, employers label jobs entry-level while requiring three to five years of experience, " +
      "leading to new graduates being screened out before anyone reads their application.",
    audience:
      "The audience is described as new college graduates aged 21 to 26 from across the country who carry student debt and who are applying for their first full-time role.",
    customer_experience:
      "This is a problem for new graduates when they reach the online application step and are filtered out within minutes for missing a years-of-experience threshold.",
    story:
      "This is a meaningful problem for new graduates to solve because, in their words, every silent rejection makes them question whether their degree was worth the debt they took on.",
  }) as any;
  assert.equal(r.assembled, true, r.assembled ? "" : `did not assemble: ${r.reason}`);
});

// ---- F1 regression (review finding): a bracket in a FREEFORM fill is caller content,
// not an unfilled slot. It must assemble, never throw a "compile bug". ----
test("F1: a bracketed freeform value assembles and does not throw", () => {
  const audience = ds.objects.get("audience")!.example!;
  const goal = ds.objects.get("goal")!.example!;
  let r: any, threw: unknown = null;
  try {
    r = assemble(ds, "user-story", {
      persona: audience,
      situational_goal: goal,
      situation: "they are stuck at the form [TBD]", // freeform, contains a bracket
      value_or_consequence: "they save time",
    });
  } catch (e) { threw = e; }
  assert.equal(threw, null, `must not throw: ${threw && (threw as Error).message}`);
  assert.equal(r.assembled, true, "freeform brackets are allowed caller content");
});

// ---- the atom path still catches a leftover bracket, as a structured refusal ----
test("an atom slot with a leftover bracket is refused (not thrown)", () => {
  const goal = ds.objects.get("goal")!.example!;
  let r: any, threw: unknown = null;
  try {
    r = assemble(ds, "user-story", {
      persona: "The audience is described as [demographical segments] from downtown who commute and who want speed",
      situational_goal: goal,
      situation: "they are at the counter",
      value_or_consequence: "they save time",
    });
  } catch (e) { threw = e; }
  assert.equal(threw, null, "a bad atom value is a refusal, never a throw");
  assert.equal(r.assembled, false);
  assert.ok(r.slots.some((s: any) => s.slotName === "persona" && !s.ok), "persona slot must be the failure");
});
