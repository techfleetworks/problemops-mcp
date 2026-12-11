// ProblemOps MCP server — the Cloudflare Workers entry point (ADR 0009).
//
// Serves the same MCP server as stdio (src/server.ts) and Node HTTP (src/http.ts) over
// the edge, using the SDK's Web-Standard transport (Fetch Request/Response). It reuses
// createMcpServer from src/mcp.ts, so every tool and prompt is shared across all three
// entry points — no third registration. The two Node-filesystem seams are replaced for
// the edge: the dataset is bundled at build time (src/worker-dataset.ts, no fs read) and
// the event log is a KV sink (src/worker-eventlog.ts, no fs write).
//
// Security posture carried from the Node HTTP transport (ADR 0007) to the edge:
//   - bearer auth (PROBLEMOPS_HTTP_TOKEN as a Worker secret), constant-time compare;
//   - fail-closed: the edge is always public, so a missing token refuses every /mcp
//     request unless PROBLEMOPS_HTTP_ALLOW_OPEN is set as a deliberate override;
//   - body-size limit (the transport's maxRequestBodySize) and an optional native
//     rate-limit binding, the "rate limiting and body-size limits at the edge" ADR 0007
//     said belong here rather than in-process;
//   - optional Host/Origin allowlist for DNS-rebinding protection.

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcpServer } from "./mcp.ts";
import { workerDataset } from "./worker-dataset.ts";
import { KvEventSink, KvEventSource, NULL_EVENT_SINK, type KvPut, type KvReader } from "./worker-eventlog.ts";
import type { EventSink, EventSource } from "./event.ts";

// A POST body cap for this API: every request is a small JSON-RPC message, so 1 MiB is
// generous. A larger body is answered 413 by the transport before it is parsed.
const MAX_BODY_BYTES = 1 << 20; // 1 MiB

// Minimal structural slices of the Workers runtime, so this builds without a dependency
// on @cloudflare/workers-types. The real runtime objects satisfy these shapes.
export interface RateLimiterLike {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}
export interface Env {
  PROBLEMOPS_HTTP_TOKEN?: string;
  PROBLEMOPS_HTTP_ALLOW_OPEN?: string;     // "1" to allow an open /mcp (deliberate override)
  PROBLEMOPS_HTTP_ALLOWED_HOSTS?: string;  // comma-separated Host/Origin allowlist
  EVENTS?: KvPut & KvReader;               // KV namespace: the event sink (put) and the learn source (list/get)
  RATE_LIMITER?: RateLimiterLike;          // optional native rate-limit binding
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// Fail closed: the edge is always public (no loopback to fall back on), so an open /mcp
// with no token is almost always a misconfigured deploy. Return why to refuse, or null to
// allow. An explicit PROBLEMOPS_HTTP_ALLOW_OPEN=1 is the deliberate, loud override.
export function refuseOpenEdge(env: Env): string | null {
  if (env.PROBLEMOPS_HTTP_TOKEN || env.PROBLEMOPS_HTTP_ALLOW_OPEN === "1") return null;
  return "refusing: no PROBLEMOPS_HTTP_TOKEN secret, so /mcp would be public and unauthenticated. Set the token secret, or set PROBLEMOPS_HTTP_ALLOW_OPEN=1 to override.";
}

// Constant-time bearer check. crypto.timingSafeEqual (node:crypto) does not exist on
// Workers, so this uses a Web-Standard double-HMAC: both sides are HMAC'd under a
// per-call random key, then the fixed-length digests are compared byte by byte. The
// comparison time does not depend on how many leading characters match, and no length is
// leaked (both digests are 32 bytes regardless of input length).
export async function bearerOk(request: Request, token: string): Promise<boolean> {
  const header = request.headers.get("authorization");
  if (!header || !header.startsWith("Bearer ")) return false;
  const got = header.slice("Bearer ".length);
  const key = crypto.getRandomValues(new Uint8Array(32));
  const [a, b] = await Promise.all([hmac(key, got), hmac(key, token)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function hmac(key: Uint8Array, message: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message)));
}

function allowedHostList(env: Env): string[] {
  return (env.PROBLEMOPS_HTTP_ALLOWED_HOSTS?.split(",").map((s) => s.trim()).filter(Boolean)) ?? [];
}

// Handle one request. Exported (not just the default) so tests can drive it with a plain
// Request and a fake env/ctx, without deploying.
export async function handle(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
  const ds = workerDataset();
  const path = new URL(request.url).pathname;

  // health is open (no auth) so a probe/load balancer can reach it.
  if (request.method === "GET" && path === "/health") {
    return json(200, { status: "ok", edition: ds.edition, objects: ds.objects.size });
  }

  if (path !== "/mcp") {
    return json(404, { error: "not found; POST /mcp or GET /health" });
  }

  // Fail-closed before anything else touches /mcp.
  const refusal = refuseOpenEdge(env);
  if (refusal) return json(500, { error: `misconfigured: ${refusal}` });

  // Rate limit at the edge (ADR 0007) when the binding is present. Keyed by the client
  // IP (Cloudflare sets CF-Connecting-IP); unbound in dev/tests, which simply skips it.
  if (env.RATE_LIMITER) {
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    const { success } = await env.RATE_LIMITER.limit({ key: `mcp:${ip}` });
    if (!success) return json(429, { error: "rate limit exceeded; retry later" });
  }

  if (env.PROBLEMOPS_HTTP_TOKEN && !(await bearerOk(request, env.PROBLEMOPS_HTTP_TOKEN))) {
    return json(401, { error: "unauthorized: send 'Authorization: Bearer <token>'" });
  }

  // Stateless: GET/DELETE (SSE stream, session teardown) have nothing to act on.
  if (request.method !== "POST") {
    return json(405, { error: "method not allowed; POST a JSON-RPC message to /mcp" });
  }

  const sink: EventSink = env.EVENTS
    ? new KvEventSink(env.EVENTS, (p) => ctx.waitUntil(p))
    : NULL_EVENT_SINK;
  // The read side (ADR 0010): with the KV bound, expose the `learn` tool backed by the same
  // namespace the sink writes to; with no binding, there is nothing to read, so it is absent.
  const source: EventSource | undefined = env.EVENTS ? new KvEventSource(env.EVENTS) : undefined;

  const hosts = allowedHostList(env);
  try {
    const server = createMcpServer(ds, sink, source);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,     // stateless, one server+transport per request
      enableJsonResponse: true,
      maxRequestBodySize: MAX_BODY_BYTES,
      // Reject a mismatched Host/Origin so a web page can't DNS-rebind and drive this
      // server same-origin (ADR 0007). Off unless an allowlist is configured.
      ...(hosts.length ? { enableDnsRebindingProtection: true, allowedHosts: hosts, allowedOrigins: hosts } : {}),
    });
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    // Tear down after the response is in hand (JSON responses are already materialized in
    // stateless mode); its rejection is reported, never left to crash the isolate.
    ctx.waitUntil(server.close().catch((e) => console.error("worker: close failed:", e)));
    return response;
  } catch (err) {
    // Report, never hang: a dispatch failure returns a 500, logged for the Worker tail.
    console.error("worker: request handling failed:", err);
    return json(500, { error: "internal error" });
  }
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    return handle(request, env, ctx);
  },
};
