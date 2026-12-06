// Derive the transitive closure from the ttl edges (contract step 6).
//
// The closure is a COMPUTED VIEW of the edges, derived here so it cannot
// drift from them. (It replaces the retired problemops_closure.py, which
// carried its own hand-written edge list — a second source of truth.)
//
// For every ordered pair reachable within `maxDistance` hops over the
// forward+inverse graph, emit the shortest path, its predicate chain, the
// composed cardinality, and a path narrative.

import type { Edge, Cardinality } from "./types.ts";

export type ClosureKind = "direct" | "inverse" | "transitive";
export type ClosurePair = {
  from: string;
  to: string;
  kind: ClosureKind;
  distance: number;
  path: string[];
  predicateChain: string[];
  composedCardinality: Cardinality;
  plainEnglish: string;
};

type Step = {
  to: string;
  predicate: string;
  subjMany: boolean;
  objMany: boolean;
  plainEnglish: string;
};

function invertCard(c: Cardinality): Cardinality {
  if (c === "one-to-many") return "many-to-one";
  if (c === "many-to-one") return "one-to-many";
  return c;
}
function sides(c: Cardinality): { subjMany: boolean; objMany: boolean } {
  const [l, r] = c.split("-to-");
  return { subjMany: l === "many", objMany: r === "many" };
}

export function deriveClosure(
  slugs: string[],
  edges: Edge[],
  maxDistance = 5,
): ClosurePair[] {
  // adjacency: forward + inverse steps
  const adj = new Map<string, Step[]>();
  const add = (from: string, s: Step) => {
    if (!adj.has(from)) adj.set(from, []);
    adj.get(from)!.push(s);
  };
  const directSet = new Set<string>(); // "s::o" authored forward edges

  for (const e of edges) {
    directSet.add(`${e.subject}::${e.object}`);
    const f = sides(e.cardinality);
    add(e.subject, {
      to: e.object, predicate: e.predicate,
      subjMany: f.subjMany, objMany: f.objMany, plainEnglish: e.plainEnglish,
    });
    if (e.inverse) {
      const ic = invertCard(e.cardinality);
      const g = sides(ic);
      add(e.object, {
        to: e.subject, predicate: e.inverse,
        subjMany: g.subjMany, objMany: g.objMany, plainEnglish: e.plainEnglish,
      });
    }
  }
  for (const [, list] of adj) list.sort((a, b) => a.to.localeCompare(b.to) || a.predicate.localeCompare(b.predicate));

  const pairs: ClosurePair[] = [];

  for (const source of [...slugs].sort()) {
    // BFS; first time we reach a target is a shortest path (deterministic by sorted expansion)
    const seen = new Set<string>([source]);
    type QItem = { node: string; path: string[]; chain: string[]; steps: Step[] };
    let frontier: QItem[] = [{ node: source, path: [source], chain: [], steps: [] }];
    let dist = 0;
    while (frontier.length && dist < maxDistance) {
      dist++;
      const next: QItem[] = [];
      for (const item of frontier) {
        for (const step of adj.get(item.node) ?? []) {
          if (seen.has(step.to)) continue;  // shortest-path + simple-path
          seen.add(step.to);
          const steps = [...item.steps, step];
          const path = [...item.path, step.to];
          const chain = [...item.chain, step.predicate];
          const subjMany = steps.some((s) => s.subjMany);
          const objMany = steps.some((s) => s.objMany);
          const composed = `${subjMany ? "many" : "one"}-to-${objMany ? "many" : "one"}` as Cardinality;
          const kind: ClosureKind =
            dist === 1 && directSet.has(`${source}::${step.to}`) ? "direct"
            : dist === 1 ? "inverse"
            : "transitive";
          pairs.push({
            from: source, to: step.to, kind, distance: dist,
            path, predicateChain: chain, composedCardinality: composed,
            plainEnglish: steps.map((s) => s.plainEnglish).join(" "),
          });
          next.push({ node: step.to, path, chain, steps });
        }
      }
      frontier = next;
    }
  }
  pairs.sort((a, b) => (a.from + "::" + a.to).localeCompare(b.from + "::" + b.to));
  return pairs;
}
