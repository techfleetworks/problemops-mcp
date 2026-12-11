// The MCP server, built once from the dataset and the event log, independent of the
// transport (ADR 0007). Both entry points use this: src/server.ts over stdio, and
// src/http.ts over Streamable HTTP. The pure tools (src/tools.ts) and the prompt
// generator (src/prompts.ts) are reused unchanged across both transports — the promise
// ADR 0003 made ("a future HTTP transport reuses them unchanged") realized here.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Dataset } from "./data.ts";
import type { EventSink, EventSource } from "./event.ts";
import { listObjects, getObject, getRelationships, traverse, getRecipe, validate, assemble, classifyOutcome, ToolError } from "./tools.ts";
import { promptName, promptTitle, promptDeliverables, buildDeliverablePrompt, deliverableLabel } from "./prompts.ts";
import { analyzeEvents, formatReport } from "./learn-core.ts";

// Depends on the EventSink seam, never a concrete sink (ADR 0009): the same registration
// serves the Node file log (stdio, Node HTTP) and the Workers KV sink. The read side
// (EventSource) is optional (ADR 0010): when supplied, the server also exposes the `learn`
// tool, which reports analytics over the recorded log; where no source is wired, the tool
// is simply absent rather than failing.
export function createMcpServer(ds: Dataset, log: EventSink, source?: EventSource): McpServer {
  const server = new McpServer({ name: "problemops", version: ds.edition });

  // each handler returns compiled data as text; an object is JSON, a string (the learn
  // report) is emitted as-is. a ToolError becomes an isError result (report the failure,
  // never fabricate an answer).
  const ok = (data: unknown) => ({
    content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
  });

  // run a tool, record the call (ADR 0005) with its observed outcome, and map a
  // ToolError to an isError result. Recording can never fail the call. fn may be async
  // (the learn read is), so this awaits it — one wrapper for every tool.
  async function wrap<T>(tool: string, args: unknown, fn: () => T | Promise<T>) {
    const start = Date.now();
    const record = (outcome: string) =>
      log.append({ ts: new Date().toISOString(), edition: ds.edition, tool, args, outcome, ms: Date.now() - start });
    try {
      const data = await fn();
      record(classifyOutcome(tool, data));
      return ok(data);
    } catch (e) {
      record("error");
      if (e instanceof ToolError)
        return { isError: true, content: [{ type: "text" as const, text: e.message }] };
      throw e;
    }
  }

  server.registerTool(
    "list_objects",
    { title: "List objects", description: "All ProblemOps objects: slug, label, type, phase, one-line definition." },
    async () => wrap("list_objects", {}, () => listObjects(ds)),
  );

  server.registerTool(
    "get_object",
    {
      title: "Get object",
      description: "Full spec for one object: formula, constraint, example, phase, type, definition, question. Work from this, not from memory.",
      inputSchema: { slug: z.string().describe("object slug, e.g. 'aspect'") },
    },
    async ({ slug }) => wrap("get_object", { slug }, () => getObject(ds, slug)),
  );

  server.registerTool(
    "get_relationships",
    {
      title: "Get relationships",
      description: "One object's direct edges: outgoing (slug is subject) and incoming (slug is object, read back through the inverse), each with cardinality, plain English, and a worked example.",
      inputSchema: { slug: z.string().describe("object slug") },
    },
    async ({ slug }) => wrap("get_relationships", { slug }, () => getRelationships(ds, slug)),
  );

  server.registerTool(
    "traverse",
    {
      title: "Traverse",
      description: "The closure row from one object to another: distance, node path, predicate chain, composed cardinality, plain English.",
      inputSchema: { from: z.string().describe("start slug"), to: z.string().describe("end slug") },
    },
    async ({ from, to }) => wrap("traverse", { from, to }, () => traverse(ds, from, to)),
  );

  server.registerTool(
    "get_recipe",
    {
      title: "Get recipe",
      description: "A deliverable's build recipe: the parts it composes, the dependency-ordered build order, its slots, and the fixed template. Deliverables that compose no atoms have no recipe.",
      inputSchema: { deliverable: z.string().describe("deliverable slug, e.g. 'formal-problem-statement'") },
    },
    async ({ deliverable }) => wrap("get_recipe", { deliverable }, () => getRecipe(ds, deliverable)),
  );

  server.registerTool(
    "validate",
    {
      title: "Validate",
      description: "Check a draft against an object's formula: does the text reproduce every fixed phrase the formula requires, in order and as many times as the formula states, with no unfilled [slot] left in? Returns ok, or the conformance failures (a missing/out-of-order phrase, or an 'unfilled placeholder [x]'). Structure only, not quality.",
      inputSchema: {
        slug: z.string().describe("the object the draft should conform to, e.g. 'formal-problem-statement'"),
        text: z.string().describe("the draft text to check"),
      },
    },
    async ({ slug, text }) => wrap("validate", { slug, text }, () => validate(ds, slug, text)),
  );

  server.registerTool(
    "assemble",
    {
      title: "Assemble",
      description: "Compose a deliverable from its template. Every atom slot is validated against its part's formula and every freeform slot must be filled; nothing is assembled from an unchecked part. The fixed structure is the template's, not yours.",
      inputSchema: {
        deliverable: z.string().describe("deliverable slug, e.g. 'acceptance-criteria'"),
        fills: z.record(z.union([z.string(), z.array(z.string())])).describe("slotName -> value (a string, or a list of strings for a list slot)"),
      },
    },
    async ({ deliverable, fills }) => wrap("assemble", { deliverable, fills }, () => assemble(ds, deliverable, fills)),
  );

  // The learning loop as a read-only tool (ADR 0010), registered only when a read side is
  // wired. It reports analytics over the recorded log — which objects' drafts validate
  // rejects most, which deliverables assemble refuses and at which slot (replayed), latency
  // — reusing analyzeEvents/formatReport (src/learn-core.ts) so the tool and the CLI can't
  // disagree. It reads and reports; it changes nothing (honest limit, ADR 0008).
  if (source) {
    server.registerTool(
      "learn",
      {
        title: "Learn",
        description: "Analytics over the recorded tool-call log: which objects' drafts validate rejects most, which deliverables assemble refuses and at which slot (replayed), and latency by tool. Read-only — it reports, it does not change the ontology.",
        inputSchema: { format: z.enum(["text", "json"]).optional().describe("'text' (default) for a readable report, 'json' for the raw numbers") },
      },
      async ({ format }) => wrap("learn", { format }, async () => {
        const report = analyzeEvents(await source.read(), ds);
        return format === "json" ? report : formatReport(report);
      }),
    );
  }

  // One prompt per composed deliverable (ADR 0006), generated from the recipes.
  for (const slug of promptDeliverables(ds)) {
    server.registerPrompt(
      promptName(slug),
      { title: promptTitle(ds, slug), description: `Guided path to compose a conformant ${deliverableLabel(ds, slug)} from validated parts.` },
      async () => ({ messages: [{ role: "user", content: { type: "text", text: buildDeliverablePrompt(ds, slug) } }] }),
    );
  }

  return server;
}
