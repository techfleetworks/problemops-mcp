# 11. Strengthen the formula conformance check: order, multiplicity, no unfilled slots

- Status: proposed (pending review — includes one ontology content edit to accept)
- Date: 2026-12-08
- Deciders: Morgan Denner
- Numbering note: 0010 is reserved by open PR #11 (the learn tool); this is 0011.

## Context

`checkFormula` (`scripts/lib/checkFormula.ts`, ADR 0004) is the single owner of "does this
text conform to its formula." Three callers depend on it, so it cannot drift:
`validate` (`src/tools.ts`), the `assemble` self-invariant (`src/tools.ts`), and compile
step 3 (`scripts/lib/compile-core.ts`), which runs it over every object's own `example`
at build time.

The check, as inherited from the sheet, was: strip the `[slots]`, keep the fixed phrases
of ≥10 characters, and require each **distinct** phrase to be present **at least once, in
any order**, as a substring. An evaluation of the ruleset against real agent work (ten
`formal-problem-statement` drafts about graduate job-market problems) showed how little
that enforces. The ablation (`observed`, re-runnable in `scratchpad/ablation.ts` +
`audit.ts` on edition `v0.1.0-dev`):

- Pure nonsense carrying the fixed phrases **passes** all five atoms.
- A **one-link** root passes, though the root formula depicts the "is a problem for" link
  **five** times (its whole point is the 5-why chain).
- Fixed phrases **out of order** pass.
- A draft with a leftover `[placeholder]` passes.

So the gate proved structure-presence only, and even that loosely: it discarded the order
and the multiplicity the formula already encodes.

## Decision

Strengthen the single owner with three rules, each **derived from the formula itself** (no
new per-object schema):

- **R1 — multiplicity.** A fixed phrase the formula repeats N times must appear N times.
- **R2 — order.** The fixed phrases must appear in the formula's sequence.
- **R3 — no unfilled slot.** The text must contain no leftover `[placeholder]`.

R1 and R2 are one greedy left-to-right cursor scan over the fixed phrases (duplicates
kept, in order); R3 is a scan for any `\[[^\]]*\]` in the text. The return type is
unchanged (`string[]` of failures), so `validate`, `assemble`, and the compile step are
untouched at their call sites.

## Consequences

- **Measured fallout** (`observed`, `scratchpad/premeasure.ts` over the 39 objects that
  have a formula + example): R2 and R3 break **0** existing examples. R1 breaks exactly
  **1** — `root-of-the-problem`'s own example demonstrated **4** of the 5 why-links its
  formula specifies. The compile gate exists precisely to make an example demonstrate its
  formula, so this is a real content gap the rule surfaced. Resolved by adding the fifth
  link to the example ("Losing income is a problem for commuters because they cannot
  cover rent and essentials."). **This wording is mine and is flagged for review.**
- The ten composed `formal-problem-statement` texts from the eval still pass the
  strengthened self-invariant (**10/10**, `observed`).
- **Discriminating test** (`test/strengthen-formula.test.ts`): the one-link root, the
  out-of-order story, and the leftover-bracket draft flip to **FAIL**; the five-link root
  and a full conforming `assemble` **PASS**; a guard asserts the formula contributes five
  links, so neutralizing the extraction fails the test (verifiable-quality-gates).
- After the example fix, `npm run build:dev` is OK and `npm run check` passes (see PR).

## Conformance vs adequacy (the honest limit)

- **Conformance** — all three rules raise it, and all are mechanically enforced and proven.
- **Adequacy** — none of them reach it. They are still structural/substring checks:
  presence, count, order, filled. They cannot judge whether the content is a genuinely
  good root cause, a real audience segment, or a true journey moment. That residual needs
  an LLM-as-judge atom or human review; a stricter regex is not semantic validation.

## Alternatives considered

- **Soften R1 to "≥2 occurrences"** to avoid touching content — rejected: it does not
  honor the multiplicity the formula states and still lets a two-link draft stand in for a
  five-link chain.
- **Fork a second, stricter checker** — rejected: a second owner of formula conformance is
  exactly the drift ADR 0004 avoided; `validate` and the compile step would diverge.
- **Replace the ≥10-char heuristic with an explicit compiled `requiredPhrases` list** (with
  counts and order) — deferred: a larger data-model change; recorded as future work. It
  would also let the gate stop silently dropping sub-10-char connectives ("because",
  "when") that are semantically required.

## Open gaps (not-assessed)

- Only the five `formal-problem-statement` atoms were probed adversarially; the other
  recipes' runtime drafts were exercised only through `npm run check`, not hunted for
  order/multiplicity edge cases.
- R3 forbids any `[...]` in text; if a deliverable ever needs literal brackets it would be
  rejected (none in the ontology today).
- The root example's new fifth link is unreviewed content.
