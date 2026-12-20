# Recipes

Exact requests for the common jobs. `$C` is the base URL, and every request carries
`Authorization: Bearer $UBYSS_TOKEN` and `content-type: application/json`. The full route list is in
[api.md](api.md).

## Look around

```bash
curl -s $C/v1/me -H "authorization: Bearer $UBYSS_TOKEN"          # who am I, permissions
curl -s $C/v1/workspaces -H "authorization: Bearer $UBYSS_TOKEN"  # workspaces I can see
curl -s $C/v1/workspaces/$WS -H "authorization: Bearer $UBYSS_TOKEN"  # roles, task types, budget
curl -s $C/v1/connections -H "authorization: Bearer $UBYSS_TOKEN" # what can be called
```

What a connection offers, by port: `GET /v1/connections/:id/models` (model@1), `/tools` (tool@1),
`/skills` (agent@1), `/workflows` (workflow@1), `/sources` (knowledge@1). The name you get back is what goes
in a role's `model` field. `POST /v1/connections/:id/test` checks it still answers.

Let a Claude Code connection search the web and keep a document in one folder on its computer (ask the
person first: it can then change files there without asking):

```json
PATCH /v1/connections/$CONN
{ "values": { "allowedTools": "WebSearch,WebFetch,Write,Edit", "folders": "C:\\Users\\me\\Documents" } }
```

## Make a workspace

`POST /v1/workspaces` with exactly one of:
- `{ "blank": true, "name": "Trend desk" }`
- `{ "templateKey": "<key from GET /v1/templates>" }`
- `{ "package": <a workspace export> }` (import; export with `GET /v1/workspaces/:id/export`)

Optional `private: true` (only people added to it see it) and
`defaultNode: { connectionId, model }` (fills every model role at once).

## Roles

```json
POST /v1/workspaces/$WS/roles
{ "name": "Researcher", "port": "agent@1", "instructions": "Find what is trending, with sources" }
```

`port` is one of `model@1`, `tool@1`, `agent@1`, `workflow@1`, `knowledge@1`; the key is made from the name
unless you give `key`: lowercase letters, digits and underscores, starting with a letter (`sleep_music`, not
`sleep-music`). Keys are unique in a workspace; read the workspace first to reuse a role that fits. Fill it:

```json
PUT /v1/workspaces/$WS/roles/researcher
{ "connectionId": "<connection id>", "model": "<model, tool, skill, workflow or source name>", "effort": "high" }
```

`effort` (low…max) applies to models and agents that support it. `{ "connectionId": null, "model": null }`
empties the role; an `optional` step whose role is empty is skipped.

## Save a task type (a workflow)

```json
POST /v1/workspaces/$WS/task-types
{
  "key": "trend-report",
  "name": "Trend report",
  "description": "What is trending in a field this week, checked",
  "inputFields": [
    { "key": "field", "label": "Field", "type": "text" },
    { "key": "audience", "label": "Audience", "type": "text", "default": "Product team" },
    { "key": "notes", "label": "Notes", "type": "longtext", "required": false }
  ],
  "workflow": { "version": 1, "steps": [ ... ] }
}
```

The first field is what people type in the task box. Give the others a `default` (like the audience above):
a task whose brief leaves the field empty uses it, so nobody fills it in each time and a brief can still
override it.

`PUT /v1/workspaces/$WS/task-types/trend-report` replaces one (same body; read it first and keep `layout` and
`notes` in the workflow so the canvas stays as people arranged it). Saving gives the workspace a new version;
running tasks keep the workflow they started with. Step format: [workflows.md](workflows.md).

## Run and follow a task

```json
POST /v1/workspaces/$WS/estimate
{ "taskTypeId": "<id from the workspace detail>", "brief": { "field": "robotics" } }
```

returns the expected cost range per step. Then:

```json
POST /v1/workspaces/$WS/tasks
{ "taskTypeId": "<id>", "brief": { "field": "robotics" } }
```

Send `Idempotency-Key: <uuid>` to make a retry safe. The answer has the task `id`.

A task type with a file field (`{ "key": "photo", "label": "Photo", "type": "file" }`) takes an uploaded file.
Send the bytes, with the file's type, then put the link in the brief:

```
POST /v1/workspaces/$WS/files?name=shelf.png
Content-Type: image/png
<the file's bytes>
```

returns `{ "id", "url": "/v1/files/<id>", "name", "mimeType", "bytes", "kind" }`. Then start the task with
`"brief": { "request": "Check the shelf", "photo": "/v1/files/<id>" }`. A role step reads it with
`"attach": ["{{input.photo}}"]`.

A captioned square post from that photo, with no model:

```json
{ "kind": "image", "key": "post", "from": "{{input.photo}}", "name": "post",
  "ops": [
    { "op": "resize", "width": 1080, "height": 1080, "fit": "cover", "position": "attention" },
    { "op": "text", "text": "{{input.request}}", "gravity": "south", "size": 56, "bold": true, "background": "#000000a0" },
    { "op": "format", "type": "webp", "quality": 85 } ] }
```

The task's files then hold `post.webp`; `{{steps.post.files}}` is its link for later steps.

A video from those images over a voice-over uploaded in a brief File field `voice`, then a caption:

```json
{ "kind": "media", "key": "reel", "from": "{{steps.post.files}}\n{{input.voice}}",
  "action": { "do": "slideshow", "width": 1080, "height": 1920 } },
{ "kind": "media", "key": "captioned", "needs": ["reel"], "from": "{{steps.reel.files}}",
  "action": { "do": "caption", "text": "{{input.request}}", "position": "bottom", "background": "#000000a0" } }
```

- `GET /v1/tasks/:id`: status (`queued`, `running`, `waiting`, `succeeded`, `failed`, `cancelled`), steps,
  output, files, cost so far.
- `GET /v1/tasks/:id/trace`: every step attempt, node, tokens, cost, rule decisions, approvals and who decided.
- `POST /v1/tasks/:id/cancel`: stops it and everything under it; money held for unfinished steps is released.
- `POST /v1/tasks/:id/resume` `{ "workflow": "saved" }`: carries on a failed or cancelled task where it stopped.
  Finished steps keep their results and cost nothing again; the failed step and everything after it run again;
  a failed sub-task resumes in place. `"saved"` (default) uses workflow edits made since it ran, so fix the cause
  first, then resume; `"original"` runs it as it was. Retries and the per-task call caps count afresh.
- `GET /v1/tasks`: what is running now across workspaces.
- `GET /v1/workspaces/:id/tasks`: every task still in progress plus the newest 50 finished ones (`limit` up to 100).
  For older finished tasks pass `before=<createdAt>|<id>` of the last one you have, and repeat until a page
  comes back shorter than `limit`.
- `GET /v1/workspaces/:id/tasks/totals?days=30`: how many of the workspace's tasks started in the last `days` days
  (1 to 365) are done, waiting, running or stopped, and `spentUsd` on them. Use it for totals; the task list is paged.
- `GET /v1/files/:id`: a file a step made (images, audio, video).

Poll every few seconds while running; a task waiting on a person will not move until someone answers.

## Share a task file

Only when the person asked to share it. Allow links once per workspace (needs `workspace:edit`), then make one:

```json
PUT /v1/workspaces/$WS/public-links
{ "enabled": true }

POST /v1/files/<file id from the task's steps[].files>/links
{ "expiresIn": "7d" }
```

returns `{ "id", "url", "expiresAt", "opens", ... }`; give the person `url`. `GET /v1/workspaces/$WS/links` lists
the links still open, `DELETE /v1/links/<id>` revokes one, and `{ "enabled": false }` revokes them all.

In a workflow, a step that posts a picture somewhere outside reads `{{steps.post.links}}` instead of `.files`.

## Keep workspace files in a cloud drive

Only when the person asked. They add the storage connection in Ubyss themselves (sign-ins and passwords are
theirs); then:

```json
GET /v1/workspaces/$WS/storage
PUT /v1/workspaces/$WS/storage
{ "connectionId": "<the storage connection's id>" }
```

`{ "connectionId": null }` sends new files back to the server. `GET` shows `usedBytes`, `limitBytes`, `place`
and the account's `space`. An organisation admin sets the limit with `PUT /v1/workspaces/$WS/storage/limit`
`{ "limitBytes": 10737418240 }` (null for the server's default).

## Find earlier work

```
GET /v1/search?q=heat%20pumps&limit=12
```

returns `{ tasks, workflows }` across every workspace the caller can see (add `workspaceId` to stay in one).
Each task has its workspace, status, date and a `snippet` from the result or brief, with matched words between
the characters U+0002 and U+0003. Words match from their start ("superm" finds "supermarkets"), titles also
match small typos, and the title counts more than the brief, which counts more than the result.

## Approvals and questions

`GET /v1/inbox` lists what waits on people: approvals and agents' questions, with the task and step (open items
and the last week). For the whole history read it a page at a time: `GET /v1/inbox?view=needs&limit=40`, then
`&before=<createdAt>|<id>` of the last item. Views are `needs` (open approvals and questions), `done`, `problems`
and `attention` (open asks and unread problems). `GET /v1/inbox/counts` counts each view; `POST /v1/inbox/read-all`
marks unread results and problems read (approvals and questions stay until answered).

```json
POST /v1/approvals/:approvalId
{ "decision": "approve", "note": "Looks right" }
```

A step whose approval a model decides shows `decider: { role, state, reason, decision }` in `GET /v1/tasks/:id`:
`deciding`, `unsure` (now in the inbox for people) or `decided`.

`decision` is `approve`, `reject` or `changes` (asks the steps the approval `revises` to run again with the
note as feedback). For an agent's question, `approve` with the answer as `note`. Needs the token scope
`approval:decide`; the trace then says the decision was made with that token.

## Budgets

```json
PATCH /v1/workspaces/$WS/budget
{ "taskUsd": 2, "monthUsd": 50 }
```

When the month is used up new tasks are refused; a step that does not fit in what is left of the task budget fails. Spend: `GET /v1/insights/usage?days=30` and the map,
`GET /v1/insights/map`.

## Rules (what tasks may use)

```json
PUT /v1/workspaces/$WS/policies
{ "connectionId": "<id>", "tool": "send_email", "effect": "ask" }
```

Let a model answer "Ask first" here, people only when it is unsure (`null` hands it back to people):

```json
PUT /v1/workspaces/$WS/permission-decider
{ "decider": { "role": "gatekeeper", "criteria": "Allow read-only lookups. Reject anything that posts, deletes or spends money.", "whenUnsure": "ask" } }
```

`effect`: `allow`, `ask` (an approval before each call), `deny`, or `default` (remove the rule). Leave `tool`
out to set the whole connection. Organisation-wide: `PUT /v1/org/policies` (needs `org:manage`).

## Triggers

```json
POST /v1/workspaces/$WS/triggers
{
  "name": "Monday trends",
  "kind": "schedule",
  "taskTypeId": "<id>",
  "schedule": { "mode": "daily", "at": "09:00", "timeZone": "Europe/London", "days": [1] },
  "brief": { "field": "robotics", "notes": "Week of {{date}}" }
}
```

- `schedule`: `{ "mode": "interval", "everyMinutes": 60 }` or `daily` as above (days 0 = Sunday), or `cron` as shown below.
- `kind: "webhook"`: the answer holds the trigger's address. Workspace editors can reveal it again. Briefs fill from
  `{{payload.field}}`.
- `kind: "event"`: give `connectionId` (a GitHub, feed or signed-webhook connection; list with
  `GET /v1/trigger-sources`), `eventTypes` (`["issues.opened"]`, `issues.*` works), optional
  `filter: { match: "all", conditions: [{ path: "data.label", op: "is", value: "bug" }] }`
  (ops: `is`, `is_not`, `contains`, `not_contains`, `starts_with`, `exists`, `not_exists`), and briefs from
  `{{event.data.field}}`. `options`: `onePerSubject`, `allowBots`, `maxPerHour`, `holdRepeats`.
- `POST …/triggers/:id/fire` starts one now; `…/test` (event triggers only) runs the filter and brief on the last or a sample event without starting; `…/events` lists what
  arrived, newest first, 50 at a time (`limit` up to 100, then `before=<receivedAt>|<id>` of the last event); `…/events/:eventId/replay` starts a task from a past event.
- A trigger runs as the person who made it. Making one needs `workspace:edit` and `task:run`.

## Channels (Slack, Telegram, email)

```json
POST /v1/workspaces/$WS/channels
{ "name": "Trends in #research", "connectionId": "<Slack, Telegram or email connection>", "address": "<channel id, chat id or address>",
  "sends": ["results", "approvals", "problems"], "taskTypeId": "<id, or null for notices only>", "whoCanStart": "linked" }
```

`whoCanStart: "anyone"` starts tasks as the person who added the channel, so it needs `task:run` too.
`PATCH …/channels/:channelId` (also `enabled`), `…/messages` for the log, `…/test` to send a test. People link their chat account with a one-time code (`link 123456`) from Settings. Results, approvals and
problems go to the channel; a message there starts a task and the answer comes back in its thread.

## Gateway (for an agent running inside a task)

An Agent step's outside agent gets a key good only for its own task while the step runs
(`UBYSS_GATEWAY_URL`, `UBYSS_GATEWAY_TOKEN` for command-line agents). `GET /v1/gateway/context` gives
the brief, finished outputs, money left and the tool and knowledge roles it may call; `POST /v1/gateway/call`
calls one, under the same rules, budget and trace.

## Budget plans (workspace beta)

Turn it on: `PATCH /v1/workspaces/$WS/budget { "plannerEnabled": true }` (needs `workspace:edit`). Then:

```json
POST /v1/workspaces/$WS/plan
{ "taskTypeId": "<id>", "brief": { "topic": "…" }, "budgetUsd": 2, "effort": null, "keep": ["draft"] }
```

Read `usualUsd`, `plannedUsd`, `floorUsd`, `fits` and `note`; each step's `usual`, `chosen` and `options`.
Tell the user what moved and why before starting. Start with the plan's moved steps:

```json
POST /v1/workspaces/$WS/tasks
{ "taskTypeId": "<id>", "brief": { … }, "plan": { "budgetUsd": 2, "steps": { "research": { "connectionId": "<id>", "model": "<model>", "effort": "low" } } } }
```

Only send steps whose `chosen` differs from `usual`. A step that should not move gets `keepModel: true` in the
workflow. Rate a finished text step: `PUT /v1/tasks/$TASK/steps/$STEP/rating { "requirements": 80, "grounding": null, "creativity": 70 }`.

## Gmail approvals

Use a signed-in personal `ubyss/gmail` connection. Choose the address returned by channel setup and `sends: ["approvals"]`. Leave the task type unset. The account owner replies directly with `okay` or `reject`. Never reply on their behalf. For a no-model test import `demo/pencil-test.ubyss.json`, link the channel before starting Compare two pencil packs, estimate with guess B, then run and check for waiting status and a sent approval. After approval the final step reports ₹4 in savings.

## Feedback and errors

Read what testers sent and the errors Ubyss caught (owners, `org:manage`): `GET /v1/feedback` (open ones),
`?kind=feedback` or `?kind=errors`, `?all=true` to include ones dealt with, paged with `before=<createdAt>|<id>`.
Mark one dealt with: `PATCH /v1/feedback/<id>` with `{"resolved": true}`. Send feedback the user dictated:
`POST /v1/feedback` with `{"message": "…"}`.

## Password reset links

Only when the user asks for a named member and the server has no email: `POST /v1/org/members/<userId>/password-reset`
returns `{url, expiresAt}` (single use, a day). Give the link to the user, not to the member.

## Connecting an agent by approval

For any client that cannot use the MCP server's `ubyss_connect`: `POST /v1/auth/device` with
`{"clientName": "My agent"}` returns `deviceCode`, `userCode` and `verificationUriComplete`. Show the user the
link and code; they approve on `/connect`. Every `interval` seconds, `POST /v1/auth/device/token` with
`{"deviceCode": "…"}` until `status` is `approved` (the answer holds `token`, once), `denied` or `expired`; on
`slow_down`, wait longer. Never call `POST /v1/device/<code>` yourself: approving is the user's act.

### Scheduling and callbacks

- POST /v1/workspaces/:id/triggers with `{"kind":"schedule","name":"Weekdays","taskTypeId":"<uuid>","brief":{"topic":"News"},"schedule":{"mode":"cron","expression":"0 9 * * 1-5","timeZone":"Europe/London"}}`.
- For a webhook use `{"kind":"webhook","name":"Orders","taskTypeId":"<uuid>","brief":{"topic":"{{payload.params.id}}"},"options":{"webhook":{"path":"orders/:id","method":"PUT","auth":"header","origin":"","respond":"step"}}}`. Editors can use GET /v1/workspaces/:id/triggers/:triggerId/address to reveal a new trigger's path and secret. Old hash-only links cannot be recovered. Auth choices are url, header (X-Ubyss-Key), basic (user ubyss), jwt (HS256 with exp, UTF-8 secret). The optional origin is an exact browser origin. Send a raw supported media file or PDF up to 256 KB for payload.file. Reply modes are accepted, done and step. After 15 seconds a pending task returns a 202 receipt.
- POST /v1/tasks/:id/waits/:stepId with the authenticated JSON callback body. Use the attempt ID in task detail.
- POST /v1/workspaces/:id/store/memory with `{"operation":"set","key":"cursor","value":42}`. Read the table with GET /v1/workspaces/:id/store/memory or send operation delete with the same key.
- PATCH /v1/connections/:id with `{"callsPerMinute":60}` or null for unlimited.
