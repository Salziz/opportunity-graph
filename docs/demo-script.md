# 2-minute demo video script

Record at 1080p. Keep the terminal font large. Pin the date with `--today 2026-12-05` / `?today=2026-12-05`
so the numbers match.

| Time | Screen | Say |
|---|---|---|
| 0:00 to 0:12 | Browser demo, programme list | "Every year thousands of Nigerian graduates miss scholarships. Usually it's not that they aren't eligible. They just can't see which rules apply and what's still missing. Opportunity Graph puts the rules in a graph." |
| 0:12 to 0:35 | Click **DAAD EPOS**, point at the green path | "Amina studied mechatronics. DAAD only funds development-related fields. Relate walks Mechatronics, part of Engineering, which counts as development-related. That path *is* the explanation. Amber lines are what's still missing." |
| 0:35 to 0:48 | Switch applicant to **Kwame**, click **SI** | "Kwame is Ghanaian. Ghana isn't on the Swedish Institute's country list, so the red edge shows a hard blocker. No guessing." |
| 0:48 to 1:05 | Console: **Which document unlocks the most?** then **Write once, reuse** | "These are plain Cypher queries running in the browser on Relate's WebAssembly build. The reference letter unlocks four applications, and one motivation essay covers five programmes." |
| 1:05 to 1:25 | Terminal: `oppgraph --today 2026-12-05 next`, then `whatif --language French:A2` | "The same graph lives on disk as a Relate store for the CLI. What-if copies the graph, adds French A2, and shows that Erasmus Mundus mechatronics moves closer." |
| 1:25 to 1:50 | Claude Desktop with the MCP server: ask *"What should Amina do first, and why?"* | "And through MCP, any AI agent can reason over it. The agent calls best_next_actions and explain_opportunity, and it quotes the graph paths as its reasons." |
| 1:50 to 2:00 | README "How Relate is used" table | "Embedded Relate, a JSON store you can read, full-text search, and WASM in the browser. Clone it, run one command, and it works." |
