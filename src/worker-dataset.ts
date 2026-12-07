// The filesystem-free dataset loader for the Cloudflare Workers build (ADR 0009).
//
// Workers has no filesystem, so the Node loader's readFileSync (src/data.ts) cannot
// run there. Instead the compiled data/*.json is imported — the bundler (wrangler/
// esbuild) inlines each file into the Worker at build time, and the drift gate
// (verify:data) guarantees the committed data/ equals a fresh build of ontology/, so
// the bundled copy is the compiled, drift-proof ontology and nothing else.
//
// The parsing-then-indexing logic is NOT duplicated here: this module only decides
// where the raw bytes come from (a bundled import, not fs) and hands the one RawDataset
// shape to buildDataset, the single owner of the index build shared with the Node path.

import manifestJson from "../data/manifest.json" with { type: "json" };
import objectsJson from "../data/objects.json" with { type: "json" };
import edgesJson from "../data/edges.json" with { type: "json" };
import closureJson from "../data/closure.json" with { type: "json" };
import recipesJson from "../data/recipes.json" with { type: "json" };
import partofJson from "../data/partof.json" with { type: "json" };

// Import the core from dataset-core.ts, NOT data.ts: data.ts imports node:fs, which has
// no Workers binding, so pulling it into the Worker graph would break the build. The
// core is filesystem-free, so the Worker shares the index build without the fs loader.
import { buildDataset, type Dataset, type Manifest, type Recipe, type RawDataset } from "./dataset-core.ts";
import type { PObject, Edge } from "../scripts/lib/types.ts";
import type { ClosurePair } from "../scripts/lib/closure.ts";

let cached: Dataset | null = null;

// Build the dataset once from the bundled JSON. Cached at module scope: a Worker
// isolate builds the indexes on the first request and reuses them across requests it
// serves, so the index build is paid once per isolate, not per request.
export function workerDataset(): Dataset {
  if (cached) return cached;

  const raw: RawDataset = {
    manifest: manifestJson as Manifest,
    objects: (objectsJson as { objects: Record<string, PObject> }).objects,
    edges: (edgesJson as { edges: Edge[] }).edges,
    closure: (closureJson as { pairs: Record<string, ClosurePair> }).pairs,
    recipes: (recipesJson as { recipes: Record<string, Recipe> }).recipes,
    partOf: (partofJson as { partOf: Record<string, string[]> }).partOf,
  };

  cached = buildDataset(raw);
  return cached;
}
