// The runtime-independent dataset core: the Dataset shape and the one owner of how raw
// compiled data becomes the indexed Dataset (buildDataset). It imports no node:fs, no
// node:path, no Workers binding — only type-only imports — so both runtimes share it:
// the Node fs loader (src/data.ts) and the Workers bundled-import loader
// (src/worker-dataset.ts) each produce a RawDataset their own way, then call
// buildDataset here. The index build therefore has a single copy that cannot drift
// between runtimes (ADR 0009).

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

// The compiled runtime JSON, already parsed into plain objects, before indexing. This
// is the one shape every loader produces — the Node fs reader (loadDataset) and the
// Workers bundled-import reader (workerDataset) both hand this to buildDataset. A loader
// only decides where the bytes come from; the parsing-then-indexing logic lives here.
export type RawDataset = {
  manifest: Manifest;
  objects: Record<string, PObject>;
  edges: Edge[];
  closure: Record<string, ClosurePair>;
  recipes: Record<string, Recipe>;
  partOf: Record<string, string[]>;
};

// The one owner of how raw compiled data becomes the indexed Dataset: builds the object
// map and the outgoing/incoming adjacency indexes. Runtime-independent, so every entry
// point shares exactly this logic — no second copy of the index build can drift from it.
export function buildDataset(raw: RawDataset): Dataset {
  const objects = new Map(Object.entries(raw.objects));
  const outgoing = new Map<string, Edge[]>();
  const incoming = new Map<string, Edge[]>();
  for (const e of raw.edges) {
    (outgoing.get(e.subject) ?? outgoing.set(e.subject, []).get(e.subject)!).push(e);
    (incoming.get(e.object) ?? incoming.set(e.object, []).get(e.object)!).push(e);
  }

  return {
    edition: raw.manifest.edition,
    manifest: raw.manifest,
    objects,
    edges: raw.edges,
    outgoing,
    incoming,
    closure: new Map(Object.entries(raw.closure)),
    recipes: new Map(Object.entries(raw.recipes)),
    partOf: new Map(Object.entries(raw.partOf)),
  };
}
