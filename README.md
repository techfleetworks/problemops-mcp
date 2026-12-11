# problemops-mcp

The machine-readable data for [problemops.com](https://problemops.com): the
ProblemOps ontology and the compile step that turns it into the runtime lookup
files the MCP server reads.

## Layout

```
ontology/
  problemops.ttl          source of truth — 40 objects, 105 edges (RDF-star), 10 slot maps
  problemops-shapes.ttl   SHACL shapes for the structure
scripts/
  compile.ts              CLI: validate + derive + emit (thin wrapper)
  verify-data.ts          drift gate: committed data/ must equal a fresh build
  shacl_validate.py       SHACL gate (contract step 2)
  lib/                    parse.ts, closure.ts, checkFormula.ts, compile-core.ts, types.ts
src/
  tools.ts                the tools as pure functions — read + validate/assemble (transport-free)
  dataset-core.ts         buildDataset: parses the compiled files into the dataset + adjacency index (one owner)
  event.ts                the ToolEvent shape and the EventSink/EventSource seams (one owner)
  prompts.ts              one produce-<slug> MCP prompt per deliverable, generated from the recipes
  mcp.ts                  createMcpServer: registers every tool and prompt (shared by all transports)
  server.ts               entry: stdio transport
  http.ts                 entry: Streamable HTTP transport (Node) + bearer auth
  worker.ts               entry: Cloudflare Workers (Web-Standard transport)
  data.ts                 loadDataset: the dataset from data/*.json on the filesystem (Node)
  worker-dataset.ts       workerDataset: the same dataset from bundled JSON (Workers, no fs)
  eventlog.ts             EventLog + FileEventSource: append-only JSONL log, write and read (Node)
  worker-eventlog.ts      KvEventSink + KvEventSource: the same, to a Workers KV namespace
  learn-core.ts           analyzeEvents/formatReport: pure analytics, runtime-independent (one owner)
  learn.ts                the learning loop CLI over the event log (npm run learn)
  json-modules.d.ts       types the bundled-JSON imports for the Workers build
data/                     compiled runtime files (built, not hand-edited)
test/                     compile guard tests, tool tests, server integration, SHACL proofs
docs/adr/                 architecture decision records
problemops-compile-contract.md   the compile contract (inputs, steps, outputs)
```

## Build

```bash
npm ci
npm run build:dev          # compile ontology/ -> data/ (edition v0.1.0-dev)
# or stamp with a real edition:
npx tsx scripts/compile.ts --in ontology --out data --edition <sha|tag> [--strict]
```

`compile.ts` is a pure function of `ontology/` plus the edition stamp: no network,
no model, no sheet. It validates (parse, checkFormula, edge/predicate/recipe
integrity, and the R1/R2/R3 structural slot guards), derives the transitive
closure from the edges, and writes the files atomically — or exits non-zero with a
findings report and writes nothing.

## The gate

```bash
pip install -r requirements-dev.txt
npm run check              # SHACL + guard tests + data-drift gate
```

Nothing merges that fails SHACL, the compile guards, the tests, or the data-drift
check (see `.github/workflows/ci.yml`). Each guard carries a mutation test that
fails when the guard is neutralized, so a green build means the guards actually
catch what they claim.

## Outputs

| File | Keyed by | Serves |
|---|---|---|
| `objects.json` | slug | `get_object`, `list_objects` |
| `edges.json` | (ordered list) | `get_relationships` |
| `closure.json` | `from::to` | `traverse` |
| `recipes.json` | deliverable slug | `get_recipe`, `assemble` |
| `partof.json` | atom slug | reverse composition lookup |
| `manifest.json` | — | edition, counts, source hash, warnings |

Every file carries the edition stamp, so a deliverable traces to the exact rules it
was built under. See `docs/adr/0001-ontology-compile-step-and-structural-guards.md`.

## The server

```bash
npm run serve             # starts the MCP server over stdio
npm run serve:http        # starts the same server over Streamable HTTP (POST /mcp, GET /health)
npm run deploy:worker     # deploys the same server to Cloudflare Workers (wrangler deploy)
```

The HTTP transport (`src/http.ts`) serves the same tools and prompts as stdio — both build
the server from one `createMcpServer` (`src/mcp.ts`), so the pure tools are reused across
transports unchanged. It is stateless (a fresh server per request) and gates `/mcp` with an
optional bearer token (`PROBLEMOPS_HTTP_TOKEN`, constant-time check); host/port are
`PROBLEMOPS_HTTP_HOST` (default `127.0.0.1`) and `PROBLEMOPS_HTTP_PORT` (default 3000). It is
safe by default: it refuses to start on a non-loopback bind with no token (override with
`PROBLEMOPS_HTTP_ALLOW_OPEN=1`), and validates the `Host`/`Origin` header against an allowlist
(DNS-rebinding protection). See `docs/adr/0007-streamable-http-transport.md`.

The **Cloudflare Workers** entry (`src/worker.ts`, `wrangler.jsonc`) serves that same
`createMcpServer` over the SDK's Web-Standard transport (Fetch `Request`/`Response`) — no
third registration. The two Node-filesystem seams are replaced for the edge: the compiled
`data/*.json` is bundled at build time (`src/worker-dataset.ts`, no `readFileSync`), and the
event log is a Cloudflare KV sink (`src/worker-eventlog.ts`, behind the same `EventSink`
seam as the file log, so `createMcpServer` is unchanged). The index build (`buildDataset`,
`src/dataset-core.ts`) and the sink contract (`src/event.ts`) are shared by both runtimes,
so neither forks. The edge carries the HTTP security posture: bearer auth
(`PROBLEMOPS_HTTP_TOKEN` as a Worker secret, constant-time Web-Crypto compare), fail-closed
when no token is set (the edge is always public; override with `PROBLEMOPS_HTTP_ALLOW_OPEN=1`),
a 1 MiB body-size cap, and an optional native rate-limit binding. Set the token with
`npx wrangler secret put PROBLEMOPS_HTTP_TOKEN` and the KV namespace with
`npx wrangler kv namespace create EVENTS`. See
`docs/adr/0009-cloudflare-workers-deployment.md`.

Eight tools. Five read the ontology, so an agent fetches it instead of working from
memory: `list_objects`, `get_object`, `get_relationships`, `traverse`, `get_recipe`.
Two enforce it:

- `validate(slug, text)` — does a draft reproduce every fixed phrase its formula
  requires? Returns ok, or the missing phrases. Structure, not quality.
- `assemble(deliverable, fills)` — composes a deliverable from its compiled template.
  Every atom slot is validated against its part's formula and every freeform slot must
  be filled; nothing is assembled from an unchecked part. The fixed structure between
  the slots is the template's, not the caller's — so the scaffolding can't be rewritten,
  though a fill may still carry extra prose around the phrases its formula requires.

And one reports on usage:

- `learn(format?)` — analytics over the recorded event log (below): which objects' drafts
  `validate` rejects most, which deliverables `assemble` refuses and at which slot, and
  latency by tool. `text` (default) for a readable report, `json` for the raw numbers.
  Read-only — it reports, it changes nothing. Present only where a log is readable (stdio
  and HTTP always; Workers when the `EVENTS` KV is bound). See
  `docs/adr/0010-learning-loop-as-mcp-tool.md`.

The tools are pure functions (`src/tools.ts`) wired to MCP in `src/mcp.ts` (shared by the
stdio, HTTP, and Workers entry points); the server reads the compiled `data/` files, never the ttl. See
`docs/adr/0003-mcp-server-read-tools.md` and
`docs/adr/0004-validate-and-assemble-enforcement-tools.md`.

The server also exposes one MCP **prompt** per composed deliverable (`produce-<slug>`,
`src/prompts.ts`): a guided path that walks an agent through `get_object` → `validate` →
`assemble` for that deliverable, generated from the recipe so it can't drift from the
ontology. See `docs/adr/0006-recipes-as-mcp-prompts.md`.

Every tool call is recorded to an append-only JSONL event log (`src/eventlog.ts`): one
line per call with `{ ts, edition, tool, args, outcome, ms }` — the raw material for the
learning loop. `outcome` is `ok` | `rejected` | `not-applicable` | `error`, so a
`validate` rejection or `assemble` refusal (both returned as data, not errors) is
counted as such. The path is `PROBLEMOPS_EVENT_LOG` if set, else `logs/events.jsonl`
(gitignored). Logging a call can never make it fail. See
`docs/adr/0005-append-only-event-log.md`.

```bash
npm run learn             # analyze the event log (add --json for the raw numbers)
```

The learning loop turns that log into a report: which objects' drafts `validate` rejects
most, which deliverables `assemble` refuses, and which slot caused each refusal (replayed
from the args — the detail the log deliberately did not store). It reads; acting on the
insight stays a human decision. The analytics are pure (`src/learn-core.ts`, reused by both
the CLI and the `learn` tool so they can't disagree); `src/learn.ts` is the Node CLI, and
the read side is the `EventSource` seam (`FileEventSource`, `KvEventSource`) — the
counterpart to the write-side `EventSink`. See `docs/adr/0008-learning-loop-analytics.md`
and `docs/adr/0010-learning-loop-as-mcp-tool.md`.
