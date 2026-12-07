// Tests for the compile step. Two kinds:
//  1. good data builds clean (no false positives);
//  2. each structural guard FIRES when the data that should trip it is
//     introduced (mutation proof — a guard that never fails catches nothing).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildArtifacts } from "../scripts/lib/compile-core.ts";
import { missingFixedPhrases } from "../scripts/lib/checkFormula.ts";

const TTL = readFileSync(join(import.meta.dirname, "..", "ontology", "problemops.ttl"), "utf-8");
const EDITION = "test";

function build(ttl: string) { return buildArtifacts(ttl, EDITION); }
function steps(r: ReturnType<typeof build>) { return r.violations.map((v) => v.step); }
function mutate(find: string, repl: string): string {
  assert.ok(TTL.includes(find), `fixture drift: text not found: ${find.slice(0, 60)}...`);
  return TTL.replace(find, repl);
}

// ---------- checkFormula unit ----------
test("checkFormula: fixed phrases >= 10 chars must survive in the example", () => {
  // placeholders stripped -> fragments "Today," (6 chars, ignored) and ", leading to" (12 chars, checked)
  assert.deepEqual(missingFixedPhrases("Today, [x], leading to [y]", "Today, the line is slow, leading to lateness"), []);
  assert.deepEqual(missingFixedPhrases("Today, [x], leading to [y]", "Nope none of the scaffold here"), [", leading to"]);
});

// ---------- good data ----------
test("good ontology builds clean", () => {
  const r = build(TTL);
  assert.equal(r.violations.length, 0, JSON.stringify(r.violations, null, 2));
  assert.ok(r.files, "files should be emitted");
  const m = (r.files!["manifest.json"] as any);
  assert.equal(m.counts.objects, 40);
  assert.equal(m.counts.edges, 105);
  assert.equal(m.counts.recipes, 10);
});

test("closure reaches every ordered pair (40*39 = 1560)", () => {
  const r = build(TTL);
  const m = (r.files!["manifest.json"] as any);
  assert.equal(m.counts.closurePairs, m.counts.objects * (m.counts.objects - 1));
});

test("build is line-ending independent (CRLF input == LF input)", () => {
  // the data-drift gate compares committed data (built on one OS) to a fresh
  // build (possibly another OS); the sourceHash and every file must match.
  const lf = build(TTL.replace(/\r\n/g, "\n")).files!;
  const crlf = build(TTL.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n")).files!;
  for (const k of Object.keys(lf)) {
    if (k === "manifest.json") {
      const a: any = structuredClone(lf[k]); const b: any = structuredClone(crlf[k]);
      delete a.builtAt; delete b.builtAt;
      assert.equal(JSON.stringify(a), JSON.stringify(b), "manifest (incl. sourceHash) differs by line ending");
    } else {
      assert.equal(JSON.stringify(lf[k]), JSON.stringify(crlf[k]), `${k} differs by line ending`);
    }
  }
});

test("build is deterministic (byte-identical except builtAt)", () => {
  const a = build(TTL).files!;
  const b = build(TTL).files!;
  for (const k of Object.keys(a)) {
    if (k === "manifest.json") continue; // builtAt timestamp differs
    assert.equal(JSON.stringify(a[k]), JSON.stringify(b[k]), `${k} not deterministic`);
  }
});

// ---------- R1: freeform slots build LAST, in every recipe ----------
test("R1: in every build order, all freeform slots come after all atom slots", () => {
  const r = build(TTL);
  const recipes = (r.files!["recipes.json"] as any).recipes as Record<string, any>;
  for (const [slug, rec] of Object.entries(recipes)) {
    const atomSet = new Set(rec.atomBuildOrder);
    const idx = rec.buildOrder;
    const lastAtom = idx.map((n: string) => atomSet.has(n)).lastIndexOf(true);
    const firstFree = idx.findIndex((n: string) => !atomSet.has(n));
    if (lastAtom !== -1 && firstFree !== -1)
      assert.ok(lastAtom < firstFree, `${slug}: a freeform slot precedes an atom in buildOrder`);
  }
});

// ---------- R2: a disjunctive placeholder bound to an atom must fail ----------
test("R2: binding the compound 'value, or consequence' slot to an atom is rejected", () => {
  const bad = mutate(
    '[ a po:Slot ; po:placeholder "[value add, or consequence to avoid]" ; po:slotName "value_or_consequence" ; po:slotKind "freeform" ; po:slotCard "one" ]',
    '[ a po:Slot ; po:placeholder "[value add, or consequence to avoid]" ; po:slotName "value_or_consequence" ; po:slotKind "atom" ; po:slotRole "reference" ; po:slotCard "one" ; po:fills po:ValueOutcomes ]');
  const r = build(bad);
  assert.equal(r.files, null);
  assert.ok(steps(r).some((s) => s.startsWith("R2")), "R2 guard did not fire");
});

// ---------- R3: an enumerated placeholder with card 'one' must fail ----------
test("R3: an enumerated placeholder marked slotCard 'one' is rejected", () => {
  const bad = mutate(
    '"[scope of outcomes 1; scope of outcomes 2; ... scope of outcomes x]" ; po:slotName "scope_of_outcomes" ; po:slotKind "atom" ; po:slotRole "reference" ; po:slotCard "list"',
    '"[scope of outcomes 1; scope of outcomes 2; ... scope of outcomes x]" ; po:slotName "scope_of_outcomes" ; po:slotKind "atom" ; po:slotRole "reference" ; po:slotCard "one"');
  const r = build(bad);
  assert.equal(r.files, null);
  assert.ok(steps(r).some((s) => s.startsWith("R3")), "R3 guard did not fire");
});

// ---------- step 3: a broken example must fail ----------
test("step 3: an example that drops a fixed phrase is rejected", () => {
  // Aspect's formula fixed phrase "Today, " ... "leading to " — break the example
  const bad = mutate(
    'po:example "Today, baristas hand-make every drink during the 8am rush, leading to commuters waiting 40 minutes and arriving late"',
    'po:example "baristas hand-make every drink during the 8am rush so commuters wait"');
  const r = build(bad);
  assert.equal(r.files, null);
  assert.ok(steps(r).some((s) => s.startsWith("3")), "checkFormula guard did not fire");
});

// ---------- step 4: a bad cardinality must fail ----------
test("step 4: an edge with an invalid cardinality is rejected", () => {
  // corrupt the first edge cardinality we find to an illegal value
  const bad = TTL.replace('po:cardinality "many-to-one"', 'po:cardinality "bogus-card"');
  assert.notEqual(bad, TTL, "fixture drift: no 'many-to-one' edge found");
  const r = build(bad);
  assert.equal(r.files, null);
  assert.ok(steps(r).some((s) => s.startsWith("4")), "edge-integrity guard did not fire");
});

// ---------- step 5: an overloaded inverse (one verb, two forwards) must fail ----------
test("step 5: two forwards sharing one inverse is rejected", () => {
  // point stayWithin's inverse back at bounds, which isBoundedBy already owns
  const bad = mutate("po:stayWithin owl:inverseOf po:limits .",
                     "po:stayWithin owl:inverseOf po:bounds .");
  const r = build(bad);
  assert.equal(r.files, null);
  assert.ok(steps(r).some((s) => s.startsWith("5")), "overloaded-inverse guard did not fire");
});

// ---------- step 7e: a buildOrder that is not a permutation of the atoms must fail ----------
test("step 7e: a buildOrder missing an atom slot is rejected", () => {
  const bad = mutate('po:buildOrder ( "audience" "aspect" "root" "customer_experience" "story" ) .',
                      'po:buildOrder ( "audience" "aspect" "root" "customer_experience" ) .');
  const r = build(bad);
  assert.equal(r.files, null);
  assert.ok(steps(r).some((s) => s.startsWith("7e")), "buildOrder guard did not fire");
});

// ---------- step 7b: an atom slot whose fills type has no formula must fail ----------
test("step 7b: an atom slot filling a formula-less object is rejected (ADR 0004 F3)", () => {
  // 'need' is filled by the solution recipe's atom slot. Strip its formula, and
  // assemble could never validate that slot — so the build must refuse.
  const bad = mutate(
    'po:formula "[audience] expects [describe the adjective that meets the expectation] in order to solve the problem" ;',
    "");
  const r = build(bad);
  assert.equal(r.files, null);
  assert.ok(r.violations.some((v) => v.step.startsWith("7b") && /has no formula/.test(v.message)),
    "no-formula-fills guard did not fire");
});

// ---------- step 7d: two slot names sharing one placeholder must fail ----------
test("step 7d: two different slots sharing one placeholder text is rejected", () => {
  // give the FPS 'story' slot the same placeholder as 'root'
  const bad = mutate('[ a po:Slot ; po:placeholder "[storytelling]" ; po:slotName "story"',
                     '[ a po:Slot ; po:placeholder "[Root of the problem]" ; po:slotName "story"');
  const r = build(bad);
  assert.equal(r.files, null);
  assert.ok(steps(r).some((s) => s.startsWith("7d") || s.startsWith("7a")), "duplicate-placeholder guard did not fire");
});
