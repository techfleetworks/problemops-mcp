// Unit tests for the recipe-to-prompt generator (ADR 0006).

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadDataset } from "../src/data.ts";
import { promptName, promptDeliverables, buildDeliverablePrompt } from "../src/prompts.ts";

const ds = loadDataset();

test("promptDeliverables = exactly the deliverables that have a recipe, sorted", () => {
  const list = promptDeliverables(ds);
  assert.equal(list.length, ds.recipes.size);
  assert.deepEqual([...list].sort(), list);
  for (const slug of list) assert.ok(ds.recipes.has(slug));
});

test("the generated prompt names the template, the parts with validate, and the closing assemble", () => {
  const text = buildDeliverablePrompt(ds, "user-story");
  const recipe = ds.recipes.get("user-story")!;
  // the fixed template is shown
  assert.ok(text.includes(recipe.template), "the template must appear so the agent sees the fixed shape");
  // atom slots point at get_object + validate against the fills type
  assert.match(text, /get_object\("audience"\)/);
  assert.match(text, /validate\("goal", yourDraft\)/);
  // freeform slots are written directly
  assert.match(text, /situation \(freeform\): write it directly/);
  // the closing step is assemble on this deliverable
  assert.match(text, /assemble\("user-story"/);
  // it does not tell the agent to write the deliverable freehand
  assert.match(text, /Do not write it freehand/);
});

test("every composed deliverable generates a prompt that covers EVERY slot and ends in its own assemble call", () => {
  for (const slug of promptDeliverables(ds)) {
    const text = buildDeliverablePrompt(ds, slug);
    assert.ok(text.length > 0, `${slug} prompt is empty`);
    assert.ok(text.includes(`assemble("${slug}"`), `${slug} prompt must call assemble on itself`);
    for (const s of ds.recipes.get(slug)!.slots) {
      // no slot may be silently dropped from the guided build steps — atom or freeform
      assert.ok(text.includes(`  - ${s.slotName} (`), `${slug} prompt must list slot ${s.slotName} in the build steps`);
      if (s.slotKind === "atom")
        assert.ok(text.includes(`validate("${s.fills}"`), `${slug} prompt must validate atom slot ${s.slotName} against ${s.fills}`);
    }
  }
});

test("a recipe whose buildOrder does not name exactly its slots fails loudly (no silent drop)", () => {
  const corrupt = structuredClone(ds);
  const rec = structuredClone(corrupt.recipes.get("user-story")!);
  rec.buildOrder = rec.buildOrder.filter((n) => n !== "situation"); // drop a freeform slot from the order
  corrupt.recipes.set("user-story", rec);
  assert.throws(() => buildDeliverablePrompt(corrupt, "user-story"), /does not name exactly its slots/);
});

test("a deliverable with no recipe has no prompt (throws if asked to generate one)", () => {
  assert.throws(() => buildDeliverablePrompt(ds, "aspect"), /no recipe/);
  assert.equal(promptName("user-story"), "produce-user-story");
});
