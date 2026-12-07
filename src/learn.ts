// The learning loop CLI (ADR 0008). The pure analytics moved to src/learn-core.ts in
// ADR 0010 (so the transport-independent server can expose them as the `learn` tool on
// every runtime, the Workers bundle included); this file is the thin, Node-only CLI that
// reads the local event log and prints. The pure functions are re-exported, so existing
// callers (and tests) keep importing them from here.

import { pathToFileURL } from "node:url";
import { loadDataset } from "./data.ts";
import { readEvents, DEFAULT_EVENT_LOG } from "./eventlog.ts";
import { analyzeEvents, formatReport } from "./learn-core.ts";

export { analyzeEvents, formatReport, type Report } from "./learn-core.ts";

// CLI: read the event log and the dataset, print the report (--json for raw numbers).
function main() {
  const path = process.env.PROBLEMOPS_EVENT_LOG ?? DEFAULT_EVENT_LOG;
  const events = readEvents(path);
  const report = analyzeEvents(events, loadDataset());
  if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
  else console.log(formatReport(report));
}

// Run only when invoked directly (tsx src/learn.ts), never when a test imports the
// re-exported pure functions — so importing this module reads no file and prints nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (e) { console.error("learn: failed:", e); process.exit(1); }
}
