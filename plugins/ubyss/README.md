# Ubyss for Claude Code, Codex and other agents

Two parts, usable together or apart:

- **The Ubyss skill** (`skills/ubyss`): everything an agent needs to know to operate Ubyss. It covers
  the concepts, the workflow format, exact recipes, every API route, and examples.
- **The Ubyss MCP server** (`mcp/ubyss-mcp.mjs`): tools that call Ubyss's API. It is one file with no
  dependencies and needs Node 18 or later.

With them, you can ask your agent to "build a workflow in Ubyss that researches a topic, has it reviewed and
waits for my approval". You can also ask it to "start the trend report for robotics and tell me what it
cost", or to "what is waiting on me in Ubyss?".

## 1. Connect it to Ubyss

Nothing to copy. After installing, ask your agent to "connect to Ubyss" (or just use it: the first tool call
says it is not connected). The `ubyss_connect` tool opens **`<your Ubyss>/connect`** with a code. Check the code
matches, untick anything the agent should not do, and choose **Allow**. The plugin receives its own access token,
lasting 90 days, and keeps it for your user on this computer in `~/.ubyss/mcp-tokens.json`. Remove it any time in
**Settings > Access tokens**; `ubyss_disconnect` forgets the saved copy.

By default it asks to read workspaces and tasks, start tasks, approve and answer, change workspaces and read
connections. Untick **Approve tasks and answer their questions** unless the agent may approve work for you; the
history names the token on every decision it makes.

There are no settings to fill in. The plugin talks to `http://localhost:8787` until you say otherwise: ask your
agent to "connect to Ubyss at https://ubyss.example.com" and `ubyss_connect` remembers that address for later
sessions. A token made by hand still works for any client, set in the environment where the agent runs:

```bash
export UBYSS_URL=http://localhost:8787
export UBYSS_TOKEN=cnc_...
```

## 2. Install

### Claude Code

```text
/plugin marketplace add <this repository's URL or local path>
/plugin install ubyss@ubyss
```

This installs the skill and the MCP server together. Restart Claude Code, then run `/mcp` to check that
`ubyss` is connected.

### Codex

Copy the skill, then add the MCP server to `~/.codex/config.toml`:

```bash
cp -r plugins/ubyss/skills/ubyss ~/.codex/skills/ubyss
```

```toml
[mcp_servers.ubyss]
command = "node"
args = ["/absolute/path/to/plugins/ubyss/mcp/ubyss-mcp.mjs"]
env_vars = ["UBYSS_URL", "UBYSS_TOKEN"]
```

If your Codex version does not pass `env_vars` through, use `env = { UBYSS_URL = "...", UBYSS_TOKEN = "..." }`
instead. Keep that file private, because the token is then stored in it.

### Any other MCP client

Run `node /absolute/path/to/plugins/ubyss/mcp/ubyss-mcp.mjs` over stdio, with `UBYSS_URL` and
`UBYSS_TOKEN` in its environment. Clients without skills can read the same guide through the
`ubyss_guide` tool. For a client that reads skills from a folder, copy `skills/ubyss` there.

## Tools

| Tool | Does |
|---|---|
| `ubyss_connect`, `ubyss_disconnect` | Connects by approval in Ubyss, or forgets the saved token |
| `ubyss_guide` | Reads the skill's guide, recipes, API reference, schema or examples |
| `ubyss_me` | Who the token acts as, and its permissions |
| `ubyss_list_workspaces`, `ubyss_get_workspace` | Workspaces, roles, task types, budgets |
| `ubyss_list_connections` | Connections and what each offers |
| `ubyss_save_task_type` | Creates or replaces a workflow |
| `ubyss_estimate`, `ubyss_start_task` | Prices and starts a task |
| `ubyss_get_task`, `ubyss_cancel_task` | Follows a task (with its trace) or cancels it |
| `ubyss_inbox`, `ubyss_decide` | What waits on people; approve, reject or ask for changes |
| `ubyss_request` | Any other API route: roles, budgets, rules, triggers, channels, insights |

The token limits every tool. A tool can never do more than its scopes, or more than the person who made it.

## Keeping it current

The skill's `reference/api.md` and `reference/workflow.schema.json` are generated from Ubyss's code. A test
fails when they fall behind. Run `npm run skill:update` in the Ubyss repository after changing routes or the
workflow format.
