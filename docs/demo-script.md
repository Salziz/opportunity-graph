# 2-minute demo video script

Record at 1080p with the browser zoomed to 110 to 125%. Use
<https://salziz.github.io/opportunity-graph/?today=2026-12-05> so the numbers match.

| Time | Screen | Say |
|---|---|---|
| 0:00 to 0:12 | Welcome page | "Every year thousands of graduates miss scholarships. Usually it's not that they aren't eligible. They just can't see which rules apply and what's still missing. Opportunity Graph puts the rules in a graph." |
| 0:12 to 0:30 | Click **Check my eligibility**, fill the form quickly (Nigeria, Bachelor, Mechatronics, 2:1), press **Show my results** | "No accounts, no jargon. You answer a few questions, and the page writes you into a Relate graph database that runs right here in the browser." |
| 0:30 to 0:55 | Results. Click **DAAD EPOS** or **Commonwealth Shared**, point at the Why list, then the graph. Hover a node, drag one | "Every programme gets a yes or no with the reason. Mechatronics is part of Engineering, which counts as development-related. That path in the graph *is* the explanation. Orange is what's still missing." |
| 0:55 to 1:10 | Switch **Showing** to Kwame, click **SI Scholarship** | "Kwame is Ghanaian. Ghana isn't on the Swedish Institute's list, so the red line is a hard blocker. No guessing." |
| 1:10 to 1:25 | Click **What should I do first?**, then **What if I learn French to A2?**. Open "Show the database query" | "One click answers: a reference letter moves six applications forward. What-if writes a temporary copy of you into the graph and re-runs every check. Each answer is a Cypher query you can see." |
| 1:25 to 1:50 | Claude Desktop with the MCP server (see docs/agent-demo.md) | "The same graph is a Relate store on disk, with a CLI and an MCP server. Here an AI agent calls best_next_actions and explain_opportunity, and quotes the graph paths as its reasons." |
| 1:50 to 2:00 | README "How Relate is used" table | "Embedded Relate, a JSON store you can read, full-text search, and WebAssembly in the browser. Clone it, and it works." |
