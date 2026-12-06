// verify-data — the drift gate: the committed data/ must equal a fresh build
// of ontology/, so the derived files can never silently diverge from the source.
// Compares every emitted file except the manifest's builtAt timestamp.
// Exit 0 if in sync, exit 1 with a diff summary otherwise.

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { buildArtifacts } from "./lib/compile-core.ts";

const DATA = "data";
const ttl = readFileSync(join("ontology", "problemops.ttl"), "utf-8");

// rebuild with the SAME edition the committed snapshot carries, so only real
// content differences surface (not the edition stamp).
let edition = "v0.1.0-dev";
const manifestPath = join(DATA, "manifest.json");
if (existsSync(manifestPath)) {
  try { edition = JSON.parse(readFileSync(manifestPath, "utf-8")).edition ?? edition; } catch { /* keep default */ }
}

const { violations, files } = buildArtifacts(ttl, edition);
if (violations.length || !files) {
  console.error("verify:data — build has violations; run `npm run build:dev` and fix them.");
  process.exit(1);
}

const problems: string[] = [];
for (const [name, data] of Object.entries(files)) {
  const path = join(DATA, name);
  if (!existsSync(path)) { problems.push(`${name}: missing from data/ (run build:dev)`); continue; }
  const committed = JSON.parse(readFileSync(path, "utf-8"));
  const fresh: any = structuredClone(data);
  if (name === "manifest.json") { delete committed.builtAt; delete fresh.builtAt; }
  if (JSON.stringify(committed) !== JSON.stringify(fresh))
    problems.push(`${name}: committed data differs from a fresh build`);
}

if (problems.length) {
  console.error("verify:data FAILED — committed data/ is stale:\n  " + problems.join("\n  "));
  console.error("Fix: run `npm run build:dev` and commit the updated data/.");
  process.exit(1);
}
console.log("verify:data OK — committed data/ matches a fresh build of ontology/.");
