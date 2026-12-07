// Recipes as MCP prompts (ADR 0006): a pure generator that turns a compiled recipe
// into the guided fetch -> validate -> assemble path for one deliverable. No MCP SDK
// and no I/O here, so it is unit-testable; src/server.ts registers one prompt per
// recipe wired to this. The recipe is the one owner of the deliverable's shape; the
// prompt is a generated view of it, so the two cannot drift.

import type { Dataset } from "./data.ts";

export const promptName = (slug: string) => `produce-${slug}`;

// The deliverables that have a recipe (composed from atoms), sorted. A deliverable
// written straight from its own formula has no recipe and so no prompt.
export function promptDeliverables(ds: Dataset): string[] {
  return [...ds.recipes.keys()].sort();
}

// One owner for the deliverable's display label (and its fallback to the slug).
export function deliverableLabel(ds: Dataset, slug: string): string {
  return ds.objects.get(slug)?.label ?? slug;
}

export function promptTitle(ds: Dataset, slug: string): string {
  return `Produce a ${deliverableLabel(ds, slug)}`;
}

// The guided message for one deliverable, generated from its recipe.
export function buildDeliverablePrompt(ds: Dataset, slug: string): string {
  const recipe = ds.recipes.get(slug);
  if (!recipe) throw new Error(`no recipe for "${slug}" — only composed deliverables have a prompt`);
  const label = deliverableLabel(ds, slug);

  const byName = new Map(recipe.slots.map((s) => [s.slotName, s]));
  // buildOrder must name every slot exactly once (the compile step guarantees it:
  // atoms permuted, then freeform appended). Assert it here so a stale or hand-edited
  // recipe fails LOUD instead of silently dropping a slot from the guided steps.
  const ordered = new Set(recipe.buildOrder);
  if (ordered.size !== recipe.slots.length || recipe.slots.some((s) => !ordered.has(s.slotName)))
    throw new Error(`recipe "${slug}": buildOrder ${JSON.stringify(recipe.buildOrder)} does not name exactly its slots ${JSON.stringify(recipe.slots.map((s) => s.slotName))}`);

  const lines: string[] = [];
  lines.push(`To produce a ${label} (${slug}), compose it from validated parts. Do not write it freehand — the server will not enforce a freehand draft.`);
  lines.push("");
  lines.push("The finished shape is fixed by this template; you fill only the slots:");
  lines.push(`  ${recipe.template}`);
  lines.push("");
  lines.push("Build the parts in this order:");
  for (const name of recipe.buildOrder) {
    const s = byName.get(name)!;   // guaranteed present by the buildOrder/slots check above
    if (s.slotKind === "atom")
      lines.push(`  - ${name} (atom): call get_object("${s.fills}") for its formula and example, draft a value, then call validate("${s.fills}", yourDraft) until it passes${s.slotCard === "list" ? " (a list slot takes several values)" : ""}.`);
    else
      lines.push(`  - ${name} (freeform): write it directly; it has no formula to check${s.slotCard === "list" ? " (a list slot takes several values)" : ""}.`);
  }
  lines.push("");
  lines.push(`Then call assemble("${slug}", { ${recipe.slots.map((s) => `${s.slotName}: ...`).join(", ")} }).`);
  lines.push("assemble refuses anything that does not pass and tells you which slot and what was missing, so fix that and call it again. The fixed wording between the slots is the template's, not yours.");
  return lines.join("\n");
}
