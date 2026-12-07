# Architecture review — learning loop analytics (ADR 0008)

- Date: 2026-12-06
- Change ref: branch `learning-loop` (off `main` after #7 merged)
- Reviewer: fresh-context subagent (did not write the change) + judge
- Standard: the four questions + ADRs 0003/0004/0005/0008 + skeptical-audit (honest analytics)

## Scope

New/changed: `src/learn.ts` (new — `analyzeEvents` + `formatReport` + CLI), `test/learn.test.ts`
(new), `package.json` (`learn`), `docs/adr/0008` (new), `README.md`.

## Dependency grep battery (run)

- Transport grep on `src/learn.ts`: no `http`, `StreamableHTTP`, `McpServer`, `registerTool`,
  or `server` import/call — the only hits were the words "validate"/"assemble" in the Report
  type and output strings. The analytics layer depends on no transport.
- Reuse grep: line 10 imports `assemble` from `./tools.ts`, called at the replay site. No
  refusal logic is reimplemented; `learn.ts` reads `r.assembled` and `s.ok`/`s.slotName` from
  the real `AssembleResult`/`SlotReport`. One owner for "what does assemble do" is preserved.

## Matrix (file × question)

Q1 boundary · Q2 ownership · Q3 dependency · Q4 error-handling

| File | Q1 | Q2 | Q3 | Q4 |
|---|---|---|---|---|
| src/learn.ts | cleared (pure `analyzeEvents`/`formatReport`; I/O only in `main()` behind the run-guard) | F2 fixed (denominator semantics); replay reuses `assemble`, one owner | cleared (imports data/eventlog/tools/node:url; no transport; nothing imports it back) | F1 + F3 fixed (malformed guard, counter partition); replay try/catch correctly scoped |
| test/learn.test.ts | n/a | cleared | cleared | F4 fixed (added malformed, prototype-key, verdict-only, no-slot, replay-as-pass tests) |
| package.json, README, ADR 0008 | cleared (honest-scope claim accurate — reports only, edits nothing) | — | — | — |

## Findings and resolutions

- **F1 (med, error-handling + @security):** a bad/old log line (`readEvents` parses JSON but
  does not shape-check) could crash the whole report (`e.tool` on `null`) or yield NaN/undefined
  buckets; and a hostile logged key (`slug: "constructor"`, `"toString"`) resolved to an
  inherited `Object` member and string-concatenated the tally (prototype pollution). **Resolved:**
  all counters are null-prototype maps (`Object.create(null)`); a guard at the top of the loop
  skips any event missing a string `tool`/`outcome`/`edition` or a finite numeric `ms` and counts
  it as `totals.malformed`. Tested (null + `{}` + NaN-ms skipped and counted; `constructor`/
  `toString` slugs tally as numbers).
- **F2 (low, ownership — a value that means two things):** the `validate`/`assemble` `calls`
  denominators counted every event for that slug/deliverable, including `error` (a typo'd slug)
  and `not-applicable`, so "r/n rejected" understated the real rejection rate and a typo'd slug
  became its own row. **Resolved:** `calls` counts only verdict outcomes (`ok`/`rejected`); the
  report line is labelled "of verdicts". Tested.
- **F3 (med, honest analytics):** `replay.matched` conflated three outcomes — a real match with a
  failing slot, a replay that now *passes* (same edition label but diverged data), and a refusal
  with no per-slot cause (`slots: []`) — so the sum of `refusedSlots` was untied to `matched` and
  the "now passes" divergence hazard was hidden. **Resolved:** split into `reproducedWithSlots`,
  `reproducedNoSlot`, `reproducedAsPass`, with `skippedOtherEdition`/`skippedError`; the five
  partition the refused count. A test asserts that partition holds in every replay case.
- **F4 (low, test-coverage):** F1–F3 paths were untested. **Resolved:** added five tests
  (malformed-line skip, prototype-key safety, verdict-only denominator, no-per-slot-cause bucket,
  replay-as-pass divergence), each asserting the replay-partition invariant where relevant.

## Cleared, with evidence (not findings)

- Counts: each event increments each counter once; `continue` skips only the replay, after the
  totals/refusal counters are incremented. Tallying `!s.ok` slots matches `assemble`'s own
  `failed = reports.filter(r => !r.ok)` predicate (one owner).
- An `assemble` that throws is logged `error` (not `rejected`), so it is never replayed; a replay
  that throws is `skippedError`. Narrowing of `args` (`?? {}` + `typeof === "string"` guards) is
  safe for null/string/number args; any throw is caught.
- Two-tier design (observed counts vs replayed detail) is what ADR 0005 designed for; the cost is
  one small branch. Proportionate, not over-engineered.

## Gate result

`npm run typecheck` clean · `npm test` 66/66 · `npm run shacl` OK (1615 subjects) ·
`npm run verify:data` OK. No ontology or `data/` change (`learn.ts` reads the compiled files and
the gitignored event log only).

## Verdict

**PASS** — all four findings resolved; matrix complete, every cell cleared or n/a with evidence.

## Honest limit carried forward

This is the analysis side, not an autonomous loop: it reports and edits nothing. Like the event
log it is a Node-filesystem, offline tool (reads local JSONL); a hosted deployment that logs to a
Workers sink would analyze from there. Exposing the summary as an MCP tool is possible later and
is not in this slice.
