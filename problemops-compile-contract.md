# compile.ts contract

The build step that turns the authored Turtle into the runtime files the server reads. It is the gate from section 9 and the compile step from section 10 of the architecture spec, in one place. This document is the contract: what goes in, what it checks, what comes out, and how it fails.

A one-line summary: `compile.ts` is a pure function of the ontology files plus an edition stamp. Same input in, byte-identical output out. It never calls a model, never touches the network, never reads the sheet.

---

## 1. Inputs

| Input | What it is | Source |
|---|---|---|
| `ontology/problemops.ttl` | The full ontology: vocabulary, 40 objects, 105 edges with RDF-star annotations | Authored, source of truth |
| `ontology/problemops-shapes.ttl` | The SHACL shapes for the ontology's structure | Authored |
| `--edition <sha\|tag>` | The edition stamp written into every output file | CI passes the commit SHA or release tag; if omitted, derive from `git rev-parse HEAD`; if not a git repo, fail |
| `--strict` (optional) | Treat SHACL Warnings as build failures, not just reports | CI flag, default off |

The recipe definitions are authored in `problemops.ttl`, on the deliverable object itself (resolved 2026-12-06, see section 7). A deliverable's template is its own `po:formula`, already authored and already checkFormula-verified; the only added content is an ordered slot map binding each formula placeholder to the atom slug that fills it. There is no separate `recipes.ttl`. So `problemops.ttl` and `problemops-shapes.ttl` are the only authored inputs.

## 2. CLI

```
compile.ts --in ontology/ --out data/ --edition <sha|tag> [--strict]
```

Exit `0` with the four files written, or exit `1` with a findings report and nothing written. There is no partial success (see section 5).

## 3. Validation, in order (fail closed)

Each step runs against the parsed graph. The first failing step stops the build; the report lists every finding from that step, not just the first.

1. **Parse.** Read `problemops.ttl` with an RDF 1.2 parser (N3.js). A syntax slip fails here.
2. **SHACL.** Run `problemops-shapes.ttl` against the base graph. Any `Violation` fails the build. A `Warning` (an object missing a type or an example) is printed and recorded; it fails the build only under `--strict`.
3. **checkFormula.** For every object that has a formula, run the conformance check: strip the `[slots]`, keep the fixed phrases of 10 or more characters, confirm the example contains each one. Any object whose example does not follow its formula fails the build. (This is the sheet's live check column, ported.)
4. **Edge integrity.** For every edge: the subject and object slugs both resolve to a declared object; the cardinality is one of `one-to-one`, `one-to-many`, `many-to-one`, `many-to-many`; a plain-English and a worked example are present. Any gap fails.
5. **Predicate integrity.** Every relationship predicate is a sub-property of `po:relatesTo` and declares exactly one inverse. This catches the overloaded-predicate class of bug (one verb with two inverses) at the gate.
6. **Derive the closure.** Compute the transitive closure from the edges, composing the predicate chain, the composed cardinality, and the per-pair plain English from the edge annotations along each path. The closure is derived here (`scripts/lib/closure.ts`), never read from a hand-carried file, so it cannot drift from the edges. This **retires `problemops_closure.py`**, which carried its own hand-written edge list — a second source of truth for the edges that had already drifted from the ontology. *As built:* a breadth-first shortest-path pass over the forward+inverse graph (simple paths, max distance 5), with a deterministic tie-break (neighbours expanded in slug order, first-reached wins). Composed cardinality is conservative: many on a side if any step on the path is many on that side. Result on the current ontology: 1560 pairs = 40 x 39, i.e. within five hops every object reaches every other. (The Dijkstra hub-penalty path-preference the earlier draft named is a refinement to layer on this if a shortest path is ever ambiguous in a way the slug-order tie-break resolves poorly; not needed for the current graph.)
7. **Recipe and slot integrity.** For every deliverable that carries a slot map (section 7): (a) the set of placeholders in the slot map equals the set of `[...]` placeholders in that deliverable's formula, so nothing in the template is left unbound and no slot names a placeholder the formula does not contain; (b) every atom slot's `po:fills` resolves to a declared object; (c) each `slotKind` is `atom` or `freeform`, each `slotCard` is `one` or `list`, an atom slot has exactly one `po:fills`, a freeform slot has none (SHACL also checks this); (d) no two slots with different `slotName` share the same placeholder text, because the template is built by replacing placeholder text and identical text cannot resolve to two slots (see the KPIs note in section 7); (e) if the deliverable has a `po:buildOrder`, it is exactly a permutation of that deliverable's atom slotNames (every atom built, none invented, freeform slots excluded); (f) **R1** — the emitted `buildOrder` is the atom order followed by the freeform slot names, so a freeform slot can never precede the atoms it summarizes (the compiler constructs the order; the author authors atoms only, so the bad order cannot be written); (g) **R2** — a placeholder containing a top-level `, or ` / `; or ` disjunction must be `slotKind freeform` and carry no `po:fills`, so a compound ("value **or** consequence") cannot be silently bound to one atom (also `po:DisjunctivePlaceholderShape` in SHACL); (h) **R3** — a placeholder written as an explicit enumeration (`... 1; ... 2; ...`) must have `slotCard "list"` (also `po:EnumeratedPlaceholderShape` in SHACL). Any failure fails the build.

   What step 7 does **not** check: it does not compare the slot map against the graph's relationship edges. In particular, **`slotCard` is never cross-checked against relationship-edge cardinality** — that is the tempting structural check for R3 and it is wrong. Edge cardinality is the *global relationship arity* (a solution addresses many aspects across the whole system); `slotCard` is *how many atoms fill this one deliverable's template*. They are different facts, and the cross-check false-fails 11 correct slots (e.g. `Solution solves Aspect [many-to-many]` vs slot `one`). So the reverse direction of R3 — a plural-noun placeholder that should be a list — stays an authored fact, not a derived or cross-checked one. That cross-check was considered and **withdrawn** (architecture spec section 11, 2026-12-06). Composition is not a distinguished relation here (a Formal Problem Statement marks its parts with `po:isPartOf`, a Release Vision uses nine different verbs, and most edges touching a deliverable are ordinary relationships, not composition), so cross-checking would require tagging which predicates are compositional, creating a second owner. The slot map is the one authoritative statement of composition, and its drift guard is step 7a: every atom slot must match a formula placeholder, so it cannot silently gain or lose an atom.
8. **Emit.** Only if steps 1 to 7 all pass: write the four files plus `manifest.json`, each stamped with the edition.

What `compile.ts` does **not** check: that the formulas or examples are *good*. It checks that the data is well-formed and that each example follows its formula. Judgment about the content stays with the author and the pull request review.

## 4. Outputs

Four runtime files plus a manifest, written to `--out`. Every file carries the edition. Keys are sorted and arrays are ordered deterministically, so the output is byte-stable and diffable.

### manifest.json

```json
{
  "edition": "a1b2c3d",
  "builtAt": "2026-12-06T00:00:00Z",
  "counts": { "objects": 40, "edges": 105, "closurePairs": 1560, "recipes": 7 },
  "sourceHash": "<sha256 of problemops.ttl>",
  "warnings": []
}
```

The server reads `edition` from here (or from any file) and binds it into every receipt, so a deliverable traces to the exact rules it was built under.

### objects.json

A map keyed by slug. Null where a field is absent (for example, Task Flow has no formula).

```json
{
  "edition": "a1b2c3d",
  "objects": {
    "aspect": {
      "slug": "aspect",
      "label": "Aspect",
      "phase": "Criteria",
      "type": "Node",
      "question": "What challenging Scenario is happening in the world right now that needs to change for the audience?",
      "definition": "A challenging scenario happening in the world right now that should change for the audience; the current use case to solve.",
      "formula": "Today, [describe one challenging scenario situation (AKA a USE CASE) that happens in the world], leading to [audiences] [describe the consequence based on the challenge that happens today]",
      "constraint": "When describing the current use case scenario, DO NOT say \"No\" or \"Lack\" or \"Not\", say what \"IS\" happening. ...",
      "example": "Today, baristas hand-make every drink during the 8am rush, leading to commuters waiting 40 minutes and arriving late"
    }
  }
}
```

- `phase` is one of the four C's: `Criteria`, `Commitment`, `Collaboration`, `Change`.
- `type` is `Node`, `Attribute`, `Deliverable`, or `null`.
- Serves `get_object` (key lookup) and `list_objects` (map iteration).

### edges.json

A flat, ordered list of the 105 direct edges. The server builds the by-slug adjacency index on load; 105 edges makes that free.

```json
{
  "edition": "a1b2c3d",
  "edges": [
    {
      "subject": "result",
      "predicate": "isProducedBy",
      "predicateLabel": "is produced by",
      "object": "solution",
      "inverse": "produces",
      "cardinality": "one-to-one",
      "plainEnglish": "After it ships, the solution produces a result.",
      "workedExample": "Two weeks in, average morning wait fell from 9 minutes to 4."
    }
  ]
}
```

- `predicate` is the camelCase local name; `predicateLabel` is the readable form.
- Serves `get_relationships(slug)`: the server returns every edge where the slug is the subject (outgoing) or the object (incoming, read through the inverse).

### closure.json

A map keyed by `"from::to"`, so `traverse(from, to)` is a single lookup. Rows are the direct, inverse, and transitive pairs the closure pass produced (1,560 of them).

```json
{
  "edition": "a1b2c3d",
  "pairs": {
    "value-outcomes::roadmap": {
      "from": "value-outcomes",
      "to": "roadmap",
      "kind": "transitive",
      "distance": 3,
      "path": ["value-outcomes", "scope-of-outcomes", "release-scope", "roadmap"],
      "predicateChain": ["isAchievedBy", "isBundledInto", "isForecastBy"],
      "composedCardinality": "many-to-many",
      "plainEnglish": "Value outcomes are delivered through the scope that the roadmap forecasts."
    }
  }
}
```

- `kind` is `direct` (distance 1), `inverse` (the reverse of a direct edge), or `transitive` (distance 2 to 5).
- `path` is node slugs; `predicateChain` is the predicate local names along that path. (The example path above is illustrative of the shape, not a verified route.)
- Serves `traverse`. The server never recomputes this; it reads the row.

### recipes.json

A map keyed by deliverable slug. Drives `get_recipe` and feeds `assemble` the build order and the fixed template.

```json
{
  "edition": "a1b2c3d",
  "recipes": {
    "formal-problem-statement": {
      "deliverable": "formal-problem-statement",
      "parts": ["aspect", "audience", "customer-experience-of-the-problem", "root-of-the-problem", "story-of-the-problem"],
      "buildOrder": ["audience", "aspect", "root", "customer_experience", "story"],
      "slots": ["root", "aspect", "audience", "customer_experience", "story"],
      "template": "{root} because {aspect}. This is a problem for {audience} when {customer_experience}. This is a meaningful problem for {audience} to solve because {story}."
    }
  }
}
```

The connecting words live only in `template`, so `assemble` cannot inject glue. This is where the "for {audience} to solve" phrasing is pinned, making the "for us to solve" drift impossible by construction.

Compile builds this record from the deliverable object, not from a separate recipe file: `template` is the deliverable's `po:formula` with each authored placeholder (for example `[storytelling]`) rewritten to its `{slotName}`; `parts`, `buildOrder`, and `slots` come from the ordered slot map (section 7). Nothing in `recipes.json` is hand-written; it is derived from the formula plus the slot map.

Composition is served both ways from the same slot maps (architecture spec section 11). `recipes.json` gives the forward direction (a deliverable's `parts`). Compile also emits a reverse index, `partOf` in the manifest or its own small file, mapping each atom slug to the deliverables that are assembled from it, so "what is this atom part of" is one lookup. The reverse index is derived, deduplicated by atom, and carries the edition like every other file. No new RDF predicate is introduced; composition stays owned by the slot maps.

## 5. Failure behavior

- **Atomic.** Write to a temp directory, then swap into `--out` only when all seven validation steps pass. A failing build leaves the previous `data/` untouched and writes nothing new.
- **Non-zero exit with a report.** On failure, exit `1` and print the findings: the step that failed, each offending object or edge by slug, and what was expected. CI reads the exit code to block the merge.
- **No network, no model, no sheet.** Every input is a file in `ontology/`. The build is reproducible on any machine from the same commit.

## 6. Why these choices

- **Closure derived, not stored** (step 6): the edges own the relationships; the closure is a computed view. Deriving it at build time removes the second copy that would otherwise drift. (Data ownership: one owner per fact.)
- **Point-lookup shapes** (maps keyed by slug and by `from::to`): the output is shaped to the exact access pattern each tool uses, so the Worker does lookups, not scans. (Correct by construction.)
- **Edition in every file** binds the runtime atoms to the rules that produced them, which is what makes a receipt traceable forever.
- **Determinism** makes the build diffable: a pull request shows exactly what changed in the compiled data, not just the Turtle.

## 7. Recipe source: the slot map (resolved 2026-12-06)

A recipe is authored on the deliverable object in `problemops.ttl`, not in a separate file. The reasoning: the template a deliverable assembles into is already its `po:formula`, authored once and verified against its example by checkFormula. The only thing a formula cannot say on its own is which atom fills each placeholder (`[storytelling]` is prose, not a slug). That binding is the slot map, and it belongs next to the formula it pairs with, so the two are written, reviewed, and validated together and cannot drift into two files.

Each deliverable carries an ordered RDF collection of slot nodes. Order is the build order. Each node names the exact placeholder text as it appears in the formula, the slot name used in the template, the atom it is filled by, and whether it is single- or list-valued:

A slot is one of two kinds. An **atom** slot is filled by an existing object and carries a `po:fills`. A **freeform** slot is text the author writes in place (a Release Vision's vision statement, a Solution's "how"), carries no `po:fills`, and is covered only by the deliverable's own final checkFormula pass, not by an atom check. Every slot node is typed `po:Slot` so SHACL can target it.

Each atom slot also carries a `po:slotRole` of `part` or `reference` (2026-12-06). A **part** is a constituent the deliverable is composed of; a **reference** is an existing object the deliverable points to. The classification is grounded in each deliverable's own definition and constraint, not guessed: a Formal Problem Statement is "the combination of root, aspect, customer experience, and story" (and those four carry `po:isPartOf` edges), so they are parts; a Release Vision is "composed by reference", a Release Scope "bundles ... never the detail", Acceptance Criteria is "drawn from", a Prototype "shows how" an existing Solution reaches an existing Goal, so their atoms are references. The result is a structural fact about ProblemOps: the Formal Problem Statement is the only deliverable that synthesizes fresh parts (4 of them); every other deliverable assembles by reference. For assembly this tells the agent whether to **build** the atom here (a part) or **select** an existing validated one (a reference). The two `-> audience` references the earlier audit flagged are a subset of the 27 references; audience is always a referenced actor, never a part.

```turtle
po:FormalProblemStatement po:slotMap (
    [ a po:Slot ; po:placeholder "[Root of the problem]"       ; po:slotName "root"     ; po:slotKind "atom" ; po:slotCard "one" ; po:fills po:RootOfTheProblem ]
    [ a po:Slot ; po:placeholder "[one aspect of the problem]" ; po:slotName "aspect"   ; po:slotKind "atom" ; po:slotCard "one" ; po:fills po:Aspect ]
    [ a po:Slot ; po:placeholder "[audience]"                  ; po:slotName "audience" ; po:slotKind "atom" ; po:slotCard "one" ; po:fills po:Audience ]
    [ a po:Slot ; po:placeholder "[customer experience]" ; po:slotName "customer_experience" ; po:slotKind "atom" ; po:slotCard "one" ; po:fills po:CustomerExperienceOfTheProblem ]
    [ a po:Slot ; po:placeholder "[storytelling]"             ; po:slotName "story"    ; po:slotKind "atom" ; po:slotCard "one" ; po:fills po:StoryOfTheProblem ]
) .

# A partly-assembled deliverable mixes atom and freeform slots:
po:Solution po:slotMap (
    [ a po:Slot ; po:placeholder "[aspect]"  ; po:slotName "aspect" ; po:slotKind "atom" ; po:slotCard "one" ; po:fills po:Aspect ]
    # ... audience, goal, need ...
    [ a po:Slot ; po:placeholder "[describe HOW we will do it]" ; po:slotName "how" ; po:slotKind "freeform" ; po:slotCard "one" ]
) .
```

How compile uses it:

- **template** = the formula with every `po:placeholder` string replaced by `{slotName}`. A placeholder that appears more than once for the *same* slot (like `[audience]` in the FPS formula) is replaced in every spot and filled once. Matching is by exact placeholder text, never by guessing which words mean which atom. The one case this cannot handle is the *same* placeholder text standing for two *different* slots. The KPIs formula had this (`[KPI 1; KPI 2; ... KPI x;]` for both the user and the business metrics); it was disambiguated in the formula to `[user KPI 1; ...]` and `[business KPI 1; ...]`, and the example still follows (brackets are stripped by checkFormula). The rule stands as a guard, and the data currently satisfies it.
- **parts** = the `po:fills` atoms (slugs) of the atom slots. **buildOrder** = the deliverable's authored `po:buildOrder` list of atom slotNames, in dependency order (the sequence to construct the atoms, prerequisites first), which is distinct from the slot-map/formula order.
- **slots** = the `po:slotName` values, atom and freeform alike.
- `po:slotCard "list"` marks a slot filled by many atoms (a Release Vision's "Problems to solve", several Formal Problem Statements); `one` marks a single atom, including a single bundle atom like KPIs that itself lists several metrics.

New vocabulary: `po:Slot`, `po:slotMap`, on each slot node `po:placeholder`, `po:slotName`, `po:slotKind`, `po:slotCard`, and (atom only) `po:fills` and `po:slotRole`, plus `po:buildOrder` on the deliverable. The SHACL shapes gain `po:SlotShape` and `po:SlotFillShape` (one placeholder, one slotName, slotKind in {atom, freeform}, slotCard in {one, list}, slotRole in {part, reference}, at most one `po:fills` that is a `po:Object`, and atom-implies-fills-and-role / freeform-implies-neither). The checks that need the formula text and the graph together (placeholder-set equality, duplicate-placeholder, buildOrder permutation) live in `compile.ts` step 7, not SHACL.

Only deliverables that compose at least one existing atom carry a slot map. A deliverable written straight from its own formula (Use Case Scenario, BDD Scenario) carries none, and `get_recipe` simply has no recipe for it.

**Build order.** Each deliverable with a slot map also carries `po:buildOrder`, an ordered list of its atom slotNames giving the sequence to construct the atoms, prerequisites first. This is a separate, authored fact, because the order to *build* atoms is not the order they appear in the formula: a Formal Problem Statement reads "root because aspect ..." but is built audience, then aspect, then root (you find the root by asking why about the aspect). The order is grounded in the ontology's own dependency edges (audience `experiences` aspect; aspect `isRootedIn` root; need `isRequiredFor` goal; solution `achieves` outcome), and compile checks it is a permutation of the atom slots (step 7e). *Honest limit:* where two atoms have no edge between them, their relative position is a phase-then-formula default, not a derived dependency, so the order is correct on every dependency that exists but not uniquely determined overall. Freeform slots are not in the build order; the author fills them at assembly time.
