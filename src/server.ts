// ProblemOps MCP server — the stdio entry point.
// Builds the transport-independent server (src/mcp.ts) and connects it over stdio.
// The HTTP entry point (src/http.ts) builds the same server a different way.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadDataset } from "./data.ts";
import { EventLog, DEFAULT_EVENT_LOG } from "./eventlog.ts";
import { createMcpServer } from "./mcp.ts";

const ds = loadDataset();
const log = new EventLog(process.env.PROBLEMOPS_EVENT_LOG ?? DEFAULT_EVENT_LOG);
const server = createMcpServer(ds, log);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr so it never corrupts the stdio protocol on stdout
  console.error(`problemops MCP server ready over stdio (edition ${ds.edition}; ${ds.objects.size} objects, ${ds.edges.length} edges, ${ds.recipes.size} produce-* prompts).`);
}

main().catch((e) => {
  console.error("fatal:", e);
  process.exit(1);
});
