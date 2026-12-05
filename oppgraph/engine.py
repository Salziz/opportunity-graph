"""Eligibility, gap and reuse reasoning over the Relate graph.

Every answer is computed with Cypher against the Relate store, and every
eligibility check returns the graph path that justifies it, so an agent (or
a person) can see *why*, not just *what*.
"""

from __future__ import annotations

import datetime as _dt
from dataclasses import dataclass, field
from pathlib import Path

import relate

from .build import DEFAULT_STORE

# Checks that cannot be fixed before a deadline make you ineligible.
BLOCKERS = {"citizenship", "field", "degree_level", "degree_class", "degree_age"}


@dataclass
class Check:
    name: str
    ok: bool
    detail: str
    path: list[str] = field(default_factory=list)

    @property
    def blocker(self) -> bool:
        return self.name in BLOCKERS


@dataclass
class Assessment:
    id: str
    name: str
    kind: str
    url: str
    deadline: str | None
    opens: str | None
    days_left: int | None
    window: str  # open | upcoming | closed
    next_cycle: str | None
    checks: list[Check]
    missing_docs: list[dict]
    prompts: list[dict]
    exclusive_with: list[str]

    @property
    def blockers(self) -> list[Check]:
        return [c for c in self.checks if not c.ok and c.blocker]

    @property
    def gaps(self) -> list[Check]:
        return [c for c in self.checks if not c.ok and not c.blocker]

    def gap_items(self) -> list[str]:
        """Each fixable gap as one atomic item (one document, one essay, one requirement)."""
        items = []
        for g in self.gaps:
            if g.name == "documents":
                items += [f"prepare {d['doc']}" + (" (finish draft)" if d["status"] == "draft" else "")
                          for d in self.missing_docs]
            elif g.name == "essays":
                items += [f"write essay: {p['title']}" for p in self.prompts if not p["reuse"]]
            else:
                items.append(g.detail)
        return items

    @property
    def verdict(self) -> str:
        if self.blockers:
            return "not eligible"
        n = len(self.gap_items())
        if n:
            return f"eligible, {n} thing{'s' if n != 1 else ''} to do"
        return "eligible and ready"

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "url": self.url,
            "verdict": self.verdict,
            "deadline": self.deadline,
            "days_left": self.days_left,
            "window": self.window,
            "next_cycle": self.next_cycle,
            "blockers": [c.__dict__ for c in self.blockers],
            "gaps": [c.__dict__ for c in self.gaps],
            "passed": [c.__dict__ for c in self.checks if c.ok],
            "to_do": self.gap_items(),
            "missing_docs": self.missing_docs,
            "prompts": self.prompts,
            "exclusive_with": self.exclusive_with,
        }


def _names(nodes) -> list[str]:
    out = []
    for n in nodes or []:
        if isinstance(n, dict):
            props = n.get("properties", n)
        else:
            props = getattr(n, "properties", None) or {}
            if not props:
                try:
                    props = dict(n)
                except Exception:  # pragma: no cover - defensive
                    props = {}
        out.append(str(props.get("name") or props.get("title") or props.get("id") or "?"))
    return out


class OpportunityGraph:
    def __init__(self, store: Path | str = DEFAULT_STORE, today: _dt.date | None = None, read_only: bool = True):
        self.store = Path(store)
        self.db = relate.connect(str(self.store), read_only=read_only)
        self.today = today or _dt.date.today()

    # ------------------------------------------------------------------ utils
    def q(self, cypher: str, **params) -> list[dict]:
        return [dict(r) for r in self.db.execute(cypher, params or None)]

    def close(self):
        self.db.close()

    def people(self) -> list[dict]:
        return self.q("MATCH (p:Person) RETURN p.id AS id, p.name AS name ORDER BY id")

    def opportunities(self) -> list[dict]:
        return self.q(
            "MATCH (o:Opportunity) RETURN o.id AS id, o.name AS name, o.kind AS kind, "
            "o.deadline AS deadline ORDER BY o.deadline"
        )

    def _window(self, first: str | None, last: str | None) -> tuple[str, int | None]:
        if not last:
            return "unknown", None
        end = _dt.date.fromisoformat(last)
        days = (end - self.today).days
        if days < 0:
            return "closed", days
        if first and _dt.date.fromisoformat(first) > self.today:
            return "upcoming", days
        return "open", days

    # ------------------------------------------------------- per-check queries
    def _citizenship(self, pid):
        rows = self.q(
            "MATCH (p:Person {id: $pid})-[:CITIZEN_OF]->(c:Country) "
            "MATCH (o:Opportunity)-[:OPEN_TO]->(l:CountryList) "
            "OPTIONAL MATCH (c)-[m:MEMBER_OF]->(l) "
            "RETURN o.id AS id, c.name AS country, l.name AS list, m IS NOT NULL AS ok",
            pid=pid,
        )
        out = {}
        for r in rows:
            if r["ok"]:
                out[r["id"]] = Check("citizenship", True, f"{r['country']} is on the {r['list']} list",
                                     [r["country"], "MEMBER_OF", r["list"], "OPEN_TO"])
            else:
                out[r["id"]] = Check("citizenship", False, f"{r['country']} is not on the {r['list']} list")
        return out

    def _field(self, pid):
        rows = self.q(
            "MATCH (p:Person {id: $pid})-[:HOLDS]->(:Degree)-[:IN_FIELD]->(f:Field) "
            "MATCH (o:Opportunity) "
            "OPTIONAL MATCH path = (f)-[:PART_OF|COUNTS_AS*0..6]->(:Field)<-[:ACCEPTS_FIELD]-(o) "
            "WITH o, f, path ORDER BY length(path) "
            "WITH o, f, collect(path)[0] AS best "
            "OPTIONAL MATCH (o)-[:ACCEPTS_FIELD]->(af:Field) "
            "RETURN o.id AS id, f.name AS field, nodes(best) AS via, collect(af.name) AS accepted",
            pid=pid,
        )
        out = {}
        for r in rows:
            if r["via"]:
                via = _names(r["via"])[:-1]
                how = "is accepted directly" if len(via) == 1 else f"counts via {' > '.join(via)}"
                out[r["id"]] = Check("field", True, f"{r['field']} {how}", via)
            else:
                out[r["id"]] = Check("field", False,
                                     f"{r['field']} is not an accepted field ({', '.join(r['accepted'])})")
        return out

    def _degree(self, pid):
        rows = self.q(
            "MATCH (o:Opportunity) "
            "OPTIONAL MATCH (o)-[:REQUIRES_DEGREE]->(rl:DegreeLevel) "
            "OPTIONAL MATCH (o)-[:REQUIRES_CLASS]->(rc:DegreeClass) "
            "OPTIONAL MATCH (:Person {id: $pid})-[:HOLDS]->(d:Degree)-[:AT_LEVEL]->(pl:DegreeLevel) "
            "OPTIONAL MATCH (d)-[:WITH_CLASS]->(pc:DegreeClass) "
            "RETURN o.id AS id, o.max_years_since_degree AS max_years, rl.name AS need_level, rl.rank AS need_level_rank, "
            "rc.name AS need_class, rc.rank AS need_class_rank, max(pl.rank) AS have_level_rank, "
            "max(pc.rank) AS have_class_rank, max(d.year) AS year, collect(pc.name)[0] AS have_class",
            pid=pid,
        )
        out = {}
        for r in rows:
            checks = []
            have = r["have_level_rank"] or 0
            if r["need_level"]:
                ok = have >= r["need_level_rank"]
                checks.append(Check("degree_level", ok,
                                    f"needs a {r['need_level']} degree" + ("" if ok else ", none recorded")))
            if r["need_class"]:
                ok = (r["have_class_rank"] or 0) >= r["need_class_rank"]
                checks.append(Check("degree_class", ok,
                                    f"needs at least {r['need_class']}; you have {r['have_class'] or 'no class recorded'}"))
            if r["max_years"] and r["year"]:
                age = self.today.year - int(r["year"])
                ok = age <= r["max_years"]
                checks.append(Check("degree_age", ok,
                                    f"degree must be at most {r['max_years']} years old; yours is {age}"))
            out[r["id"]] = checks
        return out

    def _experience(self, pid):
        rows = self.q(
            "MATCH (o:Opportunity) "
            "OPTIONAL MATCH (:Person {id: $pid})-[:HAS_EXPERIENCE]->(e:Experience) "
            "RETURN o.id AS id, o.min_work_hours AS need, o.needs_leadership AS lead, "
            "sum(CASE WHEN e.after_degree THEN e.hours ELSE 0 END) AS have, "
            "[x IN collect(e) WHERE x.leadership | x.role] AS leader_roles",
            pid=pid,
        )
        out = {}
        for r in rows:
            checks = []
            if r["need"]:
                have = r["have"] or 0
                checks.append(Check("work_hours", have >= r["need"],
                                    f"needs {r['need']} work hours after your degree; you have {have}"
                                    + ("" if have >= r["need"] else f" ({r['need'] - have} to go)")))
            if r["lead"]:
                roles = r["leader_roles"] or []
                checks.append(Check("leadership", bool(roles),
                                    "needs demonstrated leadership" + (f": {roles[0]}" if roles else ", none recorded")))
            out[r["id"]] = checks
        return out

    def _languages(self, pid):
        req = self.q(
            "MATCH (o:Opportunity)-[r:REQUIRES_LANGUAGE]->(l:Language) "
            "OPTIONAL MATCH (:Person {id: $pid})-[s:SPEAKS]->(l) "
            "RETURN o.id AS id, l.name AS lang, r.level AS need, r.rank AS need_rank, s.level AS have, s.rank AS have_rank",
            pid=pid,
        )
        anyof = self.q(
            "MATCH (o:Opportunity)-[r:ACCEPTS_LANGUAGE]->(l:Language) "
            "OPTIONAL MATCH (:Person {id: $pid})-[s:SPEAKS]->(l) "
            "RETURN o.id AS id, r.level AS need, collect(l.name) AS langs, "
            "max(CASE WHEN s.rank >= r.rank THEN 1 ELSE 0 END) AS ok, "
            "[x IN collect(CASE WHEN s IS NULL THEN null ELSE l.name + ' ' + s.level END) WHERE x IS NOT NULL] AS have",
            pid=pid,
        )
        out: dict[str, list[Check]] = {}
        for r in req:
            ok = (r["have_rank"] or 0) >= r["need_rank"]
            out.setdefault(r["id"], []).append(Check(
                f"language:{r['lang']}", ok, f"needs {r['lang']} {r['need']}; you have {r['have'] or 'none'}"))
        for r in anyof:
            ok = bool(r["ok"])
            out.setdefault(r["id"], []).append(Check(
                "language:one of " + "/".join(r["langs"]), ok,
                f"needs one of {', '.join(r['langs'])} at {r['need']}; you have {', '.join(r['have']) or 'none'}"))
        return out

    def _documents(self, pid):
        rows = self.q(
            "MATCH (o:Opportunity)-[r:REQUIRES_DOC]->(d:DocType) "
            "OPTIONAL MATCH (:Person {id: $pid})-[h:HAS_DOC]->(d) "
            "RETURN o.id AS id, d.name AS doc, r.count AS count, r.note AS note, h.status AS status",
            pid=pid,
        )
        out: dict[str, list[dict]] = {}
        for r in rows:
            if r["status"] != "ready":
                out.setdefault(r["id"], []).append(
                    {"doc": r["doc"], "count": r["count"], "note": r["note"], "status": r["status"] or "missing"})
        return out

    def _referees(self, pid):
        rows = self.q(
            "MATCH (o:Opportunity) "
            "OPTIONAL MATCH (:Person {id: $pid})-[:CAN_ASK]->(r:Referee) "
            "RETURN o.id AS id, o.references AS need, count(r) AS have",
            pid=pid,
        )
        return {
            r["id"]: Check("referees", r["have"] >= (r["need"] or 0),
                           f"needs {r['need']} referees; you can ask {r['have']}")
            for r in rows if r["need"]
        }

    def _prompts(self, pid):
        rows = self.q(
            "MATCH (o:Opportunity)-[:ASKS]->(pr:Prompt)-[:ON_THEME]->(t:Theme) "
            "OPTIONAL MATCH (:Person {id: $pid})-[:WROTE]->(e:Essay)-[:COVERS]->(t) "
            "RETURN o.id AS id, pr.id AS pid, pr.title AS title, pr.words AS words, "
            "collect(DISTINCT t.name) AS themes, collect(DISTINCT e.title) AS reusable",
            pid=pid,
        )
        out: dict[str, list[dict]] = {}
        for r in rows:
            out.setdefault(r["id"], []).append({
                "title": r["title"], "words": r["words"], "themes": r["themes"],
                "reuse": [x for x in r["reusable"] if x],
            })
        return out

    # ------------------------------------------------------------ public API
    def assess(self, pid: str) -> list[Assessment]:
        if not self.q("MATCH (p:Person {id: $pid}) RETURN p.id AS id", pid=pid):
            known = ", ".join(p["id"] for p in self.people())
            raise LookupError(f"No applicant '{pid}' in the graph. Known applicants: {known}")
        meta = self.q(
            "MATCH (o:Opportunity) OPTIONAL MATCH (o)-[:EXCLUSIVE_WITH]-(x:Opportunity) "
            "RETURN o.id AS id, o.name AS name, o.kind AS kind, o.url AS url, o.deadline AS deadline, "
            "o.opens AS opens, o.next_cycle AS next_cycle, collect(DISTINCT x.name) AS exclusive"
        )
        cit, fld, deg = self._citizenship(pid), self._field(pid), self._degree(pid)
        exp, lang, docs = self._experience(pid), self._languages(pid), self._documents(pid)
        refs, prompts = self._referees(pid), self._prompts(pid)
        out = []
        for m in meta:
            oid = m["id"]
            checks = [cit[oid], fld[oid], *deg.get(oid, []), *exp.get(oid, []), *lang.get(oid, [])]
            if oid in refs:
                checks.append(refs[oid])
            missing = docs.get(oid, [])
            if missing:
                checks.append(Check("documents", False,
                                    "still to prepare: " + ", ".join(d["doc"] + (" (draft)" if d["status"] == "draft" else "") for d in missing)))
            pr = prompts.get(oid, [])
            uncovered = [p for p in pr if not p["reuse"]]
            if pr:
                checks.append(Check("essays", not uncovered,
                                    f"{len(pr) - len(uncovered)} of {len(pr)} essay prompts covered by essays you already wrote"))
            window, days = self._window(m["opens"], m["deadline"])
            out.append(Assessment(oid, m["name"], m["kind"], m["url"], m["deadline"], m["opens"], days,
                                  window, m["next_cycle"], checks, missing, pr, m["exclusive"]))
        order = {"open": 0, "upcoming": 1, "closed": 2, "unknown": 3}
        out.sort(key=lambda a: (bool(a.blockers), order[a.window], a.days_left if a.days_left is not None else 9999))
        return out

    def explain(self, pid: str, oid: str) -> Assessment:
        for a in self.assess(pid):
            if a.id == oid:
                return a
        known = ", ".join(o["id"] for o in self.opportunities())
        raise LookupError(f"No programme '{oid}'. Known programme ids: {known}")

    def unlocks(self, pid: str) -> list[dict]:
        """Which single action helps the most applications you are not blocked from?"""
        counts: dict[str, dict] = {}
        for a in self.assess(pid):
            if a.blockers or a.window == "closed":
                continue
            for g in a.gaps:
                if g.name == "documents":
                    for d in a.missing_docs:
                        key = f"Prepare: {d['doc']}" + (" (finish draft)" if d["status"] == "draft" else "")
                        counts.setdefault(key, {"action": key, "needed_by": []})["needed_by"].append(a.name)
                elif g.name == "essays":
                    for p in a.prompts:
                        if not p["reuse"]:
                            key = "Write essay on: " + " + ".join(p["themes"])
                            counts.setdefault(key, {"action": key, "needed_by": []})["needed_by"].append(a.name)
                else:
                    key = g.detail.split(";")[0].replace("needs", "Get").strip()
                    counts.setdefault(key, {"action": key, "needed_by": []})["needed_by"].append(a.name)
        ranked = sorted(counts.values(), key=lambda c: (-len(c["needed_by"]), c["action"]))
        for c in ranked:
            c["count"] = len(c["needed_by"])
        return ranked

    def essay_plan(self, pid: str) -> list[dict]:
        """Group every prompt from reachable programmes by theme: write once, reuse many times."""
        rows = self.q(
            "MATCH (o:Opportunity)-[:ASKS]->(pr:Prompt)-[:ON_THEME]->(t:Theme) "
            "WHERE o.deadline >= $today "
            "OPTIONAL MATCH (:Person {id: $pid})-[:WROTE]->(e:Essay)-[:COVERS]->(t) "
            "RETURN t.name AS theme, collect(DISTINCT o.name) AS programmes, "
            "collect(DISTINCT pr.title) AS prompts, collect(DISTINCT e.title) AS existing "
            "ORDER BY size(programmes) DESC, theme",
            pid=pid, today=self.today.isoformat(),
        )
        blocked = {a.name for a in self.assess(pid) if a.blockers}
        out = []
        for r in rows:
            progs = [p for p in r["programmes"] if p not in blocked]
            if progs:
                out.append({"theme": r["theme"], "programmes": progs, "prompts": r["prompts"],
                            "existing_essays": [e for e in r["existing"] if e]})
        out.sort(key=lambda r: -len(r["programmes"]))
        return out

    def timeline(self, pid: str, horizon_days: int = 220) -> list[dict]:
        reachable = {a.id: a for a in self.assess(pid) if not a.blockers}
        rows = self.q(
            "MATCH (o:Opportunity)-[:HAS_MILESTONE]->(m:Milestone) "
            "WHERE m.date >= $today RETURN o.id AS id, o.name AS name, m.date AS date, m.label AS label "
            "ORDER BY m.date",
            today=self.today.isoformat(),
        )
        out = []
        for r in rows:
            days = (_dt.date.fromisoformat(r["date"]) - self.today).days
            if days > horizon_days or r["id"] not in reachable:
                continue
            a = reachable[r["id"]]
            out.append({"date": r["date"], "days_left": days, "programme": r["name"], "milestone": r["label"],
                        "open_gaps": [g.detail for g in a.gaps]})
        return out

    def referee_load(self, pid: str) -> dict:
        """How many reference letters the reachable, not-yet-closed programmes ask for in total."""
        reachable = [a.id for a in self.assess(pid) if not a.blockers and a.window != "closed"]
        rows = self.q(
            "MATCH (o:Opportunity) WHERE o.id IN $ids AND o.references > 0 "
            "RETURN o.name AS programme, o.references AS letters, o.deadline AS deadline ORDER BY o.deadline",
            ids=reachable,
        )
        refs = self.q("MATCH (:Person {id: $pid})-[:CAN_ASK]->(r:Referee) RETURN r.name AS name, r.kind AS kind",
                      pid=pid)
        total = sum(r["letters"] for r in rows)
        return {
            "programmes": rows,
            "total_letters": total,
            "referees": refs,
            "letters_per_referee": round(total / len(refs), 1) if refs else None,
            "tip": "Ask each referee once for a general letter you can adapt, and give them the deadline list.",
        }

    def search(self, text: str, limit: int = 5) -> list[dict]:
        return self.q(
            "MATCH (o:Opportunity) SEARCH o IN (FULLTEXT INDEX opportunity_text FOR $text LIMIT $limit) SCORE AS score "
            "RETURN o.id AS id, o.name AS name, o.deadline AS deadline, round(score * 1000) / 1000 AS score, o.summary AS summary "
            "ORDER BY score DESC",
            text=text, limit=limit,
        )

    def cypher(self, statement: str, **params) -> list[dict]:
        return self.q(statement, **params)


CEFR = {"A1": 1, "A2": 2, "B1": 3, "B2": 4, "C1": 5, "C2": 6}


def what_if(store: Path | str, pid: str, changes: dict, today: _dt.date | None = None) -> dict:
    """Apply hypothetical changes to a scratch copy of the store and compare verdicts.

    changes = {
      "languages": [{"language": "French", "level": "A2"}],
      "add_hours": 800,
      "docs": ["English language certificate"],
      "essays": [{"title": "Why mechatronics", "themes": ["Technical motivation", "Course choice"]}],
    }
    The real store is never modified.
    """
    import shutil
    import tempfile

    base = OpportunityGraph(store, today=today)
    before = {a.id: a for a in base.assess(pid)}
    base.close()

    tmp = Path(tempfile.mkdtemp(prefix="oppgraph-whatif-")) / "store"
    shutil.copytree(store, tmp)
    g = OpportunityGraph(tmp, today=today, read_only=False)
    try:
        for lang in changes.get("languages", []):
            lvl = lang["level"].upper()
            g.q("MATCH (p:Person {id: $pid})-[s:SPEAKS]->(:Language {name: $lang}) DELETE s",
                pid=pid, lang=lang["language"])
            g.q("MATCH (p:Person {id: $pid}), (l:Language {name: $lang}) "
                "CREATE (p)-[:SPEAKS {level: $lvl, rank: $rank}]->(l)",
                pid=pid, lang=lang["language"], lvl=lvl, rank=CEFR[lvl])
        if changes.get("add_hours"):
            g.q("MATCH (p:Person {id: $pid}) CREATE (p)-[:HAS_EXPERIENCE]->"
                "(:Experience {role: 'Hypothetical extra work', hours: $h, after_degree: true, leadership: false})",
                pid=pid, h=int(changes["add_hours"]))
        for doc in changes.get("docs", []):
            g.q("MATCH (p:Person {id: $pid})-[h:HAS_DOC]->(:DocType {name: $doc}) DELETE h", pid=pid, doc=doc)
            g.q("MATCH (p:Person {id: $pid}), (d:DocType {name: $doc}) CREATE (p)-[:HAS_DOC {status: 'ready'}]->(d)",
                pid=pid, doc=doc)
        for i, essay in enumerate(changes.get("essays", [])):
            eid = f"{pid}#whatif{i}"
            g.q("MATCH (p:Person {id: $pid}) CREATE (p)-[:WROTE]->(:Essay {id: $eid, title: $title})",
                pid=pid, eid=eid, title=essay["title"])
            for t in essay["themes"]:
                g.q("MATCH (e:Essay {id: $eid}), (t:Theme {name: $t}) CREATE (e)-[:COVERS]->(t)", eid=eid, t=t)
        after = {a.id: a for a in g.assess(pid)}
    finally:
        g.close()
        shutil.rmtree(tmp.parent, ignore_errors=True)

    diff = []
    for oid, b in before.items():
        a = after[oid]
        after_items = set(a.gap_items()) | {c.detail for c in a.blockers}
        closed = [x for x in b.gap_items() + [c.detail for c in b.blockers] if x not in after_items]
        if b.verdict != a.verdict or closed:
            diff.append({"programme": b.name, "before": b.verdict, "after": a.verdict, "resolved": closed})
    return {"changes": changes, "effects": diff}
