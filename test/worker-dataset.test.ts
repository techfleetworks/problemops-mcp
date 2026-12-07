// Tests for the filesystem-free Workers dataset loader (ADR 0009): it must produce the
// same indexed Dataset as the Node fs loader, built from the bundled JSON instead of a
// readFileSync, and must cache it per isolate.

import { test } from "node:test";
import assert from "node:assert/strict";
import { workerDataset } from "../src/worker-dataset.ts";
import { loadDataset } from "../src/data.ts";

test("workerDataset builds the dataset from bundled JSON (no fs), matching the manifest counts", () => {
  const ds = workerDataset();
  assert.equal(ds.edition, ds.manifest.edition);
  assert.equal(ds.objects.size, ds.manifest.counts.objects);
  assert.equal(ds.edges.length, ds.manifest.counts.edges);
  assert.equal(ds.closure.size, ds.manifest.counts.closurePairs);
  assert.equal(ds.recipes.size, ds.manifest.counts.recipes);
  assert.ok(ds.objects.size > 0 && ds.edges.length > 0, "the bundle is non-empty");
});

test("workerDataset builds the SAME adjacency indexes the Node fs loader builds", () => {
  const worker = workerDataset();
  const node = loadDataset();

  // Same primitives.
  assert.equal(worker.edition, node.edition);
  assert.equal(worker.objects.size, node.objects.size);
  assert.equal(worker.edges.length, node.edges.length);
  assert.equal(worker.closure.size, node.closure.size);
  assert.equal(worker.recipes.size, node.recipes.size);
  assert.equal(worker.partOf.size, node.partOf.size);

  // Same derived adjacency index for every subject and object, so the index build (one
  // owner, buildDataset) truly produced identical structure from the two byte sources.
  for (const slug of node.objects.keys()) {
    assert.deepEqual(worker.outgoing.get(slug) ?? [], node.outgoing.get(slug) ?? [], `outgoing[${slug}]`);
    assert.deepEqual(worker.incoming.get(slug) ?? [], node.incoming.get(slug) ?? [], `incoming[${slug}]`);
  }

  // Spot-check a whole record round-trips byte-for-byte via JSON.
  const slug = [...node.objects.keys()][0];
  assert.equal(JSON.stringify(worker.objects.get(slug)), JSON.stringify(node.objects.get(slug)));
});

test("workerDataset caches: the second call returns the same instance (built once per isolate)", () => {
  assert.equal(workerDataset(), workerDataset());
});
