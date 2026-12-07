// The read tools, as pure functions over a Dataset. No MCP, no I/O here, so
// each is unit-testable; src/server.ts wires them to the transport.
// (fetch-never-recall: every tool returns the compiled data, not a guess.)

import type { Dataset, Recipe } from "./data.ts";
import type { PObject, Edge, Cardinality } from "../scripts/lib/types.ts";
import type { ClosurePair } from "../scripts/lib/closure.ts";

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
