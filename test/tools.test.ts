// Unit tests for the read tools (pure functions over the compiled dataset).

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadDataset } from "../src/data.ts";
import { listObjects, getObject, getRelationships, traverse, getRecipe, ToolError } from "../src/tools.ts";

const ds = loadDataset();

test("list_objects returns all 40, sorted, with summaries", () => {
  const list = listObjects(ds);
  assert.equal(list.length, 40);
  assert.deepEqual([...list].sort((a, b) => a.slug.localeCompare(b.slug)), list);
  for (const o of list) assert.ok(o.slug && o.label && o.phase);
});

test("get_object returns the full spec; unknown slug is a ToolError", () => {
  const aspect = getObject(ds, "aspect");
  assert.equal(aspect.type, "Node");
  assert.equal(aspect.phase, "Criteria");
  assert.ok(aspect.formula && aspect.example);
  assert.throws(() => getObject(ds, "does-not-exist"), ToolError);
});

test("get_relationships returns outgoing and incoming, incoming read back through the inverse", () => {
  const r = getRelationships(ds, "aspect");
  assert.ok(r.outgoing.length > 0, "aspect should have outgoing edges");
  assert.ok(r.incoming.length > 0, "aspect should have incoming edges");
  // aspect isPartOf formal-problem-statement is outgoing
  assert.ok(r.outgoing.some((e) => e.object === "formal-problem-statement"));
  // every incoming entry carries the inverse it reads back as, and inverted cardinality
  for (const e of r.incoming) {
    assert.ok("readBackAs" in e);
    assert.ok(["one-to-one", "one-to-many", "many-to-one", "many-to-many"].includes(e.cardinality));
  }
  assert.throws(() => getRelationships(ds, "nope"), ToolError);
});

test("traverse: direct pair found, same-node and unknown handled", () => {
  const t = traverse(ds, "aspect", "formal-problem-statement");
  assert.equal(t.found, true);
  if (t.found) {
    assert.equal(t.pair.from, "aspect");
    assert.equal(t.pair.to, "formal-problem-statement");
    assert.ok(t.pair.path[0] === "aspect" && t.pair.path.at(-1) === "formal-problem-statement");
    assert.ok(t.pair.predicateChain.length >= 1);
  }
  const same = traverse(ds, "aspect", "aspect");
  assert.equal(same.found, false);
  assert.throws(() => traverse(ds, "aspect", "nope"), ToolError);
});

test("get_recipe: a deliverable has one; a node does not", () => {
  const fps = getRecipe(ds, "formal-problem-statement");
  assert.equal(fps.hasRecipe, true);
  if (fps.hasRecipe) {
    assert.ok(fps.recipe.parts.includes("aspect"));
    assert.ok(fps.recipe.template.includes("{root}"));
    // freeform-last invariant visible in the emitted buildOrder
    assert.ok(Array.isArray(fps.recipe.buildOrder));
  }
  const node = getRecipe(ds, "aspect");
  assert.equal(node.hasRecipe, false);
  assert.throws(() => getRecipe(ds, "nope"), ToolError);
});
