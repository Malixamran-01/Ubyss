# Ubyss setup and administration

[Project overview](../README.md)

Run commands from the repository root.

## Run it

### With Docker (Lite profile: Ubyss + Postgres with pgvector)

```bash
docker compose up -d
```

Open http://localhost:8787. Because the container listens beyond localhost, first-run setup asks for a setup code, printed in the log:

```bash
docker compose logs ubyss
```

### On a server, for a team (HTTPS)

For testers and teams: one small Linux server (2 vCPU and 4 GB is enough for about 20 people) with Docker, a domain
name, and ports 80 and 443 open. [Caddy](https://caddyserver.com) in front gets and renews the HTTPS certificate,
which passkeys, browser notifications and secure cookies need.

1. Point the domain's DNS A record (and AAAA, if the server has IPv6) at the server.
2. Copy `.env.example` to `.env` and fill in `UBYSS_DOMAIN`, a long `POSTGRES_PASSWORD` and, for email, `UBYSS_SMTP_URL`
   and `UBYSS_MAIL_FROM` (any SMTP service: Postmark, Resend, Amazon SES, Mailgun). Without email, owners hand out
   invite and password reset links themselves.
3. Start it with the hosted overlay, which adds Caddy and keeps Ubyss reachable only through it:

```bash
docker compose -f compose.yaml -f compose.hosted.yaml up -d
```

4. Open `https://<your domain>`, enter the setup code from `docker compose logs ubyss`, and invite people from
   **Settings → Members**.

To update, pull the new code and run the same `up -d --build`. Open apps notice the new version: the desktop app
reloads by itself when nothing is being typed, and a browser tab offers **Reload**.

**People who forget their password** use **Forgot your password?** on the sign-in page (emailed link, single use,
30 minutes). Without email, an owner creates a link from **Settings → Members → ⋯ → Create a password reset link**
(single use, a day). Either way every session of that person is signed out.

**Feedback and errors.** Everyone has **Send feedback** in the account menu, the ☰ menu of the desktop app and the
command palette. Owners read it in **Settings → Feedback**, with the errors the app and the server caught (repeats of
one error count on one entry), and get an email for each piece of feedback when email is set up.

### Backups

The `backup` service dumps the database once a day (03:15 UTC by default) into `./backups`, keeps 14 days, and copies
the master key beside the dumps; without that key the saved connection secrets in a dump cannot be read. A backup on
the same disk does not survive the disk, so copy `./backups` somewhere else too (for example with `rclone sync` from
cron, or your provider's volume snapshots). Take one now with:

```bash
docker compose exec backup sh /backup.sh now
```

Restore one (it asks before replacing the database):

```bash
sh deploy/restore.sh backups/ubyss-20261218-031500.dump
```

### Scaling out: API processes and workers

One container does everything by default. For more load, run several API processes behind a load balancer and
separate workers that advance tasks:

```bash
docker compose -f compose.yaml -f compose.scale.yaml up -d
docker compose -f compose.yaml -f compose.scale.yaml up -d --scale worker=4
```

Add `-f compose.hosted.yaml` for HTTPS. They share Postgres and the data volume. The queue is a Postgres table that
workers take tasks from with `SKIP LOCKED`, so nothing else is needed. One worker at a time also runs schedules,
channel polling, sweeps and log streams, by a lease in Postgres; if it stops, another takes over within 30 seconds.
A Local Bridge device connects to one API process, and steps on any worker reach it through that process.

Limits on tasks running at once (per organisation in Settings > Operations, per task type in its Run settings) hold
the rest in the queue. For monitoring, set `UBYSS_METRICS_TOKEN` and scrape `/metrics` with
`Authorization: Bearer <token>`; Settings > Operations also streams the audit trail and task outcomes to a webhook,
syslog or Sentry.

### With Node only (PGlite, no Postgres server)

Needs Node 22 or newer. PGlite (Postgres compiled to WebAssembly) keeps the data in `./data`.

```bash
npm install
```

```bash
npm run build:web
```

```bash
npm start
```

Open http://127.0.0.1:8787 and create the owner account. Then add a connection (the **Mock model** needs no key and costs nothing), create a workspace from **Research Brief**, and run a task. Invite your team from **Settings → Members**.

### The desktop app (tray)

```bash
npm run desktop
```

Opens Ubyss in its own window and puts it in the system tray, like a chat app. Closing the window keeps it running
there; **Quit Ubyss** in the tray's menu stops it. On first run it adds itself to the programs that start when you
sign in (hidden, straight to the tray); untick **Start Ubyss when I sign in** in the tray's menu to stop that.

- **Which Ubyss:** one already answering on this computer (Docker, or `npm start`) is used as it is. Otherwise the
  app starts the server from this copy of the project, with the same `./data` folder, and stops it on quit.
  **Choose a server…** points it at a Ubyss elsewhere (https).
- **The Local Bridge runs inside it**, so no terminal has to stay open. The tray shows whether it is connected.
  **Pair this computer…** opens Settings → Devices with the code filled in; press Pair there, then Allow in the
  dialog. Targets are still added with `npm run bridge -- target add` or `plan add` and apply at once.
- Settings and the window's sign-in live in `%APPDATA%\Ubyss` (`~/Library/Application Support/Ubyss` on a Mac);
  the server's log when the app starts it is `server.log` there.

### Planning a task budget (Beta)

In **Workspace Settings → Cost-aware planner**, enable the beta for the workspace. It is off by default. Estimates, suggested models and quality scores are experimental. Disabling it hides the controls, blocks new plans and stops future automatic reviews. Existing tasks keep their selected models and budget limits. Standard spending limits always apply.

Choose **Budget** under a new task to compare effort levels or set a dollar limit. Review the connection and model for each step before starting. A cheaper model can send the step's inputs to a different provider. Select **Keep default** to preserve the original model and effort for that step. **Remove plan** restores the normal workflow and workspace budget.

Estimates use the median token counts from up to 20 successful executions per step in the latest 200 runs, falling back to the prompt and output target. With a dollar limit, the planner compares combinations of models and effort across steps. It estimates reliability per step, connection and model as (successful attempts + 4) / (attempts + 5). Failures and directly requested revisions count against reliability. A model switch costs 0.04 score points and each effort reduction costs 0.01. A higher-priced alternative needs at least three recorded attempts. The search keeps up to 64 cost/reliability tradeoffs per step and 256 across steps, so large searches are approximate. Without a dollar limit, the selected models stay in place. It cannot guarantee quality or the final provider bill. Unpriced steps are excluded from totals. A word target guides the model and tightens its token allowance, so exact word counts can vary.

### Reviewing output quality

In a text or JSON step choose **Quality review → Auto** (workflow field `qualityJudge: "auto"`). Reviews are off by default. Existing pinned reviewer IDs remain supported. Auto compares the full estimated input and output price of independent text models on the execution connection and selects the least expensive eligible one. Models with no price, insufficient capacity or explicit lack of JSON support are excluded. The reviewer receives the full rendered task, role instructions and response. Include trusted source material in the prompt for factual checks.

The reviewer scores requirement compliance, source grounding and creativity out of 100. Creativity applies to creative tasks. Grounding requires matching quotes from the prompt and answer. This checks consistency with supplied sources. It does not independently verify the sources or establish real-world truth. Treat scores as fallible model judgments.

Each eligible answer gets at most one extra call with a 200-token output limit and a 12-second timeout. The planner includes a review allowance of up to 5% of estimated generation cost, capped at $0.001. Execution checks that limit against actual generation cost and skips expensive, unpriced or oversized reviews. Actual usage is billed even for malformed review responses. Review failures leave the original result intact. Task details show scores or the reason a review was skipped.

Open a completed step and choose **Rate this output** to score requirements from 0 to 100. Grounding and creativity are optional. Anyone allowed to run tasks can rate an answer, even if reviews were off or skipped. Editing replaces your previous rating. Each output contributes once, using the average of its human ratings for each dimension.

Within the latest 200 runs, the planner compares paired human and machine scores for each workflow step, connection, reviewer and dimension. It adds the sum of human minus machine scores divided by the number of pairs plus five to other machine scores, capped at ±20 points. Direct ratings take precedence on the rated output. This adjustment runs locally without another inference call.

For the same step, model and connection, the optimizer adjusts reliability by the average score difference from 75, divided by 100. Weights are 50% requirements, 35% grounding and 15% creativity. Missing scores have zero effect. Three neutral prior reviews reduce the influence of small samples.


### Development servers

For development with hot reload, run the API and the Vite dev server in two terminals, then open http://localhost:5173:

```bash
npm run dev:server
```

```bash
npm run dev:web
```

### Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `UBYSS_DATABASE_URL` | `pglite:./data/pglite` | `pglite:<dir>`, `pglite:memory` or `postgres://…` |
| `UBYSS_DATA_DIR` | `./data` | Where PGlite and the master key live |
| `UBYSS_MASTER_KEY` | generated into `data/master.key` | 32 bytes, base64. Back it up: without it, saved secrets cannot be read |
| `UBYSS_PUBLIC_URL` | `http://localhost:<PORT>` | The address people use; invite links and sign-in callbacks are built from it. `https://` turns on Secure cookies |
| `UBYSS_SETUP_CODE` | random when listening beyond localhost | Code needed to create the owner account on a reachable server |
| `UBYSS_GOOGLE_CLIENT_ID`, `…_SECRET` | none | Sign in with Google (OIDC) |
| `UBYSS_GITHUB_CLIENT_ID`, `…_SECRET` | none | Sign in with GitHub |
| `UBYSS_OIDC_ISSUER`, `…_CLIENT_ID`, `…_CLIENT_SECRET`, `…_NAME` | none | Any other OpenID Connect provider (Keycloak, Okta, Authentik, Microsoft…) |
| `UBYSS_SAML_METADATA` | none | Turns on SAML sign-in. The identity provider's metadata: an `https://` URL (read at start), a file path, or the XML itself |
| `UBYSS_SAML_NAME` | `single sign-on` | The button says "Continue with …" |
| `UBYSS_SAML_SSO_URL`, `UBYSS_SAML_IDP_CERT`, `UBYSS_SAML_IDP_ENTITY_ID` | from the metadata | Set these instead of metadata, or to override it. The certificate is a PEM or a file path |
| `UBYSS_SAML_SP_KEY`, `UBYSS_SAML_SP_CERT` | none | Optional: sign sign-in requests and accept encrypted assertions |
| `UBYSS_SAML_ENTITY_ID` | `<public URL>/v1/auth/saml/metadata` | This instance's entity ID |
| `UBYSS_SAML_IDP_INITIATED` | `false` | `true` also accepts sign-ins started from the identity provider's dashboard |
| `UBYSS_SAML_TRUST_EMAIL` | `true` | `false` stops linking to existing accounts by the email the provider sends |
| `UBYSS_SAML_EMAIL_ATTRIBUTE` | common names | The attribute that holds the email, if the provider uses an unusual one |
| `UBYSS_SIGNUP_DOMAINS` | none | Local only. Comma-separated email domains whose verified users may join as viewers without an invite |
| `UBYSS_SMTP_URL` | none | `smtp://user:pass@host:587` or `smtps://…`. Turns on email digests |
| `UBYSS_MAIL_FROM` | `Ubyss <ubyss@localhost>` | Sender of digest emails |
| `UBYSS_FILES` | `db` | Where file bytes live: `db` (Postgres), `disk` or `s3`. Workspaces can also use a storage connection |
| `UBYSS_FILES_DIR` | `<data dir>/files` | The folder for `disk` |
| `UBYSS_S3_BUCKET`, `…_REGION`, `…_ACCESS_KEY_ID`, `…_SECRET_ACCESS_KEY`, `…_ENDPOINT`, `…_PATH_STYLE`, `…_PREFIX` | none | The bucket for `s3`; any S3-compatible service (R2, B2, MinIO) via `_ENDPOINT` |
| `UBYSS_WORKSPACE_STORAGE_MB` | `200` | Each workspace's default size limit; admins change it per workspace |
| `UBYSS_VAPID_SUBJECT` | the public URL if it is `https://` | Contact for web push (a `mailto:` or `https:` URL) |
| `UBYSS_PUSH_HOSTS` | the Google, Mozilla, Microsoft and Apple push services | Comma-separated hosts web pushes may go to. Other hosts are refused |
| `UBYSS_WEBAUTHN_ORIGINS` | none | Extra origins passkeys may be used from, such as a dev server at `http://localhost:5173` |
| `UBYSS_MODULES_DIR` | `<data dir>/modules` | Folder of modules installed at start: each `.js`, `.mjs` or `.ts` file, and each sub-folder with a `package.json` or an `index` file. They run inside the server, so this is the server admin's call |
| `UBYSS_CLI_AGENTS` | none | Command-line agents this server may run, comma-separated: `claude-code`, `codex`, or `*` (which also allows any command). On a server they need an API key on the connection; a subscription sign-in is never used |
| `UBYSS_KNOWLEDGE_DIR` | `<data dir>/knowledge` | The one folder Notes folder connections may read. Put or mount notes here, such as an Obsidian vault or a docs folder; a connection names a sub-folder of it |
| `UBYSS_MODULE_UPLOADS` | off | `on` lets owners install a module from a file in the app (Connections, "Your own modules"). Each one runs as its own process, not inside the server. Off by default, because it runs their code on this server |
| `UBYSS_MODULES` | none | More modules to install: package names or paths, separated by commas |
| `UBYSS_OTLP_ENDPOINT` | none (off) | Send each finished task's trace to an OpenTelemetry collector, as OTLP/HTTP JSON to `<endpoint>/v1/traces` |
| `UBYSS_OTLP_HEADERS` | none | Headers for the collector, as `name=value,name=value` |
| `UBYSS_SIDECARS` | none (sidecars off) | Commands sidecar connections may start, exactly as typed, separated by `;`, or `*` for any. Starting processes on the server is the server admin's call |
| `UBYSS_ROLE` | `all` | `api` serves the app and advances no task; `worker` advances tasks and runs the background loops (one leads at a time); `all` does both |
| `UBYSS_WORKER_CONCURRENCY` | `8` | Tasks one process advances at once |
| `UBYSS_METRICS_TOKEN` | none (`/metrics` off) | Bearer token for Prometheus at `/metrics`: runs, queue, failures and spend, the same from any process |
| `UBYSS_RUN_RETENTION_DAYS` | none (kept) | Remove the contents of finished tasks after this many days, for task types without an age of their own. Cost, timings and steps stay |
| `UBYSS_LOG_STREAM_PRIVATE_HOSTS` | none | Hosts on a private network that log streams may send to, comma-separated, or `*` |
| `UBYSS_SECRET_STORE_PRIVATE_HOSTS` | none | Hosts on a private network that secret stores may be on (a Vault or 1Password Connect beside Ubyss), comma-separated, or `*`. Only these may use plain http |
| `UBYSS_PRIVATE_EGRESS` | `all` (self-hosted), `none` (cloud) | Private-network hosts that modules may reach, comma-separated; `all` or `none`. Cloud metadata addresses are never reachable |
| `UBYSS_STARTER_DAILY_USD` | none (no cap) | What all organisations together may spend on starter keys in a day |
| `UBYSS_SECRET_STORE_REFRESH` | `300` | Seconds before a value from a secret store is read again (30 at least) |
| `UBYSS_BRAND_NAME` | `Ubyss` | The name the app shows: sign-in, sidebar, window titles |
| `UBYSS_BRAND_LOGO` | the Ubyss mark | An https or `data:` URL, or a .png, .svg, .jpg or .webp file (256 KB at most) |
| `UBYSS_BRAND_ACCENT` | navy | The accent as `#rrggbb`; its lighter and darker steps are worked out from it |
| `UBYSS_BRAND_POWERED_BY` | on | `off` hides "Powered by Ubyss" under the sign-in card |
| `UBYSS_EMBED_ORIGINS` | none (no framing) | Sites that may show the app in a frame, space- or comma-separated https origins |
| `UBYSS_EMBED_SECRET` | none (off) | 32 characters or more. The embedding product's server signs sign-in links with it (see Embedding) |
| `HOST`, `PORT` | `127.0.0.1`, `8787` | Listen address |

Sign-in callbacks for providers are `<UBYSS_PUBLIC_URL>/v1/auth/oidc/<google|github|oidc>/callback`.

For SAML, give the identity provider `<UBYSS_PUBLIC_URL>/v1/auth/saml/metadata`; Settings → Single sign-on shows each value to copy, and warns when the provider's certificate is close to expiring. Replies must have a signed assertion, answer a sign-in this instance started (within 10 minutes, each once), and name this instance as the audience. People new to the instance still need an invite or an allowed email domain.

Passkeys are tied to the host name in `UBYSS_PUBLIC_URL`. If you change it, people need to add their passkeys again. Browsers allow passkeys and web push only over `https://`, or on `localhost`.

### Scripts and agents

Create an access token in **Settings → Access tokens**, pick its scopes, and send it as `Authorization: Bearer cnc_…`. A token can never do more than the role of the person who made it.

### The command line

`apps/cli/ubyss.mjs` is the `ubyss` command: Node 22, no dependencies, an access token. Run it with `node apps/cli/ubyss.mjs`, or `npm link -w apps/cli` to put `ubyss` on your path.

```sh
ubyss login --url https://ubyss.example.com --token cnc_…
ubyss export "Research Brief" --out research.json
ubyss import research.json --name "Research copy"
ubyss run "Research Brief" research-brief --brief topic="Water" --wait
ubyss check --fail-on high        # exits 1 at or above that level, for CI
ubyss git status | git push -m "…" | git pull
```

`UBYSS_URL` and `UBYSS_TOKEN` override what `login` saved (`~/.ubyss/cli.json`).

### Secret stores, Git and the security check

Owners find these under **Settings**. A secret store lets any secret field read from your own vault: type
`{{secret:<store>.<name>#<field>}}`, or pick the store from the **Saved** menu beside the field. Git keeps each
shared workspace as `workspaces/<name>/workspace.json` and `task-types/<key>.json` in a branch; turn on
**Read-only** on production so task types change only by pulling. Tokens need read and write access to the
repository's contents.

### Embedding and your own brand

Set `UBYSS_BRAND_*` for the name, logo and accent, `UBYSS_EMBED_ORIGINS` for the sites that may frame the app,
and `UBYSS_EMBED_SECRET` for one-click sign-in from your product. Your server makes an HS256 JWT with
`{ email, name?, role?: "viewer" | "runner" | "editor", org?, iat, exp, jti }` (at most 10 minutes, each used once)
and posts it as a form (`token` and `to`) to `<UBYSS_PUBLIC_URL>/v1/auth/embed` in the frame; a GET with
`?token=<jwt>&to=/inbox` also works but puts the token in logs. Over https the session cookie is
`SameSite=None; Partitioned` and lasts 12 hours. A new person joins with the role named (runner by default, never
owner). Embedding signs in only people it created: an email that already belongs to someone who signs in another way,
or who has a password, passkey or second factor, is refused.

## Check it

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run lint:core-names
```

The same tests on a real Postgres. This uses the throwaway database from `compose.test.yaml`, with one schema per test:

```bash
docker compose -f compose.test.yaml up -d
```

```bash
npm run test:pg
```

Accessibility (UX-001). Opens every screen in a browser and checks it with axe at WCAG 2.2 AA, in light and dark themes and at phone width. It also checks that no page scrolls sideways. Run `npm run build:web` first. Locally it uses Microsoft Edge; set `PW_CHANNEL=chrome` to use Chrome, or run `npx playwright install chromium` and set `PW_CHANNEL=` to use Chromium:

```bash
npm run test:a11y
```

End-to-end check against any running instance (sets up an owner if needed, runs a mock Research Brief, approves it):

```bash
node scripts/smoke.mjs http://127.0.0.1:8787
```


## Local agents and personal plans

- **A2A agents:** any agent that publishes an Agent Card and answers JSON-RPC, in protocol 1.0 or 0.3. Its skills come from the card, its questions come to the inbox, progress arrives live when the agent streams, and a run survives a restart of either side. `demo/a2a-agent` is a real agent on the official SDKs, one port per version, to try it with (`npm install --workspaces=false && npm start` in that folder).
- **Command-line agents:** Claude Code, the Codex CLI or another tool as an agent node. Each task starts the tool once, with the task on standard input; its progress, answer and reported usage come back. What Claude Code may use without asking (search the web, read web pages, change or create files, run commands) is ticked under **Tool permissions** in the connection's menu; anything not ticked is refused. Reading files in its folder is always allowed.
  - **On a server** it needs an API key, kept as the connection's secret and given only to that process, and the admin must allow the tool with `UBYSS_CLI_AGENTS`. It never signs in for anyone and never uses a saved subscription sign-in: Anthropic's terms do not allow a product to route requests through its users' plan credentials, and OpenAI recommends API keys for automation.
  - **On a person's own computer**, through the Local Bridge (`ubyss-bridge target add claude --stdio "npx tsx modules/cli-agent/src/serve.ts"`), it runs the tool as that person installed and signed in to it. Ubyss never sees the sign-in. Whether a plan allows a given use is between the person and the vendor.
  - These are agents that plan and use their own tools, not model endpoints; use them in Agent steps.
- **Your own plan, no API key:** each person can use their own subscription for the tasks they start. These connections belong to one person: tasks anyone else starts are refused on them, and only that person can sign them in, so one plan is never shared across a team.
  - **ChatGPT (your plan):** OpenAI's Sign in with ChatGPT for open-source, locally hosted apps. You sign in in a browser window; OpenAI issues this instance its own client and tokens (kept encrypted, renewed before they run out), and requests go to the Responses API on your plan's own limits. OpenAI sends the sign-in back to `http://127.0.0.1:<port>`, so it works only when Ubyss runs on your own computer; on a shared server, use an API key.
  - **Claude Code, Codex and GitHub Copilot (your plan):** the official tool on your own computer, signed in by you, reached through the Local Bridge. Run `ubyss-bridge plan add claude` (or `codex`, `copilot`): it checks the tool is installed and, where the tool can say, signed in, then adds it as a target. The sign-in never leaves your computer.
  - **When Ubyss is hosted** (in your cloud, not on the person's computer) this works the same way: the bridge connects out from their computer, so nothing there needs to be reachable. Each server offers the bridge as one package at `/v1/bridge/ubyss-bridge.tgz` (built into the Docker image; `npm run build:bridge` otherwise), and the connect window shows the commands with the server's address filled in:
    ```bash
    npm install -g https://ubyss.example.com/v1/bridge/ubyss-bridge.tgz
    ubyss-bridge pair https://ubyss.example.com
    ubyss-bridge plan add claude
    ubyss-bridge run
    ```
    The computer must be on with the bridge running while a task uses the plan; for work that runs unattended, use an API-key connection.
  - **Not offered:** using a subscription sign-in on a server, or reading another app's saved sign-in. Anthropic does not allow products to offer Claude.ai sign-in or route requests through users' plan credentials; Google does not allow other software to use Gemini CLI's sign-in; Cursor's command-line agent needs an API key for headless use.

## Dictation

Use the microphone in task briefs, answers and change requests. Click to start and click the checkmark to transcribe. Escape or the cancel button discards the recording. The menu beside the microphone lets you choose an input, choose a language or enable hold to record. With hold enabled, press and release the microphone or use Space while it has focus. Each recording stops at two minutes. Review the editable text before sending.

Microphone access requires localhost or HTTPS and browser permission. On-device dictation uses a pinned, checksum-verified multilingual Whisper Small model (about 252 MB). Builds and the Docker image do not include it: an owner downloads it in **Settings → Dictation** (the server fetches it from Hugging Face into its data folder, checks every file against its pinned hash, and can remove it again). In development `npm run speech:download` puts a copy in the web app instead. Without it, choose a speech provider instead. Once downloaded, the browser loads it from Ubyss when you open dictation settings or start recording and caches it when possible. The default Whisper Small model processes audio locally in a browser worker. Transcribed text follows the usual draft and task settings. Device and language preferences are saved locally. Local Auto detects one language from the first 30 seconds. Select a specific language for short clips or if detection is inaccurate.

### Optional speech connections

Use Dictation settings → Connect a speech provider to open the filtered Connections catalogue. Saving a connection keeps local dictation selected. Choose a model under Voice model to send future recordings to that provider through Ubyss. Choices are personal and saved per user in the browser. Return to Whisper Small for local processing. A failed request leaves the draft intact and never retries with another provider.

OpenAI GPT-Transcribe, ElevenLabs Scribe v3 and v2, Deepgram Nova-3 and Sarvam Saaras v4 use personal API keys. Credentials are checked on first transcription. Provider billing and retention policies apply separately from task budgets. Sarvam recordings stop at 30 seconds. Administrators can set UBYSS_SPEECH_URL to a full OpenAI-compatible audio transcription endpoint and UBYSS_SPEECH_MODEL to its model identifier, then recreate the service. Use HTTPS or an isolated trusted local network. This can connect an existing Qwen3-ASR deployment with a compatible API. The model server is deployed separately.

## Gmail for workflows and approvals

The server administrator enables the Gmail API in Google Cloud, configures the consent audience and creates a web OAuth client. Register the exact callback shown in Connections, normally `http://localhost:8787/v1/oauth/callback` locally. Set `UBYSS_GMAIL_CLIENT_ID` and `UBYSS_GMAIL_CLIENT_SECRET` in the server environment (Compose reads `.env`) and recreate the service. For a testing audience, add the Google account as a test user. See [Google OAuth setup](https://developers.google.com/identity/protocols/oauth2/web-server) and [Gmail scope verification](https://developers.google.com/workspace/gmail/api/auth/scopes). The read-only scope is restricted and grants mailbox-wide read access. Ubyss checks the account profile and pending approval threads. The send scope allows sending mail.

In Connections, choose Gmail and Sign in with Google. Workflows can use the personal `send_email` tool with `to`, `subject` and `text`. For approvals add Gmail in workspace Settings under Channels, select Approvals and save. Reply directly from that same account with `okay` or `reject` alone. Ubyss checks the Sent reply and your workspace permissions. Incoming email cannot start tasks.

## Editions

Leave UBYSS_EDITION unset for Local. Use UBYSS_EDITION=cloud on every API and worker process of a separate hosted deployment. Keep separate databases and file volumes. The desktop client uses the edition of its server.

Complete the initial owner setup before opening registration. Local ignores the Cloud controls below and keeps its existing account, invitation and sign-in policies.

### Cloud registration

Set the same values on all API processes and workers. Recreate services after changing their environment. Migration 0061 assigns existing organisations to the earliest-created current owner for creation limits. Check those assignments when migrating a team with several owners.

| Setting | Behaviour |
| --- | --- |
| `UBYSS_REGISTRATION=invite_only` (default) | Owners can invite an email address. Only invited people may join. People cannot create additional organisations. |
| `UBYSS_REGISTRATION=open` | Verified email signup or a supported verified sign-in provider can create an organisation. Invitations join an existing organisation. |
| `UBYSS_REGISTRATION=closed` | Existing members can sign in. New organisations, registrations, invitations and invitation acceptance are paused. Existing unexpired invitations work again after reopening. |
| `UBYSS_MAX_ORGS_PER_USER=1` | Maximum organisations created per account and mailbox. Joining another organisation does not use this allowance. Transfers do not reset it. |
| `UBYSS_BEHIND_PROXY=true` | Trust one reverse proxy. The hosted Compose overlay sets this for Caddy. Leave unset for direct connections. |

Set `UBYSS_SMTP_URL` and `UBYSS_MAIL_FROM` for email verification. Codes last 20 minutes. A resend is available after 60 seconds, with five requests per address per hour, ten requests per IP in five minutes and five guesses per code. The counters are shared across API servers. Signups and invitations use separate verification purposes. Without email, verified provider sign-in and existing accounts remain available. New embedded accounts require open registration.

Cloud applies the seat limit when someone joins. A Free organisation with one owner needs another seat before another person can join. The creation limit recognises dots and plus suffixes on consumer Gmail addresses for allowance checks. It cannot determine whether unrelated email addresses belong to the same person.

### Cloud account operations

Run these commands only as a service operator on Cloud with PostgreSQL. Use the user UUID returned by `GET /v1/org/members`. The commands affect the account across all organisations.

```sh
docker compose exec ubyss node --import tsx apps/server/src/cloud-account.ts suspend USER_UUID
docker compose exec ubyss node --import tsx apps/server/src/cloud-account.ts restore USER_UUID
docker compose exec ubyss node --import tsx apps/server/src/cloud-account.ts remove USER_UUID --confirm-removal
```

Suspension closes sessions, revokes personal tokens and expires invitations. Restoration checks available seats in each organisation and requires a new sign-in. Transfer owner roles before suspension if removal is planned. Permanent removal requires a suspended non-owner. It removes sign-in methods, memberships and personal Library organisation, and anonymises the profile. Shared work, audit history, an account tombstone and a mailbox digest remain. This operation does not purge all personal data from task outputs or backups. Review `registration_events` for the operation and timestamp.

Owners can open Settings → Plan and usage. Cloud Free starts automatically. The server enforces monthly production runs, concurrent root tasks, active seats, stored bytes, individual file size and active public links. New tasks queue at the concurrency limit. Other limits reject new usage and preserve existing work. Editor tests do not consume monthly production runs. Connected storage is counted separately. [Paddle subscriptions](billing.md) require explicit Cloud configuration. Configured workspace budgets, file limits and provider costs still apply. Local reports current calendar month activity from retained tasks. Cloud records production root runs separately from editor tests on the organisation's UTC monthly anniversary.

Before switching an existing installation, restore a backup into an isolated deployment, including file storage. Start there with Cloud enabled, check each organisation's report against its tasks, open existing files and verify there are no missing records. Initialisation imports retained root runs for the current period. Restore records only fills gaps for retained runs. Deleted historical tasks cannot be reconstructed from a Local database. Switching back to Local leaves Cloud records intact.

## Object storage and recovery

See the [recovery runbook](recovery.md) for R2 configuration, file migration, encrypted off-site backups and a restore drill. The standard database dump alone cannot recover external file bytes.

## Production monitoring

See [Production monitoring and testing](monitoring.md) for readiness checks, Settings → Operations, private Prometheus collection, optional webhook alerts and the release gate.
