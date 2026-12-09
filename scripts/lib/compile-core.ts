// compile-core — the pure build: ttl text + edition -> { violations, warnings, files }.
// No argv, no fs, no process.exit, so it is unit-testable (the CLI wrapper in
// scripts/compile.ts owns I/O). Implements contract sections 3 + 7 (incl. the
// R1/R2/R3 structural guards) and derives the closure (step 6).

import { createHash } from "node:crypto";
import { loadGraph } from "./parse.ts";
import { deriveClosure } from "./closure.ts";
import { missingFixedPhrases } from "./checkFormula.ts";
import type { Finding, Cardinality } from "./types.ts";

const CARDS = new Set<Cardinality>(["one-to-one", "one-to-many", "many-to-one", "many-to-many"]);
const DISJUNCTION = /[,;]\s*or\s/i;
const ENUMERATION = /1;.*2;.*\.\.\./s;

export type BuildResult = {
  violations: Finding[];
  warnings: Finding[];
  files: Record<string, unknown> | null; // null when there are violations
};

function sortedObj<T>(m: Map<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of [...m.keys()].sort()) out[k] = m.get(k)!;
  return out;
}

export function buildArtifacts(ttlTextRaw: string, edition: string): BuildResult {
  const violations: Finding[] = [];
  const warnings: Finding[] = [];
  // Normalize line endings so the build (and its sourceHash) is identical on
  // every platform — a CRLF working copy and an LF checkout must produce the
  // same bytes, or the data-drift gate false-fails across OSes.
  const ttlText = ttlTextRaw.replace(/\r\n/g, "\n");
  const sourceHash = createHash("sha256").update(ttlText).digest("hex");

  // step 1: parse (throws on syntax error — caller catches)
  const g = loadGraph(ttlText);

  // step 3: checkFormula
  for (const [slug, o] of g.objects) {
    if (!o.formula) continue;
    if (!o.example) { violations.push({ step: "3 checkFormula", subject: slug, message: "has a formula but no example" }); continue; }
    const missing = missingFixedPhrases(o.formula, o.example);
    if (missing.length) violations.push({ step: "3 checkFormula", subject: slug, message: `example does not conform to its formula: ${missing.map((m) => JSON.stringify(m)).join(", ")}` });
  }

  // step 4: edge integrity
  for (const e of g.edges) {
    const id = `${e.subject} ${e.predicate} ${e.object}`;
    if (!g.objects.has(e.subject)) violations.push({ step: "4 edge", subject: id, message: `subject '${e.subject}' is not a declared object` });
    if (!g.objects.has(e.object)) violations.push({ step: "4 edge", subject: id, message: `object '${e.object}' is not a declared object` });
    if (!CARDS.has(e.cardinality)) violations.push({ step: "4 edge", subject: id, message: `cardinality '${e.cardinality}' is not one of ${[...CARDS].join(", ")}` });
    if (!e.plainEnglish) violations.push({ step: "4 edge", subject: id, message: "missing plainEnglish" });
    if (!e.workedExample) violations.push({ step: "4 edge", subject: id, message: "missing workedExample" });
  }

  // step 5: predicate integrity
  const inverseClaims = new Map<string, Set<string>>();
  for (const [fwd, inv] of g.inverseOf) {
    if (!inverseClaims.has(inv)) inverseClaims.set(inv, new Set());
    inverseClaims.get(inv)!.add(fwd);
  }
  for (const e of g.edges) {
    if (!g.isRelationship.has(e.predicate)) violations.push({ step: "5 predicate", subject: e.predicate, message: "is not a subPropertyOf po:relatesTo" });
    if (!e.inverse) warnings.push({ step: "5 predicate", subject: e.predicate, message: "declares no inverse" });
  }
  // owl:inverseOf is a bijection: an inverse verb claimed by more than one forward
  // asserts those forwards equivalent. This is a build-failing violation (ADR 0002).
  for (const [inv, forwards] of inverseClaims) {
    if (forwards.size > 1 && g.isRelationship.has(inv))
      violations.push({ step: "5 predicate", subject: inv, message: `is the inverse of ${forwards.size} forwards (${[...forwards].sort().join(", ")}); owl:inverseOf is a bijection, so each forward needs its own inverse` });
  }

  // step 7: recipe + slot integrity, incl. R1/R2/R3
  const recipes: Record<string, unknown> = {};
  const partOf = new Map<string, Set<string>>();
  for (const [slug, sm] of [...g.slotMaps.entries()].sort()) {
    const o = g.objects.get(slug);
    const where = `recipe ${slug}`;
    if (!o?.formula) { violations.push({ step: "7 recipe", subject: slug, message: "has a slot map but no formula" }); continue; }

    const formulaPhs = new Set((o.formula.match(/\[[^\]]*\]/g) ?? []));
    const slotPhs = new Set(sm.slots.map((s) => s.placeholder));
    for (const ph of formulaPhs) if (!slotPhs.has(ph)) violations.push({ step: "7a placeholders", subject: where, message: `formula placeholder not bound by any slot: ${JSON.stringify(ph)}` });
    for (const ph of slotPhs) if (!formulaPhs.has(ph)) violations.push({ step: "7a placeholders", subject: where, message: `slot placeholder not present in formula: ${JSON.stringify(ph)}` });

    const byPh = new Map<string, Set<string>>();
    for (const s of sm.slots) {
      if (!byPh.has(s.placeholder)) byPh.set(s.placeholder, new Set());
      byPh.get(s.placeholder)!.add(s.slotName);
    }
    for (const [ph, names] of byPh) if (names.size > 1) violations.push({ step: "7d duplicate-placeholder", subject: where, message: `placeholder ${JSON.stringify(ph)} maps to ${names.size} different slots: ${[...names].join(", ")}` });

    const atomNames: string[] = [];
    const freeformNames: string[] = [];
    for (const s of sm.slots) {
      if (s.slotKind === "atom") {
        atomNames.push(s.slotName);
        if (!s.fills) violations.push({ step: "7c slot", subject: `${where}.${s.slotName}`, message: "atom slot has no po:fills" });
        else if (!g.objects.has(s.fills)) violations.push({ step: "7b fills", subject: `${where}.${s.slotName}`, message: `fills '${s.fills}' is not a declared object` });
        // An atom slot is validated at assemble time against its fills type's formula.
        // A fills type with no formula makes the deliverable silently un-assemblable
        // forever, so reject it at build (ADR 0004 F3).
        else if (!g.objects.get(s.fills)!.formula) violations.push({ step: "7b fills", subject: `${where}.${s.slotName}`, message: `atom slot fills '${s.fills}', which has no formula; assemble could never validate a fill for it` });
        if (!s.slotRole) violations.push({ step: "7c slot", subject: `${where}.${s.slotName}`, message: "atom slot has no po:slotRole" });
        if (s.fills) { if (!partOf.has(s.fills)) partOf.set(s.fills, new Set()); partOf.get(s.fills)!.add(slug); }
      } else if (s.slotKind === "freeform") {
        freeformNames.push(s.slotName);
        if (s.fills) violations.push({ step: "7c slot", subject: `${where}.${s.slotName}`, message: "freeform slot must not have po:fills" });
        if (s.slotRole) violations.push({ step: "7c slot", subject: `${where}.${s.slotName}`, message: "freeform slot must not have po:slotRole" });
      } else {
        violations.push({ step: "7c slot", subject: `${where}.${s.slotName}`, message: `invalid slotKind '${s.slotKind}'` });
      }
      if (s.slotCard !== "one" && s.slotCard !== "list") violations.push({ step: "7c slot", subject: `${where}.${s.slotName}`, message: `invalid slotCard '${s.slotCard}'` });

      if (DISJUNCTION.test(s.placeholder) && s.slotKind !== "freeform")
        violations.push({ step: "R2 disjunction", subject: `${where}.${s.slotName}`, message: `disjunctive placeholder must be freeform (names two objects): ${JSON.stringify(s.placeholder)}` });
      if (ENUMERATION.test(s.placeholder) && s.slotCard !== "list")
        violations.push({ step: "R3 enumeration", subject: `${where}.${s.slotName}`, message: `enumerated placeholder must have slotCard "list": ${JSON.stringify(s.placeholder)}` });
    }

    if (sm.buildOrder.length) {
      if ([...sm.buildOrder].sort().join(",") !== [...atomNames].sort().join(","))
        violations.push({ step: "7e buildOrder", subject: where, message: `buildOrder [${sm.buildOrder.join(", ")}] is not a permutation of atom slots [${atomNames.join(", ")}]` });
    } else if (atomNames.length) {
      violations.push({ step: "7e buildOrder", subject: where, message: "has atom slots but no po:buildOrder" });
    }

    // R1: freeform slots build LAST, by construction; self-check the invariant
    const effectiveBuildOrder = [...sm.buildOrder, ...freeformNames];
    const firstFreeform = effectiveBuildOrder.findIndex((n) => freeformNames.includes(n));
    const lastAtom = effectiveBuildOrder.map((n) => atomNames.includes(n)).lastIndexOf(true);
    if (firstFreeform !== -1 && lastAtom !== -1 && firstFreeform < lastAtom)
      violations.push({ step: "R1 buildOrder", subject: where, message: "a freeform slot precedes an atom slot in the effective build order" });

    let template = o.formula;
    for (const s of sm.slots) template = template.split(s.placeholder).join(`{${s.slotName}}`);
    const stray = template.match(/\[[^\]]*\]/g);
    if (stray) violations.push({ step: "7 template", subject: where, message: `template still has unbound placeholder(s): ${stray.join(", ")}` });

    const parts = [...new Set(sm.slots.filter((s) => s.slotKind === "atom" && s.fills).map((s) => s.fills!))].sort();
    recipes[slug] = {
      deliverable: slug, parts,
      buildOrder: effectiveBuildOrder,
      atomBuildOrder: sm.buildOrder,
      // full slot specs (authored order), so assemble can tell an atom slot (validate
      // against its fills-type formula) from a freeform slot. compile owns this truth;
      // the server never re-parses the ttl (ADR 0004).
      slots: sm.slots.map((s) => ({
        slotName: s.slotName, placeholder: s.placeholder,
        slotKind: s.slotKind, slotCard: s.slotCard,
        fills: s.fills, slotRole: s.slotRole,
      })),
      template,
    };
  }

  if (violations.length) return { violations, warnings, files: null };

  // step 6: closure
  const closure = deriveClosure([...g.objects.keys()], g.edges);
  const pairObj: Record<string, unknown> = {};
  for (const p of closure) pairObj[`${p.from}::${p.to}`] = p;
  const partOfObj: Record<string, string[]> = {};
  for (const k of [...partOf.keys()].sort()) partOfObj[k] = [...partOf.get(k)!].sort();

  const files = {
    "objects.json": { edition, objects: sortedObj(g.objects) },
    "edges.json": { edition, edges: g.edges },
    "closure.json": { edition, pairs: pairObj },
    "recipes.json": { edition, recipes },
    "partof.json": { edition, partOf: partOfObj },
    "manifest.json": {
      edition,
      builtAt: new Date().toISOString(),
      counts: { objects: g.objects.size, edges: g.edges.length, closurePairs: closure.length, recipes: Object.keys(recipes).length },
      sourceHash,
      warnings: warnings.map((w) => `[${w.step}] ${w.subject}: ${w.message}`),
    },
  };
  return { violations, warnings, files };
}
