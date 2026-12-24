/**
 * Forward-only, expand-then-contract migrations (SRS 9.6). Every row that
 * belongs to a tenant carries org_id (SRS 8.7). IDs are UUIDv7, made in app code.
 */
export const migrations: { id: string; sql: string }[] = [
  {
    id: "0001_foundation",
    sql: `
create table orgs (
  id uuid primary key,
  name text not null,
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key,
  email text not null unique,
  name text not null,
  created_at timestamptz not null default now()
);

create table memberships (
  org_id uuid not null references orgs(id),
  user_id uuid not null references users(id),
  role text not null,
  primary key (org_id, user_id)
);

-- Per-tenant data keys, wrapped by the master key. Destroying one crypto-shreds its data (PRIV-004).
create table data_keys (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  scope text not null,
  wrapped_key text not null,
  created_at timestamptz not null default now(),
  destroyed_at timestamptz
);

create table secrets (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  data_key_id uuid not null references data_keys(id),
  ciphertext text not null,
  created_at timestamptz not null default now(),
  rotated_at timestamptz
);

create table connections (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  name text not null,
  module_id text not null,
  module_version text not null,
  dock text not null,
  config jsonb not null default '{}',
  secret_id uuid references secrets(id),
  secret_keys jsonb not null default '[]',
  status text not null default 'unknown',
  status_detail text,
  outside_version text,
  spend_limit_usd numeric(14,6),
  last_checked_at timestamptz,
  disabled_at timestamptz,
  created_at timestamptz not null default now()
);

create table workspaces (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  name text not null,
  description text not null default '',
  template_key text,
  budget_task_usd numeric(14,6) not null,
  budget_month_usd numeric(14,6) not null,
  version int not null default 1,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);

create table workspace_versions (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  version int not null,
  manifest jsonb not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, version)
);

create table roles (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  key text not null,
  name text not null,
  description text not null default '',
  instructions text not null default '',
  port text not null,
  connection_id uuid references connections(id),
  model text,
  effort text,
  unique (workspace_id, key)
);

create table task_types (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  key text not null,
  name text not null,
  description text not null default '',
  input_fields jsonb not null,
  workflow jsonb not null,
  unique (workspace_id, key)
);

create table runs (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  workspace_id uuid not null references workspaces(id),
  task_type_id uuid not null references task_types(id),
  parent_run_id uuid references runs(id),
  root_run_id uuid not null,
  depth int not null default 0,
  title text not null,
  brief jsonb not null,
  workflow jsonb not null,
  status text not null,
  output text,
  error text,
  budget_usd numeric(14,6) not null,
  cost_usd numeric(14,6) not null default 0,
  call_count int not null default 0,
  trigger_chain jsonb not null default '[]',
  created_by uuid,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index runs_workspace_created on runs (workspace_id, created_at desc);
create index runs_root on runs (root_run_id);
create index runs_task_type_status on runs (task_type_id, status, finished_at desc);

create table run_steps (
  id uuid primary key,
  run_id uuid not null references runs(id) on delete cascade,
  step_key text not null,
  kind text not null,
  attempt int not null default 1,
  status text not null,
  role_key text,
  connection_id uuid,
  node_label text,
  input jsonb,
  output text,
  error text,
  error_code text,
  feedback text,
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  cost_usd numeric(14,6) not null default 0,
  cost_source text,
  latency_ms int,
  idempotency_key text unique,
  retry_at timestamptz,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index run_steps_run on run_steps (run_id, step_key);
create index run_steps_live on run_steps (run_id) where status in ('running', 'waiting');

create table approvals (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  run_id uuid not null references runs(id) on delete cascade,
  step_id uuid not null references run_steps(id) on delete cascade,
  title text not null,
  body text not null default '',
  requested_at timestamptz not null default now(),
  decided_by uuid,
  decision text,
  note text,
  decided_at timestamptz
);

create table inbox_items (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  user_id uuid not null references users(id),
  workspace_id uuid,
  run_id uuid,
  approval_id uuid,
  kind text not null,
  title text not null,
  body text not null default '',
  path text not null default '',
  action text,
  resolved boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index inbox_user on inbox_items (user_id, read_at nulls first, id desc);

create table budget_reservations (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  workspace_id uuid not null,
  run_id uuid not null,
  step_id uuid not null,
  connection_id uuid,
  reserved_usd numeric(14,6) not null,
  settled_usd numeric(14,6),
  status text not null,
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index budget_reservations_held on budget_reservations (workspace_id) where status = 'held';

create table usage_ledger (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  workspace_id uuid,
  run_id uuid,
  step_id uuid,
  connection_id uuid,
  role_key text,
  module_id text,
  model text,
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  cost_usd numeric(14,6) not null,
  cost_source text not null,
  reservation_id uuid,
  at timestamptz not null default now()
);
create index usage_ledger_workspace_at on usage_ledger (workspace_id, at);
create index usage_ledger_connection_at on usage_ledger (connection_id, at);

-- Transactional outbox: every state change writes its event in the same transaction (SRS 8.4).
create table outbox (
  id bigserial primary key,
  topics jsonb not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  published_at timestamptz
);
create index outbox_unpublished on outbox (id) where published_at is null;

-- Built-in durable engine: one advance task per run, leased with SKIP LOCKED.
create table engine_tasks (
  id uuid primary key,
  run_id uuid not null,
  kind text not null default 'advance',
  available_at timestamptz not null default now(),
  generation int not null default 1,
  locked_until timestamptz,
  locked_by text,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  unique (run_id, kind)
);
create index engine_tasks_due on engine_tasks (available_at);

create table engine_signals (
  id uuid primary key,
  run_id uuid not null,
  name text not null,
  payload jsonb not null default '{}',
  created_at timestamptz not null default now(),
  consumed_at timestamptz
);
create index engine_signals_pending on engine_signals (run_id) where consumed_at is null;

create table audit_log (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  actor uuid,
  action text not null,
  target text,
  detail jsonb not null default '{}',
  at timestamptz not null default now()
);
`,
  },
  {
    id: "0002_accounts",
    sql: `
alter table users add column password_hash text;
alter table users add column disabled_at timestamptz;
alter table users add column last_sign_in_at timestamptz;

-- Sign-in through an outside identity provider (OIDC, GitHub).
create table identities (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  provider text not null,
  subject text not null,
  email text,
  created_at timestamptz not null default now(),
  unique (provider, subject)
);

-- Browser sessions. Only a hash of the cookie value is stored.
create table sessions (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  org_id uuid not null references orgs(id),
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  user_agent text,
  ip text
);

-- Personal access tokens with scopes (ACC-006). Only a hash is stored.
create table api_tokens (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  prefix text not null,
  token_hash text not null unique,
  scopes jsonb not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz
);

create table invites (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  email text,
  role text not null,
  token_hash text not null unique,
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid
);

-- Per-workspace role overrides (ACC-004). Without a row, the org role applies.
create table workspace_members (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null,
  primary key (workspace_id, user_id)
);

-- Personal workspaces belong to one user (ACC-003).
alter table workspaces add column created_by uuid;
alter table workspaces add column private boolean not null default false;
`,
  },
  {
    // Notifications (NOTE-003, NOTE-004): channels, quiet hours, per-workspace alert rules, push and digests.
    id: "0003_notifications",
    sql: `
alter table inbox_items add column urgent boolean not null default false;
alter table inbox_items add column delivery text not null default 'pending';
alter table inbox_items add column delivered_at timestamptz;
alter table inbox_items add column digested_at timestamptz;
create index inbox_undelivered on inbox_items (created_at) where delivery = 'pending';

create table notification_prefs (
  user_id uuid primary key references users(id),
  desktop boolean not null default true,
  push boolean not null default false,
  email_digest text not null default 'off',
  digest_hour integer not null default 8,
  quiet_start integer,
  quiet_end integer,
  time_zone text not null default 'UTC',
  last_digest_at timestamptz,
  updated_at timestamptz not null default now()
);

create table notification_rules (
  user_id uuid not null references users(id),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  level text not null,
  primary key (user_id, workspace_id)
);

create table push_subscriptions (
  id uuid primary key,
  user_id uuid not null references users(id),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text not null default '',
  failures integer not null default 0,
  created_at timestamptz not null default now(),
  last_sent_at timestamptz
);

create table push_keys (
  org_id uuid primary key references orgs(id),
  public_key text not null,
  secret_id uuid not null
);
`,
  },
  {
    // Passkeys and TOTP two-factor (ACC-002). Secrets are sealed or hashed, never stored plain.
    id: "0004_mfa",
    sql: `
create table user_totp (
  user_id uuid primary key references users(id),
  secret_sealed text not null,
  enabled_at timestamptz,
  last_step bigint not null default 0,
  created_at timestamptz not null default now()
);

create table recovery_codes (
  id uuid primary key,
  user_id uuid not null references users(id),
  code_hash text not null,
  used_at timestamptz
);
create index recovery_codes_user on recovery_codes (user_id);

create table passkeys (
  id text primary key,
  user_id uuid not null references users(id),
  public_key text not null,
  counter bigint not null default 0,
  transports jsonb not null default '[]',
  device_type text not null default 'singleDevice',
  backed_up boolean not null default false,
  name text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index passkeys_user on passkeys (user_id);

create table auth_challenges (
  id uuid primary key,
  purpose text not null,
  challenge text not null,
  user_id uuid,
  ticket_hash text,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index auth_challenges_expiry on auth_challenges (expires_at);
`,
  },
  {
    id: "0005_nested_runs",
    sql: `
-- Workspace steps start sub-tasks (WF-008). A sub-task knows the step that started it and its run number.
alter table runs add column parent_step_id uuid;
alter table runs add column iteration int not null default 1;
create index runs_parent_step on runs (parent_step_id) where parent_step_id is not null;
create index runs_parent on runs (parent_run_id) where parent_run_id is not null;

-- Task types edited away are archived when past tasks still point at them.
alter table task_types add column archived_at timestamptz;
`,
  },
  {
    id: "0006_loops",
    sql: `
-- Loop connectors (WF-010): each loop's round and last output, by the step that ends it.
alter table runs add column loops jsonb not null default '{}';
-- Which round of its loop a step row belongs to.
alter table run_steps add column round int not null default 1;
`,
  },
  {
    id: "0007_external",
    sql: `
-- Agent and Workflow ports (SRS 4.11). A one-time callback URL per outside
-- execution: only the token's hash is kept, and it works once.
create table external_callbacks (
  token_hash text primary key,
  org_id uuid not null references orgs(id),
  run_id uuid not null references runs(id) on delete cascade,
  step_id uuid not null references run_steps(id) on delete cascade,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
-- The ports a dock found its module provides (remote, sidecar and bridge docks).
alter table connections add column ports jsonb;
alter table connections add column remote_manifest jsonb;

-- Local Bridge (SRS 8.8): paired devices and pairings in progress.
create table bridge_devices (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  user_id uuid not null references users(id),
  name text not null,
  public_key text not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create table bridge_pairings (
  id uuid primary key,
  code_hash text not null unique,
  name text not null,
  public_key text not null,
  org_id uuid,
  user_id uuid,
  device_id uuid,
  expires_at timestamptz not null,
  claimed_at timestamptz,
  confirmed_at timestamptz,
  created_at timestamptz not null default now()
);
`,
  },
  {
    id: "0008_policies",
    sql: `
-- What tasks may use (SRS 4.12): a connection, or one tool on it, is allowed, needs a person first, or is never used.
-- workspace_id null means the rule holds for the whole organisation.
create table policies (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  workspace_id uuid references workspaces(id) on delete cascade,
  connection_id uuid not null references connections(id) on delete cascade,
  tool text,
  effect text not null,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index policies_scope on policies (org_id, workspace_id);
-- The limits a sub-task inherits from the workspaces above it. They only ever narrow.
alter table runs add column inherited jsonb not null default '{}';
-- What the rules said about a step's call, kept for the trace.
alter table run_steps add column policy jsonb;
-- When a finished task's trace was sent to an OpenTelemetry collector, if one is set.
alter table runs add column trace_exported_at timestamptz;
`,
  },
  {
    id: "0009_triggers",
    sql: `
-- Schedules and webhooks that start tasks (SRS 4.11). A webhook's address holds a token; only its hash is kept.
create table triggers (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  task_type_id uuid not null references task_types(id),
  kind text not null,
  name text not null,
  schedule jsonb,
  brief jsonb not null default '{}',
  token_hash text unique,
  enabled boolean not null default true,
  created_by uuid not null references users(id),
  last_fired_at timestamptz,
  next_fire_at timestamptz,
  last_run_id uuid,
  last_error text,
  created_at timestamptz not null default now()
);
create index triggers_due on triggers (next_fire_at) where enabled and kind = 'schedule';
-- Databases migrated while 0008 was still being written may lack this column.
alter table runs add column if not exists trace_exported_at timestamptz;
`,
  },
  {
    id: "0010_gateway",
    sql: `
-- Gateway keys: an outside agent's way back in, for the length of one step. Only a hash of the key is kept.
create table gateway_keys (
  token_hash text primary key,
  org_id uuid not null references orgs(id),
  run_id uuid not null references runs(id) on delete cascade,
  step_id uuid not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index gateway_keys_run on gateway_keys (run_id);
`,
  },
  {
    id: "0011_plugins",
    sql: `
-- The plugin catalogue: an organisation's own entries, and which entry each connection came from.
create table custom_plugins (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  plugin jsonb not null,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index custom_plugins_org on custom_plugins (org_id);
alter table connections add column if not exists plugin_id text;
`,
  },
  {
    id: "0012_personal_connections",
    sql: `
-- A connection on one person's own plan (Sign in with ChatGPT, or a tool signed in on their computer):
-- only tasks that person starts may use it.
alter table connections add column if not exists personal_user_id uuid references users(id);
`,
  },
  {
    id: "0013_rule_approvals",
    sql: `
-- "step": an Approval step or an agent's question. "rule": a step paused because a rule says
-- "Ask first" before it uses a connection or tool; approving lets that step run.
alter table approvals add column if not exists kind text not null default 'step';
`,
  },
  {
    id: "0014_files",
    sql: `
-- Files steps make: images, videos and sounds. The bytes live here so a backup holds them too;
-- they go when the task's workspace or org goes.
create table if not exists files (
  id uuid primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  run_id uuid references runs(id) on delete cascade,
  step_id uuid,
  kind text not null,
  mime_type text not null,
  name text not null,
  bytes int not null,
  width int,
  height int,
  seconds numeric(10,2),
  data bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists files_run on files (run_id);
-- The files a step made, and the ones that are part of a task's result: [{id, kind, mimeType, name, bytes, ...}].
alter table run_steps add column if not exists files jsonb;
alter table runs add column if not exists files jsonb;
`,
  },
{
    id: "0015_channels",
    sql: `
-- Channels: a chat, Slack channel or email list linked to a workspace. Results, approvals and
-- problems go out to it; messages in it can start tasks and answer approvals.
create table if not exists channels (
  id uuid primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  connection_id uuid not null references connections(id) on delete cascade,
  name text not null,
  address text not null,
  sends jsonb not null default '["results","approvals","problems"]',
  task_type_id uuid references task_types(id) on delete set null,
  who_can_start text not null default 'linked',
  enabled boolean not null default true,
  created_by uuid references users(id),
  last_sent_at timestamptz,
  last_received_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index if not exists channels_ws on channels (workspace_id);
create unique index if not exists channels_address on channels (connection_id, address);

-- A person's account in a chat app, linked to their Ubyss account with a one-time code.
create table if not exists channel_identities (
  connection_id uuid not null references connections(id) on delete cascade,
  external_id text not null,
  org_id uuid not null references orgs(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  external_name text,
  created_at timestamptz not null default now(),
  primary key (connection_id, external_id)
);
create table if not exists channel_link_codes (
  code_hash text primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  connection_id uuid not null references connections(id) on delete cascade,
  expires_at timestamptz not null
);

-- Every message in and out. Out: one per event (event_key), so nothing is sent twice.
create table if not exists channel_messages (
  id uuid primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  channel_id uuid not null references channels(id) on delete cascade,
  direction text not null,
  status text not null,
  event_key text,
  run_id uuid references runs(id) on delete set null,
  approval_id uuid references approvals(id) on delete set null,
  external_id text,
  thread text,
  reply_key text,
  sender text,
  payload jsonb,
  text text not null default '',
  error text,
  attempts int not null default 0,
  next_try_at timestamptz,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create unique index if not exists channel_messages_event on channel_messages (channel_id, event_key) where event_key is not null;
create index if not exists channel_messages_channel on channel_messages (channel_id, created_at desc);
create index if not exists channel_messages_run on channel_messages (run_id) where run_id is not null;
create index if not exists channel_messages_reply on channel_messages (reply_key) where reply_key is not null;
create index if not exists channel_messages_pending on channel_messages (next_try_at) where status = 'pending';

-- Where polling left off, per connection.
create table if not exists channel_cursors (
  connection_id uuid primary key references connections(id) on delete cascade,
  cursor text,
  updated_at timestamptz not null default now()
);

-- Inbox items the channels have looked at. Earlier ones are not sent anywhere.
alter table inbox_items add column if not exists channels_done boolean not null default false;
update inbox_items set channels_done = true where not channels_done;
create index if not exists inbox_items_channels on inbox_items (created_at) where not channels_done;
`,
  },
  {
    id: "0016_event_triggers",
    sql: `
-- Triggers from other systems' events. Every event is kept first, deduplicated on the
-- sender's own id, and only then matched to triggers, so retries never start a second task
-- and every event can be looked at and replayed.
alter table triggers add column if not exists connection_id uuid references connections(id) on delete cascade;
alter table triggers add column if not exists event_types text[] not null default '{}';
alter table triggers add column if not exists filter jsonb;
alter table triggers add column if not exists options jsonb not null default '{}';
alter table triggers add column if not exists last_event_at timestamptz;
create index if not exists triggers_connection on triggers (connection_id) where kind = 'event';

create table trigger_events (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  -- A connection's id, or "webhook:<trigger id>" for a trigger's own address.
  source text not null,
  external_id text not null,
  type text not null,
  subject text,
  summary text,
  link text,
  actor jsonb,
  data jsonb,
  duplicates integer not null default 0,
  received_at timestamptz not null default now(),
  -- A worker holds the event while it matches it; one that dies lets go when this passes.
  leased_until timestamptz,
  processed_at timestamptz,
  unique (source, external_id)
);
create index trigger_events_pending on trigger_events (received_at) where processed_at is null;
create index trigger_events_received on trigger_events (received_at);

-- What one event did for one trigger. The key makes "one start per event per trigger" hold
-- even if two workers see the same event.
create table trigger_matches (
  event_id uuid not null references trigger_events(id) on delete cascade,
  trigger_id uuid not null references triggers(id) on delete cascade,
  outcome text not null,
  reason text,
  run_id uuid,
  created_at timestamptz not null default now(),
  primary key (event_id, trigger_id)
);
create index trigger_matches_trigger on trigger_matches (trigger_id, created_at desc);

create table trigger_cursors (
  connection_id uuid primary key references connections(id) on delete cascade,
  cursor text,
  updated_at timestamptz not null default now()
);
`,
  },
  {
    id: "0017_loop_guards",
    sql: `
-- Loop guards between tasks. An event keeps a fingerprint (itself without ids, times and
-- numbers) and a SimHash of its words, so a loop that sends the same thing under new ids
-- is still recognised; and the task whose call to this server produced it, so a chain of
-- triggers set off by tasks can be followed and cut.
alter table trigger_events add column if not exists fingerprint text;
alter table trigger_events add column if not exists simhash text;
alter table trigger_events add column if not exists cause_run_id uuid;
create index if not exists trigger_matches_trigger on trigger_matches (trigger_id, outcome);
`,
  },
  {
    id: "0018_write_journal",
    sql: `
-- What tasks wrote to outside apps (a comment, a chat message, an email), kept for a day as
-- hashes of the text. Most apps drop Ubyss's cause header, so an event that comes back
-- repeating a task's own words is linked to that task this way instead.
create table if not exists outbound_writes (
  id uuid primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  root_run_id uuid not null,
  run_id uuid not null,
  step_id uuid,
  target text not null,
  keys jsonb not null,
  at timestamptz not null default now()
);
create index if not exists outbound_writes_org_at on outbound_writes (org_id, at desc);
alter table trigger_events add column if not exists echo_of text;
`,
  },
  {
    id: "0019_token_decisions",
    sql: `
-- An approval decided with an access token (an agent acting for a person) names that token,
-- so the history says the agent decided, not the person who owns the token.
alter table approvals add column if not exists decided_token_id uuid references api_tokens(id) on delete set null;
`,
  },
  {
    id: "0020_search",
    sql: `
-- Search across every workspace a person can see. Each task keeps a weighted word index that
-- Postgres updates itself: the title counts most, then the brief, then the result and any error.
-- Results are cut at 200,000 characters, well under the index's own limit, so a long answer
-- can never stop a task from saving.
alter table runs add column if not exists search tsvector generated always as (
  setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('english', brief), 'B') ||
  setweight(to_tsvector('english', left(coalesce(output, ''), 200000)), 'C') ||
  setweight(to_tsvector('english', left(coalesce(error, ''), 2000)), 'D')
) stored;
create index if not exists runs_search on runs using gin (search);

-- Typo matching on titles ("refil" finds "Refill"). pg_trgm ships with Postgres; where it cannot
-- be installed, search still works, only without typo matching.
-- Each block stays on one line: the migration runner splits statements at a semicolon that ends a line.
do $$ begin create extension if not exists pg_trgm with schema public; exception when others then raise notice 'pg_trgm is not available, so search will not match typos'; end $$;
do $$ begin create index if not exists runs_title_trgm on runs using gin (title public.gin_trgm_ops); create index if not exists task_types_name_trgm on task_types using gin (name public.gin_trgm_ops); exception when others then raise notice 'search runs without trigram indexes'; end $$;
`,
  },
  {
    id: "0021_ubyss",
    sql: `
-- The platform was renamed from Conclave to Ubyss, and its own modules with it: conclave/anthropic
-- is now ubyss/anthropic. Saved connections and spend rows move to the new ids; the module
-- registry still reads an old id it meets anywhere else.
update connections set module_id = 'ubyss/' || substr(module_id, 10) where module_id like 'conclave/%';
update usage_ledger set module_id = 'ubyss/' || substr(module_id, 10) where module_id like 'conclave/%';
`,
  },
  {
    id: "0022_deciders",
    sql: `
-- An approval may be answered by a model role instead of a person. The decider (role, what to check,
-- what to do when unsure) is kept with the approval; auto_status is 'deciding' until the model has
-- answered, then 'decided' or 'unsure' (handed to people). decided_by_role names the role that decided.
alter table approvals add column if not exists decider jsonb;
alter table approvals add column if not exists auto_status text;
alter table approvals add column if not exists auto_reason text;
alter table approvals add column if not exists decided_by_role text;
-- Who answers "Ask first" rules in a workspace when not a person.
alter table workspaces add column if not exists permission_decider jsonb;
`,
  },
  {
    id: "0023_resume",
    sql: `
-- A failed or cancelled task can be resumed in place: steps that succeeded keep their results and only
-- what failed, and what comes after it, runs again. resumed_at starts fresh counts for retries and the
-- per-task call caps; resume_calls is the call count at that moment; resumes counts how often.
alter table runs add column if not exists resumed_at timestamptz;
alter table runs add column if not exists resume_calls integer not null default 0;
alter table runs add column if not exists resumes integer not null default 0;
`,
  },
  {
    id: "0024_cost_plans",
    sql: `
-- The model catalog: prices, limits and abilities of models from public lists (LiteLLM's price map,
-- OpenRouter's model list), one row per list, refreshed daily. Shared by every org: it holds no
-- customer data. A failed refresh keeps the last good list and records why.
create table if not exists model_catalog (
  source text primary key,
  url text,
  fetched_at timestamptz,
  entries jsonb not null default '[]',
  error text
);
-- The budget plan a task was started with: its ceiling and the steps moved to another model or effort.
alter table runs add column if not exists plan jsonb;
`,
  },
  {
    id: "0025_plan_history",
    sql: `create index if not exists runs_plan_history on runs (task_type_id, created_at desc, id desc);`,
  },
  {
    id: "0026_output_ratings",
    sql: `create table if not exists output_ratings (
      step_id uuid not null references run_steps(id) on delete cascade,
      user_id uuid not null references users(id) on delete cascade,
      requirements smallint not null check (requirements between 0 and 100),
      grounding smallint check (grounding between 0 and 100),
      creativity smallint check (creativity between 0 and 100),
      primary key(step_id, user_id)
    );`,
  },
  {
    id: "0027_planner_beta",
    sql: `alter table workspaces add column if not exists planner_enabled boolean not null default false;`,
  },
  {
    id: "0028_delivery_and_accounting",
    sql: `
create index if not exists held_by_connection on budget_reservations(connection_id) where status = 'held';
create index if not exists held_by_run on budget_reservations(run_id) where status = 'held';
alter table connections add column if not exists config_revision integer not null default 0;
update connections set status = 'unknown', status_detail = 'Verify with your next dictation.', last_checked_at = null
  where module_id like 'ubyss/speech-%' and status = 'working';
create index if not exists channel_sending on channel_messages(next_try_at) where status = 'sending';
create table if not exists channel_inbox (
  id bigserial primary key,
  connection_id uuid not null references connections(id) on delete cascade,
  event_key text not null,
  payload jsonb,
  available_at timestamptz not null default now(),
  attempts integer not null default 0,
  run_id uuid,
  unique(connection_id, event_key)
);
create index if not exists channel_inbox_due on channel_inbox(connection_id, available_at, id) where payload is not null;
`,
  },
  {
    id: "0029_inbox_give_up",
    sql: `
-- A chat event that keeps failing is set aside after a few tries: its payload is cleared and the last
-- error kept, so it no longer comes back every ten minutes.
alter table channel_inbox add column if not exists error text;
`,
  },
  {
    id: "0030_delivery_scans_and_retention",
    sql: `
-- Delivery reads only what has not gone out: pending, held for quiet hours, or claimed by a server.
create index if not exists inbox_to_deliver on inbox_items (created_at) where delivery in ('pending', 'held', 'sending');
-- Old events and chat-event keys are cleared after a while; these say how old each is.
create index if not exists outbox_published on outbox (published_at) where published_at is not null;
alter table channel_inbox add column if not exists received_at timestamptz not null default now();
create index if not exists channel_inbox_done on channel_inbox (received_at) where payload is null;
-- A step past the call caps holds a claim until it ends, so steps running side by side count each other.
create table if not exists call_claims (
  run_id uuid not null references runs(id) on delete cascade,
  step_key text not null,
  root_run_id uuid not null,
  connection_id uuid,
  at timestamptz not null default now(),
  primary key (run_id, step_key)
);
create index if not exists call_claims_root on call_claims (root_run_id, connection_id);
`,
  },
  {
    id: "0031_workspace_avatars",
    sql: `
alter table workspaces add column if not exists avatar text;
with numbered as (
  select id, row_number() over (partition by org_id order by created_at, id) as seq
  from workspaces where archived_at is null
)
update workspaces w set avatar = lpad((((n.seq - 1) % 48) + 1)::text, 2, '0')
from numbered n where w.id = n.id and w.avatar is null;
create table if not exists workspace_images (
  workspace_id uuid primary key references workspaces(id) on delete cascade,
  image bytea not null
);
`,
  },
  {
    id: "0032_paged_lists",
    sql: `
-- The inbox and a workspace's task list are read a page at a time, newest first.
create index if not exists inbox_user_created on inbox_items (user_id, created_at desc);
create index if not exists runs_workspace_settled on runs (workspace_id, created_at desc)
  where parent_run_id is null and status in ('succeeded', 'failed', 'cancelled');
`,
  },
  {
    id: "0033_trigger_log_pages",
    sql: `
-- A trigger's event log is read a page at a time, newest first.
create index if not exists trigger_events_received on trigger_events (received_at desc, id desc);
`,
  },
  {
    id: "0034_password_resets",
    sql: `
-- Single-use links to choose a new password (ACC-007), stored as hashes only.
create table if not exists password_resets (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists password_resets_user on password_resets (user_id) where used_at is null;
`,
  },
  {
    id: "0035_feedback",
    sql: `
-- What testers send from "Send feedback", and errors the app and server catch, for owners to read.
create table if not exists feedback (
  id uuid primary key,
  org_id uuid references orgs(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  kind text not null,
  message text not null,
  page text,
  detail jsonb not null default '{}',
  fingerprint text,
  count integer not null default 1,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists feedback_org_created on feedback (org_id, created_at desc, id desc);
create index if not exists feedback_fingerprint on feedback (fingerprint, last_seen_at desc) where fingerprint is not null;
`,
  },
  {
    id: "0036_agent_connects",
    sql: `
-- An agent (the Ubyss plugin in Claude Code, Codex, …) asks for a token by code; a signed-in person approves it
-- on the /connect page (OAuth 2.0 device authorization, RFC 8628). The device code is kept only as a hash.
create table if not exists agent_connects (
  id uuid primary key,
  user_code text not null unique,
  device_hash text not null unique,
  client_name text not null,
  scopes jsonb not null,
  status text not null default 'pending',
  approved_by uuid references users(id) on delete cascade,
  org_id uuid references orgs(id) on delete cascade,
  granted_scopes jsonb,
  last_poll_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
`,
  },
  {
    id: "0037_variables",
    sql: `
-- Named values a workflow reads as {{vars.key}}: the organisation's, and a workspace's, which win over the
-- organisation's of the same key. A secret's value lives sealed in secrets and is never given to a template,
-- code or a prompt; value is then empty.
create table if not exists variables (
  id uuid primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  workspace_id uuid references workspaces(id) on delete cascade,
  key text not null,
  value text not null default '',
  secret_id uuid references secrets(id) on delete set null,
  description text not null default '',
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create unique index if not exists variables_org_key on variables (org_id, key) where workspace_id is null;
create unique index if not exists variables_workspace_key on variables (workspace_id, key) where workspace_id is not null;
`,
  },
  {
    id: "0038_variable_types",
    sql: `
-- What a variable's text means when a workflow reads it: text, number, boolean, list (one item per line) or json.
alter table variables add column if not exists type text not null default 'text';
`,
  },
  {
    id: "0039_unclaimed_uploads",
    sql: `
-- Uploads no task has claimed yet (MVP item 6): the hourly sweep finds those older than a day here.
create index if not exists files_unclaimed on files (created_at) where run_id is null;
`,
  },
  {
    id: "0040_file_links",
    sql: `
-- Public links to task files (MVP item 9). Off until a workspace turns them on. The address carries the id and
-- an HMAC of it; the token itself is never stored.
alter table workspaces add column if not exists public_links boolean not null default false;
create table if not exists file_links (
  id uuid primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  file_id uuid not null references files(id) on delete cascade,
  -- The task that made it through {{steps.<key>.links}}; null when a person did.
  run_id uuid references runs(id) on delete cascade,
  created_by uuid references users(id) on delete set null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  opens int not null default 0,
  last_opened_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists file_links_workspace on file_links (workspace_id, created_at) where revoked_at is null;
create index if not exists file_links_file on file_links (file_id);
create unique index if not exists file_links_task on file_links (file_id, run_id) where run_id is not null and revoked_at is null;
`,
  },
  {
    id: "0041_file_storage",
    sql: `
-- Where each file's bytes live (MVP item 10): 'db' (the data column), 'disk' or 's3' (the server's own storage),
-- or 'connection' (a workspace's cloud storage). A file stays where it was written when storage changes.
alter table files add column if not exists store text not null default 'db';
alter table files add column if not exists store_key text;
alter table files add column if not exists connection_id uuid references connections(id);
alter table files alter column data drop not null;
create index if not exists files_workspace_bytes on files (workspace_id) include (bytes);
create index if not exists files_connection on files (connection_id) where connection_id is not null;
-- A workspace's storage: its own connection (null: the server's), and a size limit (null: the server's default).
alter table workspaces add column if not exists storage_connection_id uuid references connections(id) on delete set null;
alter table workspaces add column if not exists storage_limit_bytes bigint;
-- Bytes kept outside the database outlive their row for a moment: a deleted row leaves a note here, and the
-- hourly sweep removes the bytes, retrying until it can.
create table if not exists file_tombstones (
  id bigserial primary key,
  store text not null,
  store_key text not null,
  connection_id uuid,
  org_id uuid not null,
  attempts int not null default 0,
  created_at timestamptz not null default now()
);
-- One line: migrations split at a semicolon that ends a line.
create or replace function files_tombstone() returns trigger language plpgsql as $$ begin if old.store <> 'db' and old.store_key is not null then insert into file_tombstones (store, store_key, connection_id, org_id) values (old.store, old.store_key, old.connection_id, old.org_id); end if; return old; end $$;
drop trigger if exists files_tombstone on files;
create trigger files_tombstone after delete on files for each row execute function files_tombstone();
`,
  },
  {
    id: "0042_workspace_store",
    sql: `
create table if not exists store_records (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  bucket text not null,
  key text not null,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key(workspace_id, bucket, key)
);
`,
  },
  {
    id: "0043_connection_pacing",
    sql: `
alter table connections add column if not exists calls_per_minute integer check (calls_per_minute between 1 and 60000);
alter table connections add column if not exists next_call_at timestamptz;
`,
  },
  {
    id: "0044_http_outbox",
    sql: `
create table http_outbox (
  step_id uuid not null references run_steps(id) on delete cascade,
  part integer not null,
  state text not null check (state in ('queued','sending','sent')),
  created_at timestamptz not null default now(),
  primary key(step_id, part)
);
`,
  },
  {
    id: "0045_integration_catalogue",
    sql: `
create table integration_catalogue (
  id text primary key, source text not null, plugin jsonb not null,
  active boolean not null default true, pending jsonb, search_text text not null, seen_at timestamptz not null default now()
);
create index integration_catalogue_source on integration_catalogue(source,seen_at);
create table integration_reviews (
  org_id uuid not null references orgs(id) on delete cascade,
  id text not null, approved jsonb not null, primary key(org_id,id)
);
create table integration_sync (
  source text primary key, due timestamptz not null, lease uuid, cursor text,
  started timestamptz, completed timestamptz
);
`,
  },
  {
    // MVP item 23: saving makes a draft, publishing writes a version. task_types.workflow stays the live workflow,
    // so tasks, triggers and agents read it as before.
    id: "0046_task_type_versions",
    sql: `
alter table task_types add column version int not null default 1;
alter table task_types add column draft jsonb;
alter table task_types add column draft_at timestamptz;
alter table task_types add column draft_by uuid;
create table task_type_versions (
  id uuid primary key,
  task_type_id uuid not null references task_types(id) on delete cascade,
  version int not null,
  key text not null,
  name text not null,
  description text not null default '',
  input_fields jsonb not null,
  workflow jsonb not null,
  note text not null default '',
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (task_type_id, version)
);
insert into task_type_versions (id, task_type_id, version, key, name, description, input_fields, workflow, note)
  select gen_random_uuid(), id, 1, key, name, description, input_fields, workflow, 'Before versions' from task_types;
`,
  },
  {
    // MVP items 20 and 21: a test run starts from the draft, may stop at a step, and uses its pins.
    id: "0047_test_runs",
    sql: `
alter table runs add column test boolean not null default false;
`,
  },
  {
    // MVP item 28: one level of folders, and tags, for workspaces and task types.
    id: "0048_folders_tags",
    sql: `
alter table workspaces add column folder text not null default '';
alter table workspaces add column tags text[] not null default '{}';
alter table task_types add column folder text not null default '';
alter table task_types add column tags text[] not null default '{}';
`,
  },
  {
    // MVP item 33: a task type offered as a tool at the workspace's MCP address.
    id: "0049_mcp_tools",
    sql: `
alter table task_types add column mcp boolean not null default false;
`,
  },
  {
    // MVP item 30: conversations with an embedded chat, kept on the server so replies survive a reload.
    id: "0050_chats",
    sql: `
create table chat_sessions (
  id uuid primary key,
  trigger_id uuid not null references triggers(id) on delete cascade,
  secret_hash text not null,
  created_at timestamptz not null default now(),
  last_at timestamptz not null default now()
);
create index chat_sessions_trigger on chat_sessions (trigger_id, last_at desc);
create table chat_messages (
  id uuid primary key,
  session_id uuid not null references chat_sessions(id) on delete cascade,
  role text not null,
  text text not null default '',
  status text not null default 'done',
  run_id uuid,
  error text,
  created_at timestamptz not null default now()
);
create index chat_messages_session on chat_messages (session_id, created_at);
`,
  },
  {
    // MVP item 37: what a built-in agent remembers between tasks, by workspace and key.
    id: "0051_agent_memory",
    sql: `
create table agent_memory (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  key text not null,
  messages jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  primary key (workspace_id, key)
);
`,
  },
  {
    // MVP item 38: vectors for search steps, in pgvector. A Postgres without pgvector still starts; search steps then
    // say it is missing. One HNSW index per common size, so each query uses the index for its size.
    id: "0052_vector_chunks",
    sql: `
-- Each block stays on one line: the migration runner splits statements at a semicolon that ends a line.
do $$ begin create extension if not exists vector with schema public; exception when others then raise notice 'pgvector is not installed: vector steps are off'; end $$;
do $$ begin if exists (select 1 from pg_type where typname = 'vector') then execute 'create table vector_chunks (id uuid primary key, workspace_id uuid not null references workspaces(id) on delete cascade, collection text not null, doc text not null default '''', chunk int not null default 0, text text not null, meta jsonb not null default ''{}'', model text not null, dims int not null, embedding vector not null, created_at timestamptz not null default now())'; execute 'create index vector_chunks_doc on vector_chunks (workspace_id, collection, doc)'; execute 'create index vector_chunks_384 on vector_chunks using hnsw ((embedding::vector(384)) vector_cosine_ops) where dims = 384'; execute 'create index vector_chunks_768 on vector_chunks using hnsw ((embedding::vector(768)) vector_cosine_ops) where dims = 768'; execute 'create index vector_chunks_1024 on vector_chunks using hnsw ((embedding::vector(1024)) vector_cosine_ops) where dims = 1024'; execute 'create index vector_chunks_1536 on vector_chunks using hnsw ((embedding::vector(1536)) vector_cosine_ops) where dims = 1536'; end if; end $$;
`,
  },
  {
    // MVP item 39: evaluation datasets per task type, their runs and each row's score.
    id: "0053_evals",
    sql: `
create table eval_sets (
  id uuid primary key,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  task_type_id uuid not null references task_types(id) on delete cascade,
  name text not null,
  scorer jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index eval_sets_task_type on eval_sets (workspace_id, task_type_id);
create table eval_rows (
  id uuid primary key,
  set_id uuid not null references eval_sets(id) on delete cascade,
  position int not null,
  brief jsonb not null,
  expected text not null default ''
);
create index eval_rows_set on eval_rows (set_id, position);
create table eval_runs (
  id uuid primary key,
  set_id uuid not null references eval_sets(id) on delete cascade,
  target text not null,
  scorer jsonb not null,
  status text not null default 'running',
  total int not null,
  cost_usd numeric(14,6) not null default 0,
  created_by uuid,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index eval_runs_set on eval_runs (set_id, created_at desc);
create index eval_runs_open on eval_runs (status) where status = 'running';
create table eval_results (
  id uuid primary key,
  eval_run_id uuid not null references eval_runs(id) on delete cascade,
  row_id uuid,
  run_id uuid,
  status text not null default 'running',
  output text,
  score numeric,
  reason text,
  cost_usd numeric(14,6) not null default 0
);
create index eval_results_run on eval_results (eval_run_id);
`,
  },
  {
    // MVP item 40: starter connections the server keeps in every organisation, and each organisation's allowance on them.
    id: "0054_starter",
    sql: `
alter table connections add column starter_key text;
alter table connections add column starter_hash text;
create unique index connections_starter on connections (org_id, starter_key) where starter_key is not null;
alter table orgs add column starter_allowance_usd numeric(14,6);
`,
  },
  {
    // Saved credentials, kept once per organisation and used by connections through references.
    id: "0055_credentials",
    sql: `
create table credentials (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  name text not null,
  kind text not null,
  service text,
  config jsonb not null default '{}',
  secret_id uuid references secrets(id),
  secret_parts jsonb not null default '[]',
  allowed_hosts jsonb,
  revision integer not null default 0,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index credentials_name on credentials (org_id, lower(name));
create table connection_credentials (
  connection_id uuid not null references connections(id) on delete cascade,
  credential_id uuid not null references credentials(id),
  primary key (connection_id, credential_id)
);
create index connection_credentials_by_credential on connection_credentials (credential_id);
`,
  },
  {
    // Phase 7, running in production: several processes, limits, retention, insights, metrics and log streams.
    id: "0056_production",
    sql: `
create table leases (
  name text primary key,
  holder text not null,
  until timestamptz not null
);
create table server_processes (
  id text primary key,
  role text not null,
  url text,
  started_at timestamptz not null default now(),
  seen_at timestamptz not null default now()
);
create table bridge_links (
  device_id uuid primary key,
  process_id text not null,
  generation bigint not null,
  targets jsonb not null default '[]',
  updated_at timestamptz not null default now()
);
alter table orgs add column max_running integer;
alter table task_types add column max_running integer;
alter table runs add column held_since timestamptz;
alter table runs add column held_by text;
create index runs_held on runs (held_since) where held_since is not null;
create index runs_running_roots on runs (org_id, task_type_id) where status = 'running' and parent_run_id is null;
alter table task_types add column retention jsonb;
alter table task_types add column minutes_saved numeric(10,2);
alter table runs add column pruned_at timestamptz;
create index runs_unpruned on runs (task_type_id, finished_at) where pruned_at is null and finished_at is not null;
create table log_streams (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  name text not null,
  kind text not null,
  events text not null default 'all',
  config jsonb not null default '{}',
  secret_id uuid references secrets(id),
  enabled boolean not null default true,
  audit_at timestamptz not null default now(),
  audit_id uuid,
  runs_at timestamptz not null default now(),
  runs_id uuid,
  locked_until timestamptz,
  locked_by text,
  sent_count bigint not null default 0,
  last_sent_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index log_streams_org on log_streams (org_id);
create index audit_log_at on audit_log (at, id);
create index runs_finished on runs (finished_at, id) where finished_at is not null;
`,
  },
  {
    // Phase 8, administration: outside secret stores, sharing per connection and Git environments.
    id: "0057_admin",
    sql: `
create table secret_stores (
  id uuid primary key,
  org_id uuid not null references orgs(id),
  key text not null,
  name text not null,
  kind text not null,
  config jsonb not null default '{}',
  secret_id uuid references secrets(id),
  last_checked_at timestamptz,
  last_error text,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (org_id, key)
);
create table secret_store_links (
  store_id uuid not null references secret_stores(id),
  connection_id uuid references connections(id) on delete cascade,
  credential_id uuid references credentials(id) on delete cascade
);
create index secret_store_links_store on secret_store_links (store_id);
create index secret_store_links_connection on secret_store_links (connection_id);
create index secret_store_links_credential on secret_store_links (credential_id);

alter table connections add column access text not null default 'org';
alter table connections add column created_by uuid references users(id);
create table connection_shares (
  connection_id uuid not null references connections(id) on delete cascade,
  user_id uuid references users(id) on delete cascade,
  workspace_id uuid references workspaces(id) on delete cascade,
  level text not null default 'use',
  created_at timestamptz not null default now(),
  check ((user_id is null) <> (workspace_id is null))
);
create unique index connection_shares_user on connection_shares (connection_id, user_id) where user_id is not null;
create unique index connection_shares_workspace on connection_shares (connection_id, workspace_id) where workspace_id is not null;

create table org_git (
  org_id uuid primary key references orgs(id),
  repo_url text,
  branch text not null default 'main',
  author_name text not null default 'Ubyss',
  author_email text not null default 'ubyss@localhost',
  secret_id uuid references secrets(id),
  read_only boolean not null default false,
  last_push_at timestamptz,
  last_pull_at timestamptz,
  last_commit text,
  username text,
  /** Each file's hash as last pushed or pulled: tells which side changed since. */
  synced jsonb not null default '{}'
);
alter table workspaces add column git_key text;
create unique index workspaces_git_key on workspaces (org_id, git_key) where git_key is not null;
`,
  },
  {
    id: "0058_personal_library",
    sql: `
create table library_state (
  user_id uuid not null references users(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  primary key (user_id, workspace_id)
);
create table library_folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  workspace_id uuid not null,
  name text not null,
  foreign key (user_id, workspace_id) references library_state on delete cascade
);
create unique index library_folder_name on library_folders(user_id,workspace_id,lower(name));
create table library_items (
  user_id uuid not null,
  workspace_id uuid not null,
  item_id uuid not null,
  run_id uuid not null references runs(id) on delete cascade,
  bookmarked boolean,
  folder_id uuid references library_folders(id) on delete set null,
  primary key (user_id,workspace_id,item_id),
  foreign key (user_id,workspace_id) references library_state on delete cascade
);
create index library_folder_items on library_items(folder_id) where folder_id is not null;
create index library_run_items on library_items(run_id);
`,
  },
  {
    id: "0059_editions",
    sql: `
create table plan_versions (
  code text not null,
  version integer not null check(version > 0),
  label text not null,
  seats integer not null check(seats > 0),
  monthly_runs integer not null check(monthly_runs >= 0),
  concurrency integer not null check(concurrency > 0),
  storage_bytes bigint not null check(storage_bytes >= 0),
  bytes_per_seat bigint not null default 0 check(bytes_per_seat >= 0),
  file_bytes bigint not null check(file_bytes > 0),
  public_links integer not null check(public_links >= 0),
  support text not null,
  primary key(code,version)
);
insert into plan_versions values
  ('free',1,'Cloud Free',1,100,1,209715200,0,26214400,20,'Documentation'),
  ('plus',1,'Cloud Plus',1,1000,3,5000000000,0,52428800,100,'Email'),
  ('team',1,'Cloud Team',3,5000,10,25000000000,5000000000,52428800,500,'Priority');
create table org_entitlements (
  org_id uuid primary key references orgs(id) on delete cascade,
  code text not null default 'free',
  version integer not null default 1,
  extra_seats integer not null default 0 check(extra_seats >= 0),
  extra_bytes bigint not null default 0 check(extra_bytes >= 0),
  anchor timestamptz not null default now(),
  foreign key(code,version) references plan_versions(code,version)
);
create table plan_overrides (
  org_id uuid not null references org_entitlements(org_id) on delete cascade,
  metric text not null check(metric in ('seats','runs','concurrency','storage','file','links')),
  allowance bigint not null check(allowance >= 0),
  reason text not null check(length(trim(reason)) > 0),
  author text not null check(length(trim(author)) > 0),
  expires_at timestamptz not null,
  primary key(org_id,metric)
);
-- Independent of task retention. Exactly one admission per root, including editor tests.
create table run_usage (
  run_id uuid primary key,
  org_id uuid not null references orgs(id) on delete cascade,
  workspace_id uuid not null,
  started_at timestamptz not null,
  test boolean not null
);
create index run_usage_period on run_usage(org_id,started_at);
create index runs_usage_lookup on runs(org_id,created_at) where parent_run_id is null;
create index files_usage_lookup on files(org_id,store);
create table cloud_signup (
  email text primary key,
  code_hash text not null,
  expires_at timestamptz not null
);
`,
  },
  {
    id: "0060_review_fixes",
    sql: `
-- Embedded sign-in tokens already used, shared by every process (MVP item 52).
create table embed_tokens (
  id text primary key,
  until timestamptz not null
);
-- Who may point connections and credentials at a secret store (MVP item 47).
alter table secret_stores add column usable_by text not null default 'owners' check (usable_by in ('owners', 'editors'));
-- One answer pending per chat conversation (MVP item 30). Older duplicates are closed first.
update chat_messages m set status = 'failed', error = 'Replaced by a later message'
 where m.status = 'pending' and exists (
   select 1 from chat_messages o where o.session_id = m.session_id and o.status = 'pending' and (o.created_at, o.id) > (m.created_at, m.id));
create unique index chat_messages_one_pending on chat_messages (session_id) where status = 'pending';
`,
  },
  {
    id: "0061_cloud_registration",
    sql: `
alter table cloud_signup add column attempts integer not null default 0;
alter table cloud_signup add column purpose text not null default 'signup';
create index cloud_signup_expiration on cloud_signup(expires_at);
create table registration_limits (
  bucket text primary key,
  hits int not null,
  expires_at timestamptz not null
);
create index registration_expiration on registration_limits(expires_at);
create table registration_origins (
  org_id uuid primary key references orgs(id) on delete cascade,
  creator uuid not null references users(id),
  mailbox text not null
);
create index registration_creator on registration_origins(creator);
create index registration_mailbox on registration_origins(mailbox);
create table registration_blocks (
  mailbox text not null,
  user_id uuid primary key references users(id),
  removed boolean not null default false,
  created_at timestamptz not null default now()
);
create index registration_block_mailbox on registration_blocks(mailbox);
create table registration_events (
  id bigserial primary key, user_id uuid not null, action text not null, created_at timestamptz not null default now()
);
`,
  },
  {
    id: "0062_recovery_status",
    sql: `
create table recovery_status (
  singleton boolean primary key default true check (singleton),
  last_snapshot timestamptz,
  failed boolean not null default false
);
`,
  },
  {
    id: "0063_paddle",
    sql: `
create table billing_accounts (
  org_id uuid primary key references org_entitlements(org_id) on delete cascade,
  environment text not null,
  intent uuid unique, payer uuid, transaction_id text unique, subscription_id text unique,
  customer_id text, requested jsonb, status text not null default 'none',
  renewal timestamptz, ending timestamptz, grace timestamptz, valid_until timestamptz,
  next_sync timestamptz not null default now(), failures int not null default 0
);
create index billing_due on billing_accounts(next_sync) where status not in ('none','canceled');
create table billing_events (
  event_id text primary key, kind text not null, reference text not null, environment text not null, transaction_id text,
  received timestamptz not null default now(), attempts int not null default 0,
  due timestamptz not null default now(), state text not null default 'queued'
);
create index billing_queue on billing_events(due) where state='queued';
create table billing_history (
  id bigserial primary key, org_id uuid not null references orgs(id) on delete cascade,
  actor uuid, action text not null, subscription_id text, details jsonb, created_at timestamptz not null default now()
);
create index billing_history_org on billing_history(org_id,created_at);
`,
  },
  {
    id: "0064_phone_tokens",
    sql: `
-- Tokens held by a paired phone are listed under Settings, Phones as well.
alter table api_tokens add column phone boolean not null default false;
`,
  },
  {
    id: "0065_monitoring",
    sql: `
create index runs_prod_finished on runs(org_id,finished_at) where parent_run_id is null and not test and finished_at is not null;
create index runs_prod_admission on runs(created_at,org_id,id) where parent_run_id is null;
create index feedback_recent_errors on feedback(last_seen_at,org_id) where fingerprint is not null and resolved_at is null and count>=3;
create index billing_event_attention on billing_events(state,received) where state in ('queued','review');
`,
  },
  {
    id: "0066_cloud_hardening",
    sql: `
alter table file_tombstones add column due timestamptz default now() not null, add column lease uuid;
create index cleanup_due on file_tombstones(due,id) where attempts<20;
create table upload_reservations(id uuid primary key,org_id uuid not null,workspace_id uuid not null,bytes bigint not null,store text not null,connection_id uuid,provider_key text,store_key text not null,expires timestamptz not null default now()+interval '1 hour');
create index upload_org on upload_reservations(org_id);
create index upload_workspace on upload_reservations(workspace_id);
create index upload_expiry on upload_reservations(expires);
create table run_days(org_id uuid not null,day timestamptz not null,used bigint not null,primary key(org_id,day));
lock table run_usage in share row exclusive mode;
insert into run_days select org_id,date_trunc('day',started_at,'UTC'),count(*) from run_usage where not test group by 1,2;
create function track_run_day() returns trigger language plpgsql as $$ begin
 if tg_op <> 'INSERT' and not old.test then update run_days set used=used-1 where org_id=old.org_id and day=date_trunc('day',old.started_at,'UTC'); end if; if tg_op <> 'DELETE' and not new.test then insert into run_days values(new.org_id,date_trunc('day',new.started_at,'UTC'),1) on conflict(org_id,day) do update set used=run_days.used+1; end if; return null; end $$;
create trigger count_admissions after insert or delete or update on run_usage for each row execute function track_run_day();
create index editor_usage on run_usage(org_id,started_at) where test;
create index editor_active on runs(org_id) where test and status in ('queued','running');
create table storage_totals(workspace_id uuid primary key,org_id uuid not null,bytes bigint not null,hosted bigint not null,files bigint not null);
create index storage_org on storage_totals(org_id);
lock table files in share row exclusive mode;
insert into storage_totals select workspace_id,org_id,sum(bytes),coalesce(sum(bytes) filter(where store <> 'connection'),0),count(*) from files group by workspace_id,org_id;
create function track_storage() returns trigger language plpgsql as $$ begin
 if tg_op <> 'INSERT' then update storage_totals set bytes=bytes-old.bytes,hosted=hosted-case when old.store='connection' then 0 else old.bytes end,files=files-1 where workspace_id=old.workspace_id; end if; if tg_op <> 'DELETE' then insert into storage_totals values(new.workspace_id,new.org_id,new.bytes,case when new.store='connection' then 0 else new.bytes end,1) on conflict(workspace_id) do update set bytes=storage_totals.bytes+excluded.bytes,hosted=storage_totals.hosted+excluded.hosted,files=storage_totals.files+1; end if; return null; end $$;
create trigger storage_change after insert or delete or update of bytes,store,workspace_id on files for each row execute function track_storage();
alter table billing_accounts add column operation uuid, add column operation_until timestamptz;
`,
  },
];
