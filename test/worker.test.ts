// Tests for the Cloudflare Workers entry (ADR 0009): drive the exported handler with
// plain Fetch Requests and a fake env/ctx (no deploy). Covers the security posture
// carried from the Node HTTP transport (ADR 0007) — fail-closed, bearer auth, rate limit,
// body-size — and proves the MCP server is wired over the Web-Standard transport.

import { test } from "node:test";
import assert from "node:assert/strict";
import { handle, refuseOpenEdge, bearerOk, type Env, type ExecutionContextLike, type RateLimiterLike } from "../src/worker.ts";

function fakeCtx() {
  const pending: Promise<unknown>[] = [];
  const ctx: ExecutionContextLike = { waitUntil: (p) => { pending.push(p); } };
  return { ctx, settle: () => Promise.allSettled(pending) };
}

const INIT = JSON.stringify({
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } },
});

function mcpPost(headers: Record<string, string> = {}, body: string = INIT): Request {
  return new Request("https://worker.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body,
  });
}

async function run(req: Request, env: Env): Promise<Response> {
  const { ctx, settle } = fakeCtx();
  const res = await handle(req, env, ctx);
  await settle();
  return res;
}

test("GET /health is open (no token) and reports edition + object count", async () => {
  const res = await run(new Request("https://worker.example/health"), {});
  assert.equal(res.status, 200);
  const body = await res.json() as { status: string; edition: string; objects: number };
  assert.equal(body.status, "ok");
  assert.equal(body.objects, 40);
  assert.ok(body.edition.length > 0);
});

test("an unknown path is 404", async () => {
  const res = await run(new Request("https://worker.example/nope"), {});
  assert.equal(res.status, 404);
});

test("FAIL-CLOSED: no token and no override → /mcp is refused with 500 (edge is always public)", async () => {
  const res = await run(mcpPost(), {});
  assert.equal(res.status, 500);
  assert.match((await res.json() as { error: string }).error, /misconfigured/);
});

test("refuseOpenEdge: refuses without a token, cleared by the token or by the explicit override", () => {
  assert.ok(refuseOpenEdge({}), "no token must be refused");
  assert.equal(refuseOpenEdge({ PROBLEMOPS_HTTP_TOKEN: "t" }), null, "a token makes it safe");
  assert.equal(refuseOpenEdge({ PROBLEMOPS_HTTP_ALLOW_OPEN: "1" }), null, "an explicit opt-out is allowed");
});

test("with a token set, POST /mcp without a valid bearer is 401", async () => {
  const noAuth = await run(mcpPost(), { PROBLEMOPS_HTTP_TOKEN: "secret" });
  assert.equal(noAuth.status, 401);
  const wrong = await run(mcpPost({ authorization: "Bearer nope" }), { PROBLEMOPS_HTTP_TOKEN: "secret" });
  assert.equal(wrong.status, 401);
});

test("bearerOk: constant-time compare accepts the right token, rejects wrong/missing/length-mismatch", async () => {
  const token = "s3cret-token";
  assert.equal(await bearerOk(mcpPost({ authorization: `Bearer ${token}` }), token), true);
  assert.equal(await bearerOk(mcpPost({ authorization: "Bearer wrong" }), token), false);
  assert.equal(await bearerOk(mcpPost({ authorization: `Bearer ${token}x` }), token), false, "a longer guess is rejected");
  assert.equal(await bearerOk(mcpPost(), token), false, "no Authorization header is rejected");
  assert.equal(await bearerOk(mcpPost({ authorization: token }), token), false, "a non-Bearer scheme is rejected");
});

test("rate limit at the edge: an over-limit request is 429 before auth is even checked", async () => {
  const limiter: RateLimiterLike = { limit: async () => ({ success: false }) };
  const res = await run(mcpPost(), { PROBLEMOPS_HTTP_TOKEN: "secret", RATE_LIMITER: limiter });
  assert.equal(res.status, 429);
});

test("rate limit allows an under-limit request through to auth (then 401 without a bearer)", async () => {
  const limiter: RateLimiterLike = { limit: async () => ({ success: true }) };
  const res = await run(mcpPost(), { PROBLEMOPS_HTTP_TOKEN: "secret", RATE_LIMITER: limiter });
  assert.equal(res.status, 401, "passed the limiter, stopped at the bearer gate");
});

test("with a valid bearer, a non-POST /mcp is 405 (stateless: nothing to act on)", async () => {
  const req = new Request("https://worker.example/mcp", { method: "GET", headers: { authorization: "Bearer secret" } });
  const res = await run(req, { PROBLEMOPS_HTTP_TOKEN: "secret" });
  assert.equal(res.status, 405);
});

test("the MCP server is served over the Web-Standard transport: initialize returns the problemops server", async () => {
  const res = await run(mcpPost({ authorization: "Bearer secret" }), { PROBLEMOPS_HTTP_TOKEN: "secret" });
  assert.equal(res.status, 200);
  const body = await res.json() as { result?: { serverInfo?: { name: string } } };
  assert.equal(body.result?.serverInfo?.name, "problemops", "the shared createMcpServer is connected to the edge transport");
});

test("body-size limit at the edge: a body over the cap is rejected (413) before it is parsed", async () => {
  const huge = "x".repeat((1 << 20) + 1024); // just over 1 MiB
  const res = await run(mcpPost({ authorization: "Bearer secret" }, huge), { PROBLEMOPS_HTTP_TOKEN: "secret" });
  assert.equal(res.status, 413);
});
