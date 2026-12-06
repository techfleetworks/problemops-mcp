// Parse the authored Turtle into plain objects/edges/slot-maps.
// Uses N3 (RDF 1.2 / RDF-star), so edge annotations ({| ... |}) are read
// from their reifier nodes rather than regex-stripped.

import { Parser, Store } from "n3";
import type { Quad, Term } from "n3";
import type {
  PObject, Edge, Slot, SlotMap, Phase, ObjectType,
  Cardinality, SlotKind, SlotCard, SlotRole,
} from "./types.ts";

const PO = "https://problemops.org/ns#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const OWL = "http://www.w3.org/2002/07/owl#";

const po = (l: string) => PO + l;
const local = (t: Term) => (t.value.includes("#") ? t.value.split("#")[1] : t.value);

export type Graph = {
  objects: Map<string, PObject>;        // keyed by slug
  pascalToSlug: Map<string, string>;    // local name (Pascal) -> slug
  edges: Edge[];
  slotMaps: Map<string, SlotMap>;       // keyed by deliverable slug
  inverseOf: Map<string, string>;       // predicate local -> inverse local
  predicateLabel: Map<string, string>;  // predicate local -> rdfs:label
  isRelationship: Set<string>;          // predicate locals that subPropertyOf po:relatesTo
};

export function loadGraph(ttlText: string): Graph {
  const parser = new Parser({ rdfStar: true } as any);
  const quads = parser.parse(ttlText);
  const store = new Store();
  store.addQuads(quads);
  const lists: Record<string, Term[]> = store.extractLists({ remove: false }) as any; // listHead.id -> Term[]

  const one = (s: Term, p: string): Term | null => {
    const q = store.getObjects(s, po(p), null as any);
    return q.length ? q[0] : null;
  };
  const oneAny = (s: Term, pIri: string): Term | null => {
    const q = store.getObjects(s, pIri, null as any);
    return q.length ? q[0] : null;
  };
  const litOrNull = (s: Term, p: string): string | null => {
    const t = one(s, p);
    return t ? t.value : null;
  };

  // ---- vocabulary: inverses, labels, relationship predicates ----
  const inverseOf = new Map<string, string>();
  for (const q of store.getQuads(null, OWL + "inverseOf", null, null)) {
    inverseOf.set(local(q.subject), local(q.object));
    inverseOf.set(local(q.object), local(q.subject));
  }
  const predicateLabel = new Map<string, string>();
  const isRelationship = new Set<string>();
  for (const q of store.getQuads(null, RDFS + "subPropertyOf", po("relatesTo"), null)) {
    isRelationship.add(local(q.subject));
  }
  for (const q of store.getQuads(null, RDFS + "label", null, null)) {
    predicateLabel.set(local(q.subject), q.object.value);
  }

  // ---- objects ----
  const objects = new Map<string, PObject>();
  const pascalToSlug = new Map<string, string>();
  for (const q of store.getQuads(null, RDF + "type", po("Object"), null)) {
    const s = q.subject;
    const slug = litOrNull(s, "slug");
    if (!slug) continue;
    pascalToSlug.set(local(s), slug);
    const phaseT = one(s, "phase");
    const typeT = one(s, "type");
    objects.set(slug, {
      slug,
      label: oneAny(s, RDFS + "label")?.value ?? slug,
      phase: (phaseT ? local(phaseT) : null) as Phase,
      type: (typeT ? (local(typeT) as ObjectType) : null),
      question: litOrNull(s, "question"),
      definition: litOrNull(s, "definition"),
      formula: litOrNull(s, "formula"),
      constraint: litOrNull(s, "constraint"),
      example: litOrNull(s, "example"),
    });
  }

  // ---- edges: read from RDF-star reifiers (rdf:reifies -> quoted triple) ----
  const edges: Edge[] = [];
  for (const q of store.getQuads(null, RDF + "reifies", null, null)) {
    const reifier = q.subject;
    const qt = q.object as unknown as Quad; // quoted triple
    if (!(qt as any).subject) continue;
    const subject = pascalToSlug.get(local((qt as any).subject));
    const predicate = local((qt as any).predicate);
    const object = pascalToSlug.get(local((qt as any).object));
    if (!subject || !object) {
      // keep as a malformed marker so edge-integrity (step 4) can report it
      edges.push({
        subject: subject ?? local((qt as any).subject),
        predicate,
        predicateLabel: predicateLabel.get(predicate) ?? predicate,
        object: object ?? local((qt as any).object),
        inverse: inverseOf.get(predicate) ?? null,
        cardinality: (litOrNull(reifier, "cardinality") ?? "") as Cardinality,
        plainEnglish: litOrNull(reifier, "plainEnglish") ?? "",
        workedExample: litOrNull(reifier, "workedExample") ?? "",
      });
      continue;
    }
    edges.push({
      subject,
      predicate,
      predicateLabel: predicateLabel.get(predicate) ?? predicate,
      object,
      inverse: inverseOf.get(predicate) ?? null,
      cardinality: (litOrNull(reifier, "cardinality") ?? "") as Cardinality,
      plainEnglish: litOrNull(reifier, "plainEnglish") ?? "",
      workedExample: litOrNull(reifier, "workedExample") ?? "",
    });
  }
  edges.sort((a, b) =>
    (a.subject + a.predicate + a.object).localeCompare(b.subject + b.predicate + b.object));

  // ---- slot maps + build orders ----
  const slotMaps = new Map<string, SlotMap>();
  for (const q of store.getQuads(null, po("slotMap"), null, null)) {
    const delivPascal = local(q.subject);
    const delivSlug = pascalToSlug.get(delivPascal);
    if (!delivSlug) continue;
    const listHead = q.object;
    const members = lists[listHead.value] ?? [];
    const slots: Slot[] = members.map((m) => {
      const kind = litOrNull(m, "slotKind") as SlotKind;
      const fillsT = one(m, "fills");
      return {
        placeholder: litOrNull(m, "placeholder") ?? "",
        slotName: litOrNull(m, "slotName") ?? "",
        slotKind: kind,
        slotCard: litOrNull(m, "slotCard") as SlotCard,
        fills: fillsT ? (pascalToSlug.get(local(fillsT)) ?? local(fillsT)) : null,
        slotRole: (litOrNull(m, "slotRole") as SlotRole) ?? null,
      };
    });
    // build order (ordered list of literal slotNames)
    let buildOrder: string[] = [];
    const boHead = one(q.subject, "buildOrder");
    if (boHead) buildOrder = (lists[boHead.value] ?? []).map((t) => t.value);
    slotMaps.set(delivSlug, { deliverable: delivSlug, slots, buildOrder });
  }

  return { objects, pascalToSlug, edges, slotMaps, inverseOf, predicateLabel, isRelationship };
}
