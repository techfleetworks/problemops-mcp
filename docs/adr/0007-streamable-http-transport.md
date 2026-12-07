# 7. Streamable HTTP transport

- Status: accepted
- Date: 2026-12-06
- Deciders: Morgan Denner

## Context

The server has run only over stdio (ADR 0003): one process, one local client. To make
it reachable off a single machine — the "hosted" step in the build order — it needs an
HTTP transport. ADR 0003 promised the read tools were "pure functions … a future HTTP
transport reuses them unchanged." This is where that is cashed in.

The build order names Cloudflare Workers as the target. Workers is an edge runtime with
**no filesystem**, and the current server reads the compiled data with `readFileSync`
(`src/data.ts`) and writes the event log with `appendFileSync` (`src/eventlog.ts`).
Neither runs on Workers as written. So "HTTP transport" and "deploy to Workers" are two
different changes, and conflating them would ship neither cleanly.

## Decision

Add a **Streamable HTTP transport** (`src/http.ts`) that serves the same MCP server,
and factor the server construction so both transports share it.

- **One server, two transports.** `src/mcp.ts` exports `createMcpServer(ds, log)` — the
  whole registration (every tool, every prompt, the event-log recording). `src/server.ts`
  connects it over stdio; `src/http.ts` serves it over HTTP. The pure tools and the prompt
  generator are imported unchanged by both. This realizes ADR 0003's promise and proves
  the tools never depended on the transport.
- **Stateless.** Each POST `/mcp` gets a fresh `McpServer` + `StreamableHTTPServerTransport`
  (`sessionIdGenerator: undefined`, `enableJsonResponse: true`), torn down when the
  response closes. No session map to leak. This also mirrors a serverless request model,
  so the eventual Workers port is a smaller step. GET/DELETE return 405 (nothing to act on
  statelessly); `GET /health` returns edition and object count for a load balancer.
- **Auth at the transport, not the logic.** An optional bearer token
  (`PROBLEMOPS_HTTP_TOKEN`) gates `/mcp`, compared in constant time (`timingSafeEqual`) so
  a wrong token can't be guessed by timing. Auth is the HTTP layer's concern (ADR 0003/0005
  said so); the tools stay unaware of it. Config: `PROBLEMOPS_HTTP_HOST` (default
  `127.0.0.1`, i.e. not public by default), `PROBLEMOPS_HTTP_PORT` (default 3000).
- **Safe by default (fail closed).** An open `/mcp` is allowed only when the bind host is
  loopback — the entry point *refuses to start* (exit 1) on a non-loopback bind with no
  token, unless `PROBLEMOPS_HTTP_ALLOW_OPEN=1` is set as a deliberate override. So a deploy
  that binds `0.0.0.0` but forgets the token fails loudly instead of serving an anonymous,
  log-writing endpoint.
- **DNS-rebinding protection, on by default — including locally.** The server validates the
  `Host`/`Origin` header against an allowlist (the SDK's `enableDnsRebindingProtection`),
  defaulting to the bind host and loopback aliases at this port (`PROBLEMOPS_HTTP_ALLOWED_HOSTS`
  extends it). This matters for the *default* local case, not just a hosted one: without it a
  web page could rebind its hostname to `127.0.0.1` and drive the server same-origin.
- **Error handling.** A handler failure returns a 500 and is logged to stderr, never
  leaving the socket hung; a log-write failure still cannot fail a call (ADR 0005).

## Consequences

- `npm run serve:http` starts the server over HTTP; an MCP client reaches it at
  `http://host:port/mcp`. The same tools and prompts are served as over stdio.
- Tests: an HTTP integration suite starts the real server on an ephemeral port and drives
  it with the MCP Streamable HTTP client (tools serve over HTTP), plus the bearer gate
  (401 without/with a wrong token, success with the right one), health, and 404.
- **Honest limit — this is not yet the Cloudflare Workers deployment.** Two seams still
  bind the server to a Node filesystem: `src/data.ts` reads `data/*.json` with
  `readFileSync`, and `src/eventlog.ts` writes with `appendFileSync`. A Workers port must
  replace both — bundle/import the compiled data at build time (no fs read), and send
  events to a Workers-native sink (KV, D1, R2, Analytics Engine, or a Durable Object)
  instead of a file. The SDK's `WebStandardStreamableHTTPServerTransport` (Fetch
  `Request`/`Response`) is the Workers-compatible transport to wrap at that point; the
  stateless design here is chosen to make that swap small. A hosted deployment should put
  rate limiting and body-size limits at the edge rather than in-process, and use real auth
  (the bearer here is a single shared secret, no rotation or scopes). That port is the next
  change, tracked separately so this one stays a reviewable slice.
