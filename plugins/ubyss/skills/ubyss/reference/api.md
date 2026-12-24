# Ubyss API reference

Generated from the server by `npm run skill:update`; do not edit by hand. Every route, who may call it, and the
comment written above it in the source. Send `Authorization: Bearer <token>` (an access token from
Settings > Access tokens). Its scopes are the permissions shown here; workspace routes also check the person's
role in that workspace. Errors are RFC 9457 problem JSON: `{ title, detail, status }`.

## /v1/approvals

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/approvals/:id` | signed in, `approval:decide`, in that workspace |  |

## /v1/asks

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/asks/:token` | anyone | A question from an ask step, by its link. The link is the permission. |
| POST | `/v1/asks/:token` | anyone | Answer a question from an ask step: { answer } in words or a choice, or { answers } for fields. Works once. |

## /v1/audit

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/audit` | signed in, `org:manage` | The audit trail names people and what they did across the organisation, so only its managers read it. |

## /v1/auth

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/auth/device` | anyone | An agent (such as the Ubyss plugin) asks to connect; a person approves the code it shows on /connect (RFC 8628). |
| POST | `/v1/auth/device/token` | anyone | The agent asks whether its code was approved; the token is given once. status is pending, slow_down, denied, expired or approved. A phone that scanned its pairing code asks the same way, and may add its name. |
| GET | `/v1/auth/embed` | anyone | Sign in a person a product that embeds Ubyss vouches for: ?token= (a JWT signed with UBYSS_EMBED_SECRET) and ?to= (a path). |
| POST | `/v1/auth/embed` | anyone | The same embedded sign-in as a form POST with token and to, so the token stays out of addresses and logs. |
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
| POST | `/v1/auth/signup` | anyone | Create an independent Cloud organisation with a verified email. |
| POST | `/v1/auth/signup/code` | anyone | Request a verification code for Cloud registration or an email-bound invitation. |
| GET | `/v1/auth/state` | anyone |  |
| POST | `/v1/auth/switch-org` | signed in |  |

## /v1/billing

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/billing/paddle` | anyone | Accept an authenticated Paddle event for asynchronous reconciliation. |

## /v1/brand

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/brand` | anyone | The name, logo and accent this server shows, before anyone signs in. |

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

## /v1/chats

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/chats/:token` | anyone | A chat's title and greeting, by its address. |
| POST | `/v1/chats/:token/sessions` | anyone | Start a conversation in a chat: returns its id and a secret, shown once. |
| GET | `/v1/chats/:token/sessions/:sessionId/messages` | anyone | A conversation's messages, with replies filled in as their tasks finish. |
| POST | `/v1/chats/:token/sessions/:sessionId/messages` | anyone | Write in a conversation: { text }. The reply arrives later, pending until then. |
| GET | `/v1/chats/:token/sessions/:sessionId/stream` | anyone | Follow a conversation as server-sent events: a "messages" event on each change, "idle" once no reply is pending. |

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
| GET | `/v1/connections/:id/sharing` | signed in, `connection:read` | Who may use and change a connection: everyone in the organisation, or the people and workspaces it is shared with. |
| PUT | `/v1/connections/:id/sharing` | signed in, `connection:manage` | Open a connection to the organisation, or restrict it to people and workspaces, to use or to edit. |
| GET | `/v1/connections/:id/skills` | signed in, `connection:read` |  |
| GET | `/v1/connections/:id/sources` | signed in, `connection:read` |  |
| POST | `/v1/connections/:id/test` | signed in, `connection:manage` |  |
| GET | `/v1/connections/:id/tools` | signed in, `connection:read` |  |
| POST | `/v1/connections/:id/tools/:tool/options` | signed in, `connection:read` | Live choices for a tool's typed field, given the values chosen so far: { field, values }. |
| GET | `/v1/connections/:id/workflows` | signed in, `connection:read` |  |

## /v1/credentials

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/credentials` | signed in, `connection:read` | Saved credentials of the organisation: names, kinds, where they may be sent and which connections use them. Never their values. |
| POST | `/v1/credentials` | signed in, `connection:manage` | Save a credential: { name, kind: key\|basic\|header\|oauth-app, service?, values, allowedHosts? }. Secret parts are encrypted. |
| GET | `/v1/credentials/:id` | signed in, `connection:read` | One saved credential, without its secret values. |
| PATCH | `/v1/credentials/:id` | signed in, `connection:manage` | Rename, rotate (only the parts given change) or limit where a credential may be sent. Connections using it pick it up at once. |
| DELETE | `/v1/credentials/:id` | signed in, `connection:manage` | Delete a saved credential. Refused while a connection uses it. |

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

## /v1/forms

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/forms/:token` | anyone | A hosted form: its title, intro and fields. The address is the permission. |
| POST | `/v1/forms/:token` | anyone | Send a hosted form's answers; a task starts from them. Answers are checked like any brief. |
| POST | `/v1/forms/:token/files` | anyone | A file for a hosted form's file field: the raw bytes as the body, its type as Content-Type, ?name= its file name. |

## /v1/gateway

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/gateway/call` | anyone |  |
| GET | `/v1/gateway/context` | anyone |  |

## /v1/git

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/git/pull` | signed in, `org:manage` | Bring the branch's workspaces and task types into this instance. |
| POST | `/v1/git/push` | signed in, `org:manage` | Commit this instance's workspaces and task types and push them to the branch. |
| GET | `/v1/git/settings` | signed in, `org:manage` | The Git repository the organisation's workspaces are kept in, and whether this instance is read-only. |
| PUT | `/v1/git/settings` | signed in, `org:manage` | Set the repository, branch, token, author, and whether task types here change only through Git. |
| GET | `/v1/git/status` | signed in, `org:manage` | What pushing and pulling would change, and files changed on both sides. |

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
| GET | `/v1/insights/task-types` | signed in, `workspace:read` | Runs, failure rate, run time and time saved per task type over 7, 30 or 90 days. |
| GET | `/v1/insights/usage` | signed in, `workspace:read` |  |

## /v1/links

| Method | Path | Who may call | What it does |
|---|---|---|---|
| DELETE | `/v1/links/:id` | signed in, `task:run`, in that workspace | Revoke a public link: it stops working at once. |

## /v1/live

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/live` | anyone | Check that the process responds without depending on PostgreSQL. |

## /v1/local

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/local/ollama` | signed in, `connection:manage` |  |
| POST | `/v1/local/ollama/start` | signed in, `connection:manage` |  |

## /v1/log-streams

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/log-streams` | signed in, `org:manage` | The organisation's log streams: where its audit trail and task outcomes are sent. |
| POST | `/v1/log-streams` | signed in, `org:manage` | Add a log stream: a webhook, a syslog server or a Sentry project. It sends what happens from now on. |
| PATCH | `/v1/log-streams/:id` | signed in, `org:manage` | Change a log stream: its name, what it sends, where, its secret, or turn it off. |
| DELETE | `/v1/log-streams/:id` | signed in, `org:manage` | Delete a log stream and its secret. |
| POST | `/v1/log-streams/:id/test` | signed in, `org:manage` | Send one test event to a log stream now, and say whether it arrived. |

## /v1/logos

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/logos/:kind/:value` | anyone |  |

## /v1/marketplace

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/marketplace` | signed in, `connection:read` | The marketplace's reviewed modules, from its signed list, with what is installed here. |
| POST | `/v1/marketplace/:publisher/:name/inspect` | signed in, `org:manage` | What a listed module declares, fetched and checked against its pinned hash. Installs nothing. |
| POST | `/v1/marketplace/:publisher/:name/install` | signed in, `org:manage` | Install a listed module: its hash and manifest must match the signed list. |

## /v1/mcp

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/mcp/:id` | anyone | MCP has no stream to open here: every answer comes back on its POST. |
| POST | `/v1/mcp/:id` | signed in | MCP (Streamable HTTP, stateless): the workspace's offered task types as tools. Send an access token as a bearer. |
| POST | `/v1/mcp/:id/:key` | signed in | MCP for one task type: only that tool, and get_task. |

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
| GET | `/v1/org/billing` | signed in, `org:manage` | Read subscription status for the signed-in organisation owner. |
| POST | `/v1/org/billing` | signed in, `org:manage` | Start checkout, review a quote or manage this organisation's subscription. |
| GET | `/v1/org/invites` | signed in, `member:manage` |  |
| POST | `/v1/org/invites` | signed in, `member:manage` |  |
| DELETE | `/v1/org/invites/:id` | signed in, `member:manage` |  |
| GET | `/v1/org/members` | signed in |  |
| PATCH | `/v1/org/members/:userId` | signed in, `member:manage` |  |
| DELETE | `/v1/org/members/:userId` | signed in, `member:manage` |  |
| POST | `/v1/org/members/:userId/password-reset` | signed in, `member:manage` | A link a member can use once to choose a new password, for an owner to hand over (no email needed). |
| GET | `/v1/org/operations` | signed in, `org:manage` | Inspect production task outcomes and issues for the current organisation. |
| GET | `/v1/org/plan` | signed in, `org:manage` | Read the current organisation's edition, effective allowances and measured usage. |
| POST | `/v1/org/plan/reconcile` | signed in, `org:manage` | Restore missing admissions in the current usage period without duplicating recorded runs. |
| GET | `/v1/org/policies` | signed in, `connection:read` |  |
| PUT | `/v1/org/policies` | signed in, `org:manage` |  |
| GET | `/v1/org/run-limit` | signed in | The organisation's limit on tasks running at once, with how many run and wait now. |
| PUT | `/v1/org/run-limit` | signed in, `org:manage` | Set the organisation's limit on tasks running at once; null removes it. Tasks over it wait in the queue. |
| GET | `/v1/org/sso` | signed in, `org:manage` | Owners see how single sign-on is set up, to hand the right values to the IdP. |

## /v1/orgs

| Method | Path | Who may call | What it does |
|---|---|---|---|
| POST | `/v1/orgs` | signed in |  |

## /v1/phones

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/phones` | signed in | How phones reach this Ubyss: directly at its https address, or through remote access on this computer. |
| POST | `/v1/phones/pairings` | signed in | Make a code that pairs one phone as you. It works once, for ten minutes, and gives the phone its own access token. |
| PUT | `/v1/phones/remote` | signed in, `org:manage` | Turn remote access on or off for this computer. Off drops every phone connection at once; pairings are kept. |

## /v1/plugins

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/plugins` | signed in, `connection:read` | The catalogue: featured services and your organisation's own, and the MCP registry searched live. |
| POST | `/v1/plugins` | signed in, `connection:manage` |  |
| DELETE | `/v1/plugins/:id` | signed in, `connection:manage` |  |
| GET | `/v1/plugins/meta` | signed in, `connection:read` |  |
| GET | `/v1/plugins/resolve` | signed in, `connection:read` |  |
| POST | `/v1/plugins/review` | signed in, `org:manage` |  |

## /v1/ready

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/ready` | anyone | Check that the process can reach the migrated database. |

## /v1/realtime

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/realtime` | signed in |  |

## /v1/search

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/search` | signed in, `workspace:read` | Search tasks (title, brief and result) and workflows across every workspace you can see, best match first. |

## /v1/secret-stores

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/secret-stores` | signed in, `connection:manage` | Outside secret stores the organisation reads keys from; editors see them to point connections at them. |
| POST | `/v1/secret-stores` | signed in, `org:manage` | Add a secret store: HashiCorp Vault, AWS Secrets Manager, Azure Key Vault, Google Cloud Secret Manager, Infisical or 1Password Connect. |
| PATCH | `/v1/secret-stores/:id` | signed in, `org:manage` | Change a secret store's name, settings or sign-in secret. |
| DELETE | `/v1/secret-stores/:id` | signed in, `org:manage` | Delete a secret store that nothing reads from. |
| POST | `/v1/secret-stores/:id/names` | signed in, `connection:manage` | Sign in to a secret store and list the names it holds: tests the settings and fills the picker. |

## /v1/security

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/security/check` | signed in, `org:manage` | The security check: risky connections, open webhooks, wide tokens, unused credentials and the server's settings. |

## /v1/speech

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/speech/local` | signed in, `connection:read` | Whether on-device speech (Whisper Small) is on this server, its size, and a download in progress. |
| POST | `/v1/speech/local` | signed in, `org:manage` | Download on-device speech into the server's data folder (owners; needs internet, about 250 MB). Answers at once; read progress from GET. |
| DELETE | `/v1/speech/local` | signed in, `org:manage` | Stop a download and delete the downloaded on-device speech model (owners). |
| GET | `/v1/speech/models` | signed in, `connection:read` |  |
| POST | `/v1/speech/transcribe` | signed in, `connection:read` |  |

## /v1/starter

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/starter` | signed in, `connection:read` | The organisation's starter allowance: what it may spend on the server's starter connections, and what is left. |

## /v1/task-type-gallery

| Method | Path | Who may call | What it does |
|---|---|---|---|
| GET | `/v1/task-type-gallery` | signed in, `workspace:read` | The template gallery: task type files shipped with the server, to add to a workspace in one click. |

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
| POST | `/v1/workspaces/:id/assistant/draft` | signed in, `workspace:edit`, in that workspace |  |
| POST | `/v1/workspaces/:id/assistant/explain` | signed in, `workspace:edit`, in that workspace | The editor assistant explains why a step of a task failed, with a corrected step when the cause is in the step. |
| GET | `/v1/workspaces/:id/avatar/:revision` | signed in, `workspace:read`, in that workspace |  |
| PATCH | `/v1/workspaces/:id/budget` | signed in, `workspace:edit`, in that workspace |  |
| GET | `/v1/workspaces/:id/channels` | signed in, `workspace:read`, in that workspace |  |
| POST | `/v1/workspaces/:id/channels` | signed in, `workspace:edit`, in that workspace |  |
| PATCH | `/v1/workspaces/:id/channels/:channelId` | signed in, `workspace:edit`, in that workspace |  |
| DELETE | `/v1/workspaces/:id/channels/:channelId` | signed in, `workspace:edit`, in that workspace |  |
| GET | `/v1/workspaces/:id/channels/:channelId/messages` | signed in, `workspace:read`, in that workspace |  |
| POST | `/v1/workspaces/:id/channels/:channelId/test` | signed in, `workspace:edit`, in that workspace |  |
| POST | `/v1/workspaces/:id/code/try` | signed in, `workspace:edit`, in that workspace | Run a code step's code on sample data, in the task sandbox, without starting a task. Nothing is saved. |
| GET | `/v1/workspaces/:id/collections` | signed in, `workspace:read`, in that workspace | The vector collections of a workspace, with how many documents and chunks each holds. |
| POST | `/v1/workspaces/:id/estimate` | signed in, `workspace:read`, in that workspace |  |
| GET | `/v1/workspaces/:id/evals` | signed in, `workspace:read`, in that workspace | Evaluation datasets of a workspace, or of one task type (?taskType=<id>), each with its latest run. |
| POST | `/v1/workspaces/:id/evals` | signed in, `workspace:edit`, in that workspace | Create an evaluation dataset: { taskTypeId, name, scorer, rows: [{ brief, expected }] }. |
| GET | `/v1/workspaces/:id/evals/:evalId` | signed in, `workspace:read`, in that workspace | One evaluation dataset with its rows. |
| PUT | `/v1/workspaces/:id/evals/:evalId` | signed in, `workspace:edit`, in that workspace | Replace an evaluation dataset's name, scorer and rows. |
| DELETE | `/v1/workspaces/:id/evals/:evalId` | signed in, `workspace:edit`, in that workspace | Delete an evaluation dataset and its runs. |
| GET | `/v1/workspaces/:id/evals/:evalId/runs` | signed in, `workspace:read`, in that workspace | The latest runs of a dataset, with each row's score, newest first. |
| POST | `/v1/workspaces/:id/evals/:evalId/runs` | signed in, `task:run`, in that workspace | Run every row of a dataset as a task: { target: "saved" \| "draft" }. Rows are scored as their tasks end. |
| GET | `/v1/workspaces/:id/export` | signed in, `workspace:edit`, in that workspace |  |
| POST | `/v1/workspaces/:id/field-options` | signed in, `workspace:read`, in that workspace | The choices of a select field that reads them from an API ({ role, path, list?, value?, label?, contains? }), loaded through the role's REST API connection. |
| POST | `/v1/workspaces/:id/files` | signed in, `task:run`, in that workspace | Upload a file for a brief's file field: the raw bytes as the body, its type as Content-Type, ?name= its file name. At most 50 MB. |
| POST | `/v1/workspaces/:id/library` | signed in, `workspace:read`, in that workspace |  |
| GET | `/v1/workspaces/:id/library/state` | signed in, `workspace:read`, in that workspace | A workspace's tasks: every one in progress plus the newest finished ones; `before` (a cursor) pages back through older finished tasks. |
| POST | `/v1/workspaces/:id/library/state` | signed in, `workspace:read`, in that workspace |  |
| GET | `/v1/workspaces/:id/links` | signed in, `workspace:read`, in that workspace | Every public link in a workspace that still works, newest first, with how often each was opened. |
| GET | `/v1/workspaces/:id/members` | signed in, `workspace:read`, in that workspace |  |
| PUT | `/v1/workspaces/:id/members/:userId` | signed in, `member:manage` |  |
| PUT | `/v1/workspaces/:id/permission-decider` | signed in, `workspace:edit`, in that workspace | Choose who answers "Ask first" rules in a workspace: a model role with criteria, or null for people. |
| PUT | `/v1/workspaces/:id/place` | signed in, `workspace:edit`, in that workspace |  |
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
| PUT | `/v1/workspaces/:id/task-types/:key/draft` | signed in, `workspace:edit`, in that workspace | Save the editor's changes as a draft. Tasks keep running the published version; the draft keeps any problems that stop publishing it. |
| DELETE | `/v1/workspaces/:id/task-types/:key/draft` | signed in, `workspace:edit`, in that workspace | Throw the draft away. The published version stays as it is. |
| GET | `/v1/workspaces/:id/task-types/:key/export` | signed in, `workspace:read`, in that workspace | A task type as a file, with the roles its steps call: what Export downloads and Import reads. |
| PUT | `/v1/workspaces/:id/task-types/:key/mcp` | signed in, `workspace:edit`, in that workspace | Offer a task type as a tool at the workspace's MCP address, or stop offering it. |
| PUT | `/v1/workspaces/:id/task-types/:key/place` | signed in, `workspace:edit`, in that workspace | File a task type in one folder with tags; it is not a new version. |
| POST | `/v1/workspaces/:id/task-types/:key/publish` | signed in, `workspace:edit`, in that workspace | Publish the draft as the next version, with an optional note. New tasks and triggers use it from then on. |
| PUT | `/v1/workspaces/:id/task-types/:key/run-settings` | signed in, `workspace:edit`, in that workspace | A task type's limit on tasks running at once, which finished tasks keep their contents and for how long, and minutes saved per task. |
| GET | `/v1/workspaces/:id/task-types/:key/sample` | signed in, `workspace:edit`, in that workspace | Sample data for the editor: the brief, each step's input and output, from the task type's latest task or from `runId`. |
| GET | `/v1/workspaces/:id/task-types/:key/settings` | signed in, `workspace:read`, in that workspace | The settings a task can change for one run, found from the tools its steps call: fixed choices, and models a connection can list. |
| POST | `/v1/workspaces/:id/task-types/:key/settings/options` | signed in, `workspace:read`, in that workspace | The choices of one step setting, loaded from its connection ({ step, arg }). |
| POST | `/v1/workspaces/:id/task-types/:key/test` | signed in, `workspace:edit`, in that workspace | Test the draft: start a task from it, stopping after `until` when given; pinned outputs stand in for their steps. |
| GET | `/v1/workspaces/:id/task-types/:key/versions` | signed in, `workspace:read`, in that workspace | Every published version of a task type, newest first. |
| GET | `/v1/workspaces/:id/task-types/:key/versions/:version` | signed in, `workspace:read`, in that workspace | One published version in full, to compare or restore. |
| POST | `/v1/workspaces/:id/task-types/:key/versions/:version/restore` | signed in, `workspace:edit`, in that workspace | Put an old version into the draft. Nothing live changes until the draft is published. |
| POST | `/v1/workspaces/:id/task-types/gallery/:key` | signed in, `workspace:edit`, in that workspace | Add a gallery template to a workspace; roles it calls that the workspace lacks are added unfilled. |
| POST | `/v1/workspaces/:id/task-types/import` | signed in, `workspace:edit`, in that workspace | Add a task type from a file (`file`) or a public web address (`url`); roles it calls that the workspace lacks are added unfilled. |
| GET | `/v1/workspaces/:id/tasks` | signed in, `workspace:read`, in that workspace |  |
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
