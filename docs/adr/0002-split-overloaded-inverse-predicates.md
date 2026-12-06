# 2. Split overloaded inverse predicates

- Status: accepted
- Date: 2026-12-06
- Deciders: Morgan Denner

## Context

`compile.ts` step 5 reported that several inverse verbs were each claimed as the
`owl:inverseOf` of more than one forward predicate. `owl:inverseOf` is a bijection:
if `A owl:inverseOf C` and `B owl:inverseOf C`, then `A` and `B` are asserted to be
the same property. The forwards involved are not the same relation, so the
assertion is false — the "one verb, two inverses" modeling bug the 2026-12-05
predicate split set out to remove, with seven cases still present.

Counting is subtle: `owl:inverseOf` is symmetric, so a declaration like
`measure owl:inverseOf isMeasuredBy` combined with `isMeasuredBy owl:inverseOf
measures` overloads `isMeasuredBy` (it ends up with two inverses) even though no
single line repeats. The compile check accounts for this symmetry; a
declaration-only scan does not, and undercounts.

The seven overloaded clusters, with the real edge behind each forward:

| Inverse verb | Forwards claiming it (edge) |
|---|---|
| `bounds` | `isBoundedBy` (scope→problems), `stayWithin` (AC→scope) |
| `incurs` | `incurredToDeliver` (costs→scope), `isIncurredBy` (tradeoff→solution) |
| `isCommittedIn` | `commits` (scope→usecase), `commitsTo` (vision→usecase) |
| `isShownBy` | `shows` (prototype→solution), `showsWhetherItAchieved/Met/Solved` (result→goal/need/problem) |
| `measures` | `isMeasuredAgainst` (result→kpis), `isMeasuredBy` (vision→kpis) |
| `isMeasuredBy` | `measure` (kpis→goal) + the symmetric claim above |
| `delivers` | `comeFromSolving` (value→aspect) + `delivers` is itself a forward edge (release→scope) |

## Decision

Give every forward predicate its own unique inverse. The inverse verbs are
**inverse-only labels** (none is used on an authored edge), so for each cluster one
forward keeps the shared inverse and the others get new, distinct, grounded inverse
verbs. No forward edge predicate is renamed; only `owl:inverseOf` declarations
change, plus the new inverse verbs are declared as `owl:ObjectProperty`
`subPropertyOf po:relatesTo`.

| Forward (edge) | Old inverse | New inverse | Grounded in |
|---|---|---|---|
| `stayWithin` (AC→scope) | bounds | `limits` | "AC stay inside the committed scope" |
| `isIncurredBy` (tradeoff→solution) | incurs | `bears` | "a solution bears a trade-off" |
| `commitsTo` (vision→usecase) | isCommittedIn | `isCommittedToBy` | "the vision commits to the use case" |
| `isMeasuredAgainst` (result→kpis) | measures | `judges` | "you judge the result against the KPIs" |
| `measure` (kpis→goal) | isMeasuredBy | `isQuantifiedBy` | "a KPI is the number/metric" |
| `showsWhetherItAchieved` (result→goal) | isShownBy | `isAchievementShownBy` | "shows whether the goal was achieved" |
| `showsWhetherItMet` (result→need) | isShownBy | `isMetShownBy` | "shows whether the need was met" |
| `showsWhetherItSolved` (result→problem) | isShownBy | `isResolutionShownBy` | "shows whether the problem was solved" |
| `comeFromSolving` (value→aspect) | delivers | `yields` | "solving the aspect yields the value" |

Kept pairs — `isBoundedBy↔bounds`, `incurredToDeliver↔incurs`,
`commits↔isCommittedIn`, `isMeasuredBy↔measures`, `shows↔isShownBy`,
`delivers↔isDeliveredBy` — each now owns its inverse uniquely.

**Promote the check to a build-failing violation.** The overloaded-inverse finding
was a warning; it is now a violation in compile step 5, so a reintroduced overload
blocks the merge. A mutation test (`test/compile.test.ts`) points `stayWithin`'s
inverse back at `bounds` and asserts the build fails.

## Consequences

- Every property has exactly one inverse; `compile.ts` reports zero overloaded
  inverses, and the closure's reverse-direction labels are now unambiguous.
- Nine new inverse verbs are added to the vocabulary, inverse-only.
- The guard is enforced going forward, not just cleaned once.
- **Honest limit:** the nine new verb names are grounded in each edge's plain
  English but are a naming choice; they are easy to rename (inverse-only, one line
  each plus the declaration). The *structure* — one inverse per property — is the
  invariant the gate enforces, independent of the names.
