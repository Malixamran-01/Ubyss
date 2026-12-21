# Ubyss API reference

Generated from the server by `npm run skill:update`; do not edit by hand. Every route, who may call it, and the
comment written above it in the source. Send `Authorization: Bearer <token>` (an access token from
Settings > Access tokens). Its scopes are the permissions shown here; workspace routes also check the person's
role in that workspace. Errors are RFC 9457 problem JSON: `{ title, detail, status }`.

## /v1/approvals

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/approvals/:id` | signed in, `approval:decide`, in that workspace |  |

## /v1/audit

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/audit` | signed in, `org:manage` | The audit trail names people and what they did across the organisation, so only its managers read it. |

## /v1/auth

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/auth/device` | anyone | An agent (such as the Ubyss plugin) asks to connect; a person approves the code it shows on /connect (RFC 8628). |
| POST | `/v1/auth/device/token` | anyone | The agent asks whether its code was approved; the token is given once. status is pending, slow_down, denied, expired or approved. |
| GET | `/v1/auth/invites/:token` | anyone |  |
| POST | `/v1/auth/invites/:token/accept` | anyone |  |
| POST | `/v1/auth/mfa` | anyone |  |
| GET | `/v1/auth/oidc/:provider/callback` | anyone |  |
| GET | `/v1/auth/oidc/:provider/start` | anyone | Outside identity providers. Errors come back to the sign-in page as a message. |
| POST | `/v1/auth/passkey` | anyone |  |
| POST | `/v1/auth/passkey/options` | anyone | Passwordless sign-in with a passkey (ACC-002). |
| POST | `/v1/auth/password-reset` | anyone | Emails a single-use link to choose a new password. Answers the same whether or not the address has an account. |
| GET | `/v1/auth/password-reset/:token` | anyone | Whether a password reset link still works, and whose password it sets. |
| POST | `/v1/auth/password-reset/:token` | anyone | Sets a new password from a reset link, then signs the person out everywhere. |
| POST | `/v1/auth/saml/acs` | anyone |  |
| GET | `/v1/auth/saml/metadata` | anyone |  |
| GET | `/v1/auth/saml/start` | anyone |  |
| POST | `/v1/auth/setup` | anyone |  |
| POST | `/v1/auth/sign-in` | anyone |  |
| POST | `/v1/auth/sign-out` | anyone |  |
| GET | `/v1/auth/state` | anyone |  |
| POST | `/v1/auth/switch-org` | signed in |  |

## /v1/bridge

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/bridge/claim` | signed in | Entering a device's code: any signed-in member may pair their own computer. |
| GET | `/v1/bridge/connect` | anyone |  |
| GET | `/v1/bridge/package` | signed in |  |
| POST | `/v1/bridge/pairings` | anyone |  |
| GET | `/v1/bridge/pairings/:id` | anyone |  |
| POST | `/v1/bridge/pairings/:id/confirm` | anyone |  |
| GET | `/v1/bridge/ubyss-bridge.tgz` | anyone |  |

## /v1/call-targets

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/call-targets` | signed in, `workspace:read` |  |

## /v1/channel-connections

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/channel-connections/:connectionId` | signed in | A chat connection: how it receives and who is linked. Any member may link themselves; only managers see the webhook address. |
| DELETE | `/v1/channel-connections/:connectionId/link` | signed in |  |
| POST | `/v1/channel-connections/:connectionId/link-code` | signed in |  |
| POST | `/v1/channel-connections/:connectionId/register` | signed in, `connection:manage` |  |

## /v1/connections

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/connections` | signed in, `connection:read` |  |
| POST | `/v1/connections` | signed in, `connection:manage` |  |
| GET | `/v1/connections/:id` | signed in, `connection:read` |  |
| PATCH | `/v1/connections/:id` | signed in, `connection:manage` |  |
| DELETE | `/v1/connections/:id` | signed in, `connection:manage` |  |
| POST | `/v1/connections/:id/disable` | signed in, `connection:manage` |  |
| POST | `/v1/connections/:id/enable` | signed in, `connection:manage` |  |
| GET | `/v1/connections/:id/models` | signed in, `connection:read` |  |
| POST | `/v1/connections/:id/oauth` | signed in, `connection:manage` | OAuth sign-in for a connection: the app opens the address in a window; the service sends the person back here. |
| GET | `/v1/connections/:id/skills` | signed in, `connection:read` |  |
| GET | `/v1/connections/:id/sources` | signed in, `connection:read` |  |
| POST | `/v1/connections/:id/test` | signed in, `connection:manage` |  |
| GET | `/v1/connections/:id/tools` | signed in, `connection:read` |  |
| GET | `/v1/connections/:id/workflows` | signed in, `connection:read` |  |

## /v1/device

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/device/:code` | signed in | What a code from an agent asks to do, for the approval page. |
| POST | `/v1/device/:code` | signed in | Allow a code from an agent (with the scopes kept) or turn it down. Only from a signed-in browser. |

## /v1/devices

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/devices` | signed in |  |
| DELETE | `/v1/devices/:id` | signed in |  |

## /v1/feedback

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/feedback` | signed in, `org:manage` | Feedback and errors, newest first; open ones unless all=true. kind is feedback or errors. |
| POST | `/v1/feedback` | signed in | Send feedback from the app; owners read it in Settings. |
| PATCH | `/v1/feedback/:feedbackId` | signed in, `org:manage` | Mark feedback or an error as dealt with, or open again. |
| POST | `/v1/feedback/errors` | signed in | An error the app caught in the browser. Repeats of one error count on one entry. |

## /v1/files

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/files/:id` | signed in, `workspace:read`, in that workspace |  |
| GET | `/v1/files/:id/links` | signed in, `workspace:read`, in that workspace | The public links to one file that still work. |
| POST | `/v1/files/:id/links` | signed in, `task:run`, in that workspace | Make a public link to a task file: anyone with the address can open it until it ends (expiresIn 1h, 1d, 7d or 30d) or is revoked. The workspace must allow public links. |

## /v1/gateway

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/gateway/call` | anyone |  |
| GET | `/v1/gateway/context` | anyone |  |

## /v1/health

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/health` | anyone | Health: answers 503 when the database does not, so a load balancer stops sending work here. |

## /v1/hooks

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/hooks/channels/:connectionId/:token` | anyone |  |
| POST | `/v1/hooks/events/:connectionId/:token` | anyone | What another system sends to start event triggers (GitHub, a signed webhook). Same rules: raw body, the module checks the sender's signature, and the events are kept before anything starts. |
| POST | `/v1/hooks/runs/:token` | anyone |  |
| OPTIONS | `/v1/hooks/triggers/:token` | anyone |  |
| GET | `/v1/hooks/triggers/:token` | anyone |  |
| POST | `/v1/hooks/triggers/:token` | anyone |  |
| PUT | `/v1/hooks/triggers/:token` | anyone |  |
| PATCH | `/v1/hooks/triggers/:token` | anyone |  |
| DELETE | `/v1/hooks/triggers/:token` | anyone |  |
| OPTIONS | `/v1/hooks/triggers/:token/*` | anyone |  |
| GET | `/v1/hooks/triggers/:token/*` | anyone |  |
| POST | `/v1/hooks/triggers/:token/*` | anyone |  |
| PUT | `/v1/hooks/triggers/:token/*` | anyone |  |
| PATCH | `/v1/hooks/triggers/:token/*` | anyone |  |
| DELETE | `/v1/hooks/triggers/:token/*` | anyone |  |

## /v1/inbox

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/inbox` | signed in | Your inbox, newest first. Without `limit`: open items and the last week. With `limit`: one page of a view (needs, done, problems, attention) from `before`. |
| POST | `/v1/inbox/:id/read` | signed in |  |
| GET | `/v1/inbox/counts` | signed in | How many items each inbox view holds, over all time, optionally in one workspace. |
| POST | `/v1/inbox/read-all` | signed in | Marks every unread result, problem and budget note read (approvals and questions stay until answered). |

## /v1/insights

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/insights/map` | signed in, `workspace:read` |  |
| GET | `/v1/insights/map/tasks` | signed in, `workspace:read` | The tasks behind one line of the map. |
| GET | `/v1/insights/usage` | signed in, `workspace:read` |  |

## /v1/links

| Method | Path | Who may call | What it does |
|---|---|---|---|
| DELETE | `/v1/links/:id` | signed in, `task:run`, in that workspace | Revoke a public link: it stops working at once. |

## /v1/local

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/local/ollama` | signed in, `connection:manage` |  |
| POST | `/v1/local/ollama/start` | signed in, `connection:manage` |  |

## /v1/logos

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/logos/:kind/:value` | anyone |  |

## /v1/me

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/me` | signed in |  |
| PATCH | `/v1/me` | signed in |  |
| GET | `/v1/me/notifications` | signed in |  |
| PATCH | `/v1/me/notifications` | signed in |  |
| POST | `/v1/me/notifications/test` | signed in |  |
| PUT | `/v1/me/notifications/workspaces/:id` | signed in, `workspace:read`, in that workspace |  |
| POST | `/v1/me/passkeys` | signed in |  |
| PATCH | `/v1/me/passkeys/:id` | signed in |  |
| DELETE | `/v1/me/passkeys/:id` | signed in |  |
| POST | `/v1/me/passkeys/options` | signed in |  |
| POST | `/v1/me/password` | signed in |  |
| POST | `/v1/me/push-subscriptions` | signed in |  |
| DELETE | `/v1/me/push-subscriptions/:id` | signed in |  |
| POST | `/v1/me/push-subscriptions/remove` | signed in |  |
| POST | `/v1/me/recovery-codes` | signed in |  |
| GET | `/v1/me/security` | signed in |  |
| POST | `/v1/me/totp/disable` | signed in |  |
| POST | `/v1/me/totp/enable` | signed in |  |
| POST | `/v1/me/totp/setup` | signed in |  |

## /v1/model-catalog

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/model-catalog` | signed in, `connection:read` | Search the model catalog: prices per 1M tokens, context and output limits, and abilities, from LiteLLM and OpenRouter. |
| POST | `/v1/model-catalog/refresh` | signed in, `org:manage` | Refresh the model catalog's prices now instead of waiting for the daily refresh. |

## /v1/modules

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/modules` | signed in |  |
| POST | `/v1/modules/inspect` | signed in, `org:manage` | Shows what the file declares. Installs nothing. |
| POST | `/v1/modules/install` | signed in, `org:manage` |  |
| GET | `/v1/modules/uploads` | signed in, `connection:read` |  |
| DELETE | `/v1/modules/uploads/:publisher/:name` | signed in, `org:manage` |  |

## /v1/oauth

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/oauth/callback` | anyone |  |

## /v1/org

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/org/invites` | signed in, `member:manage` |  |
| POST | `/v1/org/invites` | signed in, `member:manage` |  |
| DELETE | `/v1/org/invites/:id` | signed in, `member:manage` |  |
| GET | `/v1/org/members` | signed in |  |
| PATCH | `/v1/org/members/:userId` | signed in, `member:manage` |  |
| DELETE | `/v1/org/members/:userId` | signed in, `member:manage` |  |
| POST | `/v1/org/members/:userId/password-reset` | signed in, `member:manage` | A link a member can use once to choose a new password, for an owner to hand over (no email needed). |
| GET | `/v1/org/policies` | signed in, `connection:read` |  |
| PUT | `/v1/org/policies` | signed in, `org:manage` |  |
| GET | `/v1/org/sso` | signed in, `org:manage` | Owners see how single sign-on is set up, to hand the right values to the IdP. |

## /v1/orgs

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/orgs` | signed in |  |

## /v1/plugins

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/plugins` | signed in, `connection:read` | The catalogue: featured services and your organisation's own, and the MCP registry searched live. |
| POST | `/v1/plugins` | signed in, `connection:manage` |  |
| DELETE | `/v1/plugins/:id` | signed in, `connection:manage` |  |
| GET | `/v1/plugins/meta` | signed in, `connection:read` |  |
| GET | `/v1/plugins/resolve` | signed in, `connection:read` |  |
| POST | `/v1/plugins/review` | signed in, `org:manage` |  |

## /v1/realtime

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/realtime` | signed in |  |

## /v1/search

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/search` | signed in, `workspace:read` | Search tasks (title, brief and result) and workflows across every workspace you can see, best match first. |

## /v1/speech

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/speech/local` | signed in, `connection:read` | Whether on-device speech (Whisper Small) is on this server, its size, and a download in progress. |
| POST | `/v1/speech/local` | signed in, `org:manage` | Download on-device speech into the server's data folder (owners; needs internet, about 250 MB). Answers at once; read progress from GET. |
| DELETE | `/v1/speech/local` | signed in, `org:manage` | Stop a download and delete the downloaded on-device speech model (owners). |
| GET | `/v1/speech/models` | signed in, `connection:read` |  |
| POST | `/v1/speech/transcribe` | signed in, `connection:read` |  |

## /v1/tasks

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/tasks` | signed in, `workspace:read` |  |
| GET | `/v1/tasks/:id` | signed in, `workspace:read`, in that workspace |  |
| POST | `/v1/tasks/:id/cancel` | signed in, `task:run`, in that workspace |  |
| POST | `/v1/tasks/:id/resume` | signed in, `task:run`, in that workspace | Resume a failed or cancelled task where it stopped: finished steps keep their results, the rest runs again. |
| PUT | `/v1/tasks/:id/steps/:stepId/rating` | signed in, `task:run`, in that workspace | Save or replace your quality rating for a completed text step. |
| GET | `/v1/tasks/:id/trace` | signed in, `workspace:read`, in that workspace | One trace for the whole tree the task belongs to: sub-tasks and every outside system (MESH-009). |
| POST | `/v1/tasks/:id/waits/:stepId` | signed in, `task:run`, in that workspace | Release a webhook wait once using the task and step attempt IDs. |

## /v1/templates

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/templates` | signed in |  |

## /v1/tokens

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/tokens` | signed in |  |
| POST | `/v1/tokens` | signed in |  |
| DELETE | `/v1/tokens/:id` | signed in |  |

## /v1/trigger-sources

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/trigger-sources` | signed in | Connections that send events, and pointing one at Ubyss. |
| POST | `/v1/trigger-sources/:connectionId/register` | signed in, `connection:manage` |  |

## /v1/variables

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/variables` | signed in, `workspace:edit` | The organisation's variables, read in workflows as {{vars.key}}; secrets come back without their value. |
| PUT | `/v1/variables/:key` | signed in, `org:manage` | Add or change an organisation variable. An empty value keeps a secret's sealed value. |
| DELETE | `/v1/variables/:key` | signed in, `org:manage` | Remove an organisation variable; workflows that read it are refused when next saved. |

## /v1/workspaces

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/workspaces` | signed in, `workspace:read` |  |
| POST | `/v1/workspaces` | signed in, `workspace:edit` |  |
| GET | `/v1/workspaces/:id` | signed in, `workspace:read`, in that workspace |  |
| PATCH | `/v1/workspaces/:id` | signed in, `workspace:edit`, in that workspace |  |
| DELETE | `/v1/workspaces/:id` | signed in, `workspace:edit`, in that workspace |  |
| GET | `/v1/workspaces/:id/avatar/:revision` | signed in, `workspace:read`, in that workspace |  |
| PATCH | `/v1/workspaces/:id/budget` | signed in, `workspace:edit`, in that workspace |  |
| GET | `/v1/workspaces/:id/channels` | signed in, `workspace:read`, in that workspace |  |
| POST | `/v1/workspaces/:id/channels` | signed in, `workspace:edit`, in that workspace |  |
| PATCH | `/v1/workspaces/:id/channels/:channelId` | signed in, `workspace:edit`, in that workspace |  |
| DELETE | `/v1/workspaces/:id/channels/:channelId` | signed in, `workspace:edit`, in that workspace |  |
| GET | `/v1/workspaces/:id/channels/:channelId/messages` | signed in, `workspace:read`, in that workspace |  |
| POST | `/v1/workspaces/:id/channels/:channelId/test` | signed in, `workspace:edit`, in that workspace |  |
| POST | `/v1/workspaces/:id/code/try` | signed in, `workspace:edit`, in that workspace | Run a code step's code on sample data, in the task sandbox, without starting a task. Nothing is saved. |
| POST | `/v1/workspaces/:id/estimate` | signed in, `workspace:read`, in that workspace |  |
| GET | `/v1/workspaces/:id/export` | signed in, `workspace:edit`, in that workspace |  |
| POST | `/v1/workspaces/:id/files` | signed in, `task:run`, in that workspace | Upload a file for a brief's file field: the raw bytes as the body, its type as Content-Type, ?name= its file name. At most 50 MB. |
| GET | `/v1/workspaces/:id/links` | signed in, `workspace:read`, in that workspace | Every public link in a workspace that still works, newest first, with how often each was opened. |
| GET | `/v1/workspaces/:id/members` | signed in, `workspace:read`, in that workspace |  |
| PUT | `/v1/workspaces/:id/members/:userId` | signed in, `member:manage` |  |
| PUT | `/v1/workspaces/:id/permission-decider` | signed in, `workspace:edit`, in that workspace | Choose who answers "Ask first" rules in a workspace: a model role with criteria, or null for people. |
| POST | `/v1/workspaces/:id/plan` | signed in, `workspace:read`, in that workspace | Plan a task's spend: expected cost per model step, the total at each effort, and the cheaper models or lower effort that fit a budget. |
| GET | `/v1/workspaces/:id/policies` | signed in, `workspace:read`, in that workspace |  |
| PUT | `/v1/workspaces/:id/policies` | signed in, `workspace:edit`, in that workspace |  |
| PUT | `/v1/workspaces/:id/public-links` | signed in, `workspace:edit`, in that workspace | Allow or stop public links in a workspace. Turning them off revokes every link it has. |
| POST | `/v1/workspaces/:id/roles` | signed in, `workspace:edit`, in that workspace |  |
| PUT | `/v1/workspaces/:id/roles/:roleKey` | signed in, `workspace:edit`, in that workspace |  |
| PATCH | `/v1/workspaces/:id/roles/:roleKey` | signed in, `workspace:edit`, in that workspace |  |
| DELETE | `/v1/workspaces/:id/roles/:roleKey` | signed in, `workspace:edit`, in that workspace |  |
| GET | `/v1/workspaces/:id/storage` | signed in, `workspace:read`, in that workspace | A workspace's file storage: bytes used and its limit, where new files go (the server or a storage connection), and space left on that account. |
| PUT | `/v1/workspaces/:id/storage` | signed in, `workspace:edit`, in that workspace | Send a workspace's new files to a storage connection (connectionId), or back to the server (null). Ubyss writes, reads and deletes a test file first. Files already kept stay where they are. |
| PUT | `/v1/workspaces/:id/storage/limit` | signed in, `org:manage` | Set a workspace's storage limit in bytes (1 MB to 1 TB), or null for the server's default. Organisation admins only. |
| GET | `/v1/workspaces/:id/store/:table` | signed in, `workspace:edit`, in that workspace | Read the records in one workspace table. |
| POST | `/v1/workspaces/:id/store/:table` | signed in, `workspace:edit`, in that workspace | Write or delete a workspace record. |
| POST | `/v1/workspaces/:id/task-types` | signed in, `workspace:edit`, in that workspace |  |
| PUT | `/v1/workspaces/:id/task-types/:key` | signed in, `workspace:edit`, in that workspace |  |
| DELETE | `/v1/workspaces/:id/task-types/:key` | signed in, `workspace:edit`, in that workspace |  |
| GET | `/v1/workspaces/:id/task-types/:key/sample` | signed in, `workspace:edit`, in that workspace | Sample data for trying a code step: the brief and step outputs of the task type's latest task. |
| GET | `/v1/workspaces/:id/tasks` | signed in, `workspace:read`, in that workspace | A workspace's tasks: every one in progress plus the newest finished ones; `before` (a cursor) pages back through older finished tasks. |
| POST | `/v1/workspaces/:id/tasks` | signed in, `task:run`, in that workspace |  |
| GET | `/v1/workspaces/:id/tasks/totals` | signed in, `workspace:read`, in that workspace | How many of a workspace's tasks started in the last `days` days (default 30) are done, waiting, running or stopped, and what they cost. |
| GET | `/v1/workspaces/:id/triggers` | signed in, `workspace:read`, in that workspace |  |
| POST | `/v1/workspaces/:id/triggers` | signed in, `workspace:edit`, in that workspace |  |
| PATCH | `/v1/workspaces/:id/triggers/:triggerId` | signed in, `workspace:edit`, in that workspace |  |
| DELETE | `/v1/workspaces/:id/triggers/:triggerId` | signed in, `workspace:edit`, in that workspace |  |
| GET | `/v1/workspaces/:id/triggers/:triggerId/address` | signed in, `workspace:edit`, in that workspace | Reveal a webhook address and its signing credential to a workspace editor. |
| GET | `/v1/workspaces/:id/triggers/:triggerId/events` | signed in, `workspace:read`, in that workspace | What each kept event did for a trigger (newest first; `limit` and `before`, a cursor, page back), a dry run with the latest event or the sample, and starting one again. |
| POST | `/v1/workspaces/:id/triggers/:triggerId/events/:eventId/replay` | signed in, `task:run`, in that workspace |  |
| POST | `/v1/workspaces/:id/triggers/:triggerId/fire` | signed in, `task:run`, in that workspace |  |
| POST | `/v1/workspaces/:id/triggers/:triggerId/test` | signed in, `workspace:read`, in that workspace |  |
| GET | `/v1/workspaces/:id/variables` | signed in, `workspace:edit`, in that workspace | A workspace's variables, then the organisation's ones it can read; secrets come back without their value. |
| PUT | `/v1/workspaces/:id/variables/:key` | signed in, `workspace:edit`, in that workspace | Add or change a workspace variable; it wins over an organisation variable of the same name in this workspace. |
| DELETE | `/v1/workspaces/:id/variables/:key` | signed in, `workspace:edit`, in that workspace | Remove a workspace variable. |
| POST | `/v1/workspaces/compose` | signed in, `workspace:edit` | Preview what the guided builder would make (WS-001); creates nothing. |
