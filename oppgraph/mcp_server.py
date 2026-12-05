"""MCP server: lets any MCP host (Claude Desktop, Claude Code, Cursor, ...)
reason over the Opportunity Graph with domain tools.

Run:  python -m oppgraph.mcp_server            (stdio)
      OPPGRAPH_STORE=/path/to/store python -m oppgraph.mcp_server

Relate's own MCP server (`relate serve --mcp stdio --database ./store
--read-only`) can run alongside it, so the agent can also write raw Cypher.
"""

from __future__ import annotations

import datetime as _dt
import os
from pathlib import Path

from mcp.server.fastmcp import FastMCP

from .build import DEFAULT_STORE
from .engine import OpportunityGraph, what_if

STORE = Path(os.environ.get("OPPGRAPH_STORE", DEFAULT_STORE))
TODAY = os.environ.get("OPPGRAPH_TODAY")  # optional fixed date for demos

mcp = FastMCP(
    "opportunity-graph",
    instructions=(
        "Scholarship and internship eligibility over a Relate graph database. "
        "Start with list_people, then match_opportunities. Every verdict comes with "
        "the graph path behind it; quote those reasons to the user. Deadlines are "
        "dates; always tell the user to confirm on the official url."
    ),
)


def _graph() -> OpportunityGraph:
    today = _dt.date.fromisoformat(TODAY) if TODAY else None
    return OpportunityGraph(STORE, today=today)


def _with_graph(fn):
    g = _graph()
    try:
        return fn(g)
    finally:
        g.close()


@mcp.tool()
def list_people() -> list[dict]:
    """List applicant profiles stored in the graph (id and name)."""
    return _with_graph(lambda g: g.people())


@mcp.tool()
def match_opportunities(person: str = "amina") -> list[dict]:
    """Every programme with verdict (eligible / not eligible), deadline window, blockers,
    gaps, to-do items and essay prompts for one person. Ordered: reachable and open first."""
    return _with_graph(lambda g: [a.to_dict() for a in g.assess(person)])


@mcp.tool()
def explain_opportunity(opportunity_id: str, person: str = "amina") -> dict:
    """All eligibility checks for one programme, each with the graph path that justifies it
    (e.g. Mechatronics > Engineering > Development-related fields)."""
    return _with_graph(lambda g: g.explain(person, opportunity_id).to_dict())


@mcp.tool()
def best_next_actions(person: str = "amina", limit: int = 10) -> list[dict]:
    """Rank the single actions (a document, an essay, a language level, work hours) by how
    many open, reachable applications each one moves forward."""
    return _with_graph(lambda g: g.unlocks(person)[:limit])


@mcp.tool()
def essay_reuse_plan(person: str = "amina") -> list[dict]:
    """Group essay prompts from all reachable programmes by theme, so one essay per theme
    can be adapted many times. Shows essays the person already wrote for each theme."""
    return _with_graph(lambda g: g.essay_plan(person))


@mcp.tool()
def deadline_timeline(person: str = "amina", horizon_days: int = 220) -> list[dict]:
    """Upcoming dated milestones for reachable programmes, with the gaps still open for each."""
    return _with_graph(lambda g: g.timeline(person, horizon_days))


@mcp.tool()
def referee_plan(person: str = "amina") -> dict:
    """How many reference letters the open, reachable programmes ask for, and from whom."""
    return _with_graph(lambda g: g.referee_load(person))


@mcp.tool()
def search_opportunities(text: str, limit: int = 5) -> list[dict]:
    """Full-text search (Relate FULLTEXT index) over programme names, summaries and benefits."""
    return _with_graph(lambda g: g.search(text, limit))


@mcp.tool()
def simulate_what_if(
    person: str = "amina",
    languages: list[dict] | None = None,
    add_hours: int = 0,
    docs: list[str] | None = None,
    essay_themes: list[str] | None = None,
) -> dict:
    """Simulate changes on a scratch copy of the graph and report which programmes change.
    languages: [{"language": "French", "level": "A2"}]; add_hours: extra work hours after the degree;
    docs: document types that will be ready; essay_themes: themes a new essay will cover.
    The real store is never modified."""
    changes: dict = {}
    if languages:
        changes["languages"] = languages
    if add_hours:
        changes["add_hours"] = add_hours
    if docs:
        changes["docs"] = docs
    if essay_themes:
        changes["essays"] = [{"title": "Planned essay", "themes": essay_themes}]
    today = _dt.date.fromisoformat(TODAY) if TODAY else None
    return what_if(STORE, person, changes, today)


@mcp.tool()
def read_cypher(statement: str) -> list[dict]:
    """Run a read-only Cypher query against the Relate store (the store is opened read-only).
    Labels: Person, Opportunity, CountryList, Country, Field, DegreeLevel, DegreeClass, DocType,
    Prompt, Theme, Essay, Milestone, Referee, Experience, Language, Org."""
    return _with_graph(lambda g: g.cypher(statement))


def main():
    mcp.run()


if __name__ == "__main__":
    main()
