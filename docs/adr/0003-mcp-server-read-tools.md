# 3. MCP server read tools over stdio

- Status: accepted
- Date: 2026-12-06
- Deciders: Morgan Denner

## Context

The compile step (ADR 0001) produces the runtime lookup files. The next layer in
the build order (architecture spec section 6, step 3) is the server that an agent
talks to: the read tools that let it fetch the real ontology instead of working
from memory (fetch-never-recall). The enforcement tools (`validate`, `assemble`)
come after, in their own change.

## Decision

Add an MCP server (`src/server.ts`) over **stdio**, exposing five read tools:

- `list_objects` — all objects: slug, label, type, phase, one-line definition.
- `get_object(slug)` — the full spec (formula, constraint, example, phase, type,
  definition, question).
- `get_relationships(slug)` — the object's direct edges: `outgoing` (slug is
  subject) and `incoming` (slug is object, read back through the inverse, with the
  cardinality inverted), each with plain English and a worked example.
- `traverse(from, to)` — the closure row: distance, node path, predicate chain,
  composed cardinality, plain English.
- `get_recipe(deliverable)` — the build recipe (parts, build order, slots, fixed
  template); deliverables that compose no atoms return `hasRecipe: false` with the
  reason, not an error.

**Separation of transport from logic.** The tools are pure functions over a
`Dataset` in `src/tools.ts`; `src/server.ts` only wires them to MCP. So the tools
are unit-tested without a transport, and a future HTTP transport reuses them
unchanged (dependency direction: logic does not import the SDK).

**The server reads the compiled files, never the ttl** (`src/data.ts`), consistent
with ADR 0001: it loads `objects/edges/closure/recipes/partof.json` once, builds
the outgoing/incoming adjacency index in memory, and caches. No RDF at runtime.

**Errors report, never fabricate.** An unknown slug raises a `ToolError` that the
server returns as an `isError` result with a suggestion, rather than guessing or
crashing (fetch-never-recall extends to failure: say "no such object", do not
invent one).

## Consequences

- An agent can now fetch every object, relationship, path, and recipe over MCP.
- Tests: unit tests for each tool (`test/tools.test.ts`) and an integration test
  that spawns the real stdio server and drives it with an MCP client
  (`test/server.test.ts`), proving `tools/list` and `tools/call` work end to end,
  including the isError path.
- `validate` and `assemble` are deliberately **not** in this change; they are the
  enforcement layer and land next, so this PR stays a reviewable read-only slice.
- **Honest limit:** stdio only; the hosted HTTP (Cloudflare Workers) transport is a
  later change. The read tools are not yet rate-limited or authenticated, which is
  fine for stdio (local, per-process) and is a transport concern for the HTTP step.
