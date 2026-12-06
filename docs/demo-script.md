# 2-minute demo video script

Record at 1080p with the browser zoomed to 110 to 125%. Use
<https://salziz.github.io/opportunity-graph/?today=2026-12-05> so the numbers match.

| Time | Screen | Say |
|---|---|---|
| 0:00 to 0:12 | Welcome page | "Every year thousands of graduates miss scholarships. Usually it's not that they aren't eligible. They just can't see which rules apply and what's still missing. Opportunity Graph puts the rules in a graph." |
| 0:12 to 0:30 | Click **Check my eligibility**, fill the form quickly (Nigeria, Bachelor, Mechatronics, 2:1), press **Show my results** | "No accounts, no jargon. You answer a few questions, and the page writes you into a Relate graph database that runs right here in the browser." |
| 0:30 to 1:10 | Results. Click **DAAD EPOS** or **Commonwealth Shared**, point at the Why list, then the graph. Hover a node, drag one | "Every programme gets a yes or no with the reason. Mechatronics is part of Engineering, which counts as development-related. That path in the graph *is* the explanation. Orange is what's still missing." |
| 1:10 to 1:35 | Scroll to **Ask a question**. Type *"Does Amina qualify for the Swedish one?"*, then *"And could Kwame apply to that one?"*. Open **Checked the graph** under an answer | "You can also just ask. The AI can't answer from memory: it calls graph lookups that run on Relate right here in the browser, and it remembers the conversation, so 'that one' works. Here's exactly what it looked up." |
| 1:35 to 1:50 | Terminal: `oppgraph --today 2026-12-05 next` (or Claude Desktop with the MCP server, see docs/agent-demo.md) | "The same graph is a Relate store on disk too, with a CLI and an MCP server for any AI agent." |
| 1:50 to 2:00 | README "How Relate is used" table | "Embedded Relate, a JSON store you can read, full-text search, and WebAssembly in the browser. Clone it, and it works." |
