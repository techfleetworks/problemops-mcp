// checkFormula — the sheet's live conformance check, ported.
//
// An object's `example` must FOLLOW its `formula`: strip the [slots] out of
// the formula, keep every fixed phrase of 10 or more characters, and confirm
// the example contains each one verbatim. The slots are the parts the author
// fills in; the fixed phrases are the scaffolding that must survive.
//
// Returns the list of missing fixed phrases (empty = pass).

export function missingFixedPhrases(formula: string, example: string): string[] {
  // Remove every [ ... ] placeholder, leaving the fixed scaffolding.
  const scaffold = formula.replace(/\[[^\]]*\]/g, "\u0000");
  const fragments = scaffold
    .split("\u0000")
    .map((f) => f.trim())
    .filter((f) => f.length >= 10);
  const missing: string[] = [];
  for (const frag of fragments) {
    if (!example.includes(frag)) missing.push(frag);
  }
  return missing;
}

export function checkFormula(formula: string, example: string): boolean {
  return missingFixedPhrases(formula, example).length === 0;
}
