# Architecture review — recipes as MCP prompts (ADR 0006)

- Date: 2026-12-06
- Change ref: branch `recipes-prompts` (off `main` after #5 merged)
- Reviewer: fresh-context subagent (did not write the change) + judge
- Standard: the four questions + ADRs 0003/0004/0005/0006 (no repo `decisions.md` yet)

## Scope

New/changed: `src/prompts.ts` (new), `src/server.ts` (prompt-registration loop + ready
log), `test/prompts.test.ts` (new), `test/server.test.ts` (prompts/list + prompts/get),
`docs/adr/0006` (new), `README.md`.

## Dependency grep battery (run)

- `rg 'modelcontextprotocol|McpServer|registerPrompt' src/prompts.ts` → **no matches** (the generator is SDK-free; only `import type { Dataset }`).
- `rg 'prompts|buildDeliverablePrompt' src/tools.ts` → **no matches** (tools don't depend on prompts).

## Matrix (file × question)

Q1 boundary · Q2 ownership · Q3 dependency · Q4 error-handling

| File | Q1 | Q2 | Q3 | Q4 |
|---|---|---|---|---|
| src/prompts.ts | cleared (pure text gen; enforcement stays in tools.ts) | F2 fixed (`deliverableLabel` now the one owner) | cleared (type-only import) | F1 fixed (silent `continue` → loud buildOrder/slots assertion) |
| src/server.ts | cleared (thin wiring over `promptDeliverables`) | F2 fixed (uses shared `deliverableLabel`) | cleared (server→prompts one-way) | cleared (throw unreachable from registration; SDK surfaces a lazy throw as a JSON-RPC error) |
| test/prompts.test.ts | n/a | cleared (expectations from ds.recipes) | cleared | F1 covered (asserts every slot, incl. freeform, appears; drift throws) |
| test/server.test.ts | n/a | cleared | cleared (real stdio prompts path) | cleared |
| docs/adr/0006, README | cleared | cleared (recipe owns shape; prompt is a view) | — | — |

## Findings and resolutions

- **F1 (low, error-handling):** `if (!s) continue` would silently drop a slot from the
  guided steps if `recipes.json` and the generator ever disagreed, while the closing
  `assemble(...)` line still named it — the swallowed-failure pattern. **Resolved:**
  `buildDeliverablePrompt` now asserts `buildOrder` names exactly the slot set (catches a
  drop in either direction and duplicates) and throws otherwise; the lookup is now
  non-null. Tests assert every slot (atom and freeform) appears, and that a corrupted
  `buildOrder` throws.
- **F2 (low, ownership):** the label fallback `ds.objects.get(slug)?.label ?? slug`
  appeared three times. **Resolved:** extracted `deliverableLabel(ds, slug)`, used by
  `promptTitle`, `buildDeliverablePrompt`, and the server description.

## Confirmed clean

Read-through view (no drift): template, slots, build order, fills, cardinality all come
from the recipe at call time; the only literals are tool names and guidance prose. Throw
reachability: unreachable from server registration (iterates recipe keys), tested for
direct callers, and a lazy throw would surface as a JSON-RPC error (reported, not
swallowed). Over-engineering: 10 generated prompts vs one parametric is justified by
`prompts/list` discovery; no abstraction beyond the generator.

## Gate result

`npm run typecheck` clean · `npm test` 48/48 · `npm run shacl` OK (1615 subjects) ·
`npm run verify:data` OK. The buildOrder/slots drift guard is proven by a test that
corrupts a recipe and asserts the throw. No ontology or `data/` change — additive at the
transport layer.

## Verdict

**PASS** — both findings resolved; matrix complete, every cell cleared or n/a with evidence.
