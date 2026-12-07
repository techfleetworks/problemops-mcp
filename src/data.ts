// Load the compiled runtime files once and expose typed lookups.
// The server reads these, never the raw ttl (architecture spec section 10).
//
// This module is the Node filesystem loader. The runtime-independent core — the Dataset
// shape and the index build (buildDataset) — lives in src/dataset-core.ts so the
// filesystem-free Workers loader (src/worker-dataset.ts) can share it without pulling
// node:fs into the Worker bundle (ADR 0009). The core types are re-exported here so
// existing importers keep using "./data.ts" unchanged.

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { PObject, Edge } from "../scripts/lib/types.ts";
import type { ClosurePair } from "../scripts/lib/closure.ts";
import { buildDataset, type Dataset, type Manifest, type Recipe, type RawDataset } from "./dataset-core.ts";

export { buildDataset } from "./dataset-core.ts";
export type { Dataset, Manifest, Recipe, RawDataset } from "./dataset-core.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = join(HERE, "..", "data");

function readJson<T>(dir: string, file: string): T {
  return JSON.parse(readFileSync(join(dir, file), "utf-8")) as T;
}

let cached: Dataset | null = null;

// The Node filesystem loader: reads the compiled data/*.json with readFileSync, then
// hands the raw pieces to buildDataset. This is the one place that touches the fs; a
// filesystem-free runtime (Workers) reads the same raw shape a different way and calls
// buildDataset itself (src/worker-dataset.ts).
export function loadDataset(dataDir: string = DEFAULT_DATA_DIR): Dataset {
  if (cached && dataDir === DEFAULT_DATA_DIR) return cached;

  const raw: RawDataset = {
    manifest: readJson<Manifest>(dataDir, "manifest.json"),
    objects: readJson<{ objects: Record<string, PObject> }>(dataDir, "objects.json").objects,
    edges: readJson<{ edges: Edge[] }>(dataDir, "edges.json").edges,
    closure: readJson<{ pairs: Record<string, ClosurePair> }>(dataDir, "closure.json").pairs,
    recipes: readJson<{ recipes: Record<string, Recipe> }>(dataDir, "recipes.json").recipes,
    partOf: readJson<{ partOf: Record<string, string[]> }>(dataDir, "partof.json").partOf,
  };

  const ds = buildDataset(raw);
  if (dataDir === DEFAULT_DATA_DIR) cached = ds;
  return ds;
}
