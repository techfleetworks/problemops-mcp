// Enforcement tools (ADR 0004): validate + assemble.
// Each test is a behavioral scenario (Given / When / Then in the name). Valid
// atom values are the fills-type's own `example`, which the compile step already
// proved conforms to that type's formula — so the test data cannot drift from
// the rules.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadDataset } from "../src/data.ts";
import { validate, assemble, getObject, ToolError } from "../src/tools.ts";
import { missingFixedPhrases } from "../scripts/lib/checkFormula.ts";

const ds = loadDataset();
const ex = (slug: string) => {
  const e = getObject(ds, slug).example;
  if (!e) throw new Error(`test fixture: ${slug} has no example`);
  return e;
};

// ---- validate ----

test("validate: a draft that reproduces the formula's fixed phrases passes", () => {
  const r = validate(ds, "formal-problem-statement", ex("formal-problem-statement"));
  assert.equal(r.applicable, true);
  assert.equal(r.applicable && r.ok, true);
});

test("validate: a draft missing a fixed phrase fails and names what is missing", () => {
  const r = validate(ds, "formal-problem-statement", "this text ignores the formula entirely");
  assert.equal(r.applicable, true);
  assert.equal(r.applicable && r.ok, false);
  if (r.applicable && !r.ok) assert.ok(r.missing.length > 0);
});

test("validate: an object with no formula reports not-applicable, never a false pass", () => {
  // find an object that carries no formula
  const noFormula = [...ds.objects.values()].find((o) => !o.formula);
  assert.ok(noFormula, "expected at least one formula-less object");
  const r = validate(ds, noFormula!.slug, "anything");
  assert.equal(r.applicable, false);
});

test("validate: an unknown slug is a ToolError (report, never fabricate)", () => {
  assert.throws(() => validate(ds, "no-such-object", "x"), ToolError);
});

// ---- assemble ----

// A valid fill set for user-story: atom slots get the fills-type example,
// freeform slots get any non-empty text.
function validUserStoryFills() {
  return {
    persona: ex("audience"),
    situation: "they open the dashboard for the first time",
    situational_goal: ex("goal"),
    value_or_consequence: "they are not lost",
  };
}

test("assemble: valid parts compose, and the fixed structure comes from the template", () => {
  const r = assemble(ds, "user-story", validUserStoryFills());
  assert.equal(r.assembled, true);
  if (r.assembled) {
    assert.ok(r.text.startsWith("As a "));
    assert.ok(r.text.includes(" so that "));
    // the deliverable's own formula is satisfied by construction
    assert.equal(missingFixedPhrases(getObject(ds, "user-story").formula!, r.text).length, 0);
    assert.ok(r.slots.every((s) => s.ok));
  }
});

test("assemble GUARD: a non-conformant atom fill refuses the whole assemble", () => {
  // situational_goal must conform to the goal formula; this bad value does not.
  const fills = { ...validUserStoryFills(), situational_goal: "just wing it" };
  const r = assemble(ds, "user-story", fills);
  assert.equal(r.assembled, false);
  if (!r.assembled) {
    const bad = r.slots.find((s) => s.slotName === "situational_goal");
    assert.ok(bad && bad.kind === "atom" && bad.ok === false && bad.missing.length > 0,
      "the failing atom slot must be reported with its missing phrases");
  }
});

test("assemble: an empty freeform slot refuses (freeform is required, just not formula-checked)", () => {
  const r = assemble(ds, "user-story", { ...validUserStoryFills(), situation: "   " });
  assert.equal(r.assembled, false);
  if (!r.assembled) {
    const bad = r.slots.find((s) => s.slotName === "situation");
    assert.ok(bad && bad.kind === "freeform" && bad.ok === false);
  }
});

test("assemble: a missing slot value refuses", () => {
  const fills: Record<string, unknown> = validUserStoryFills();
  delete fills.persona;
  const r = assemble(ds, "user-story", fills);
  assert.equal(r.assembled, false);
});

test("assemble: an unknown extra slot refuses (no glue may be injected)", () => {
  const r = assemble(ds, "user-story", { ...validUserStoryFills(), smuggled: "extra prose" });
  assert.equal(r.assembled, false);
  if (!r.assembled) assert.match(r.reason, /unknown slot/i);
});

test("assemble: a deliverable that composes no atoms reports so; unknown slug is a ToolError", () => {
  const node = assemble(ds, "aspect", {});          // 'aspect' has no recipe
  assert.equal(node.assembled, false);
  assert.throws(() => assemble(ds, "nope", {}), ToolError);
});

test("assemble: a fill value containing another slot's token is NOT re-substituted (single pass)", () => {
  // persona fill carries a literal "{situation}" token; it must survive verbatim,
  // not get replaced by the situation fill (F4 regression).
  const fills = { ...validUserStoryFills(), situation: "SITUATION_TEXT" };
  const r = assemble(ds, "user-story", { ...fills, persona: fills.persona + " {situation}" });
  assert.equal(r.assembled, true);
  if (r.assembled) {
    assert.ok(r.text.includes("{situation}"), "the literal token in the persona fill must survive");
    // SITUATION_TEXT appears exactly once (only where the real {situation} placeholder was)
    assert.equal(r.text.split("SITUATION_TEXT").length - 1, 1);
  }
});

test("assemble GUARD: the self-proving invariant throws if the compiled template loses a fixed phrase", () => {
  // Corrupt a clone of a real recipe's template so it no longer carries the
  // deliverable formula's fixed phrase, then assemble with otherwise-valid fills.
  // The invariant must throw rather than return a wrong deliverable (F2).
  const corrupt = structuredClone(ds);
  const rec = structuredClone(corrupt.recipes.get("user-story")!);
  // ", I want to " is the formula's only fixed phrase >= 10 chars (checkFormula's
  // threshold); corrupt it so the composed text can no longer carry it.
  rec.template = rec.template.replace(", I want to ", ", X to ");
  corrupt.recipes.set("user-story", rec);
  assert.throws(() => assemble(corrupt, "user-story", validUserStoryFills()), /invariant broken/);
});

test("assemble: every recipe composes from its parts' own examples (whole set holds)", () => {
  for (const [slug, recipe] of ds.recipes) {
    const fills: Record<string, unknown> = {};
    for (const s of recipe.slots) {
      if (s.slotKind === "atom") {
        const val = ex(s.fills!);
        fills[s.slotName] = s.slotCard === "list" ? [val] : val;
      } else {
        fills[s.slotName] = s.slotCard === "list" ? ["freeform line"] : "freeform text";
      }
    }
    const r = assemble(ds, slug, fills);
    assert.equal(r.assembled, true, `${slug} should assemble from its parts' examples`);
    if (r.assembled)
      assert.equal(missingFixedPhrases(getObject(ds, slug).formula!, r.text).length, 0, `${slug} composed text must satisfy its formula`);
  }
});
