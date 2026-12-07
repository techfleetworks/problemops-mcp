# 8. The learning loop: analytics over the event log

- Status: accepted
- Date: 2026-12-06
- Deciders: Morgan Denner

## Context

The event log (ADR 0005) records every tool call: `{ ts, edition, tool, args, outcome,
ms }`. It was built to be the raw material for a learning loop, but nothing reads it yet.
The last item in the build order is the read side: turn those lines into the answers the
log exists to give — which formulas get rejected most, how often `assemble` refuses and
at which slot, how calls split across editions.

ADR 0005 made a deliberate choice: store observed facts (the `outcome` class, the args),
not derived detail (which phrases a `validate` missed, which slot an `assemble` refused),
because the detail is a pure function of the args at a given edition. The learning loop is
where that pays off: the headline counts come straight from `outcome`, and the deeper
detail is **replayed** from the args against the compiled ontology.

## Decision

Add `src/learn.ts`: a pure `analyzeEvents(events, ds)` that returns a report, a
`formatReport` that renders it, and a thin CLI (`npm run learn`) that reads the event log
and prints it.

**Two tiers of evidence, kept apart.**

- **Observed, no replay.** Totals by tool and by outcome; distinct editions; per-object
  `validate` reject counts (group `validate` events by `args.slug`, count `outcome:
  "rejected"`) — "which formulas get rejected most"; per-deliverable `assemble` refusal
  counts; simple latency (count, avg, max `ms`) by tool. These are read straight from the
  recorded facts and are exact.
- **Derived by replay.** The *failed slot* of a refused `assemble` is not stored, so the
  analyzer replays `assemble(ds, deliverable, fills)` on the logged args and tallies the
  slots that come back failing. Replay is only sound against the edition the call ran
  under, so it replays **only** events whose `edition` matches the loaded dataset; others
  are counted as `skippedOtherEdition`, and an arg that no longer resolves (a slug removed
  since) is counted as `skippedError`. Nothing is guessed: a number that could not be
  reproduced is reported as skipped, not invented.

**Pure core, thin CLI.** `analyzeEvents` and `formatReport` are pure and unit-tested;
the CLI reads the log (`readEvents`) and the dataset (`loadDataset`) and prints. Replay
reuses the real `assemble` from `src/tools.ts` — one owner for "what does assemble do",
so the analysis can't disagree with the tool.

## Consequences

- `npm run learn` turns the event log into a readable report (and `--json` for the raw
  numbers); an operator sees which formulas and slots cost agents the most and can improve
  those formulas, examples, or prompts.
- Tests: `analyzeEvents` on synthetic events (totals, outcome split, validate-reject
  ranking), a replay test (a refused `assemble` event's failing slot is recovered against
  the real dataset), an edition-skew test (a foreign-edition event is skipped, not
  replayed), and an unresolvable-arg test (counted as `skippedError`, no crash).
- **Honest limit — this is the analysis, not an autonomous loop.** It reports; it does not
  change a formula, a prompt, or a weight. Closing the loop (acting on the insight) stays a
  human decision, by design — the alternative (a server that rewrites its own ontology from
  usage) is neither asked for nor safe. It is also offline and file-based: it reads the
  local JSONL, so like the event log it is a Node-filesystem tool; a hosted deployment that
  logs to a Workers sink would analyze from there instead. Exposing the summary as an MCP
  tool is possible later but is not in this slice.
