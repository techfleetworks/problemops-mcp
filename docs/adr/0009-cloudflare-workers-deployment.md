# 9. Cloudflare Workers deployment

- Status: accepted
- Date: 2026-12-06
- Deciders: Morgan Denner

## Context

The server runs over stdio (ADR 0003) and Node Streamable HTTP (ADR 0007). The build
order names Cloudflare Workers as the hosted target, and ADR 0007 and ADR 0008 deferred
it to keep each slice reviewable, naming the one blocker: two Node-filesystem seams that
have no equivalent on Workers.

- `src/data.ts` reads the compiled `data/*.json` with `readFileSync`.
- `src/eventlog.ts` writes the event log with `appendFileSync`.

Workers is an edge runtime with no filesystem. The transport is also different: Workers
speaks the Fetch API (`Request`/`Response`), not `node:http`. ADR 0007 already chose a
stateless design (a fresh server + transport per POST) specifically so this port would be
a small swap, and named `WebStandardStreamableHTTPServerTransport` as the transport to
wrap here. The constraint that governs the whole change: the pure tools (`src/tools.ts`),
the prompt generator (`src/prompts.ts`), and the shared registration
(`createMcpServer`, `src/mcp.ts`) must be reused unchanged — no third copy of the tool or
prompt definitions, and no second copy of the dataset index build.

## Decision

Add a Workers entry point (`src/worker.ts`) that serves the same MCP server over the
Web-Standard transport, and replace each filesystem seam with a runtime-independent one
so the Node paths keep working unchanged.

- **One index build, two loaders.** The `Dataset` shape and the index build move to a
  filesystem-free core, `src/dataset-core.ts` (`buildDataset(raw)` — the sole owner of
  how raw compiled data becomes the adjacency-indexed `Dataset`). `src/data.ts` keeps the
  Node loader (`loadDataset`, `readFileSync`) and re-exports the core, so every existing
  `./data.ts` importer is untouched. `src/worker-dataset.ts` is the edge loader: it
  **imports the compiled `data/*.json` at build time** (the bundler inlines each file;
  no fs read) and hands the same `RawDataset` to `buildDataset`. A loader only decides
  where the bytes come from; the parse-then-index logic has one copy that cannot drift
  between runtimes. The data stays drift-proof because `verify:data` already gates the
  committed `data/` against a fresh build of `ontology/`, so the bundled copy is the
  compiled ontology and nothing else.

- **One sink seam, two sinks.** The event record and an `EventSink` interface move to a
  runtime-independent `src/event.ts` (append-only, best-effort; `append` never throws and
  never fails the caller; a persistently failing sink reports once then stays silent —
  the ADR 0005 contract, now stated on the seam). `EventLog` (fs) implements it;
  `src/worker-eventlog.ts` adds `KvEventSink`, which writes one event per key to a
  Cloudflare KV namespace. `createMcpServer(ds, log)` now depends on `EventSink` instead
  of the concrete `EventLog` — the call is unchanged; the dependency points at the
  abstraction, so the same registration serves both runtimes. The KV write is async, so
  the sink holds the contract by starting the write and never awaiting it: it wraps the
  put in `waitUntil` (so the edge does not cancel it when the response returns) and
  swallows both sync throws and async rejections, reporting once per isolate. When no KV
  is bound, a `NULL_EVENT_SINK` drops events rather than failing requests (telemetry is
  best-effort). KV was chosen over a queue (needs a consumer before anything is stored,
  so the learning loop could not read it back) and over D1 (a migration and a
  synchronous-feeling insert on the request hot path); KV is the simplest durable,
  list-readable store, and the learning loop (ADR 0008) can later read events by the
  `evt:` key prefix. A queue or D1 remains a drop-in: both are `EventSink` implementations.

- **The Web-Standard transport, reusing the shared server.** `src/worker.ts` wraps
  `WebStandardStreamableHTTPServerTransport` (Fetch `Request`→`Response`, Workers-
  compatible) around `createMcpServer` from `src/mcp.ts`. Stateless
  (`sessionIdGenerator: undefined`, `enableJsonResponse: true`), exactly as the Node HTTP
  entry — so all tools and prompts are shared across stdio, Node HTTP, and Workers with
  no third registration.

- **The ADR 0007 security posture, carried to the edge.** Bearer auth
  (`PROBLEMOPS_HTTP_TOKEN` as a Worker secret) gates `/mcp`, compared in constant time —
  but `node:crypto`'s `timingSafeEqual` is absent on Workers, so the compare is a
  Web-Standard double-HMAC (both sides HMAC'd under a per-call random key, fixed-length
  digests compared byte by byte; time is independent of how many leading characters
  match, and no length leaks). Fail-closed: the edge is always public (no loopback to
  fall back on), so a missing token refuses every `/mcp` request with a 500 unless
  `PROBLEMOPS_HTTP_ALLOW_OPEN=1` is set as the deliberate override. The body-size limit is
  the transport's native `maxRequestBodySize` (1 MiB; a larger body is `413`ed before
  parsing), and rate limiting is an optional native binding (`RATE_LIMITER`, checked by
  client IP before auth) — the "rate limiting and body-size limits at the edge" ADR 0007
  said belong here, not in-process. An optional `Host`/`Origin` allowlist drives the
  SDK's DNS-rebinding protection. `GET /health` is open for a probe; non-POST `/mcp`
  returns 405 (stateless).

- **Deploy config.** `wrangler.jsonc` declares the entry, the `EVENTS` KV binding, and
  the `RATE_LIMITER` binding; `npm run deploy:worker` (`wrangler deploy`) and
  `npm run dev:worker` are added. No `nodejs_compat` flag is needed: the Worker import
  graph is filesystem-free by construction (it imports `dataset-core.ts`, not the fs
  `data.ts`).

## Consequences

- `npm run deploy:worker` deploys the server to Workers; an MCP client reaches it at
  `https://<worker-host>/mcp` with the same tools and prompts as over stdio and Node HTTP.
- Tests: the Workers data load (bundled JSON builds the same indexes as the fs loader,
  cached per isolate), the KV sink (one write per event through `waitUntil`, never throws,
  warns once), and the worker handler's security posture (fail-closed 500, 401 on
  missing/wrong bearer, constant-time compare, 429 rate limit, 413 body-size, 405, 404,
  open health) plus an `initialize` handshake proving the server is wired over the
  Web-Standard transport. `npm run check` (typecheck, SHACL, tests, data-drift) stays
  green.
- **Honest limits.**
  - *The bundled dataset is immutable per deploy.* Updating the ontology means a rebuild
    and redeploy, not a hot swap — acceptable, and in step with the drift gate (the
    compiled data is the artifact). A KV/asset-backed dataset would allow hot updates but
    reintroduce a drift surface; not needed now.
  - *Auth is still one shared secret* (no rotation, no scopes), as ADR 0007 noted. The
    constant-time compare and fail-closed default are carried; real auth (per-client keys,
    rotation) is a later change.
  - *Tool-serving equivalence is proven by construction, not re-driven end to end here.*
    The Worker calls the same `createMcpServer`; the full tool round-trip over a Streamable
    HTTP transport is already covered by `test/http.test.ts`. The worker test drives the
    `initialize` handshake over the Web-Standard transport (wiring), not every tool again.
  - *KV is eventually consistent and best-effort for telemetry.* An event can be lost on a
    hard isolate kill before `waitUntil` drains; the append contract permits this (a good
    tool call must never fail for a logging reason). A queue or D1 would tighten durability
    and is a drop-in `EventSink` when that matters.
  - *The learning loop (ADR 0008) still reads a local JSONL file* and does not yet read the
    KV sink. Pointing it at KV (list by `evt:` prefix) is a separate change, tracked for
    when a Workers deployment is actually logging there.
