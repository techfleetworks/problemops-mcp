// Load the compiled runtime files once and expose typed lookups.
// The server reads these, never the raw ttl (architecture spec section 10).

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { PObject, Edge, Slot } from "../scripts/lib/types.ts";
import type { ClosurePair } from "../scripts/lib/closure.ts";

export type Recipe = {
  deliverable: string;
  parts: string[];
  buildOrder: string[];
  atomBuildOrder: string[];
  slots: Slot[];           // full specs in authored order (ADR 0004)
  template: string;
};

export type Manifest = {
  edition: string;
  builtAt: string;
  counts: { objects: number; edges: number; closurePairs: number; recipes: number };
  sourceHash: string;
  warnings: string[];
};

export type Dataset = {
  edition: string;
  manifest: Manifest;
  objects: Map<string, PObject>;
  edges: Edge[];
  outgoing: Map<string, Edge[]>;   // slug -> edges where slug is subject
  incoming: Map<string, Edge[]>;   // slug -> edges where slug is object
  closure: Map<string, ClosurePair>; // "from::to" -> pair
  recipes: Map<string, Recipe>;
  partOf: Map<string, string[]>;   // atom slug -> deliverables assembled from it
};

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = join(HERE, "..", "data");

function readJson<T>(dir: string, file: string): T {
  return JSON.parse(readFileSync(join(dir, file), "utf-8")) as T;
}

let cached: Dataset | null = null;

export function loadDataset(dataDir: string = DEFAULT_DATA_DIR): Dataset {
  if (cached && dataDir === DEFAULT_DATA_DIR) return cached;

  const manifest = readJson<Manifest>(dataDir, "manifest.json");
  const objectsRaw = readJson<{ objects: Record<string, PObject> }>(dataDir, "objects.json").objects;
  const edgesRaw = readJson<{ edges: Edge[] }>(dataDir, "edges.json").edges;
  const closureRaw = readJson<{ pairs: Record<string, ClosurePair> }>(dataDir, "closure.json").pairs;
  const recipesRaw = readJson<{ recipes: Record<string, Recipe> }>(dataDir, "recipes.json").recipes;
  const partOfRaw = readJson<{ partOf: Record<string, string[]> }>(dataDir, "partof.json").partOf;

  const objects = new Map(Object.entries(objectsRaw));
  const outgoing = new Map<string, Edge[]>();
  const incoming = new Map<string, Edge[]>();
  for (const e of edgesRaw) {
    (outgoing.get(e.subject) ?? outgoing.set(e.subject, []).get(e.subject)!).push(e);
    (incoming.get(e.object) ?? incoming.set(e.object, []).get(e.object)!).push(e);
  }

  const ds: Dataset = {
    edition: manifest.edition,
    manifest,
    objects,
    edges: edgesRaw,
    outgoing,
    incoming,
    closure: new Map(Object.entries(closureRaw)),
    recipes: new Map(Object.entries(recipesRaw)),
    partOf: new Map(Object.entries(partOfRaw)),
  };
  if (dataDir === DEFAULT_DATA_DIR) cached = ds;
  return ds;
}
