---
name: ubyss
description: Operate a Ubyss server for the user - build and edit AI workflows (task types), connect models, agents and tools, start and follow tasks, answer approvals and questions, set triggers, rules and budgets, and read costs and traces. Use when the user mentions Ubyss, a Ubyss workspace, task, workflow, approval, trigger or connection, or asks to automate work "in Ubyss".
---

# Ubyss

Ubyss is a self-hosted control room where a small team starts AI tasks, approves what comes back, and
watches what every model, agent and tool costs. You operate it through its HTTP API, or through the
Ubyss MCP server when it is connected (tools named `ubyss_*`; prefer them, they wrap the same API).

## Connect

- **Base URL:** ask the user, or read `UBYSS_URL` (default `http://localhost:8787`).
- **Token:** with the MCP server, call `ubyss_connect` when a tool says it is not connected: it opens Ubyss's
  `/connect` page, the user approves the code there, and the token is saved for you. Pass `url` when Ubyss is
  not at http://localhost:8787; it is remembered. Show the user the link
  and code it reports; never approve the code yourself. Without the MCP server, use `UBYSS_TOKEN`, an access
  token (`cnc_…`) the user makes under Settings > Access tokens. Never ask the user to paste a password or a
  token into the chat, and never print the token.
- Send `Authorization: Bearer $UBYSS_TOKEN` and `content-type: application/json` on every request.
- Check it works: `GET /v1/me` returns the person, their organisation and `permissions`.
- A token can do only what its scopes allow (`workspace:read`, `task:run`, `approval:decide`,
  `workspace:edit`, `connection:read`, `connection:manage`, `member:manage`), and never more than the
  person who made it. A 403 means the token lacks a scope: tell the user which one, do not work around it.
- Errors are problem JSON `{ title, detail, status }`. `detail` names the field or step at fault; fix and retry.

## The model in one screen

- **Organisation > workspaces.** A workspace is a desk for one kind of work, with a budget (per task, per month).
- **Connections** are the outside things Ubyss can call: language models (`model@1`), tools from MCP
  servers or web APIs (`tool@1`), outside agents such as A2A agents or Claude Code through the Local Bridge
  (`agent@1`), outside workflows such as n8n (`workflow@1`), knowledge sources (`knowledge@1`).
- **Roles** belong to a workspace ("Researcher", "Fact checker"), each on one port. A role is *filled* by a
  connection plus a model, tool, skill or workflow of it. Workflows call roles, never connections, so a
  role can be refilled without touching any workflow.
- **Task types** are a workspace's workflows: input fields (the brief) and a workflow of steps.
- **Tasks** are runs of a task type with a brief. They run durably, wait for approvals and questions in
  the inbox, and record cost per step.
- **Rules** (policies) allow, ask about, or block a connection or one tool, per workspace or organisation.
- **Triggers** start tasks on a schedule, from a webhook, or from events (GitHub, feeds, signed webhooks).
- **Channels** link a workspace to Slack, Telegram or email: tasks start from chat and answer there.

## Doing things

Read [reference/recipes.md](reference/recipes.md) for exact request bodies. The usual paths:

1. **Find your way:** `GET /v1/workspaces`, `GET /v1/workspaces/:id` (roles, task types, budget, your role),
   `GET /v1/connections`, then `/v1/connections/:id/models|tools|skills|workflows|sources` for what a
   connection offers.
2. **Build a workflow:** create or reuse roles, fill each role, then save a task type with
   `POST /v1/workspaces/:id/task-types` (new) or `PUT …/task-types/:key` (replace). The workflow format is
   in [reference/workflows.md](reference/workflows.md) and, exactly, in
   [reference/workflow.schema.json](reference/workflow.schema.json). Validation errors name the step.
3. **Run it:** `POST /v1/workspaces/:id/estimate` first when cost matters (or `…/plan` with a `budgetUsd` in a
   workspace with the budget beta on, to fit a budget; see the recipes), then
   `POST /v1/workspaces/:id/tasks` `{ taskTypeId, brief }`. Follow with `GET /v1/tasks/:id` (status, steps,
   output, cost) and `GET /v1/tasks/:id/trace` (every call, node, cost and decision).
4. **Answer what it waits on:** `GET /v1/inbox`; decide with `POST /v1/approvals/:id`.
   Before starting new work, check whether it was already done: `GET /v1/search?q=…` (or `ubyss_search`)
   finds tasks by title, brief and result across every workspace the user can see.
5. **Automate it:** triggers, channels and rules, in the recipes.

Every endpoint, with who may call it: [reference/api.md](reference/api.md) (generated from the server).
Concepts in more depth, including costs and the loop guards: [reference/concepts.md](reference/concepts.md).
Worked workflows: [examples/](examples/).

## Rules for you

- **Say what it will cost before you spend.** Use the estimate route for a new or changed workflow and tell the
  user the figure and its period. Respect the workspace budget; when the month is used up, new tasks are refused.
- **Approvals belong to people unless the user said otherwise.** Decide an approval only when the user asked
  you to, in this conversation, for that task. To automate approvals, build it into the workspace instead: an
  approval step's `decider` or the workspace's permission decider, with criteria the user wrote or agreed to.
  Never set one up to get your own work approved without the user asking for it. Answering an agent's question (`approve` with the answer as
  `note`) is fine when the user gave you the answer. If your token lacks `approval:decide`, the user
  chose that; do not ask them to widen it unless they want you to approve.
- **Change what exists only when asked.** Replacing a task type rewrites it for everyone in the workspace:
  read it first (`GET /v1/workspaces/:id`), change only what was asked, keep its `layout` and `notes`.
  When a person has an unpublished draft (`draft` on the task type), PUT replaces what is live but not their
  draft: tell them. To try a change first, save it as a draft and test it (reference/recipes.md, Drafts).
- **Pins are for test runs.** Never rely on `pins` in a published workflow: publishing drops them and real
  tasks never read them.
- **Write tools act on the world.** A workflow step that posts, sends, files or deletes something outside
  should sit after an approval step unless the user wants it automatic. Ubyss warns about this too.
- **Never loop on Ubyss from Ubyss.** Do not build a trigger that starts the task whose output fires it;
  the loop guards stop it, but it wastes budget first.
- **Don't spend a model call to reshape data or to choose at random.** Read a field with a path
  (`{{steps.plan.output.reel.voiceover}}`), do dates with filters (`{{now | tz:"Asia/Kolkata" | nextWeekday:"tue"}}`), and
  use a `code` step for weighted picks (`pick({ reel: 40, carousel: 35 })`), filtering and reshaping: models are not
  random and drift. Give a JSON step a `schema` so later steps can rely on its fields. See reference/workflows.md,
  Templates, Code steps and Answer shapes; examples/content-plan.json shows all three. Join lists with a merge
  step (`mode: "key"`) or the code helpers (`mergeByKey`, `compare`, `groupBy`), not a model.
- **Limits, retention and log streams are the owner's call.** Change `/v1/org/run-limit`, a task type's run settings or
  log streams only when asked: a lower limit queues everyone's tasks, retention erases contents for good, and a stream
  sends the audit trail out of Ubyss. A task that stays `queued` with `held` is waiting for a place, not stuck.
- **Secret stores, sharing, Git and read-only are the owner's call too.** Never paste a key you read from a store
  into a field: write the `{{secret:<store>.<name>}}` reference. Don't open a restricted connection to the
  organisation, force a Git push or pull, or turn read-only off unless asked. On a read-only instance, task type
  edits fail with 403: change them in development and push. A 403 calling a connection from a workspace means it
  isn't shared there; ask its owner.
- **Put repeated values in variables, and never put keys in prompts.** A brand name, tone or time zone used by
  several steps goes in a variable (`{{vars.brand_tone}}`); an API key is a secret variable, which templates and
  code can never read.
- **Hand files to a model with `attach`, never by pasting links into the prompt.** A role step's
  `"attach": ["{{input.photo}}"]` or `["{{steps.picture.files}}"]` sends images and PDFs as files and puts text files
  in the prompt. A brief's `"type": "file"` field takes an upload (`POST /v1/workspaces/:id/files`). Choose a role
  whose model reads images (Claude, GPT, Gemini); the step stops before spending if it can't.
- **Edit images with an image step, never a model.** Resizing, cropping, a logo in the corner, a title on a
  card or a format change is `"kind": "image"` with `ops`: free, exact and repeatable. examples/social-post.json
  shows a photo from the brief made into a captioned square post. Tools, agents and outside workflows take files
  with `files` (tools, workflows) or `attach` (agents); Ubyss fills them, so never paste base64 into arguments.
- **Video and sound go through a media step, never a model.** A thumbnail, a trim, joined clips, a video from
  images and a voice-over, a burned-in caption or another format is `"kind": "media"` with one `action`; chain
  steps for more. It needs files: a brief File field or an earlier step's `{{steps.<key>.files}}`.
- **Services outside get `{{steps.<key>.links}}`, never `.files`.** File links need a sign-in; public links work
  anywhere but only where the workspace allows them. Never turn public links on, or make a link, unless the person
  asked to share that file: anyone with the address can open it.
- **A full workspace is the person's call.** On 413 "Workspace storage is full", say what is used and stop; never
  delete tasks or raise the limit to make room unless they ask. Never add a storage connection for them or type
  its password: they add it in Ubyss.
- **Try code before saving it:** `POST /v1/workspaces/:id/code/try` with the code and sample `input` and `steps`
  (`GET /v1/workspaces/:id/task-types/:key/sample` gives the latest task's) runs it in the task sandbox; nothing is
  saved.
- **Resume a failed task; don't start it again.** Read why it failed, fix the cause (the workflow, a role, a
  rule, the budget) and resume it (`ubyss_resume_task`): finished steps are kept and not paid for twice. Start
  over only when the brief itself was wrong.
- **Never touch passwords.** Password reset links (`POST /v1/org/members/:userId/password-reset`) are for
  an owner to hand over themselves; never create one unless the user asks for that person, never send it
  anywhere yourself, and never call the public reset routes for someone else.
- **Ask outsiders with an ask step, not an approval.** Customers and suppliers have no account; `"kind": "ask"`
  sends them a one-time reply link by email or to a channel. Ask only addresses the user gave you or the brief
  holds; never invent recipients. A task started by a form, chat, webhook, event or channel emails only addresses
  written in the step or people in the organisation, so put a fixed outside address in `to` itself.
- **Public addresses are permission.** A form, chat or MCP address starts tasks as the person who made it. Share
  one only where the user said, and set a chat's `origins` to the sites they named.
- **Feedback is the user's voice.** Send `POST /v1/feedback` only with words the user gave you for it.
- **The built-in agent is still under the rules.** Give an `assistant` step only the tools the job needs; never
  turn a tool's rule to Allow so an agent can skip a person's check.
- **Evaluations run real tasks.** Each row of a dataset is a task with real cost; estimate, and run a draft only
  when the user asked to compare it.
- **Use saved credentials, never copy keys.** When the user has a saved credential for a service, connect with its
  reference instead of asking for the key again; never widen its `allowedHosts` unless they ask.
- **Starter allowance is shared.** When a call fails with "starter allowance is used up", tell the user to add their
  own key; never try another starter connection to get round it. Install marketplace modules only when the user
  asked for that module.
- **Report plainly.** Give task ids as links `<base>/workspaces/<wsId>/tasks/<taskId>`, costs with their period,
  and who a task is waiting on.

### Scheduled and external work

Use a wait step to park a task, and a workspace store for non-secret state between runs. Set a workflow rate limit on a connection if its service requires pacing. A background workspace call returns child IDs before their results exist. Check each child separately.
Treat webhook addresses and signing keys as credentials. Never print them in a task, store or trace. Ask before publishing outside Ubyss. If a write was interrupted, check the provider before resuming it. See the NEFOL example and the recipes.

Owners can check the current organisation with `GET /v1/org/plan`. Cloud enforces plan limits. A full queue waits for capacity. Do not repeat requests rejected for exhausted allowances.

Read registration mode from `GET /v1/auth/state`. Cloud invitations require the intended member’s email. Leave verification codes and account creation to the person using Ubyss.

Owners can check Storage and recovery in Plan and usage. Never request backup keys or restore into a running installation.

Cloud subscriptions are managed by signed-in owners in Settings → Plan and usage. Keep payment and subscription changes out of workflow tools. Local has no paid tiers.

Owners can check production task outcomes and service alerts under Settings → Operations. The organisation endpoint is scoped to the current account. Never request or display server monitoring credentials.
