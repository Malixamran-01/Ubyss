import { LOG_STREAM_EVENTS, LOG_STREAM_KINDS, type LogStreamDto, type LogStreamEvents, type LogStreamKind } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../lib/api";
import { useMe } from "../../lib/auth";
import { ago } from "../../lib/format";
import { Button, Card, ChoiceMenu, CloseButton, cx, ErrorLine, ErrorNote, Field, Info, Input, type MenuItem, Modal, MoreButton, Segmented, useContextMenu } from "../../ui";
import { confirmAction } from "../../ui/confirm";
import * as Icons from "../../ui/icons";

/**
 * How the organisation's tasks run in production (Phase 7): how many may run at once, and where its audit
 * trail and task outcomes are streamed.
 */
export function OperationsSection() {
  return (
    <div className="flex max-w-[860px] flex-col gap-5">
      <HealthSummary />
      <RunLimitCard />
      <LogStreamsCard />
    </div>
  );
}

function HealthSummary() {
  const org = useMe().org.id;
  const health = useQuery({
    queryKey: ["operations-health", org],
    queryFn: api.operationsHealth,
    refetchInterval: 30_000,
    retry: 1,
  });
  const data = health.data;
  return (
    <section aria-labelledby="operations-health" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="operations-health" className="m-0 text-base font-medium">Production health</h3>
        <Button busy={health.isFetching} onClick={() => void health.refetch()}>Check now</Button>
      </div>
      {health.isPending && <span role="status" className="text-sm text-muted">Checking services…</span>}
      <ErrorNote error={health.error}/>
      {data && <>
        <p className="m-0 text-xs text-muted">
          {health.error ? "Last successful check" : "Checked"} {new Date(data.checkedAt).toLocaleTimeString()} · Last 24 hours
        </p>
        <dl className="m-0 grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
          {[
            ["Succeeded", data.succeeded], ["Failed", data.failed],
            ["95th percentile", data.duration === null ? "—" : data.duration.toFixed(1) + " s"],
            ["Held now", data.held],
          ].map(([label,value]) => <div key={label}>
            <dt className="text-ink-2">{label}</dt>
            <dd className="m-0 mt-1 text-base font-medium tabular-nums">{value}</dd>
          </div>)}
        </dl>
        <div role="status" className="text-sm">
          {data.alerts.map(message => <p className="m-0 py-1 text-warn-ink" key={message}>{message}</p>)}
          {!health.error && !data.alerts.length && <span className="text-ink-2">No active service alerts</span>}
        </div>
      </>}
    </section>
  );
}

function RunLimitCard() {
  const qc = useQueryClient();
  const limit = useQuery({ queryKey: ["run-limit"], queryFn: api.runLimit, refetchInterval: 15_000 });
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? (limit.data?.maxRunning ? String(limit.data.maxRunning) : "");
  const save = useMutation({
    mutationFn: () => api.setRunLimit(shown.trim() ? Number(shown) : null),
    onSuccess: (d) => {
      qc.setQueryData(["run-limit"], d);
      setTyped(null);
    },
  });
  const changed = typed !== null && typed.trim() !== (limit.data?.maxRunning ? String(limit.data.maxRunning) : "");
  return (
    <Card as="section" aria-labelledby="run-limit-title" className="flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="run-limit-title" className="m-0 flex items-center gap-1.5 text-[15px] font-medium">
          Tasks running at once
          <Info label="About tasks running at once">
            Past this many, new tasks wait in the queue, oldest first, and start as others finish. Tasks waiting on a
            person don't take a place; sub-tasks and test runs from the editor don't count. Each task type can have
            a lower limit of its own in its run settings
          </Info>
        </h3>
        <span className="flex-1" />
        {limit.data ? (
          <span className="text-[13px] text-ink-2">
            <span className="font-mono">{limit.data.running}</span> running now
            {limit.data.held ? (
              <>
                {" · "}
                <span className="font-mono">{limit.data.held}</span> waiting for a place
              </>
            ) : null}
          </span>
        ) : null}
      </div>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Most at once" htmlFor="run-limit">
          <Input
            id="run-limit"
            inputMode="numeric"
            placeholder="No limit"
            className="w-40 font-mono"
            value={shown}
            onChange={(e) => setTyped(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
          />
        </Field>
        <Button type="submit" disabled={!changed || save.isPending || (shown.trim() !== "" && Number(shown) < 1)}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        {limit.data?.maxRunning && !typed ? (
          <Button type="button" variant="ghost" onClick={() => setTyped("")}>
            Remove the limit
          </Button>
        ) : null}
      </form>
      <ErrorNote error={limit.error ?? save.error} />
    </Card>
  );
}

const KIND_NAME: Record<LogStreamKind, string> = { webhook: "Webhook", syslog: "Syslog", sentry: "Sentry" };
const EVENTS_NAME = Object.fromEntries(LOG_STREAM_EVENTS.map((e) => [e.value, e.label])) as Record<LogStreamEvents, string>;

const whereOf = (s: LogStreamDto) =>
  s.kind === "webhook"
    ? (() => {
        try {
          return new URL(s.config.url ?? "").host;
        } catch {
          return "";
        }
      })()
    : s.kind === "syslog"
      ? `${s.config.host}:${s.config.port} · ${(s.config.protocol ?? "tls").toUpperCase()}`
      : "Sentry project";

function LogStreamsCard() {
  const list = useQuery({ queryKey: ["log-streams"], queryFn: api.logStreams, refetchInterval: 20_000 });
  const [open, setOpen] = useState<{ editing: LogStreamDto | null } | null>(null);
  const rows = list.data ?? [];
  return (
    <Card as="section" aria-labelledby="streams-title" className="flex flex-col gap-4 p-5">
      <div className="flex items-center gap-2">
        <h3 id="streams-title" className="m-0 flex items-center gap-1.5 text-[15px] font-medium">
          Log streams
          <Info label="About log streams">
            The audit trail and task outcomes, sent as they happen to a webhook, a syslog server or Sentry. Each
            stream keeps its place, so one that was down gets everything once it is back. Task events carry the task
            type, workspace, cost, time and error, never a brief or a result
          </Info>
        </h3>
        <span className="font-mono text-xs text-muted">{rows.length}</span>
        <span className="flex-1" />
        <Button variant="primary" onClick={() => setOpen({ editing: null })}>
          Add log stream
        </Button>
      </div>
      <ErrorNote error={list.error} />
      {list.data && !rows.length ? <p className="m-0 text-[13px] text-muted">No log streams yet</p> : null}
      {rows.length ? (
        <ul className="m-0 list-none overflow-hidden rounded-xl border border-line p-0">
          {rows.map((s, i) => (
            <StreamRow key={s.id} s={s} first={i === 0} onEdit={() => setOpen({ editing: s })} />
          ))}
        </ul>
      ) : null}
      {open ? <StreamDialog editing={open.editing} onClose={() => setOpen(null)} /> : null}
    </Card>
  );
}

function StreamRow({ s, first, onEdit }: { s: LogStreamDto; first: boolean; onEdit: () => void }) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["log-streams"] });
  const [tested, setTested] = useState<{ ok: boolean; detail: string } | null>(null);
  const test = useMutation({ mutationFn: () => api.testLogStream(s.id), onSuccess: setTested });
  const toggle = useMutation({ mutationFn: () => api.updateLogStream(s.id, { enabled: !s.enabled }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => api.deleteLogStream(s.id), onSuccess: refresh });
  const failing = !!s.lastErrorAt && (!s.lastSentAt || s.lastErrorAt > s.lastSentAt);
  const items: MenuItem[] = [
    { label: "Send a test event", onSelect: () => test.mutate() },
    { label: "Edit…", onSelect: onEdit },
    { label: s.enabled ? "Turn off" : "Turn on", onSelect: () => toggle.mutate() },
    { label: "Copy id", onSelect: () => void navigator.clipboard.writeText(s.id), divider: true },
    {
      label: "Delete log stream…",
      danger: true,
      divider: true,
      onSelect: () =>
        void confirmAction({
          title: `Delete ${s.name}?`,
          body: "Nothing more is sent to it, and its secret is erased. This can't be undone",
          confirm: "Delete",
          danger: true,
        }).then((ok) => ok && remove.mutate()),
    },
  ];
  const ctx = useContextMenu(() => ({ title: s.name, items }));
  return (
    <li
      {...ctx.bind(null)}
      tabIndex={0}
      aria-label={s.name}
      className={cx(
        "grid min-h-[60px] grid-cols-[minmax(0,1fr)_auto_auto_32px] items-center gap-4 px-4 outline-none transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 max-md:grid-cols-[minmax(0,1fr)_32px]",
        !first && "border-t border-line-soft",
      )}
    >
      <span className="flex min-w-0 flex-col gap-0.5 py-3">
        <span className={cx("truncate", s.enabled ? "text-ink" : "text-muted")}>{s.name}</span>
        <span className="truncate text-[13px] text-muted">
          {KIND_NAME[s.kind]} · {whereOf(s)} · {EVENTS_NAME[s.events]}
        </span>
      </span>
      <span className="text-[13px] text-ink-2 max-md:hidden">
        {!s.enabled ? (
          <span className="text-muted">Off</span>
        ) : failing ? (
          <ErrorLine raw={s.lastError} label="Failing" />
        ) : (
          <>
            <span className="font-mono">{s.sentCount.toLocaleString()}</span> sent
          </>
        )}
      </span>
      <span className="w-32 text-right text-xs text-muted max-md:hidden" title={s.lastSentAt ? new Date(s.lastSentAt).toLocaleString() : undefined}>
        {s.lastSentAt ? `Last ${ago(s.lastSentAt)}` : "Nothing sent yet"}
      </span>
      {ctx.menu}
      <MoreButton items={items} title={s.name} label={`More for ${s.name}`} />
      {tested || test.error || toggle.error || remove.error ? (
        <div className="col-span-full flex items-center gap-2 pb-3 text-[13px]">
          {tested ? (
            tested.ok ? (
              <span className="flex items-center gap-1.5 text-ink">
                <Icons.CheckIcon size={16} className="text-good" />
                Test event delivered
              </span>
            ) : (
              <ErrorLine raw={tested.detail} label="Test event failed" />
            )
          ) : null}
          <ErrorNote error={test.error ?? toggle.error ?? remove.error} />
        </div>
      ) : null}
    </li>
  );
}

function StreamDialog({ editing, onClose }: { editing: LogStreamDto | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<LogStreamKind>(editing?.kind ?? "webhook");
  const [name, setName] = useState(editing?.name ?? "");
  const [events, setEvents] = useState<LogStreamEvents>(editing?.events ?? "all");
  const [url, setUrl] = useState(editing?.config.url ?? "");
  const [host, setHost] = useState(editing?.config.host ?? "");
  const [protocol, setProtocol] = useState<"tls" | "tcp" | "udp">(editing?.config.protocol ?? "tls");
  const [port, setPort] = useState(editing?.config.port ? String(editing.config.port) : "");
  const [appName, setAppName] = useState(editing?.config.appName ?? "ubyss");
  const [secret, setSecret] = useState("");
  const save = useMutation({
    mutationFn: () => {
      const config =
        kind === "webhook"
          ? { url: url.trim() }
          : kind === "syslog"
            ? { host: host.trim(), protocol, port: port ? Number(port) : protocol === "tls" ? 6514 : 514, appName: appName.trim() || "ubyss" }
            : {};
      const body = { name: name.trim() || KIND_NAME[kind], events, config, ...(secret.trim() ? { secret: secret.trim() } : {}) };
      return editing ? api.updateLogStream(editing.id, body) : api.createLogStream({ ...body, kind });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["log-streams"] });
      onClose();
    },
  });
  const label = editing ? `Edit ${editing.name}` : "Add log stream";
  return (
    <Modal open onClose={onClose} label={label} width={560} height={600}>
      <div className="flex items-center gap-3 border-b border-line py-4 pr-4 pl-6">
        <h2 className="m-0 flex-1 text-base font-medium">{label}</h2>
        <CloseButton onClick={onClose} />
      </div>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 py-5">
          {!editing ? (
            <Segmented
              label="Send to"
              value={kind}
              onChange={(k) => {
                setKind(k);
                if (k === "sentry" && events === "all") setEvents("failures");
              }}
              options={LOG_STREAM_KINDS.map((k) => ({ value: k.kind, label: k.name }))}
            />
          ) : null}
          <Field label="Name" htmlFor="stream-name">
            <Input id="stream-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={KIND_NAME[kind]} autoFocus />
          </Field>
          <Field label="What it sends" htmlFor="stream-events">
            <ChoiceMenu label="What it sends" value={events} onChange={setEvents} options={LOG_STREAM_EVENTS} className="w-full" />
          </Field>
          {kind === "webhook" ? (
            <>
              <Field label="Address" htmlFor="stream-url">
                <Input id="stream-url" type="url" required className="font-mono text-[13px]" placeholder="https://logs.example.com/ubyss" value={url} onChange={(e) => setUrl(e.target.value)} />
              </Field>
              <Field
                label="Signing secret (optional)"
                htmlFor="stream-secret"
                help="Each request carries X-Ubyss-Timestamp and X-Ubyss-Signature: sha256= and an HMAC-SHA256 of the timestamp, a dot and the body, with this secret"
              >
                <Input id="stream-secret" type="password" autoComplete="off" className="font-mono text-[13px]" placeholder={editing?.hasSecret ? "Saved. Type a new one to change it" : ""} value={secret} onChange={(e) => setSecret(e.target.value)} />
              </Field>
            </>
          ) : kind === "syslog" ? (
            <>
              <div className="grid grid-cols-[minmax(0,1fr)_120px] gap-3">
                <Field label="Host" htmlFor="stream-host">
                  <Input id="stream-host" required className="font-mono text-[13px]" placeholder="logs.example.com" value={host} onChange={(e) => setHost(e.target.value)} />
                </Field>
                <Field label="Port" htmlFor="stream-port">
                  <Input id="stream-port" inputMode="numeric" className="font-mono text-[13px]" placeholder={protocol === "tls" ? "6514" : "514"} value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, "").slice(0, 5))} />
                </Field>
              </div>
              <Field label="Protocol" help="RFC 5424 messages. TLS and TCP frame each one with its length (RFC 6587); UDP sends one per datagram">
                <Segmented
                  label="Protocol"
                  value={protocol}
                  onChange={setProtocol}
                  options={[
                    { value: "tls", label: "TLS" },
                    { value: "tcp", label: "TCP" },
                    { value: "udp", label: "UDP" },
                  ]}
                />
              </Field>
              <Field label="App name" htmlFor="stream-app">
                <Input id="stream-app" className="w-48 font-mono text-[13px]" value={appName} onChange={(e) => setAppName(e.target.value.replace(/\s/g, "").slice(0, 48))} />
              </Field>
            </>
          ) : (
            <Field label="DSN" htmlFor="stream-dsn" help="In Sentry: the project's Settings, Client Keys (DSN)">
              <Input
                id="stream-dsn"
                type="password"
                autoComplete="off"
                required={!editing?.hasSecret}
                className="font-mono text-[13px]"
                placeholder={editing?.hasSecret ? "Saved. Paste a new one to change it" : "https://…@….ingest.sentry.io/…"}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            </Field>
          )}
          <ErrorNote error={save.error} />
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-line px-6 py-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending ? "Saving…" : editing ? "Save" : "Add log stream"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
