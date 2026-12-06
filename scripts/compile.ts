// compile.ts — CLI wrapper around compile-core.
//
//   npx tsx scripts/compile.ts --in ontology --out data --edition <sha|tag> [--strict]
//
// Owns argv, filesystem, and exit codes only; the build itself is the pure
// buildArtifacts() in lib/compile-core.ts. Exit 0 with files written, or exit 1
// with a findings report and nothing written (atomic: write to temp, then swap).
// SHACL (contract step 2) runs as its own CI gate via pyshacl.

import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, renameSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import { buildArtifacts } from "./lib/compile-core.ts";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

const inDir = arg("in", "ontology")!;
const outDir = arg("out", "data")!;
const strict = hasFlag("strict");

let edition = arg("edition");
if (!edition) {
  try {
    edition = execSync("git rev-parse HEAD", { cwd: inDir, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    console.error("FATAL: no --edition and not a git repo; cannot stamp the build.");
    process.exit(1);
  }
}

const ttlText = readFileSync(join(inDir, "problemops.ttl"), "utf-8");

let result;
try {
  result = buildArtifacts(ttlText, edition);
} catch (e: any) {
  console.error("FATAL step 1 (parse):", e.message);
  process.exit(1);
}

if (result.warnings.length) {
  console.warn(`\n${result.warnings.length} warning(s):`);
  for (const w of result.warnings) console.warn(`  [${w.step}] ${w.subject}: ${w.message}`);
}

const strictFails = strict ? result.warnings : [];
if (result.violations.length || strictFails.length) {
  console.error(`\nBUILD FAILED — ${result.violations.length} violation(s)${strict ? ` + ${strictFails.length} warning(s) (strict)` : ""}, nothing written:`);
  for (const v of [...result.violations, ...strictFails]) console.error(`  [${v.step}] ${v.subject}: ${v.message}`);
  process.exit(1);
}

const files = result.files!;
const tmp = mkdtempSync(join(tmpdir(), "po-compile-"));
for (const [name, data] of Object.entries(files)) {
  writeFileSync(join(tmp, name), JSON.stringify(data, null, 2) + "\n", "utf-8");
}
mkdirSync(outDir, { recursive: true });
for (const name of Object.keys(files)) {
  const dest = join(outDir, name);
  if (existsSync(dest)) rmSync(dest);
  renameSync(join(tmp, name), dest);
}
rmSync(tmp, { recursive: true, force: true });

const c = (files["manifest.json"] as any).counts;
console.log(`\nBUILD OK (edition ${edition}): ${c.objects} objects, ${c.edges} edges, ${c.closurePairs} closure pairs, ${c.recipes} recipes -> ${outDir}/`);
