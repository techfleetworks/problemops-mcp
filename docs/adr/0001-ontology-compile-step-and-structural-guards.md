# 1. Ontology compile step and structural slot guards

- Status: accepted
- Date: 2026-12-06
- Deciders: Morgan Denner

## Context

The ProblemOps ontology is authored as version-controlled Turtle/RDF-star
(`ontology/problemops.ttl`): 40 objects, 105 annotated edges, and 10 deliverable
slot maps. The MCP server runs on Cloudflare Workers, which cannot afford to parse
RDF or run SPARQL at request time (architecture spec section 10). So the authored
Turtle must be compiled, offline, into small lookup files the Worker serves
directly, and that compile step must be the merge gate that refuses malformed or
off-formula data.

Three slot-map questions were left open after the slot maps were authored, and the
instruction was to resolve them so the named failure modes become structurally
impossible rather than matters of convention:

- R1: freeform slots had no position in the build order.
- R2: the User Story `value_or_consequence` slot is a compound ("value add, **or**
  consequence to avoid") that names two objects.
- R3: some list/one `slotCard` values were asserted by hand and unverified.

## Decision

**Add `scripts/compile.ts`** — a pure function of the ontology files plus an
edition stamp — that validates the graph, derives the closure, and emits
`objects.json`, `edges.json`, `closure.json`, `recipes.json`, `partof.json`, and
`manifest.json`. It owns parse, `checkFormula`, edge integrity, predicate
integrity, and recipe/slot integrity. SHACL (`ontology/problemops-shapes.ttl`,
run by `scripts/shacl_validate.py`) is the adjacent structural gate. The full
contract is `problemops-compile-contract.md`.

**Derive the closure from the ttl edges, in compile.** The closure is a computed
view of the edges, so it is derived at build time and never hand-carried. This
**retires `problemops_closure.py`**, which carried its own hand-written 26-node
edge list — a second source of truth for the edges that had already drifted from
the 40-object/105-edge ontology. Deriving every ordered reachable pair yields
1560 = 40 x 39 pairs: within five hops every object reaches every other.

**Resolve the three open questions as structural guarantees:**

- **R1 — freeform builds last, by construction.** The authored `po:buildOrder`
  stays atoms-only. compile emits the effective `buildOrder` as the atom order
  followed by the freeform slot names, so a freeform slot can never be positioned
  before the atoms it summarizes. The compiler constructs the order; the author
  never places a freeform slot, so the failure cannot be authored.
- **R2 — a disjunctive placeholder must stay freeform.** A placeholder containing
  a top-level `, or ` / `; or ` names two objects and must be `slotKind freeform`
  (and therefore carry no `po:fills`). Enforced by both the
  `po:DisjunctivePlaceholderShape` SHACL shape and compile step R2. Binding such a
  placeholder to a single atom — silently narrowing "value **or** consequence" to
  one — is now rejected at the gate. `value_or_consequence` stays freeform, not by
  convention but by an enforced rule.
- **R3 — an enumerated placeholder must be a list; slotCard is otherwise an
  irreducible authored fact.** A placeholder written as an explicit enumeration
  (`... 1; ... 2; ...`) must have `slotCard "list"` (shape
  `po:EnumeratedPlaceholderShape` + compile step R3; zero false positives across
  all 46 slots). The reverse — a plural-noun placeholder that should be a list —
  is not derivable from text and remains authored.

**Negative rule (do not do this): never cross-check `slotCard` against
relationship-edge cardinality.** It is the tempting "structural" check for R3, and
it is wrong. Edge cardinality is the *global relationship arity* (a solution can
address many aspects across the whole system); `slotCard` is *how many atoms fill
this one deliverable's template*. They are different facts. The check false-fails
11 correct slots (e.g. `Solution solves Aspect [many-to-many]` vs slot `one`;
`AcceptanceCriteria deriveFrom UserStory [many-to-one]` vs slot `list`). This is
the same trap the composition cross-check hit (architecture spec section 11), in a
new guise.

**Testability.** The build logic is the pure `buildArtifacts()` in
`scripts/lib/compile-core.ts`; `scripts/compile.ts` is a thin CLI (argv, fs, exit).
Every guard has a mutation test that fails when the guard is neutralized
(`test/compile.test.ts`, `test/shacl_shapes_test.py`), and a data-drift gate
(`scripts/verify-data.ts`) proves the committed `data/` equals a fresh build.

## Consequences

- The server never parses RDF at runtime; it reads stamped lookup files. The build
  is one step removed from the ttl — the accepted price for a runtime that cannot
  drift or exceed the Worker budget.
- One owner for the closure (the edges, via compile), not two. `problemops_closure.py`
  is removed.
- R1/R2/R3 failure modes are enforced at the merge gate, in SHACL and/or compile.
- **Surfaced, not fixed here:** compile step 5 reports 7 overloaded inverses —
  one inverse verb claimed by several forwards (e.g. `isShownBy` is the inverse of
  `shows`, `showsWhetherItAchieved`, `showsWhetherItMet`, `showsWhetherItSolved`).
  `owl:inverseOf` is a bijection, so these forwards are asserted equivalent, which
  they are not. Reported as a warning; resolving it (split the inverse, or relax
  the model) is a separate ontology decision.
- **Honest limit:** the guards prove the slot *set* and *kinds* are well-formed and
  that the compound and enumerated cases cannot be mis-authored. They do not prove
  each `po:fills` names the semantically *right* atom; that stays human review.
