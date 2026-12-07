# Architecture review — Streamable HTTP transport (ADR 0007)

- Date: 2026-12-06
- Change ref: branch `http-transport` (off `main` after #6 merged)
- Reviewer: fresh-context subagent (did not write the change) + judge
- Standard: the four questions + security + ADRs 0003/0004/0005/0006/0007

## Scope

New/changed: `src/mcp.ts` (new — shared `createMcpServer`), `src/server.ts` (thin stdio
entry), `src/http.ts` (new HTTP entry + auth), `test/http.test.ts` (new), `package.json`
(`serve:http`), `docs/adr/0007` (new), `README.md`.

## Dependency grep battery (run)

- `rg 'http|StreamableHTTP|timingSafeEqual|McpServer|createMcpServer' src/tools.ts src/prompts.ts` → **no matches** (the pure logic depends on no transport/auth).
- `rg 'authorization|timingSafeEqual|Bearer' src/http.ts` → all bearer logic confined to http.ts.

## Matrix (file × question)

Q1 boundary · Q2 ownership · Q3 dependency · Q4 error-handling (+ @security on http.ts)

| File | Q1 | Q2 | Q3 | Q4 |
|---|---|---|---|---|
| src/mcp.ts | cleared (one shared registration) | cleared (only shared state = injected EventLog) | cleared (imports SDK + pure tools; nothing imports it back) | cleared (wrap maps ToolError, rethrows else) |
| src/server.ts | cleared (thin entry) | n/a | cleared | cleared (main().catch exits 1) |
| src/http.ts | cleared (auth/routing/transport in HTTP layer; tools unaware) | cleared (per-request server; shared EventLog intended) | cleared (depends on mcp/data/eventlog; depended on by none) | F3 fixed; 500 path correct (headersSent) |
| src/http.ts @security | F1 fixed (fail-closed), F2 fixed (DNS rebinding) | — | — | constant-time bearer; no path reaches /mcp without token |
| test/http.test.ts | n/a | cleared | cleared | covers 401, fail-closed, 403 rebinding, 404, health |
| docs/adr/0007, README | cleared (accurate; Workers deferral justified) | — | — | — |

## Findings and resolutions

- **F1 (med, @security):** on a non-loopback bind with no token the server only *warned*,
  serving an anonymous, event-log-writing endpoint. **Resolved:** `refuseOpenBind` refuses
  to start (exit 1) unless the bind is loopback, a token is set, or `PROBLEMOPS_HTTP_ALLOW_OPEN=1`
  is an explicit override. Unit-tested.
- **F2 (med, @security):** DNS-rebinding protection was deferred, but the default case
  (loopback, no token) is exactly what it hits — a web page could rebind to 127.0.0.1 and
  drive the server same-origin. **Resolved:** the SDK's `enableDnsRebindingProtection` is on
  with a Host/Origin allowlist (bind host + loopback aliases, extendable); a test asserts a
  mismatched Host is 403.
- **F3 (low, error-handling):** `void transport.close(); void server.close()` could raise an
  unhandledRejection (process crash) and double-closed. **Resolved:** one
  `server.close().catch(...)` (server.close closes the transport), rejection reported.
- **F4 (low):** the `endsWith("http.ts")` run-guard could no-op under a compiled/symlinked
  launcher or wrongly start during a test. **Resolved:** `import.meta.url === pathToFileURL(argv[1]).href`.

## Security confirmed clean

Constant-time compare correct (only length leaks, acceptable); no path reaches `/mcp`
without the token when set (health is the only pre-gate route and returns 404 for non-`/mcp`);
`/health` leaks only public ontology metadata; default bind is loopback.

## Gate result

`npm run typecheck` clean · `npm test` 55/55 · `npm run shacl` OK (1615 subjects) ·
`npm run verify:data` OK. The auth gate is mutation-proven (forcing `authorized` true fails
the 401 test); the fail-closed and DNS-rebinding guards each have a test. No ontology or
`data/` change.

## Verdict

**PASS** — all four findings resolved; matrix complete, every cell cleared or n/a with evidence.

## Honest limit carried forward

This is the HTTP transport, not the Cloudflare Workers deployment: `data.ts` (`readFileSync`)
and `eventlog.ts` (`appendFileSync`) still bind to a Node filesystem. The Workers port
(bundle data, a Workers-native event sink, the Web Standard transport) is the tracked
follow-on; rate limiting and body-size limits belong at that edge.
