// ProblemOps MCP server — the read tools over stdio.
// Wires the pure tools in src/tools.ts to the Model Context Protocol.
// Transport only; all logic lives in tools.ts (testable without a transport).

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadDataset } from "./data.ts";
import { listObjects, getObject, getRelationships, traverse, getRecipe, validate, assemble, ToolError } from "./tools.ts";

const ds = loadDataset();

const server = new McpServer({ name: "problemops", version: ds.edition });

// each handler returns compiled data as JSON text; a ToolError becomes an
// isError result (report the failure, never fabricate an answer).
function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}
function wrap<T>(fn: () => T) {
  try {
    return ok(fn());
  } catch (e) {
    if (e instanceof ToolError)
      return { isError: true, content: [{ type: "text" as const, text: e.message }] };
    throw e;
  }
}

server.registerTool(
  "list_objects",
  { title: "List objects", description: "All ProblemOps objects: slug, label, type, phase, one-line definition." },
  async () => ok(listObjects(ds)),
);

server.registerTool(
  "get_object",
  {
    title: "Get object",
    description: "Full spec for one object: formula, constraint, example, phase, type, definition, question. Work from this, not from memory.",
    inputSchema: { slug: z.string().describe("object slug, e.g. 'aspect'") },
  },
  async ({ slug }) => wrap(() => getObject(ds, slug)),
);

server.registerTool(
  "get_relationships",
  {
    title: "Get relationships",
    description: "One object's direct edges: outgoing (slug is subject) and incoming (slug is object, read back through the inverse), each with cardinality, plain English, and a worked example.",
    inputSchema: { slug: z.string().describe("object slug") },
  },
  async ({ slug }) => wrap(() => getRelationships(ds, slug)),
);

server.registerTool(
  "traverse",
  {
    title: "Traverse",
    description: "The closure row from one object to another: distance, node path, predicate chain, composed cardinality, plain English.",
    inputSchema: { from: z.string().describe("start slug"), to: z.string().describe("end slug") },
  },
  async ({ from, to }) => wrap(() => traverse(ds, from, to)),
);

server.registerTool(
  "get_recipe",
  {
    title: "Get recipe",
    description: "A deliverable's build recipe: the parts it composes, the dependency-ordered build order, its slots, and the fixed template. Deliverables that compose no atoms have no recipe.",
    inputSchema: { deliverable: z.string().describe("deliverable slug, e.g. 'formal-problem-statement'") },
  },
  async ({ deliverable }) => wrap(() => getRecipe(ds, deliverable)),
);

server.registerTool(
  "validate",
  {
    title: "Validate",
    description: "Check a draft against an object's formula: does the text reproduce every fixed phrase the formula requires? Returns ok, or the missing phrases. Structure only, not quality.",
    inputSchema: {
      slug: z.string().describe("the object the draft should conform to, e.g. 'formal-problem-statement'"),
      text: z.string().describe("the draft text to check"),
    },
  },
  async ({ slug, text }) => wrap(() => validate(ds, slug, text)),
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
  async ({ deliverable, fills }) => wrap(() => assemble(ds, deliverable, fills)),
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr so it never corrupts the stdio protocol on stdout
  console.error(`problemops MCP server ready (edition ${ds.edition}; ${ds.objects.size} objects, ${ds.edges.length} edges).`);
}

main().catch((e) => {
  console.error("fatal:", e);
  process.exit(1);
});
