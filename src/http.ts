// ProblemOps MCP server — the Streamable HTTP entry point (ADR 0007).
// Serves the same server as stdio (src/mcp.ts) over HTTP, so the server is reachable
// off a single machine. Stateless: each POST gets a fresh server + transport, which
// mirrors a serverless/edge request model (the eventual Cloudflare Workers port).

import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { loadDataset, type Dataset } from "./data.ts";
import { EventLog, FileEventSource, DEFAULT_EVENT_LOG } from "./eventlog.ts";
import type { EventSource } from "./event.ts";
import { createMcpServer } from "./mcp.ts";

export type HttpOptions = {
  token?: string;          // bearer token; when unset, /mcp is open (see refuseOpenBind)
  allowedHosts?: string[]; // Host/Origin allowlist; when set, DNS-rebinding protection is on
};

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

// Fail closed: an open /mcp (no token) on a non-loopback bind is almost always a
// misconfigured deploy, not an intent. Return why to refuse, or null to allow.
// An explicit allowOpen is the deliberate opt-out (OWASP: safe default, loud override).
export function refuseOpenBind(host: string, token: string | undefined, allowOpen: boolean): string | null {
  if (token || allowOpen || LOOPBACK.has(host)) return null;
  return `refusing to start: no PROBLEMOPS_HTTP_TOKEN and bind host "${host}" is not loopback, so /mcp would be public and unauthenticated. Set a token, bind to 127.0.0.1, or set PROBLEMOPS_HTTP_ALLOW_OPEN=1 to override.`;
}

// Constant-time bearer check, so a wrong token can't be guessed by timing (OWASP).
function authorized(req: http.IncomingMessage, token: string): boolean {
  const h = req.headers["authorization"];
  if (typeof h !== "string" || !h.startsWith("Bearer ")) return false;
  const got = Buffer.from(h.slice("Bearer ".length));
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

// Build (but do not start) the HTTP server, so a test can listen on an ephemeral port.
// An optional EventSource (ADR 0010) adds the read-only `learn` tool; omit it and the
// server serves the same tools minus `learn`.
export function createHttpServer(ds: Dataset, log: EventLog, opts: HttpOptions = {}, source?: EventSource): http.Server {
  const dnsProtection = (opts.allowedHosts?.length ?? 0) > 0;

  return http.createServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0];

    // health is open (no auth) so a load balancer can probe it.
    if (req.method === "GET" && path === "/health") {
      sendJson(res, 200, { status: "ok", edition: ds.edition, objects: ds.objects.size });
      return;
    }

    if (path !== "/mcp") {
      sendJson(res, 404, { error: "not found; POST /mcp or GET /health" });
      return;
    }

    if (opts.token && !authorized(req, opts.token)) {
      sendJson(res, 401, { error: "unauthorized: send 'Authorization: Bearer <token>'" });
      return;
    }

    // Stateless: GET/DELETE (SSE stream, session teardown) have nothing to act on.
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "method not allowed; POST a JSON-RPC message to /mcp" });
      return;
    }

    try {
      const server = createMcpServer(ds, log, source);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        // Reject a mismatched Host/Origin so a web page can't DNS-rebind to this
        // server and drive it same-origin (ADR 0007). Uses the SDK's own guard.
        ...(dnsProtection ? { enableDnsRebindingProtection: true, allowedHosts: opts.allowedHosts, allowedOrigins: opts.allowedHosts } : {}),
      });
      // server.close() also closes the transport; one call, with its rejection reported
      // (a bare `void close()` would raise an unhandledRejection and could crash the process).
      res.on("close", () => { server.close().catch((e) => console.error("http: close failed:", e)); });
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      // report, never hang the socket: a dispatch failure returns a 500, logged to stderr.
      console.error("http: request handling failed:", err);
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      else res.end();
    }
  });
}

// Entry point: load once, read config from env, listen.
function main() {
  const ds = loadDataset();
  // One owner of the log path: the sink writes it, the source reads it (ADR 0010).
  const logPath = process.env.PROBLEMOPS_EVENT_LOG ?? DEFAULT_EVENT_LOG;
  const log = new EventLog(logPath);
  const source = new FileEventSource(logPath);
  const token = process.env.PROBLEMOPS_HTTP_TOKEN || undefined;
  const host = process.env.PROBLEMOPS_HTTP_HOST ?? "127.0.0.1";
  const port = Number(process.env.PROBLEMOPS_HTTP_PORT ?? 3000);
  const allowOpen = process.env.PROBLEMOPS_HTTP_ALLOW_OPEN === "1";

  const refusal = refuseOpenBind(host, token, allowOpen);
  if (refusal) { console.error(`http: ${refusal}`); process.exit(1); }

  // Host/Origin allowlist for DNS-rebinding protection: the bind host and the loopback
  // aliases, at this port. Extendable with PROBLEMOPS_HTTP_ALLOWED_HOSTS (comma-separated).
  const allowedHosts = [
    ...new Set([`${host}:${port}`, `localhost:${port}`, `127.0.0.1:${port}`,
      ...(process.env.PROBLEMOPS_HTTP_ALLOWED_HOSTS?.split(",").map((s) => s.trim()).filter(Boolean) ?? [])]),
  ];

  const srv = createHttpServer(ds, log, { token, allowedHosts }, source);
  srv.listen(port, host, () => {
    if (!token)
      console.error("http: WARNING — no PROBLEMOPS_HTTP_TOKEN set; /mcp is unauthenticated (allowed only because the bind host is loopback or you set PROBLEMOPS_HTTP_ALLOW_OPEN).");
    console.error(`problemops MCP server ready over HTTP at http://${host}:${port}/mcp (edition ${ds.edition}; ${ds.objects.size} objects).`);
  });
}

// Run main only when invoked directly (tsx src/http.ts), never when a test imports
// createHttpServer — so importing this module starts no listener. pathToFileURL makes
// this robust to a compiled/symlinked launcher, unlike an endsWith("http.ts") check.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (e) { console.error("fatal:", e); process.exit(1); }
}
