# 6. Recipes as MCP prompts

- Status: accepted
- Date: 2026-12-06
- Deciders: Morgan Denner

## Context

The server has the read tools (ADR 0003) and the enforcement tools (ADR 0004). An
agent that already knows the choreography can fetch a formula, draft an atom, validate
it, and assemble a deliverable. But nothing tells it that path exists. It has to know to
call `get_recipe`, then `get_object` per part, then `validate`, then `assemble`, in that
order. Left to itself it will write the deliverable freehand and skip the enforcement
the whole server exists to provide.

MCP has a primitive for exactly this: **prompts**. A prompt is a named, discoverable
entry a client can list and insert — the menu of "things this server helps you produce."
That is the natural home for the recipes: each composed deliverable becomes a guided path
through fetch → validate → assemble.

## Decision

Expose **one MCP prompt per composed deliverable** (the 10 that have a recipe), generated
from the compiled recipes, not hand-written.

- **Generated, so it cannot drift.** `src/prompts.ts` holds a pure
  `buildDeliverablePrompt(ds, slug)` that reads the recipe (template, slots, build order)
  and returns the guidance text. The recipe is the one owner of the deliverable's shape
  (ADR 0004); the prompt is a view of it. Change the ontology, rebuild, and every prompt
  follows automatically. No second copy of the slot list or the template to keep in sync.
- **What each prompt says.** The fixed template (what the agent fills only the slots of),
  the parts and the order to build them, and per slot: an **atom** slot says "call
  `get_object(fills)` for its formula, draft a value, then `validate(fills, draft)` until
  it passes"; a **freeform** slot says "write it directly." It ends with "call
  `assemble(slug, {...})`; it refuses anything that does not pass, so fix what it reports
  and call again." The guidance points at the real tools, so the prompt and the tools are
  one system.
- **Pure generator, thin wiring.** `src/prompts.ts` imports no SDK and does no I/O (it is
  unit-testable); `src/server.ts` registers one zero-argument prompt per recipe wired to
  it, named `produce-<slug>`. Same split as the tools (logic in a pure module, transport
  in server.ts).
- **Only composed deliverables get a prompt.** A deliverable written straight from its
  own formula (no recipe) has no parts to walk, so it gets no prompt — consistent with
  `get_recipe` returning `hasRecipe: false` for the same objects.

## Consequences

- A client lists 10 `produce-*` prompts, and each one hands the agent the guided,
  enforced path instead of leaving it to recall the choreography.
- Tests: a unit test on the generator (the prompt for a known deliverable names its
  template, its atom parts with `validate`, and the closing `assemble` step), and a stdio
  integration test (`prompts/list` returns the 10; `prompts/get` returns the guidance).
- **Scope held deliberately tight:** prompts are not recorded in the event log (ADR 0005
  logs tool calls; a prompt fetch is a different primitive) — logging prompt use is a
  reasonable later addition. The prompts are zero-argument guides; they do not pre-fill
  slots or call tools themselves. They tell the agent what to call; the agent calls it, so
  the enforcement still runs through `validate`/`assemble`.
