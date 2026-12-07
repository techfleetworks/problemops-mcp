// Integration test: spawn the real stdio server and drive it with an MCP client.
// Proves the server actually lists and serves the tools over the protocol.

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readEvents } from "../src/eventlog.ts";

const tsxCli = join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");

// the child node needs the real env (PATH, SystemRoot, ...) to spawn; drop undefined.
function baseEnv(): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) e[k] = v;
  return e;
}

async function withClient(fn: (c: Client) => Promise<void>, env?: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,                 // node, cross-platform (no npx)
    args: [tsxCli, join("src", "server.ts")],
    env: env ?? baseEnv(),
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try { await fn(client); } finally { await client.close(); }
}

test("server lists the read tools, the enforcement tools, and learn", async () => {
  await withClient(async (client) => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["assemble", "get_object", "get_recipe", "get_relationships", "learn", "list_objects", "traverse", "validate"]);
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

test("validate over the protocol flags a non-conformant draft", async () => {
  await withClient(async (client) => {
    const res: any = await client.callTool({
      name: "validate",
      arguments: { slug: "formal-problem-statement", text: "ignores the formula" },
    });
    assert.notEqual(res.isError, true);
    const out = JSON.parse(res.content[0].text);
    assert.equal(out.applicable, true);
    assert.equal(out.ok, false);
    assert.ok(out.missing.length > 0);
  });
});

test("assemble over the protocol refuses a bad atom and composes a good one", async () => {
  await withClient(async (client) => {
    // fetch the valid atom examples through the protocol itself
    const persona = JSON.parse((await client.callTool({ name: "get_object", arguments: { slug: "audience" } }) as any).content[0].text).example;
    const goal = JSON.parse((await client.callTool({ name: "get_object", arguments: { slug: "goal" } }) as any).content[0].text).example;
    const good = { persona, situation: "they first sign in", situational_goal: goal, value_or_consequence: "they are oriented" };

    const bad: any = await client.callTool({ name: "assemble", arguments: { deliverable: "user-story", fills: { ...good, situational_goal: "wing it" } } });
    assert.equal(JSON.parse(bad.content[0].text).assembled, false);

    const okRes: any = await client.callTool({ name: "assemble", arguments: { deliverable: "user-story", fills: good } });
    const out = JSON.parse(okRes.content[0].text);
    assert.equal(out.assembled, true);
    assert.ok(out.text.startsWith("As a "));
  });
});

test("the server lists one produce-* prompt per recipe, and prompts/get returns the guided path", async () => {
  await withClient(async (client) => {
    const { prompts } = await client.listPrompts();
    const names = prompts.map((p) => p.name).filter((n) => n.startsWith("produce-"));
    assert.ok(names.includes("produce-user-story"), "a prompt per deliverable should be listed");
    assert.ok(names.length >= 10, `expected >= 10 produce-* prompts, got ${names.length}`);

    const got: any = await client.getPrompt({ name: "produce-user-story" });
    const text = got.messages[0].content.text as string;
    assert.match(text, /assemble\("user-story"/);
    assert.match(text, /validate\(/);
  });
});

test("every tool call is recorded to the event log (ADR 0005) with its observed outcome", async () => {
  const logPath = join(mkdtempSync(join(tmpdir(), "po-srv-")), "events.jsonl");
  await withClient(async (client) => {
    await client.callTool({ name: "get_object", arguments: { slug: "aspect" } });                 // ok
    await client.callTool({ name: "get_object", arguments: { slug: "nope" } });                    // error
    await client.callTool({ name: "validate", arguments: { slug: "formal-problem-statement", text: "ignores the formula" } }); // rejected (returned as data)
  }, { ...baseEnv(), PROBLEMOPS_EVENT_LOG: logPath });

  const events = readEvents(logPath);
  assert.equal(events.length, 3, "all three calls recorded");
  assert.equal(events[0].tool, "get_object");
  assert.deepEqual(events[0].args, { slug: "aspect" });
  assert.equal(events[0].outcome, "ok");
  assert.equal(events[1].outcome, "error", "the unknown-slug call is an error");
  // the point of the outcome field: a rejection is data, not an error, and is counted as "rejected"
  assert.equal(events[2].outcome, "rejected", "a validate rejection is distinguishable from a pass");
  assert.ok(typeof events[0].ms === "number" && events[0].edition.length > 0);
});

test("learn over the protocol reports the calls it has seen (ADR 0010)", async () => {
  const logPath = join(mkdtempSync(join(tmpdir(), "po-learn-")), "events.jsonl");
  await withClient(async (client) => {
    // a rejected validate, then ask learn: the source reads the log the sink just wrote.
    await client.callTool({ name: "validate", arguments: { slug: "goal", text: "wing it" } });
    const res: any = await client.callTool({ name: "learn" });
    assert.notEqual(res.isError, true);
    assert.match(res.content[0].text as string, /goal: 1\/1 rejected/);

    const asJson: any = await client.callTool({ name: "learn", arguments: { format: "json" } });
    const report = JSON.parse(asJson.content[0].text);
    assert.equal(report.validate.bySlug[0].slug, "goal");
  }, { ...baseEnv(), PROBLEMOPS_EVENT_LOG: logPath });
});
