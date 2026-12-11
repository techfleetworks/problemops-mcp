// The read tools, as pure functions over a Dataset. No MCP, no I/O here, so
// each is unit-testable; src/server.ts wires them to the transport.
// (fetch-never-recall: every tool returns the compiled data, not a guess.)

import type { Dataset, Recipe } from "./data.ts";
import type { PObject, Edge, Cardinality } from "../scripts/lib/types.ts";
import type { ClosurePair } from "../scripts/lib/closure.ts";
import { missingFixedPhrases } from "../scripts/lib/checkFormula.ts";

export class ToolError extends Error {}

function requireObject(ds: Dataset, slug: string): PObject {
  const o = ds.objects.get(slug);
  if (!o) {
    const near = [...ds.objects.keys()].filter((k) => k.includes(slug) || slug.includes(k)).slice(0, 5);
    throw new ToolError(
      `No object with slug "${slug}".` + (near.length ? ` Did you mean: ${near.join(", ")}?` : " Call list_objects for valid slugs."));
  }
  return o;
}

function invertCard(c: Cardinality): Cardinality {
  if (c === "one-to-many") return "many-to-one";
  if (c === "many-to-one") return "one-to-many";
  return c;
}

export type ObjectSummary = { slug: string; label: string; type: string | null; phase: string; definition: string | null };

export function listObjects(ds: Dataset): ObjectSummary[] {
  return [...ds.objects.values()]
    .map((o) => ({ slug: o.slug, label: o.label, type: o.type, phase: o.phase, definition: o.definition }))
    .sort((a, b) => a.slug.localeCompare(b.slug));
}

export function getObject(ds: Dataset, slug: string): PObject {
  return requireObject(ds, slug);
}

export type RelationshipView = {
  slug: string;
  outgoing: Array<Pick<Edge, "predicate" | "predicateLabel" | "object" | "cardinality" | "plainEnglish" | "workedExample">>;
  incoming: Array<{
    predicate: string;           // the forward predicate on the other object
    predicateLabel: string;
    subject: string;             // the other object (edge subject)
    readBackAs: string | null;   // slug's inverse predicate toward that object
    cardinality: Cardinality;    // from slug's perspective (inverted)
    plainEnglish: string;
    workedExample: string;
  }>;
};

export function getRelationships(ds: Dataset, slug: string): RelationshipView {
  requireObject(ds, slug);
  const outgoing = (ds.outgoing.get(slug) ?? []).map((e) => ({
    predicate: e.predicate, predicateLabel: e.predicateLabel, object: e.object,
    cardinality: e.cardinality, plainEnglish: e.plainEnglish, workedExample: e.workedExample,
  }));
  const incoming = (ds.incoming.get(slug) ?? []).map((e) => ({
    predicate: e.predicate, predicateLabel: e.predicateLabel, subject: e.subject,
    readBackAs: e.inverse, cardinality: invertCard(e.cardinality),
    plainEnglish: e.plainEnglish, workedExample: e.workedExample,
  }));
  return { slug, outgoing, incoming };
}

export type TraverseResult =
  | { found: true; pair: ClosurePair }
  | { found: false; from: string; to: string; reason: string };

export function traverse(ds: Dataset, from: string, to: string): TraverseResult {
  requireObject(ds, from);
  requireObject(ds, to);
  if (from === to) return { found: false, from, to, reason: "from and to are the same object" };
  const pair = ds.closure.get(`${from}::${to}`);
  if (!pair) return { found: false, from, to, reason: `no path from "${from}" to "${to}" within the closure` };
  return { found: true, pair };
}

export type RecipeResult =
  | { hasRecipe: true; recipe: Recipe }
  | { hasRecipe: false; deliverable: string; reason: string };

export function getRecipe(ds: Dataset, deliverable: string): RecipeResult {
  const o = requireObject(ds, deliverable);
  const recipe = ds.recipes.get(deliverable);
  if (!recipe) {
    const why = o.type === "Deliverable"
      ? "this deliverable is written straight from its own formula; it composes no existing atoms, so it has no slot map"
      : `"${deliverable}" is a ${o.type ?? "node"}, not a composed deliverable`;
    return { hasRecipe: false, deliverable, reason: why };
  }
  return { hasRecipe: true, recipe };
}

// ---- enforcement tools (ADR 0004) ----
// The one owner of "does this text conform to its formula" is
// missingFixedPhrases (scripts/lib/checkFormula.ts), used by the compile step
// too — so validate and compile cannot drift.

// `missing` lists the conformance failures (ADR 0011): a fixed phrase absent or out of
// the formula's order, and/or an `unfilled placeholder [x]` entry when a draft left a slot
// bracket in. It is not only "missing phrases"; the prefix distinguishes the two.
export type ValidateResult =
  | { applicable: true; ok: true; slug: string }
  | { applicable: true; ok: false; slug: string; missing: string[] }
  | { applicable: false; slug: string; reason: string };

export function validate(ds: Dataset, slug: string, text: string): ValidateResult {
  const o = requireObject(ds, slug);
  if (!o.formula)
    return { applicable: false, slug, reason: `"${slug}" has no formula, so there is nothing to validate a draft against` };
  const missing = missingFixedPhrases(o.formula, text);
  return missing.length ? { applicable: true, ok: false, slug, missing } : { applicable: true, ok: true, slug };
}

export type SlotReport =
  | { slotName: string; kind: "atom"; ok: true }
  // missing = conformance failures the fill caused: a dropped/out-of-order fixed phrase,
  // or an `unfilled placeholder [x]` entry (ADR 0011). reason = a non-conformance cause
  // (empty/absent value, or a compile-side defect) that is not one of those.
  | { slotName: string; kind: "atom"; ok: false; missing: string[]; reason: string | null; element: number | null }
  | { slotName: string; kind: "freeform"; ok: true }
  | { slotName: string; kind: "freeform"; ok: false; reason: string };

export type AssembleResult =
  | { assembled: true; deliverable: string; edition: string; text: string; slots: SlotReport[] }
  | { assembled: false; deliverable: string; reason: string; slots: SlotReport[] };

// Validate one atom fill (string, or each element of a list) against its
// fills-type formula. Fails closed if the fills type carries no formula: the
// point of assemble is to refuse what it cannot prove, never to wave it through.
function checkAtomValue(ds: Dataset, slotName: string, fills: string, value: unknown, isList: boolean): SlotReport {
  const values = isList ? value : [value];
  if (!Array.isArray(values) || values.length === 0)
    return { slotName, kind: "atom", ok: false, missing: [], reason: "no value supplied", element: null };
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v !== "string" || v.trim() === "")
      return { slotName, kind: "atom", ok: false, missing: [], reason: "value is empty", element: isList ? i : null };
    const r = validate(ds, fills, v);
    // Defensive: the compile step (step 7b) rejects an atom slot whose fills
    // type has no formula, so this branch is unreachable on compiled data.
    if (!r.applicable)
      return { slotName, kind: "atom", ok: false, missing: [], reason: `fills type "${fills}" has no formula to validate against (a compile defect, not a caller error)`, element: isList ? i : null };
    if (!r.ok)
      return { slotName, kind: "atom", ok: false, missing: r.missing, reason: null, element: isList ? i : null };
  }
  return { slotName, kind: "atom", ok: true };
}

function checkFreeformValue(slotName: string, value: unknown, isList: boolean): SlotReport {
  const values = isList ? value : [value];
  if (!Array.isArray(values) || values.length === 0)
    return { slotName, kind: "freeform", ok: false, reason: "no value supplied" };
  for (const v of values)
    if (typeof v !== "string" || v.trim() === "")
      return { slotName, kind: "freeform", ok: false, reason: "value is empty" };
  return { slotName, kind: "freeform", ok: true };
}

export function assemble(ds: Dataset, deliverable: string, fills: Record<string, unknown>): AssembleResult {
  const o = requireObject(ds, deliverable);
  const recipe = ds.recipes.get(deliverable);
  if (!recipe)
    return { assembled: false, deliverable, reason: `"${deliverable}" composes no atoms, so there is nothing to assemble; write it straight from its formula`, slots: [] };

  const slotNames = new Set(recipe.slots.map((s) => s.slotName));
  const extra = Object.keys(fills).filter((k) => !slotNames.has(k));
  if (extra.length)
    return { assembled: false, deliverable, reason: `unknown slot(s) supplied: ${extra.join(", ")}. The template fixes the structure; only its slots may be filled.`, slots: [] };

  const reports: SlotReport[] = recipe.slots.map((s) => {
    const value = fills[s.slotName];
    const isList = s.slotCard === "list";
    return s.slotKind === "atom"
      ? checkAtomValue(ds, s.slotName, s.fills!, value, isList)
      : checkFreeformValue(s.slotName, value, isList);
  });

  const failed = reports.filter((r) => !r.ok);
  if (failed.length)
    return { assembled: false, deliverable, reason: `${failed.length} slot(s) did not pass; nothing is assembled from an unchecked part`, slots: reports };

  // Fill the template in a SINGLE left-to-right pass over the template itself, so
  // a fill value that happens to contain a "{slot}" token is never re-scanned and
  // substituted. The fixed scaffolding is the template's; fills only land in the
  // placeholder positions.
  const filledBySlot = new Map<string, string>();
  for (const s of recipe.slots) {
    const value = fills[s.slotName];
    filledBySlot.set(s.slotName, Array.isArray(value) ? (value as string[]).join("; ") : String(value));
  }
  const text = recipe.template.replace(/\{([^}]+)\}/g, (m, name) => filledBySlot.has(name) ? filledBySlot.get(name)! : m);

  // Self-proving invariant: the template is built from the deliverable's own
  // formula, so the composed text must satisfy that formula's SCAFFOLDING. A miss is a
  // compile bug, not a caller error — fail loudly rather than return a wrong deliverable.
  // rejectPlaceholders is OFF here (ADR 0011, F1): a bracket in a caller's freeform fill
  // is caller content, not an unfilled slot, so it must not masquerade as a compile bug.
  if (o.formula) {
    const missed = missingFixedPhrases(o.formula, text, { rejectPlaceholders: false });
    if (missed.length)
      throw new Error(`assemble invariant broken for "${deliverable}": composed text lost fixed phrase(s) ${JSON.stringify(missed)} — the compiled template does not match the formula`);
  }

  return { assembled: true, deliverable, edition: ds.edition, text, slots: reports };
}

// How a successful (non-throwing) tool call turned out, as an observed fact for
// the event log (ADR 0005). validate/assemble report their refusals as DATA, not
// as a thrown error, so "the call returned" is not the same as "the draft passed":
// this names the difference the learning loop needs. The detail (which phrases,
// which slot) stays derivable from the args; only this coarse class is recorded.
// It lives here because tools.ts owns the result shapes it reads.
export type Outcome = "ok" | "rejected" | "not-applicable" | "error";

export function classifyOutcome(tool: string, data: unknown): Outcome {
  const d = data as { applicable?: boolean; ok?: boolean; assembled?: boolean };
  if (tool === "validate") {
    if (d.applicable === false) return "not-applicable";
    return d.ok ? "ok" : "rejected";
  }
  if (tool === "assemble") return d.assembled ? "ok" : "rejected";
  return "ok"; // read tools: a returned result is a success
}
