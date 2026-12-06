#!/usr/bin/env python3
"""SHACL gate (contract step 2).

Validate ontology/problemops.ttl against ontology/problemops-shapes.ttl.
rdflib/pyshacl do not parse RDF-star annotation syntax, so the {| ... |}
edge annotations are stripped first; the shapes check the base graph
(objects, slot nodes, recipe structure). Edge-annotation integrity is the
compile step's job (step 4), not SHACL's.

Exit 0 if the graph conforms, 1 otherwise (prints the report).
"""
import re
import sys
from pathlib import Path

from rdflib import Graph
from pyshacl import validate

ROOT = Path(__file__).resolve().parent.parent
TTL = ROOT / "ontology" / "problemops.ttl"
SHAPES = ROOT / "ontology" / "problemops-shapes.ttl"


def strip_star(text: str) -> str:
    return re.sub(r"\{\|.*?\|\}", "", text, flags=re.DOTALL)


def main() -> int:
    data = Graph()
    data.parse(data=strip_star(TTL.read_text(encoding="utf-8")), format="turtle")
    shapes = Graph()
    shapes.parse(data=SHAPES.read_text(encoding="utf-8"), format="turtle")
    conforms, _, report = validate(data, shacl_graph=shapes, advanced=True)
    if conforms:
        print(f"SHACL OK — {len(list(data.subjects()))} subjects conform to problemops-shapes.ttl.")
        return 0
    print("SHACL FAILED:\n" + report)
    return 1


if __name__ == "__main__":
    sys.exit(main())
