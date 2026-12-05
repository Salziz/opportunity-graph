import datetime as dt
from pathlib import Path

import pytest

from oppgraph.build import build
from oppgraph.engine import OpportunityGraph, what_if

TODAY = dt.date(2026, 12, 5)


@pytest.fixture(scope="module")
def store(tmp_path_factory):
    path = tmp_path_factory.mktemp("relate") / "store"
    build(path)
    return path


@pytest.fixture()
def g(store):
    graph = OpportunityGraph(store, today=TODAY)
    yield graph
    graph.close()


def by_id(results):
    return {a.id: a for a in results}


def test_field_reaches_programme_through_hierarchy(g):
    a = by_id(g.assess("amina"))["daad_epos"]
    field = next(c for c in a.checks if c.name == "field")
    assert field.ok
    assert field.path == ["Mechatronics", "Engineering", "Development-related fields"]


def test_country_list_blocks_non_members(g):
    a = by_id(g.assess("kwame"))["si_global_professionals"]
    assert a.verdict == "not eligible"
    assert any("Ghana is not on" in b.detail for b in a.blockers)


def test_degree_class_and_age_block(g):
    res = by_id(g.assess("kwame"))
    assert any(b.name == "degree_class" for b in res["commonwealth_shared"].blockers)
    assert any(b.name == "degree_age" for b in res["daad_epos"].blockers)


def test_windows(g):
    res = by_id(g.assess("amina"))
    assert res["commonwealth_shared"].window == "open" and res["commonwealth_shared"].days_left == 3
    assert res["ptdf_overseas"].window == "upcoming"
    assert res["chevening"].window == "closed"


def test_next_actions_ranked(g):
    top = g.unlocks("amina")[0]
    assert top["count"] == 4


def test_fulltext_search(g):
    hits = g.search("robotics sensors")
    assert hits and hits[0]["id"] == "eu4m"


def test_what_if_does_not_touch_store(store):
    before = (store / "graph.json").read_bytes()
    res = what_if(store, "amina", {"languages": [{"language": "French", "level": "A2"}]}, TODAY)
    eu4m = next(e for e in res["effects"] if e["programme"].startswith("Erasmus"))
    assert any("French" in r for r in eu4m["resolved"])
    assert (store / "graph.json").read_bytes() == before
