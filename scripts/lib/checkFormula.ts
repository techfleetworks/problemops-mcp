// checkFormula — the sheet's live conformance check, ported and strengthened (ADR 0011).
//
// An object's `example` (and, at runtime, a draft or an assembled deliverable) must
// FOLLOW its `formula`: strip the [slots] out of the formula, keep every fixed phrase
// of 10 or more characters, and confirm the text contains them — now in the formula's
// ORDER and with the formula's MULTIPLICITY (a phrase the formula repeats N times must
// appear N times, in sequence), and with NO leftover [placeholder] left unfilled in the
// text. The slots are the parts the author fills; the fixed phrases are the scaffolding
// that must survive, in the shape and length the formula lays out.
//
// Returns the list of conformance failures (empty = pass): a missing or out-of-order
// fixed phrase, or a leftover placeholder that was never filled. This is the ONE owner
// of "does this text conform to its formula"; validate, assemble's self-invariant, and
// the compile step (step 3) all call it, so they cannot drift.

const PLACEHOLDER = /\[[^\]]*\]/g;

// The fixed scaffolding of a formula, in order, with repeats kept: strip the [slots],
// keep the fragments of >= 10 chars. Order and repetition are meaningful — they are the
// chain and length the formula depicts (e.g. the five "is a problem for" links a
// root-of-the-problem formula lays out before its closing "The root of the problem is
// that"). The old check deduped and ignored order, so it enforced only that each
// distinct phrase appeared once, somewhere; it let a one-link draft stand in for a
// five-link chain (see ADR 0011).
export function fixedPhrases(formula: string): string[] {
  return formula
    .replace(PLACEHOLDER, "\u0000")
    .split("\u0000")
    .map((f) => f.trim())
    .filter((f) => f.length >= 10);
}

// `rejectPlaceholders` (R3) is ON for text that is itself meant to conform to a formula —
// a draft (validate), an atom slot value, a compiled example. It is OFF for the assemble
// self-invariant, which checks only that the SCAFFOLDING (R1/R2) survived composition:
// a deliverable's freeform fills are arbitrary caller prose that may legitimately contain
// brackets ("see [1]"), and they are not unfilled slots — the atoms were already R3-checked
// at their own slots. Applying R3 there turned a bracket in a caller's freeform value into
// a thrown "compile bug" (ADR 0011, review finding F1).
export function missingFixedPhrases(
  formula: string,
  text: string,
  opts: { rejectPlaceholders?: boolean } = {},
): string[] {
  const { rejectPlaceholders = true } = opts;
  const failures: string[] = [];

  // R1 (multiplicity) + R2 (order): every fixed phrase must appear, in the formula's
  // order, as many times as the formula states. A single greedy left-to-right scan
  // advances a cursor past each match, so a phrase the formula lists five times needs
  // five occurrences in sequence, and a phrase that only occurs before the cursor
  // (out of order) is reported as missing from here on.
  let cursor = 0;
  for (const frag of fixedPhrases(formula)) {
    const idx = text.indexOf(frag, cursor);
    if (idx === -1) failures.push(frag);
    else cursor = idx + frag.length;
  }

  // R3 (no unfilled slot): text that must conform carries no leftover [placeholder]. A
  // finished draft has its slots filled in; a surviving bracket is an unfinished part,
  // not a conforming one, so the gate names it rather than waving it through. (Scope: see
  // the rejectPlaceholders note above — not applied to the composed self-invariant.)
  if (rejectPlaceholders) {
    const leftover = text.match(PLACEHOLDER);
    if (leftover) for (const p of leftover) failures.push(`unfilled placeholder ${p}`);
  }

  return failures;
}

export function checkFormula(formula: string, example: string): boolean {
  return missingFixedPhrases(formula, example).length === 0;
}
