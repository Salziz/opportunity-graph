# Showing the AI agent (MCP) in the demo video

About 10 minutes of setup, then a 25-second clip. You need Python 3.10+, git and
[Claude Desktop](https://claude.ai/download) (or Claude Code).

## 1. Install Opportunity Graph

```bash
git clone https://github.com/Salziz/opportunity-graph && cd opportunity-graph
python -m venv .venv
# macOS / Linux
source .venv/bin/activate
# Windows (PowerShell)
.venv\Scripts\Activate.ps1
pip install -e .
oppgraph --today 2026-12-05 match     # should print the programme list
```

Note the full path of the server program:

- macOS / Linux: `<repo>/.venv/bin/oppgraph-mcp`
- Windows: `<repo>\.venv\Scripts\oppgraph-mcp.exe`

## 2. Connect it to Claude Desktop

Claude Desktop: **Settings → Developer → Edit Config**. That opens
`claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`,
Windows: `%APPDATA%\Claude\`). Add:

```json
{
  "mcpServers": {
    "opportunity-graph": {
      "command": "PASTE THE FULL PATH FROM STEP 1",
      "env": { "OPPGRAPH_TODAY": "2026-12-05" }
    }
  }
}
```

On Windows, write the path with double backslashes, e.g.
`"C:\\Users\\you\\opportunity-graph\\.venv\\Scripts\\oppgraph-mcp.exe"`.

Quit Claude Desktop fully and reopen it. In a new chat, the tools menu (the
slider icon under the message box) should list **opportunity-graph** with 10 tools.

Claude Code instead: `claude mcp add opportunity-graph -e OPPGRAPH_TODAY=2026-12-05 -- <full path>`.

## 3. What to ask on camera

Do a practice run first, so the "Allow tool" prompts are already approved
("Allow always" for this chat), then record a fresh chat.

1. *"Using the opportunity graph, which scholarships can Amina still apply for, and what should she do first?"*
   The agent should call `match_opportunities` and `best_next_actions`.
2. *"Why does she qualify for DAAD EPOS? Show me the graph path."*
   It should call `explain_opportunity` and quote
   `Mechatronics → Engineering → Development-related fields`.
3. Optional: *"What changes if she gets French to A2?"* (`simulate_what_if`).

## 4. What to show in the clip

- Expand one tool call card so viewers see the tool name and the JSON coming
  back from the Relate store. That proves the answer came from the graph, not
  from the model's memory.
- Point at the graph path in the agent's answer.
- Keep it to about 25 seconds. Cut the waiting time while the agent thinks.

## If something goes wrong

- **No tools listed:** the path in the config is wrong, or Claude Desktop wasn't
  fully quit. Run the path in a terminal: it should wait silently (Ctrl+C to stop).
- **"store is locked" / read-only errors:** close any other `oppgraph` process.
  The MCP server opens the store read-only and never changes it.
