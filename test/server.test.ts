// Integration test: spawn the real stdio server and drive it with an MCP client.
// Proves the server actually lists and serves the tools over the protocol.

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const tsxCli = join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");

async function withClient(fn: (c: Client) => Promise<void>) {
  const transport = new StdioClientTransport({
    command: process.execPath,                 // node, cross-platform (no npx)
    args: [tsxCli, join("src", "server.ts")],
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try { await fn(client); } finally { await client.close(); }
}

test("server lists the five read tools", async () => {
  await withClient(async (client) => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["get_object", "get_recipe", "get_relationships", "list_objects", "traverse"]);
  });
});

test("get_object over the protocol returns the aspect spec", async () => {
  await withClient(async (client) => {
    const res: any = await client.callTool({ name: "get_object", arguments: { slug: "aspect" } });
    assert.notEqual(res.isError, true);
    const obj = JSON.parse(res.content[0].text);
    assert.equal(obj.slug, "aspect");
    assert.equal(obj.type, "Node");
  });
});

test("an unknown slug comes back as an isError result, not a crash", async () => {
  await withClient(async (client) => {
    const res: any = await client.callTool({ name: "get_object", arguments: { slug: "nope" } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /No object with slug/);
  });
});
