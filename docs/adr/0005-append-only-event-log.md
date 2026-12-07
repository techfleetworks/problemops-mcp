# 5. The append-only tool-call event log

- Status: accepted
- Date: 2026-12-06
- Deciders: Morgan Denner

## Context

The server answers tool calls (ADR 0003) and enforces conformance (ADR 0004). None
of it is recorded, so there is no way to ask the questions the learning loop exists to
answer: which objects get fetched most, how often `validate` rejects a draft and for
which formula, how often `assemble` refuses and at which slot. The next item in the
build order is the raw material for that loop: an append-only record of every tool
call and its observed outcome.

This is telemetry, not ontology. ADR 0001 and 0003 say the server reads the compiled
data read-only and never writes it. That still holds — the event log is the server's
own operational record, written to its own file, never touching `data/`.

## Decision

Add `src/eventlog.ts`: a small file-backed, append-only JSONL log, and record one
event per tool call at the server's dispatch boundary.

**What is recorded (observed facts only):**

```
{ ts, edition, tool, args, outcome, ms }
```

`ts` (ISO 8601), the `edition` the server is running, the `tool` name, the `args` the
caller sent, the observed `outcome` class, and the wall-clock `ms` it took.

`outcome` is one of `ok` | `rejected` | `not-applicable` | `error`, produced by
`classifyOutcome` in `src/tools.ts` (which owns the result shapes). This distinction
matters: `validate` and `assemble` report a *rejection* as data, not as a thrown error,
so "the call returned" is not "the draft passed". A plain error flag would log a
rejected `validate` identically to an accepted one, and the log could not answer its own
reason for existing ("how often does `validate` reject, how often does `assemble`
refuse"). `rejected` names that, directly, without a replay.

What is **not** stored is the *detail*: which phrases a `validate` missed, which slot an
`assemble` refused. That detail is a pure function of `args` at a given `edition`, so the
learning loop replays it rather than the log keeping a second copy (data ownership — the
args plus the versioned ontology are the owner). This replay assumes two things the
compile step already provides: a build's `edition` is stamped from its source (a sha or
tag; the dev build uses the static `v0.1.0-dev`), so it changes when the data changes,
and that edition's compiled `data/` stays retrievable. `outcome` and `ms` are the
exception — they are *observed* facts about this specific call, not re-derivations, the
same way `isError` would have been.

**Boundary placement.** Recording is a cross-cutting dispatch concern, so it lives in
`src/server.ts`'s `wrap`, which already sees every call, its name, and its args. The
pure tools in `src/tools.ts` stay unaware of logging (they take no logger, do no I/O),
so they remain unit-testable without a transport or a filesystem. `src/eventlog.ts` is
dumb persistence: it knows how to append and read JSONL, nothing about tools.

**Error handling — logging must never fail a tool call.** `EventLog.append` wraps its
own file write in try/catch and reports a failure to stderr, then returns. A full disk
or an unwritable path degrades telemetry; it must not turn a good tool result into an
error. This is a deliberate report-and-continue (the primary operation is the tool
call, and it is already complete when we record), not a swallowed error: the failure is
surfaced on stderr, and the tool result is unaffected either way.

**Append-only.** One JSON object per line, opened in append mode, never rewritten —
tamper-evident by construction, the same discipline `compliance-data-lifecycle` applies
to audit logs. Rotation is out of scope here.

**Configuration.** The log path is `PROBLEMOPS_EVENT_LOG` if set, else
`logs/events.jsonl` next to the package. `logs/` is gitignored; the file is runtime
state, never committed.

## Consequences

- Every tool call is now recorded with enough to drive the learning loop, and nothing
  more. Tests read the JSONL back to prove recording end to end (a real stdio server
  with `PROBLEMOPS_EVENT_LOG` pointed at a temp file).
- A fail-safe test proves an unwritable log path does not break a tool call.
- The tools and the ontology read path are untouched; this is purely additive at the
  dispatch layer.
- **Honest limits:** `args` are stored in full, so a large `assemble` draft is written
  verbatim; the log is local, unrotated, and unencrypted. That is fine for a local
  stdio server whose file the user owns; a hosted transport would need rotation,
  size caps, and a retention policy, which is a later change (and belongs with the HTTP
  transport). No read tool exposes the log yet — consumption is the learning loop's job,
  a separate item.
