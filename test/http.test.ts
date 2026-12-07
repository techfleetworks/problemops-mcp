// Integration tests for the Streamable HTTP transport (ADR 0007): start the real
// http server on an ephemeral port and drive it with the MCP Streamable HTTP client,
// proving the same tools serve over HTTP, and that the bearer gate works.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadDataset } from "../src/data.ts";
import { EventLog } from "../src/eventlog.ts";
import { createHttpServer, refuseOpenBind, type HttpOptions } from "../src/http.ts";

const ds = loadDataset();
const tmpLog = () => new EventLog(join(mkdtempSync(join(tmpdir(), "po-http-")), "events.jsonl"));

async function withServer(opts: HttpOptions, fn: (base: string) => Promise<void>) {
  const srv = createHttpServer(ds, tmpLog(), opts);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  try { await fn(`http://127.0.0.1:${port}`); }
  finally { await new Promise<void>((r) => srv.close(() => r())); }
}

async function withClient(base: string, headers: Record<string, string>, fn: (c: Client) => Promise<void>) {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try { await fn(client); } finally { await client.close(); }
}

test("the same tools serve over HTTP (no token): list_objects and get_object", async () => {
  await withServer({}, async (base) => {
    await withClient(base, {}, async (client) => {
      const res: any = await client.callTool({ name: "list_objects", arguments: {} });
      assert.equal(JSON.parse(res.content[0].text).length, 40);
      const obj: any = await client.callTool({ name: "get_object", arguments: { slug: "aspect" } });
      assert.equal(JSON.parse(obj.content[0].text).slug, "aspect");
    });
  });
});

test("GET /health returns 200 without auth", async () => {
  await withServer({ token: "secret" }, async (base) => {
    const r = await fetch(`${base}/health`);
    assert.equal(r.status, 200);
    const body = await r.json() as { status: string; objects: number };
    assert.equal(body.status, "ok");
    assert.equal(body.objects, 40);
  });
});

test("with a token set, POST /mcp without a valid bearer is 401", async () => {
  await withServer({ token: "secret" }, async (base) => {
    const noAuth = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(noAuth.status, 401);
    const wrong = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer nope" }, body: "{}" });
    assert.equal(wrong.status, 401);
  });
});

test("with a token set, the client that sends the bearer can call tools", async () => {
  await withServer({ token: "secret" }, async (base) => {
    await withClient(base, { authorization: "Bearer secret" }, async (client) => {
      const res: any = await client.callTool({ name: "list_objects", arguments: {} });
      assert.equal(JSON.parse(res.content[0].text).length, 40);
    });
  });
});

test("an unknown path is 404", async () => {
  await withServer({}, async (base) => {
    const r = await fetch(`${base}/nope`);
    assert.equal(r.status, 404);
  });
});

test("FAIL-CLOSED: refuse to start on a non-loopback bind with no token, unless opted out", () => {
  // the dangerous case is refused
  assert.ok(refuseOpenBind("0.0.0.0", undefined, false), "0.0.0.0 with no token must be refused");
  // each safe condition clears it
  assert.equal(refuseOpenBind("0.0.0.0", "tok", false), null, "a token makes it safe");
  assert.equal(refuseOpenBind("0.0.0.0", undefined, true), null, "an explicit opt-out is allowed");
  assert.equal(refuseOpenBind("127.0.0.1", undefined, false), null, "loopback with no token is allowed");
  assert.equal(refuseOpenBind("localhost", undefined, false), null, "localhost is loopback");
});

test("DNS-rebinding protection: a Host outside the allowlist is rejected", async () => {
  // the client connects to 127.0.0.1:<port>, whose Host is NOT in this allowlist,
  // so the SDK's rebinding guard must reject the request.
  await withServer({ allowedHosts: ["example.com:9"] }, async (base) => {
    const r = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(r.status, 403, "a mismatched Host must be rejected by DNS-rebinding protection");
  });
});
