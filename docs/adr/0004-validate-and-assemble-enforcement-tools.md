# 4. The enforcement tools: validate and assemble

- Status: accepted
- Date: 2026-12-06
- Deciders: Morgan Denner

## Context

The read tools (ADR 0003) let an agent fetch the real ontology. They do not stop
the agent from writing a deliverable that ignores it. The next layer in the build
order is the one that makes the ontology binding: the tools that check a piece of
text against the rules and compose a deliverable only from parts that passed.

This is the differentiator. An agent working from memory writes glue prose and hopes
it matches the formula. The enforcement layer flips that: the fixed scaffolding comes
from the compiled template, the agent supplies only the fills, and every atom fill is
checked before it goes in. A non-conformant deliverable becomes impossible to assemble,
not merely discouraged.

`checkFormula` already exists (`scripts/lib/checkFormula.ts`): it strips the `[slots]`
out of a formula, keeps every fixed phrase of 10+ characters, and confirms the text
reproduces each one. The compile step uses it to prove every authored example follows
its formula. The server reuses the same function so "does this text conform" has one
owner, not two implementations that drift.

## Decision

Add two pure tools to `src/tools.ts` and wire them in `src/server.ts`.

**`validate(slug, text)`** — the atom-level conformance gate. Runs
`missingFixedPhrases(object.formula, text)` for the named object and returns
`{ ok: true }` or `{ ok: false, missing: [...] }`. An object with no formula cannot be
checked this way, so it returns `{ applicable: false, reason }` rather than a false
pass (report, never fabricate). Unknown slug is a `ToolError`.

**`assemble(deliverable, fills)`** — composes the deliverable text from its compiled
template, and refuses unless every part passed. For each slot in the recipe:

- **atom slot** (`slotKind: "atom"`): the supplied value is validated against the
  formula of the object the slot `fills`. `slotCard: "list"` validates each element.
  A failing value refuses the whole assemble with the per-slot missing phrases.
- **freeform slot** (`slotKind: "freeform"`): author text, required present and
  non-empty (freeform is the escape hatch for a disjunctive or enumerated placeholder,
  R2/R3; it is not validated against a formula because it has none).

Missing slots, unknown slots, and empty values each refuse with a structured reason.
When all slots pass, the template's `{slotName}` placeholders are filled (lists joined)
and the result is returned with a per-slot report. As a self-proving invariant the
assembled text is run back through the deliverable's own formula; because the template
is built from that formula by construction, this must pass, and a failure means a
compile bug, so it throws rather than returning a wrong answer.

**The compiled recipe carries the slot specs.** `assemble` needs each slot's kind,
cardinality, and `fills` slug. That is compile-time truth the compile step already
reads and validates from the ttl, so it is the owner: `recipes.json` now emits
`slots` as full specs (`slotName`, `placeholder`, `slotKind`, `slotCard`, `fills`,
`slotRole`) in authored order, instead of a bare name list. `slots` is the source
`assemble` reads; the sibling `parts` and `buildOrder` fields are derived views
(`get_recipe` consumers use them) emitted in the same single pass from the same slot
list, so they cannot drift from it. The server reads all of this; it never re-parses
the ttl at runtime (consistent with ADR 0001 and 0003).

**Separation of transport from logic.** Both tools are pure functions over a
`Dataset`; `src/server.ts` only registers them. They are unit-tested without a
transport, and the future HTTP transport reuses them unchanged.

## Consequences

- An agent can now check a draft atom and compose a deliverable that is conformant by
  construction. The fixed structure is the template's, not the agent's.
- Tests: unit tests for both tools (good path, every refusal path), each named as a
  Given/When/Then scenario (this repo's behavioral spec is node:test, not a cucumber
  harness). The atom-slot guard is mutation-proven: neutralizing the check makes the
  GUARD test fail, so the test provably detects. A stdio integration test drives both
  tools over the protocol.
- The recipe-shape change is contained: `get_recipe` returns the richer specs, and no
  read-tool consumer depended on `slots` being strings.
- **Honest limit:** the guarantee is bounded, and the words match it. "Conformant by
  construction" holds for the *template scaffolding* (the fixed structure is the
  compiled template's, and a filled template reproduces the deliverable formula's fixed
  phrases). It does not mean the fills are clean: `validate` uses a substring check
  (`missingFixedPhrases`), so a value that contains the required fixed phrases *and*
  extra prose still passes. assemble checks that each fixed phrase is present, not that
  nothing else is. And it checks structure, not semantic quality: a text can satisfy
  the formula and still be a weak atom. Semantic scoring, if wanted, is a later change
  and a different mechanism.
