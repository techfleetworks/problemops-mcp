// Shared types for the ProblemOps compile step.
// See problemops-compile-contract.md.

export type Phase = "Criteria" | "Commitment" | "Collaboration" | "Change";
export type ObjectType = "Node" | "Attribute" | "Deliverable" | null;

export type PObject = {
  slug: string;
  label: string;
  phase: Phase;
  type: ObjectType;
  question: string | null;
  definition: string | null;
  formula: string | null;
  constraint: string | null;
  example: string | null;
};

export type Cardinality =
  | "one-to-one" | "one-to-many" | "many-to-one" | "many-to-many";

export type Edge = {
  subject: string;        // slug
  predicate: string;      // camelCase local name
  predicateLabel: string;
  object: string;         // slug
  inverse: string | null; // inverse predicate local name
  cardinality: Cardinality;
  plainEnglish: string;
  workedExample: string;
};

export type SlotKind = "atom" | "freeform";
export type SlotCard = "one" | "list";
export type SlotRole = "part" | "reference";

export type Slot = {
  placeholder: string;
  slotName: string;
  slotKind: SlotKind;
  slotCard: SlotCard;
  fills: string | null;     // slug (atom only)
  slotRole: SlotRole | null; // atom only
};

export type SlotMap = {
  deliverable: string;      // slug
  slots: Slot[];            // in authored order
  buildOrder: string[];     // authored atom slotNames, in dependency order
};

export type Finding = { step: string; subject: string; message: string };
