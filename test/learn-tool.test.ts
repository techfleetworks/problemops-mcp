// The `learn` MCP tool (ADR 0010): present only when an EventSource is wired, and it
// reports the same analytics as the CLI. Driven over an in-memory transport (no spawn).

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadDataset } from "../src/data.ts";
import { createMcpServer } from "../src/mcp.ts";
import type { EventSink, EventSource, ToolEvent } from "../src/event.ts";

const ds = loadDataset();
const nullSink: EventSink = { append() {} };

// a few recorded calls to analyze: two goal validations, one rejected.
function sampleEvents(): ToolEvent[] {
  const base = { ts: "2026-12-07T00:00:00Z", edition: ds.edition, args: {}, ms: 2 };
  return [
    { ...base, tool: "validate", args: { slug: "goal" }, outcome: "rejected" },
    { ...base, tool: "validate", args: { slug: "goal" }, outcome: "ok" },
    { ...base, tool: "list_objects", outcome: "ok" },
  ];
}
const fixedSource = (events: ToolEvent[]): EventSource => ({ async read() { return events; } });

async function withClient(source: EventSource | undefined, fn: (c: Client) => Promise<void>) {
  const server = createMcpServer(ds, nullSink, source);
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientT);
  try { await fn(client); } finally { await client.close(); }
}

test("learn is listed only when an EventSource is wired", async () => {
  await withClient(fixedSource([]), async (client) => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes("learn"), "with a source, learn is present");
  });
  await withClient(undefined, async (client) => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(!names.includes("learn"), "without a source, learn is absent");
  });
});

test("learn returns a readable text report reflecting the events", async () => {
  await withClient(fixedSource(sampleEvents()), async (client) => {
    const res: any = await client.callTool({ name: "learn" });
    assert.notEqual(res.isError, true);
    const text = res.content[0].text as string;
    assert.match(text, /By outcome:/);
    assert.match(text, /goal: 1\/2 rejected/, "the rejected-of-verdicts rate is in the report");
  });
});

test("learn format:json returns the structured report", async () => {
  await withClient(fixedSource(sampleEvents()), async (client) => {
    const res: any = await client.callTool({ name: "learn", arguments: { format: "json" } });
    const report = JSON.parse(res.content[0].text);
    assert.equal(report.totals.events, 3);
    assert.equal(report.totals.byOutcome.rejected, 1);
    assert.equal(report.validate.bySlug[0].slug, "goal");
  });
});
