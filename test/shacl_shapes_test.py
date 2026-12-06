#!/usr/bin/env python3
"""Mutation proof for the SHACL slot shapes (R2 and R3).

A shape that never fails catches nothing. This proves:
  - the good ontology conforms;
  - the R2 shape fires when a disjunctive placeholder is bound to an atom;
  - the R3 shape fires when an enumerated placeholder is marked slotCard "one".

Exit 0 if all proofs pass, 1 otherwise.
"""
import re
import sys
from pathlib import Path

from rdflib import Graph
from pyshacl import validate

ROOT = Path(__file__).resolve().parent.parent
TTL = (ROOT / "ontology" / "problemops.ttl").read_text(encoding="utf-8")
SHAPES = (ROOT / "ontology" / "problemops-shapes.ttl").read_text(encoding="utf-8")


def strip_star(t: str) -> str:
    return re.sub(r"\{\|.*?\|\}", "", t, flags=re.DOTALL)


def run(ttl_text: str):
    dg = Graph(); dg.parse(data=strip_star(ttl_text), format="turtle")
    sg = Graph(); sg.parse(data=SHAPES, format="turtle")
    conforms, _, report = validate(dg, shacl_graph=sg, advanced=True)
    return conforms, report


def main() -> int:
    ok, _ = run(TTL)
    assert ok, "good ontology must conform"

    m1 = TTL.replace(
        '[ a po:Slot ; po:placeholder "[value add, or consequence to avoid]" ; po:slotName "value_or_consequence" ; po:slotKind "freeform" ; po:slotCard "one" ]',
        '[ a po:Slot ; po:placeholder "[value add, or consequence to avoid]" ; po:slotName "value_or_consequence" ; po:slotKind "atom" ; po:slotRole "reference" ; po:slotCard "one" ; po:fills po:ValueOutcomes ]')
    assert m1 != TTL, "R2 fixture drift"
    c1, r1 = run(m1)
    assert not c1 and "DisjunctivePlaceholderShape" in r1, "R2 shape failed to fire"

    m2 = TTL.replace(
        '"[scope of outcomes 1; scope of outcomes 2; ... scope of outcomes x]" ; po:slotName "scope_of_outcomes" ; po:slotKind "atom" ; po:slotRole "reference" ; po:slotCard "list"',
        '"[scope of outcomes 1; scope of outcomes 2; ... scope of outcomes x]" ; po:slotName "scope_of_outcomes" ; po:slotKind "atom" ; po:slotRole "reference" ; po:slotCard "one"')
    assert m2 != TTL, "R3 fixture drift"
    c2, r2 = run(m2)
    assert not c2 and "EnumeratedPlaceholderShape" in r2, "R3 shape failed to fire"

    print("SHACL shape proofs OK — good data conforms; R2 and R3 each fire on a break.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as e:
        print("SHACL shape proof FAILED:", e)
        sys.exit(1)
