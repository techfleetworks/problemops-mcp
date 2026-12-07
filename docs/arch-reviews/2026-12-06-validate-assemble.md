# Architecture review — validate + assemble (ADR 0004)

- Date: 2026-12-06
- Change ref: branch `validate-assemble` (stacks on `server-read-tools`, PR #3)
- Reviewer: fresh-context subagent (did not write the change) + judge
- Standard: the four questions + ADRs 0001/0003/0004 (no repo `decisions.md` yet — see note)

## Scope

Changed/new files reviewed:
`src/tools.ts`, `src/server.ts`, `src/data.ts`, `scripts/lib/compile-core.ts`,
`test/enforcement.test.ts` (new), `test/server.test.ts`, `test/compile.test.ts`,
`docs/adr/0004` (new), `README.md`.

## Dependency grep battery (run)

- `rg -n -i '(request|response|session|cookie|req\.|res\.|window|document)' src/tools.ts src/data.ts scripts/lib/` → **no matches** (no transport leak into the logic layer).
- `rg -n 'modelcontextprotocol|McpServer|StdioServer|registerTool|z\.' src/tools.ts` → **no matches** (the MCP SDK and zod live only in `src/server.ts`; the tools are transport-free).

## Matrix (file × question)

Q1 boundary · Q2 ownership · Q3 dependency · Q4 error-handling

| File | Q1 | Q2 | Q3 | Q4 |
|---|---|---|---|---|
| src/tools.ts | cleared (rule in `missingFixedPhrases`) / F4 fixed | cleared (one owner: checkFormula) / F3 fixed | cleared (greps empty; pure import) | cleared (structured refusals; ToolError) / F2 fixed |
| src/server.ts | cleared (wiring only) | n/a (owns no data) | cleared (tools public API only) | cleared (`wrap` → isError) |
| src/data.ts | n/a (type) | cleared (shared `Slot` type) | cleared (type-only import) | n/a |
| scripts/lib/compile-core.ts | cleared (compile owns slot spec) | F1 (doc reworded) | cleared (no transport import) | cleared (violations-first) / F3 guard added |
| test/enforcement.test.ts | cleared | cleared (fixtures from ontology examples) | cleared | F2 fixed (invariant now tested) |
| test/server.test.ts | cleared | cleared | cleared | cleared |
| test/compile.test.ts | cleared | cleared | cleared | 7b mutation proof added |
| docs/adr/0004, README.md | cleared / overclaims softened (F1, F4) | — | — | — |

## Findings and resolutions

- **F1 (low, ownership/doc):** `parts`/`buildOrder` are derived views beside `slots`, not a
  parallel source. **Resolved:** ADR reworded — `slots` is the source `assemble` reads;
  `parts`/`buildOrder` are derived in the same pass and cannot drift.
- **F2 (med, error-handling/gate):** the self-proving invariant throw was untested, so
  "mutation-proven" was over-claimed. **Resolved:** added a test that corrupts a recipe
  template (drops the only ≥10-char fixed phrase) and asserts `assemble` throws.
- **F3 (med, boundary/ownership):** "an atom slot's fills type must have a formula" was
  enforced only at runtime; an author could ship a silently un-assemblable deliverable.
  **Resolved:** added compile step-7b violation + mutation test; the runtime branch is now
  unreachable defensive code; moved non-phrase causes out of `missing` into a `reason` field.
- **F4 (med, boundary/correctness):** template fill was a sequential substitution — a fill
  containing a `{slot}` token could be clobbered. **Resolved:** single-pass regex fill +
  regression test; README/ADR "cannot inject glue / conformant by construction" softened to
  the honest bound (scaffolding is fixed; fills may carry extra prose).

## Gate result

`npm run typecheck` clean · `npm test` 37/37 · `npm run shacl` OK (1615 subjects) ·
`npm run verify:data` OK. Each structural guard (R1/R2/R3, step-3/4/5/7b/7d/7e, the atom
check, the invariant throw) carries a test that fails when the guard is neutralized.

## Verdict

**PASS** — all four findings resolved; matrix complete, every cell cleared or n/a with evidence.

## Note (standard gap)

This repo has no `decisions.md` and no arch-review gate (`check:architecture`,
`check-arch-review-coverage`). The ADRs serve as the decision record and `npm run check`
(SHACL + guard tests + data-drift) is the mechanical gate, wired blocking in CI. Seeding a
`decisions.md` and the coverage gate is a reasonable later change, not part of this slice.
