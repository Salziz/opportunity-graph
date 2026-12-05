"""Turn the YAML data into Cypher and load it into a Relate store.

The same Cypher script is written to ``web/seed.cypher`` so the browser
demo (Relate compiled to WebAssembly) builds exactly the same graph.
"""

from __future__ import annotations

import datetime as _dt
import json
import os
import shutil
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
DEFAULT_STORE = ROOT / "store"
CEFR = {"A1": 1, "A2": 2, "B1": 3, "B2": 4, "C1": 5, "C2": 6}
CHECKED = "2026-12-05"


def lit(value) -> str:
    """Render a Python value as a Cypher literal."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return repr(value)
    if isinstance(value, (_dt.date, _dt.datetime)):
        return lit(value.isoformat())
    if isinstance(value, (list, tuple)):
        return "[" + ", ".join(lit(v) for v in value) + "]"
    if isinstance(value, dict):
        return "{" + ", ".join(f"`{k}`: {lit(v)}" for k, v in value.items()) + "}"
    text = str(value).replace("\\", "\\\\").replace("'", "\\'")
    return f"'{text}'"


def props(d: dict) -> str:
    return "{" + ", ".join(f"{k}: {lit(v)}" for k, v in d.items() if v is not None) + "}"


def load_yaml(path: Path):
    with open(path, encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def taxonomy_statements(tax: dict) -> list[str]:
    s: list[str] = []
    for c in tax["countries"]:
        s.append(f"CREATE (:Country {props(c)})")
    for cl in tax["country_lists"]:
        s.append(f"CREATE (:CountryList {props({'name': cl['name']})})")
        for code in cl["members"]:
            s.append(
                f"MATCH (c:Country {{code: {lit(code)}}}), (l:CountryList {{name: {lit(cl['name'])}}}) "
                "CREATE (c)-[:MEMBER_OF]->(l)"
            )
    for f in tax["fields"]:
        s.append(f"CREATE (:Field {props({'name': f['name']})})")
    for f in tax["fields"]:
        if f.get("part_of"):
            s.append(
                f"MATCH (a:Field {{name: {lit(f['name'])}}}), (b:Field {{name: {lit(f['part_of'])}}}) "
                "CREATE (a)-[:PART_OF]->(b)"
            )
    for f in tax.get("field_also_counts_as", []):
        s.append(
            f"MATCH (a:Field {{name: {lit(f['field'])}}}), (b:Field {{name: {lit(f['counts_as'])}}}) "
            "CREATE (a)-[:COUNTS_AS]->(b)"
        )
    for lv in tax["degree_levels"]:
        s.append(f"CREATE (:DegreeLevel {props(lv)})")
    for dc in tax["degree_classes"]:
        s.append(f"CREATE (:DegreeClass {props(dc)})")
    for d in tax["doc_types"]:
        s.append(f"CREATE (:DocType {props({'name': d})})")
    for t in tax["themes"]:
        s.append(f"CREATE (:Theme {props({'name': t})})")
    for lang in tax["languages"]:
        s.append(f"CREATE (:Language {props({'name': lang})})")
    return s


def _match_opp(oid: str) -> str:
    return f"MATCH (o:Opportunity {{id: {lit(oid)}}})"


def opportunity_statements(opps: list[dict]) -> list[str]:
    s: list[str] = []
    orgs: set[str] = set()
    for o in opps:
        milestones = list(o.get("milestones", []))
        if o.get("opens"):
            milestones.append({"date": o["opens"], "label": "Applications open"})
        milestones.sort(key=lambda m: str(m["date"]))
        node = {
            "id": o["id"],
            "name": o["name"],
            "kind": o["kind"],
            "level": o["level"],
            "summary": " ".join(o["summary"].split()),
            "benefits": o.get("benefits"),
            "url": o["url"],
            "min_work_hours": o.get("min_work_hours", 0),
            "needs_leadership": bool(o.get("needs_leadership", False)),
            "max_years_since_degree": o.get("max_years_since_degree"),
            "references": o.get("references", 0),
            "conditions": o.get("conditions", []),
            "next_cycle": o.get("next_cycle"),
            "deadline": str(milestones[-1]["date"]) if milestones else None,
            "opens": str(o["opens"]) if o.get("opens") else None,
            "checked": CHECKED,
        }
        s.append(f"CREATE (:Opportunity {props(node)})")
        for org_key, rel in (("funder", "FUNDED_BY"), ("nomination_by", "NOMINATED_BY")):
            if o.get(org_key):
                name = o[org_key]
                if name not in orgs:
                    s.append(f"CREATE (:Org {props({'name': name})})")
                    orgs.add(name)
                s.append(f"{_match_opp(o['id'])}, (g:Org {{name: {lit(name)}}}) CREATE (o)-[:{rel}]->(g)")
        s.append(f"{_match_opp(o['id'])}, (c:Country {{code: {lit(o['study_in'])}}}) CREATE (o)-[:STUDY_IN]->(c)")
        s.append(f"{_match_opp(o['id'])}, (l:CountryList {{name: {lit(o['open_to'])}}}) CREATE (o)-[:OPEN_TO]->(l)")
        for f in o["fields"]:
            s.append(f"{_match_opp(o['id'])}, (f:Field {{name: {lit(f)}}}) CREATE (o)-[:ACCEPTS_FIELD]->(f)")
        md = o.get("min_degree") or {}
        if md.get("level"):
            s.append(
                f"{_match_opp(o['id'])}, (l:DegreeLevel {{name: {lit(md['level'])}}}) CREATE (o)-[:REQUIRES_DEGREE]->(l)"
            )
        if md.get("class"):
            s.append(
                f"{_match_opp(o['id'])}, (k:DegreeClass {{name: {lit(md['class'])}}}) CREATE (o)-[:REQUIRES_CLASS]->(k)"
            )
        for lang in o.get("languages", []):
            s.append(
                f"{_match_opp(o['id'])}, (l:Language {{name: {lit(lang['language'])}}}) "
                f"CREATE (o)-[:REQUIRES_LANGUAGE {props({'level': lang['level'], 'rank': CEFR[lang['level']]})}]->(l)"
            )
        anyof = o.get("language_any_of")
        if anyof:
            for name in anyof["languages"]:
                s.append(
                    f"{_match_opp(o['id'])}, (l:Language {{name: {lit(name)}}}) "
                    f"CREATE (o)-[:ACCEPTS_LANGUAGE {props({'level': anyof['level'], 'rank': CEFR[anyof['level']]})}]->(l)"
                )
        for d in o.get("docs", []):
            rel = props({"count": d.get("count", 1), "note": d.get("note")})
            s.append(
                f"{_match_opp(o['id'])}, (d:DocType {{name: {lit(d['type'])}}}) CREATE (o)-[:REQUIRES_DOC {rel}]->(d)"
            )
        for i, p in enumerate(o.get("prompts", [])):
            pid = f"{o['id']}#{i + 1}"
            s.append(
                f"{_match_opp(o['id'])} CREATE (o)-[:ASKS]->(:Prompt {props({'id': pid, 'title': p['title'], 'words': p.get('words')})})"
            )
            for t in p["themes"]:
                s.append(
                    f"MATCH (p:Prompt {{id: {lit(pid)}}}), (t:Theme {{name: {lit(t)}}}) CREATE (p)-[:ON_THEME]->(t)"
                )
        for m in milestones:
            s.append(
                f"{_match_opp(o['id'])} CREATE (o)-[:HAS_MILESTONE]->(:Milestone {props({'date': str(m['date']), 'label': m['label'], 'opportunity': o['id']})})"
            )
    for o in opps:
        for other in o.get("exclusive_with", []):
            s.append(
                f"MATCH (a:Opportunity {{id: {lit(o['id'])}}}), (b:Opportunity {{id: {lit(other)}}}) "
                "CREATE (a)-[:EXCLUSIVE_WITH]->(b)"
            )
    return s


def profile_statements(p: dict) -> list[str]:
    pid = p["id"]
    mp = f"MATCH (p:Person {{id: {lit(pid)}}})"
    s = [f"CREATE (:Person {props({'id': pid, 'name': p['name']})})"]
    s.append(f"{mp}, (c:Country {{code: {lit(p['citizen_of'])}}}) CREATE (p)-[:CITIZEN_OF]->(c)")
    for i, d in enumerate(p.get("degrees", [])):
        did = f"{pid}#deg{i + 1}"
        s.append(
            f"{mp} CREATE (p)-[:HOLDS]->(:Degree {props({'id': did, 'title': d['title'], 'year': d['year']})})"
        )
        md = f"MATCH (d:Degree {{id: {lit(did)}}})"
        s.append(f"{md}, (f:Field {{name: {lit(d['field'])}}}) CREATE (d)-[:IN_FIELD]->(f)")
        s.append(f"{md}, (l:DegreeLevel {{name: {lit(d['level'])}}}) CREATE (d)-[:AT_LEVEL]->(l)")
        if d.get("class"):
            s.append(f"{md}, (k:DegreeClass {{name: {lit(d['class'])}}}) CREATE (d)-[:WITH_CLASS]->(k)")
    for lang in p.get("languages", []):
        s.append(
            f"{mp}, (l:Language {{name: {lit(lang['language'])}}}) "
            f"CREATE (p)-[:SPEAKS {props({'level': lang['level'], 'rank': CEFR[lang['level']]})}]->(l)"
        )
    for e in p.get("experience", []):
        node = {
            "role": e["role"],
            "hours": e.get("hours", 0),
            "after_degree": bool(e.get("after_degree", True)),
            "leadership": bool(e.get("leadership", False)),
        }
        s.append(f"{mp} CREATE (p)-[:HAS_EXPERIENCE]->(:Experience {props(node)})")
    for d in p.get("documents", []):
        s.append(
            f"{mp}, (d:DocType {{name: {lit(d['type'])}}}) CREATE (p)-[:HAS_DOC {props({'status': d.get('status', 'ready')})}]->(d)"
        )
    for i, e in enumerate(p.get("essays", [])):
        eid = f"{pid}#essay{i + 1}"
        s.append(
            f"{mp} CREATE (p)-[:WROTE]->(:Essay {props({'id': eid, 'title': e['title'], 'words': e.get('words')})})"
        )
        for t in e["themes"]:
            s.append(f"MATCH (e:Essay {{id: {lit(eid)}}}), (t:Theme {{name: {lit(t)}}}) CREATE (e)-[:COVERS]->(t)")
    for r in p.get("referees", []):
        s.append(f"{mp} CREATE (p)-[:CAN_ASK]->(:Referee {props({'name': r['name'], 'kind': r.get('kind')})})")
    return s


INDEX_STATEMENTS = [
    "CREATE FULLTEXT INDEX opportunity_text FOR (o:Opportunity) ON EACH [o.name, o.summary, o.benefits]",
]


def all_statements(profiles: list[Path] | None = None) -> list[str]:
    tax = load_yaml(DATA / "taxonomy.yaml")
    opps = load_yaml(DATA / "opportunities.yaml")
    stmts = taxonomy_statements(tax) + opportunity_statements(opps)
    if profiles is None:
        profiles = sorted((DATA / "profiles").glob("*.yaml"))
    for path in profiles:
        stmts += profile_statements(load_yaml(path))
    return stmts + INDEX_STATEMENTS


def write_seed_script(stmts: list[str], path: Path) -> None:
    header = (
        "// Opportunity Graph seed script, generated by `oppgraph build`.\n"
        "// Run it in any Relate surface: CLI, Python, WASM or a Neo4j-compatible shell.\n"
    )
    path.write_text(header + ";\n".join(stmts) + ";\n", encoding="utf-8")


def build(store: Path = DEFAULT_STORE, profiles: list[Path] | None = None, seed_out: Path | None = None):
    """Rebuild the Relate store from scratch. Returns (store path, statement count)."""
    import relate

    stmts = all_statements(profiles)
    if store.exists():
        shutil.rmtree(store)
    # JSON snapshot: the store is a readable graph.json judges can inspect.
    os.environ.setdefault("RELATE_SNAPSHOT_FORMAT", "json")
    db = relate.connect(str(store))
    db.autocommit = False
    for st in stmts:
        db.execute(st)
    db.commit()
    db.flush()
    db.close()
    if seed_out:
        write_seed_script(stmts, seed_out)
    return store, len(stmts)


def export_graph_json(store: Path, out: Path) -> None:
    """Small nodes/edges JSON for the browser view (no engine needed to draw)."""
    graph = json.loads((store / "graph.json").read_text(encoding="utf-8"))
    out.write_text(json.dumps(graph, ensure_ascii=False), encoding="utf-8")
