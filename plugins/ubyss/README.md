# Ubyss for Claude Code, Codex and other agents

Two parts, usable together or apart:

- **The Ubyss skill** (`skills/ubyss`): everything an agent needs to know to operate Ubyss. It covers
  the concepts, the workflow format, exact recipes, every API route, and examples.
- **The Ubyss MCP server** (`mcp/ubyss-mcp.mjs`): tools that call Ubyss's API. It is one file with no
  dependencies and needs Node 18 or later.

With them, you can ask your agent to "build a workflow in Ubyss that researches a topic, has it reviewed and
waits for my approval". You can also ask it to "start the trend report for robotics and tell me what it
cost", or to "what is waiting on me in Ubyss?".

## 1. Make an access token

In Ubyss, open **Settings > Access tokens** and make a token for the agent. Tick only what it should do:

- **Read workspaces and tasks**: reading.
- **Start and cancel tasks**: running work.
- **Change workspaces**: building and changing workflows, roles, triggers and rules. Add **Read connections**
  (and **Change connections** to add new ones) when it should pick what fills a role.
- **Approve tasks and answer their questions**: leave this off unless the agent may approve work for you. The
  history names the token on every decision it makes.

In Claude Code and the Claude app, the plugin asks for your server's address and this token when you enable it
(change them later in the plugin's settings; the token is kept in Claude's credential store). For other clients,
set them where your agent runs:

```bash
export UBYSS_URL=http://localhost:8787
export UBYSS_TOKEN=cnc_...
```

On Windows PowerShell, use `setx UBYSS_URL http://localhost:8787` and `setx UBYSS_TOKEN cnc_...`, then
open a new terminal.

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
