"""Command line interface: `oppgraph <command>`."""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import sys
import textwrap
from pathlib import Path

from .build import DEFAULT_STORE, ROOT, build
from .engine import OpportunityGraph, what_if

ICON = {"open": "OPEN", "upcoming": "SOON", "closed": "CLOSED", "unknown": "?"}


def _today(s: str | None) -> _dt.date:
    return _dt.date.fromisoformat(s) if s else _dt.date.today()


def _days(a) -> str:
    if a.days_left is None:
        return ""
    if a.days_left < 0:
        return f"closed {-a.days_left}d ago"
    return f"{a.days_left}d left"


def _print_json(obj):
    print(json.dumps(obj, indent=2, ensure_ascii=False, default=str))


def cmd_build(args):
    profiles = [Path(p) for p in args.profile] if args.profile else None
    store, n = build(Path(args.store), profiles, seed_out=ROOT / "web" / "seed.cypher")
    print(f"Built Relate store at {store} from {n} Cypher statements.")
    print(f"Wrote browser seed script to {ROOT / 'web' / 'seed.cypher'}.")


def cmd_people(args, g):
    rows = g.people()
    _print_json(rows) if args.json else [print(f"{r['id']:12} {r['name']}") for r in rows]


def cmd_match(args, g):
    res = g.assess(args.person)
    if args.json:
        return _print_json([a.to_dict() for a in res])
    print(f"Opportunities for {args.person} (as of {g.today}):\n")
    for a in res:
        print(f"  [{ICON[a.window]:6}] {a.name}")
        print(f"           {a.verdict}  |  deadline {a.deadline}  ({_days(a)})")
        for b in a.blockers:
            print(f"           x {b.detail}")
        if a.window == "closed" and a.next_cycle:
            print(f"           next cycle: {a.next_cycle}")
    print("\nRun `oppgraph explain <id>` to see the graph path behind any verdict.")


def cmd_explain(args, g):
    a = g.explain(args.person, args.opportunity)
    if args.json:
        return _print_json(a.to_dict())
    print(f"{a.name}\n{a.url}\nVerdict: {a.verdict}. Deadline {a.deadline} ({_days(a)}).\n")
    for c in a.checks:
        mark = "ok " if c.ok else ("BLOCK" if c.blocker else "todo")
        print(f"  {mark:5} {c.name:28} {c.detail}")
    if a.prompts:
        print("\n  Essay prompts:")
        for p in a.prompts:
            reuse = f"reuse '{p['reuse'][0]}'" if p["reuse"] else "new essay needed"
            print(f"    - {p['title']} [{', '.join(p['themes'])}] -> {reuse}")
    if a.exclusive_with:
        print(f"\n  Cannot be held together with: {', '.join(a.exclusive_with)}")


def cmd_next(args, g):
    rows = g.unlocks(args.person)
    if args.json:
        return _print_json(rows)
    print("Best next actions (ranked by how many open applications each one moves forward):\n")
    for r in rows[: args.limit]:
        print(f"  {r['count']}x  {r['action']}")
        for n in r["needed_by"]:
            print(f"        - {n}")


def cmd_essays(args, g):
    rows = g.essay_plan(args.person)
    if args.json:
        return _print_json(rows)
    print("Write once, reuse many times. Essay themes across your reachable programmes:\n")
    for r in rows:
        have = f"you already have: {', '.join(r['existing_essays'])}" if r["existing_essays"] else "no essay yet"
        print(f"  {r['theme']}  ({len(r['programmes'])} programmes, {have})")
        for p in r["programmes"]:
            print(f"     - {p}")


def cmd_timeline(args, g):
    rows = g.timeline(args.person, args.days)
    if args.json:
        return _print_json(rows)
    for r in rows:
        print(f"  {r['date']}  ({r['days_left']:>3}d)  {r['programme']}: {r['milestone']}")
        for gap in r["open_gaps"]:
            print(textwrap.indent(textwrap.fill(gap, 90), " " * 25))


def cmd_referees(args, g):
    _print_json(g.referee_load(args.person))


def cmd_search(args, g):
    rows = g.search(" ".join(args.text), args.limit)
    if args.json:
        return _print_json(rows)
    for r in rows:
        print(f"  {r['score']:.3f}  {r['name']}  (deadline {r['deadline']})\n         {r['summary']}")


def cmd_whatif(args, _g):
    changes: dict = {}
    if args.language:
        changes["languages"] = [{"language": l.split(":")[0], "level": l.split(":")[1]} for l in args.language]
    if args.hours:
        changes["add_hours"] = args.hours
    if args.doc:
        changes["docs"] = args.doc
    if args.essay:
        changes["essays"] = [{"title": "New essay", "themes": [t.strip() for t in e.split(",")]} for e in args.essay]
    res = what_if(Path(args.store), args.person, changes, _today(args.today))
    if args.json:
        return _print_json(res)
    print(f"What if: {json.dumps(changes)}\n")
    if not res["effects"]:
        print("  No change to any programme.")
    for e in res["effects"]:
        print(f"  {e['programme']}: {e['before']} -> {e['after']}")
        for r in e["resolved"]:
            print(f"      resolved: {r}")


def cmd_cypher(args, g):
    _print_json(g.cypher(args.statement))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="oppgraph", description="Scholarship and internship eligibility on a Relate graph.")
    ap.add_argument("--store", default=str(DEFAULT_STORE), help="Relate store directory (default: ./store)")
    ap.add_argument("--today", help="Pretend today is YYYY-MM-DD (for reproducible demos)")
    ap.add_argument("--json", action="store_true", help="JSON output")
    ap.add_argument("--person", default="amina", help="Profile id (default: amina, the demo profile)")
    sub = ap.add_subparsers(dest="cmd", required=True)

    b = sub.add_parser("build", help="(Re)build the Relate store from data/*.yaml")
    b.add_argument("--profile", action="append", help="Profile YAML to load (repeatable; default: all in data/profiles)")
    sub.add_parser("people", help="List profiles in the store")
    sub.add_parser("match", help="Every programme with a verdict, deadline and blockers")
    e = sub.add_parser("explain", help="Every check for one programme, with the graph path")
    e.add_argument("opportunity")
    n = sub.add_parser("next", help="Best next actions, ranked by how many applications they unblock")
    n.add_argument("--limit", type=int, default=8)
    sub.add_parser("essays", help="Essay themes shared across programmes (write once, reuse)")
    t = sub.add_parser("timeline", help="Upcoming milestones with the gaps still open")
    t.add_argument("--days", type=int, default=220)
    sub.add_parser("referees", help="How many reference letters you will need")
    s = sub.add_parser("search", help="Full-text search over programmes (Relate FULLTEXT index)")
    s.add_argument("text", nargs="+")
    s.add_argument("--limit", type=int, default=5)
    w = sub.add_parser("whatif", help="Simulate changes on a scratch copy of the graph")
    w.add_argument("--language", action="append", help="e.g. French:A2")
    w.add_argument("--hours", type=int, help="extra work hours after your degree")
    w.add_argument("--doc", action="append", help="document type you will have ready")
    w.add_argument("--essay", action="append", help="comma-separated themes a new essay covers")
    c = sub.add_parser("cypher", help="Run a read-only Cypher statement")
    c.add_argument("statement")

    args = ap.parse_args(argv)
    if args.cmd == "build":
        return cmd_build(args)
    if not (Path(args.store) / "manifest.json").exists():
        sys.exit(f"No Relate store at {args.store}. Run `oppgraph build` first.")
    try:
        if args.cmd == "whatif":
            return cmd_whatif(args, None)
        g = OpportunityGraph(args.store, today=_today(args.today))
    except LookupError as e:
        sys.exit(str(e))
    except Exception as e:  # e.g. a store copied without its WAL files
        sys.exit(f"Could not open the Relate store at {args.store}: {e}\nRebuild it with `oppgraph build`.")
    try:
        globals()[f"cmd_{args.cmd}"](args, g)
    except LookupError as e:
        sys.exit(str(e))
    finally:
        g.close()


if __name__ == "__main__":
    main()
