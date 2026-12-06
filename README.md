# Opportunity Graph

**Which scholarships can I actually get, what is still missing, and why?**

Opportunity Graph is a scholarship and internship planner built on
[Relate](https://github.com/relatedb/relate), Neo4j's embedded graph database.
It answers the questions a graduate in Lagos, Nairobi or Accra asks every application season:

- *Am I eligible?* With the reason as a graph path, e.g.
  `Mechatronics -PART_OF-> Engineering -COUNTS_AS-> Development-related fields <-ACCEPTS_FIELD- DAAD EPOS`
- *What one thing should I do next?* Ranked by how many open applications it moves forward.
- *Which essay can I reuse?* Prompts from different funders grouped by theme. You write one leadership essay and adapt it for three funders.
- *What if I get French A2 or 800 more work hours?* It simulates the change on a scratch copy of the graph and shows which verdicts change.
- *What is due when?* A timeline of every milestone, with the gaps still open for each one.

It works three ways, all on the same Relate graph:

| Surface | What it is |
|---|---|
| `oppgraph` CLI | Python, embedded Relate store on disk (`./store`) |
| MCP server | 10 domain tools for Claude Desktop, Claude Code or any MCP host |
| Website (`web/`), [live here](https://salziz.github.io/opportunity-graph/) | Relate compiled to WebAssembly, no server. Made for non-technical users: a plain-English form, yes/no verdicts with reasons, a to-do list, one-click questions and an interactive "why" graph. The Cypher behind every answer is one click away |

**Try it:** <https://salziz.github.io/opportunity-graph/> (no sign-up; your details stay in your browser).

![The website's welcome page](docs/website-welcome.png)

![Why the DAAD EPOS verdict: the checklist, the to-do list, and the graph path from the applicant's degree to the accepted field](docs/browser-why.png)

![The AI chat answering a follow-up question from graph lookups](docs/ai-chat.jpg)

## Quick start (about 2 minutes)

```bash
git clone https://github.com/Salziz/opportunity-graph && cd opportunity-graph
python -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -e .

oppgraph --today 2026-12-05 match              # every programme, verdict, deadline, blockers
oppgraph --today 2026-12-05 explain daad_epos  # every check, with the graph path behind it
oppgraph --today 2026-12-05 next               # best next actions, ranked
oppgraph --today 2026-12-05 essays             # write once, reuse
oppgraph --today 2026-12-05 timeline           # what is due when
oppgraph --today 2026-12-05 whatif --language French:A2 --doc "Second language certificate"
oppgraph search robotics sensors               # Relate FULLTEXT index
oppgraph --person kwame --today 2026-12-05 match   # a second demo applicant who hits hard blockers
```

The repository ships a ready-built Relate store in `store/`, so these commands work straight after cloning.
`oppgraph build` rebuilds it from the YAML in `data/`.
`--today` pins the date so the output matches this README. Leave it out to use today's date.

**Website:** <https://salziz.github.io/opportunity-graph/> (add `?today=2026-12-05` to match this README),
or locally with `python -m http.server -d web 8000`, then open <http://localhost:8000/?today=2026-12-05>.
Anyone can fill in the short form ("Check my eligibility") and see where they qualify. The answers are saved only in their own browser.
The same page is published with GitHub Pages from `web/` (see `.github/workflows/pages.yml`).

**Tests:** `pip install -e ".[dev]" && pytest -q`

No API keys are needed for anything above. The agent experience runs through
your own MCP host (see below), which brings its own model.

## How Relate is used, and why

Eligibility rules are relationships, not columns. "Open to citizens of DAC
countries", "any engineering discipline", "a 2:1 or better", "one essay on
leadership" are all edges between a programme and shared concepts. A
table-based checklist can't answer *why* without hard-coding every rule. A
graph answers by walking the path. Relate lets that graph live inside a CLI, a
Python process and a static web page without running a database server.

| Relate capability | Where it is used |
|---|---|
| **Embedded Python library** (`relate-db`) | `oppgraph/build.py` loads all data in one transaction (`autocommit = False`, `commit()`); `oppgraph/engine.py` runs every check as Cypher |
| **Directory store, JSON snapshot codec** | `store/graph.json` is the persistent store judges can open and read (`RELATE_SNAPSHOT_FORMAT=json`) |
| **Read-only opens** | The CLI and MCP server open the store `read_only=True`, so an agent's `read_cypher` can never change data |
| **Variable-length, multi-type paths** | `(:Field)-[:PART_OF\|COUNTS_AS*0..6]->(:Field)<-[:ACCEPTS_FIELD]-(:Opportunity)`: the field-eligibility explanation |
| **Multi-hop membership** | `(:Person)-[:CITIZEN_OF]->(:Country)-[:MEMBER_OF]->(:CountryList)<-[:OPEN_TO]-(:Opportunity)` |
| **Aggregation over the graph** | Next actions, essay-theme reuse, referee load, deadline timeline |
| **FULLTEXT index + `SEARCH` clause** | `oppgraph search` and the MCP `search_opportunities` tool |
| **`EXISTS {}` subqueries** | The website's "What should I do first?" query |
| **Writes from the browser** | The website's form writes the visitor as a `Person` subgraph with parameterised `CREATE`s; its what-if buttons write a temporary applicant, re-run every check and `DETACH DELETE` it |
| **Scratch copy for what-if** | `what_if()` copies the store, writes hypothetical edges, re-runs the checks and discards the copy; the real store is untouched (tested) |
| **WebAssembly build** (`@relate/relate-wasm`) | `web/` runs the same Cypher in an **in-memory** store built from `web/seed.cypher` (generated by `oppgraph build`) |

**Storage modes:** *directory* (JSON snapshot) for the CLI and MCP server, so the
store is durable and readable; *in-memory* in the browser, rebuilt from the seed
script on page load in about 300 ms; *scratch directory copies* for what-if.

### Graph model

```mermaid
graph LR
  Person -->|CITIZEN_OF| Country -->|MEMBER_OF| CountryList
  Opportunity -->|OPEN_TO| CountryList
  Person -->|HOLDS| Degree -->|IN_FIELD| Field -->|PART_OF / COUNTS_AS| Field
  Opportunity -->|ACCEPTS_FIELD| Field
  Degree -->|AT_LEVEL| DegreeLevel
  Degree -->|WITH_CLASS| DegreeClass
  Opportunity -->|REQUIRES_DEGREE| DegreeLevel
  Opportunity -->|REQUIRES_CLASS| DegreeClass
  Person -->|SPEAKS level| Language
  Opportunity -->|REQUIRES_LANGUAGE / ACCEPTS_LANGUAGE| Language
  Person -->|HAS_DOC status| DocType
  Opportunity -->|REQUIRES_DOC| DocType
  Opportunity -->|ASKS| Prompt -->|ON_THEME| Theme
  Person -->|WROTE| Essay -->|COVERS| Theme
  Person -->|HAS_EXPERIENCE| Experience
  Person -->|CAN_ASK| Referee
  Opportunity -->|HAS_MILESTONE| Milestone
  Opportunity -->|EXCLUSIVE_WITH| Opportunity
  Opportunity -->|FUNDED_BY / NOMINATED_BY| Org
  Opportunity -->|STUDY_IN| Country
```

Hard blockers are citizenship, field, degree level, degree class and degree
age, because you can't fix them before a deadline. Everything else, such as
documents, essays, languages, work hours and referees, is a to-do item with a count.

## AI chat on the website

Optional. Visitors ask in their own words and can follow up. The model (an open
model on Groq) can only answer by calling graph tools such as `explain_opportunity`
or `simulate_what_if`, which run as Cypher **on Relate in the visitor's browser**;
the results go back to the model, and every answer shows what it looked up.
A 100-line Cloudflare Worker (`worker/worker.js`) keeps the API key secret and fixes
the model, prompt and tools. Setup: [docs/chat-setup.md](docs/chat-setup.md).

## Use it from an AI agent (MCP)

`oppgraph-mcp` is a stdio MCP server with these tools: `list_people`,
`match_opportunities`, `explain_opportunity`, `best_next_actions`,
`essay_reuse_plan`, `deadline_timeline`, `referee_plan`,
`search_opportunities`, `simulate_what_if` and `read_cypher` (read-only).

Claude Desktop (`claude_desktop_config.json`) or any MCP host:

```json
{
  "mcpServers": {
    "opportunity-graph": {
      "command": "/absolute/path/to/opportunity-graph/.venv/bin/oppgraph-mcp",
      "env": { "OPPGRAPH_TODAY": "2026-12-05" }
    }
  }
}
```

Claude Code: `claude mcp add opportunity-graph -- /absolute/path/to/.venv/bin/oppgraph-mcp`

A step-by-step guide to showing this on camera is in [docs/agent-demo.md](docs/agent-demo.md).

Then ask things like *"Which scholarships can Amina still apply for this year,
and what should she do first?"* or *"If she gets French to A2, what changes?"*
The agent calls the tools and quotes the graph paths as its reasons.

To also give the agent raw Cypher through Relate's own MCP server, install the
Relate CLI and run `relate serve --mcp stdio --database ./store --read-only`.

## Make it yours

```bash
cp data/profiles/amina.yaml data/profiles/me.yaml   # git-ignored
# edit me.yaml: degree, class, languages, documents, essays, referees
oppgraph build && oppgraph --person <your id> match
```

To add a programme, append it to `data/opportunities.yaml`. Each field is
documented at the top of the file. Run `oppgraph build`, and the CLI, MCP server and
browser demo all pick it up.

## Data and accuracy

Twelve real programmes (Chevening, Commonwealth Shared, SI Global Professionals,
Erasmus Mundus EU4M, Stipendium Hungaricum, DAAD EPOS, DAAD Helmut-Schmidt,
UNESCO Natural Sciences internship, PTDF Overseas, Türkiye Scholarships, Global
Korea Scholarship and Japan's MEXT), checked on **2026-12-05** against the
official pages linked in each entry's `url`. Rules and dates change every cycle. Entries
marked *expected* are based on the last cycle. Always confirm on the official
site before you apply. Country lists contain only the countries in this demo's
taxonomy, not every eligible country. Both applicants (Amina and Kwame) are
fictional.

## Built with

- [Relate](https://github.com/relatedb/relate) 1.5 (`relate-db` on PyPI, `@relate/relate-wasm` on npm, Apache-2.0). The WASM bundle is vendored unmodified in `web/vendor/relate-wasm/`
- [Cytoscape.js](https://js.cytoscape.org/) 3.35 (MIT) for the interactive graph, vendored in `web/vendor/cytoscape/`
- Python 3.10+, PyYAML, the [MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk)
- AI tools: built with help from Claude (Anthropic) via Claude Code, for code and data research. The app itself makes no LLM calls.

Started on 2026-12-05 for the [Relate by Neo4j hackathon](https://relate.devpost.com/). MIT licensed.
