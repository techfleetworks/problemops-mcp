// Fitness function (ADR 0010, F1): the Cloudflare Workers bundle must import no Node
// builtin as a VALUE. The edge has no filesystem, so a `node:fs`/`node:url`/`node:path`
// value import anywhere the Workers entry (src/worker.ts) transitively pulls in would break
// only at `wrangler deploy` — off the CI `npm run check` path. This test closes that hole:
// it walks the value-import graph from worker.ts and fails if any reached module imports a
// node: builtin as a value. Type-only imports (`import type …`) are erased at build, so they
// are allowed and are not followed as graph edges (that is exactly why mcp.ts can
// `import type { Dataset } from "./data.ts"` without dragging data.ts's node:fs to the edge).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const WORKER_ENTRY = resolve(SRC, "worker.ts");

// Match every `import …/export … from "spec"` statement; capture the clause (between the
// keyword and `from`) and the module specifier. The clause tells us whether it is type-only.
// Line-anchored ([^\n], `m` flag): each statement is matched within its own line, so a match
// can never span from one line's `export type …` across code into a later line's `from`
// (which would mis-mark a real import as type-only). Every import in this repo is a single
// line; a hypothetical multi-line import would need this widened.
const IMPORT_RE = /^[ \t]*(?:import|export)\b([^\n]*?)\bfrom[ \t]*["']([^"']+)["']/gm;

type ImportRef = { spec: string; typeOnly: boolean };

function parseImports(source: string): ImportRef[] {
  const refs: ImportRef[] = [];
  for (const m of source.matchAll(IMPORT_RE)) {
    refs.push({ spec: m[2], typeOnly: /^\s*type\b/.test(m[1]) });
  }
  return refs;
}

// The node: builtins imported as a value by this source (the violations). A type-only node
// import would be erased, so it does not count.
function nodeValueImports(source: string): string[] {
  return parseImports(source)
    .filter((r) => r.spec.startsWith("node:") && !r.typeOnly)
    .map((r) => r.spec);
}

// Walk the VALUE-import graph from an entry .ts file. Type-only edges are not followed (they
// vanish at build); external (bare) and non-.ts specifiers (e.g. bundled .json) are reached
// but not recursed into. Returns every .ts file the bundle actually includes.
function valueGraph(entryAbs: string): Set<string> {
  const seen = new Set<string>();
  const stack = [entryAbs];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf-8");
    for (const ref of parseImports(source)) {
      if (ref.typeOnly) continue;                 // erased at build: not in the bundle
      if (!ref.spec.startsWith(".")) continue;    // external package: not our graph
      if (!ref.spec.endsWith(".ts")) continue;    // a bundled .json etc.: reached, not scanned for imports
      const resolved = resolve(dirname(file), ref.spec);
      if (existsSync(resolved)) stack.push(resolved);
    }
  }
  return seen;
}

test("the Workers bundle graph imports no node: builtin as a value", () => {
  const graph = valueGraph(WORKER_ENTRY);

  // Not vacuous: the graph must actually include the modules this invariant is about,
  // or the test could pass by reaching nothing.
  for (const must of ["worker.ts", "mcp.ts", "learn-core.ts", "tools.ts"]) {
    assert.ok([...graph].some((f) => f.endsWith(must)), `the value graph must include ${must}`);
  }

  const violations: string[] = [];
  for (const file of graph) {
    for (const spec of nodeValueImports(readFileSync(file, "utf-8"))) {
      violations.push(`${file.slice(SRC.length + 1)} imports ${spec} as a value`);
    }
  }
  assert.deepEqual(violations, [], `Workers bundle must stay filesystem-free:\n${violations.join("\n")}`);
});

// Guard the guard (verifiable-quality-gates): prove the scanner actually detects a planted
// violation and does not flag the type-only form — otherwise the test above could be green
// because it detects nothing, not because the code is clean.
test("the scanner flags a node: value import and spares the type-only form", () => {
  assert.deepEqual(nodeValueImports(`import { readFileSync } from "node:fs";`), ["node:fs"]);
  assert.deepEqual(nodeValueImports(`import { fileURLToPath } from "node:url";`), ["node:url"]);
  assert.deepEqual(nodeValueImports(`import type { Stats } from "node:fs";`), [], "type-only import is erased, allowed");
  assert.deepEqual(nodeValueImports(`import { assemble } from "./tools.ts";`), [], "a local value import is not a node builtin");
});
