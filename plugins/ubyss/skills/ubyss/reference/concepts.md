# Concepts

## People and access

- An **organisation** has members with a role: Owner, Editor, Runner or Viewer. Workspaces can override a
  person's role, and a private workspace is seen only by the people added to it.
- **Access tokens** (`cnc_…`) act as the person who made them, limited to the scopes ticked when it was made.
  `approval:decide` ("Approve tasks and answer their questions") is off by default: the user decides whether
  an agent may approve work. When it is used, the trace names the token.
- Every route declares who may call it ([api.md](api.md)). The audit trail (`GET /v1/audit`, owners only)
  records who did what.

## Connections and modules

Each outside system is a **module** that implements a port. A **connection** is one configured use of a module
(its address, key, prices, options). Secrets are encrypted and never returned. Connections have a test, a kill
switch, and egress limited to the hosts the module declares.

| Port | Examples |
|---|---|
| `model@1` | OpenAI, Anthropic, Gemini, OpenRouter, Ollama (local, no cost), "your plan" connections |
| `tool@1` | MCP servers, web APIs, Exa search |
| `agent@1` | A2A agents (protocol 1.0 and 0.3), Claude Code, Codex, Copilot via the Local Bridge or a server |
| `workflow@1` | n8n, any engine with a webhook |
| `knowledge@1` | a notes folder, a search endpoint |

- **Docks** run modules outside the server: remote (HTTP), sidecar, and the **Local Bridge**, a program on a
  person's computer that connects out to Ubyss, so tools signed in there (Claude Code on their plan) can
  be used without the sign-in leaving the computer. Each connection on a bridge gets its own worker.
- Some connections have **choices** options, such as Claude Code's "Tool permissions" (search the web, read
  pages, change files, run commands). Anything not ticked is refused.
- A command-line agent works in a new empty folder each run, removed afterwards, and cannot read or write
  anywhere else. To let it keep a running document, set the connection's **Folders it may use** (`folders`,
  one per line or separated by semicolons; Claude Code and Copilot) and tick change or create files. Each
  folder must exist on the computer it runs on, or the run is refused.
- **Your plan** connections belong to one person: only tasks they start may use them.

## Workspaces, roles and task types

- A workspace has roles, task types, a budget, rules, triggers and channels, and versions: saving a task type
  makes a new version, and running tasks keep the one they started with. Export and import move a workspace
  between instances.
- A role is filled by a connection and one of its models, tools, skills, workflows or sources. Refilling a role
  changes every workflow that calls it, without editing any.
- Task types define the brief (input fields) and the workflow ([workflows.md](workflows.md)).

## Tasks

- A task runs durably in Postgres: each step's result is saved, so a restart carries on where it stopped.
- Statuses: `queued`, `running`, `waiting` (on a person, an agent or an outside run), `succeeded`, `failed`,
  `cancelled`. Steps can also be `skipped` or `not_taken` (no connector led to them).
- Approvals and agents' questions reach the inbox and, when set, people's notifications and the workspace's
  channels. Urgent approvals reach people even in quiet hours.
- A task's approvals reach the inbox of the person who started it (`createdBy` on a task); anyone with
  `approval:decide` in the workspace may still answer them. A task a schedule, webhook, channel or event started
  has no `createdBy`.
- The **trace** shows every attempt: node, prompt size, tokens, cost, time, what the rules said, and who
  decided each approval.
- **Approvals a model decides.** An approval step with a `decider`, and "Ask first" rules when the workspace has
  a permission decider, are answered by a model role: it checks what it is shown against written criteria and
  approves or rejects with a reason. People are asked only when it is unsure (or the approval is rejected, if
  set so). The decision's cost counts on the step, and the task, trace and audit log name the role.
- **Resume, don't restart.** A failed or cancelled task can be resumed: what finished is kept (and not paid for
  again), the step that stopped and everything after it run again, and failed sub-tasks carry on in place.
  Edits saved to the workflow since it ran are picked up, so the usual fix is: change the step, then resume.
  Agent and automation steps that run again may repeat what they did outside.
- **Public links to files** are off until a workspace turns them on (`PUT /v1/workspaces/:id/public-links`, needs
  `workspace:edit`). Then anyone who can run tasks there can make a link to a task file that ends after 1 hour, 1
  day, 7 days or 30 days, and revoke it. Anyone with the address opens the file without signing in; the address
  carries a signature, so it can't be guessed, and the token is never stored. A revoked, ended or unknown link
  is the same 404. Turning links off revokes every link at once. Each link counts how often it was opened, and
  making, revoking and switching are in the audit log.
- **Workspace storage.** Each workspace has a size limit (the server's default, 200 MB unless the admin set
  another; organisation admins set 1 MB to 1 TB per workspace). Saving a file past it fails with 413 "Workspace
  storage is full". New files go to the server (Postgres, a folder or an S3 bucket, as the admin chose) or to a
  storage connection: Google Drive (only files Ubyss made), Dropbox or OneDrive (the app's own folder), MEGA, a
  WebDAV share or an S3-compatible bucket. Switching first writes, reads and deletes a test file. Files stay
  where they were written, so older ones still open after a switch; deleting a task removes its bytes within the
  hour. A connection that still holds files can't be deleted.
- **Time limits count work, not waiting.** A step's `timeoutMs` pauses while it, or a sub-task under it, waits
  on a person. A timeout's message says how long it waited on people.

## Money

- Each step's cost comes from reported usage or the connection's prices (per token, per call). Before a step
  that calls something runs, its likely cost is held against the task and month budgets; the hold is settled
  with the real figure afterwards.
- A workspace that has used its monthly budget refuses new tasks with the reason. A step whose hold does not fit
  in what is left of the task budget fails, and an On failure connector can catch it.
- **Model prices** come from the connection first (its module's list, or prices typed in), then from the model
  catalog: LiteLLM's price map and OpenRouter's model list, refreshed daily. The catalog also gives prompt-cache
  prices, context and output limits. Models on this machine or a private network, and plan connections, cost $0.
  `GET /v1/model-catalog?q=` searches it.
- **Budget plans** (a workspace beta, `plannerEnabled`): `POST /v1/workspaces/:id/plan` returns each model step's
  expected tokens and cost (from its last runs, else from its prompt and length), the total at each effort, and,
  for a `budgetUsd` below the total, a plan that moves steps to a lower effort or another model the person may
  use. It weighs each model's success rate on that step and its quality reviews, never moves a step with
  `keepModel`, a file step, or one named in `keep`, and says when even the cheapest plan does not fit. A task
  started with `plan` runs moved steps on their planned model, takes `budgetUsd` as a hard ceiling (never above
  the workspace's limit per task), and lowers a step's output cap to what the money left can pay for.
- **Length and review:** a role step's `targetWords` tells the model the length and caps its output near it.
  `qualityJudge` (`"auto"` or a model id) has another model on the same connection score the answer for
  requirements, grounding and creativity, only when that costs at most 5% of the step or $0.001. People can rate
  a text step's output too; ratings correct the reviewer's scores and guide later plans.
- Insights show spend by workspace, connection and model over a period, and the **Map** of which workspaces
  called which connections, with the tasks behind each line.

## Rules

Each connection, and each tool of it, can be set to Allow, Ask first or Never, per workspace or for the whole
organisation. A task whose workflow uses something never allowed is refused before it starts. "Ask first" puts
an approval before each call. Rules are checked before money is held. A workspace can let a model role answer
"Ask first" in place of people, with criteria, and people are asked when it is unsure.

## Triggers and channels

- Triggers start tasks on a schedule, from a webhook address, or from events (GitHub, RSS/Atom/JSON feeds,
  Standard Webhooks senders). Events are kept first, keyed on the sender's id, so retries never start twice.
- A trigger or channel runs as the person who made it, with their permissions, budgets and rules.
- Channels link a Slack channel, a Telegram chat or an email list to a workspace, in both directions.

## Loop guards

Inside a task: sub-tasks nest at most 5 deep and 100 in all; at most 200 calls (10 per node); a node asked the
same thing 3 times is stopped; a loop whose round ends where the last did stops early. Between tasks: requests
a task sends to Ubyss carry a signed header naming it, so a trigger never restarts the task that reached it
and trigger chains stop at 3; near-duplicate events are held; a workspace holds automatic starts after 30 in 10
minutes or once an hour's spend passes a quarter of its monthly budget; a webhook that starts 60 tasks in an hour is stopped.

## Write journal

Calls that change the outside world (tools marked as writing, agents, automations) are journalled before they
are sent, so a restart never sends one twice. The workflow editor warns when a writing step has no approval
before it.

## Accounts: resets and feedback

A forgotten password is reset from an emailed link (single use, 30 minutes) or, without email, a link an owner
creates (single use, a day). Using one signs the person out everywhere; a second factor still applies at sign-in.
Feedback people send and errors the app and server catch are kept in Ubyss for owners (Settings, Feedback); repeats of
one error within a day count on one entry.

### Workflow timing and memory

A time wait uses the database job queue. A webhook wait needs a caller with permission to run tasks in that workspace. Releasing the same step attempt twice is harmless. A schedule skips a slot while its previous task is active. Cron uses five fields and an IANA time zone, with a minimum spacing of five minutes.
The workspace store holds up to 500 keyed JSON records, 8 KB each. Workflow steps can read them. Store credentials in Connections. Code can opt into a read-only snapshot of one table. A list step returns up to 64,000 characters.
A configured callsPerMinute spaces workflow role, tool, lookup, agent and automation step starts across workers. Excess work waits in the job queue. A provider can make additional internal calls.
