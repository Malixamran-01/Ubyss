import {
  SECRET_STORE_KINDS,
  SECURITY_AREA_NAMES,
  secretStoreRef,
  type SecretStoreDto,
  type SecretStoreKind,
  type SecurityFindingDto,
  type SecuritySeverity,
} from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { api } from "../../lib/api";
import { ago } from "../../lib/format";
import { Button, Card, ChoiceMenu, CloseButton, cx, ErrorLine, ErrorNote, Field, Info, Input, LoadingScreen, type MenuItem, Modal, MoreButton, Segmented, Textarea, useContextMenu } from "../../ui";
import { confirmAction } from "../../ui/confirm";
import * as Icons from "../../ui/icons";

const KIND_NAME = Object.fromEntries(SECRET_STORE_KINDS.map((k) => [k.kind, k.name])) as Record<SecretStoreKind, string>;

/** Outside secret stores the organisation reads keys from (MVP item 47). */
export function SecretStoresSection() {
  const list = useQuery({ queryKey: ["secret-stores"], queryFn: api.secretStores });
  const [open, setOpen] = useState<{ editing: SecretStoreDto | null } | null>(null);
  const rows = list.data ?? [];
  return (
    <div className="flex max-w-[860px] flex-col gap-5">
      <Card as="section" aria-labelledby="stores-title" className="flex flex-col gap-4 p-5">
        <div className="flex items-center gap-2">
          <h3 id="stores-title" className="m-0 flex items-center gap-1.5 text-[15px] font-medium">
            Secret stores
            <Info label="About secret stores">
              Keys stay in your own vault. In a connection's or saved credential's secret field, type a reference such
              as {"{{secret:vault.path/to/key#field}}"}. Ubyss reads it when a task needs it, keeps it in memory only, and
              reads it again every few minutes, so a rotated key is picked up without editing anything
            </Info>
          </h3>
          <span className="font-mono text-xs text-muted">{rows.length}</span>
          <span className="flex-1" />
          <Button variant="primary" onClick={() => setOpen({ editing: null })}>
            Add secret store
          </Button>
        </div>
        <ErrorNote error={list.error} />
        {list.data && !rows.length ? <p className="m-0 text-[13px] text-muted">No secret stores yet</p> : null}
        {rows.length ? (
          <ul className="m-0 list-none overflow-hidden rounded-xl border border-line p-0">
            {rows.map((s, i) => (
              <StoreRow key={s.id} s={s} first={i === 0} onEdit={() => setOpen({ editing: s })} />
            ))}
          </ul>
        ) : null}
      </Card>
      {open ? <StoreDialog editing={open.editing} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function StoreRow({ s, first, onEdit }: { s: SecretStoreDto; first: boolean; onEdit: () => void }) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["secret-stores"] });
  const [names, setNames] = useState<string[] | null>(null);
  const check = useMutation({ mutationFn: () => api.secretStoreNames(s.id), onSuccess: (d) => (setNames(d.names), refresh()), onError: refresh });
  const remove = useMutation({ mutationFn: () => api.deleteSecretStore(s.id), onSuccess: refresh });
  const items: MenuItem[] = [
    { label: "Check and list names", onSelect: () => check.mutate() },
    { label: "Edit…", onSelect: onEdit },
    { label: "Copy a reference", onSelect: () => void navigator.clipboard.writeText(secretStoreRef(s.key, "name")), divider: true },
    {
      label: "Delete secret store…",
      danger: true,
      divider: true,
      disabled: s.usedBy > 0,
      onSelect: () =>
        void confirmAction({
          title: `Delete ${s.name}?`,
          body: "Its sign-in secret is erased. The keys in the store itself are not touched",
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
        <span className="truncate text-ink">{s.name}</span>
        <span className="truncate text-[13px] text-muted">
          {KIND_NAME[s.kind]} · <span className="font-mono">{s.key}</span> · {s.usableBy === "editors" ? "Editors too" : "Owners only"}
        </span>
      </span>
      <span className="text-[13px] text-ink-2 max-md:hidden">
        {s.lastError ? (
          <ErrorLine raw={s.lastError} label="Can't read" />
        ) : (
          <>
            <span className="font-mono">{s.usedBy}</span> {s.usedBy === 1 ? "use" : "uses"}
          </>
        )}
      </span>
      <span className="w-32 text-right text-xs text-muted max-md:hidden" title={s.lastCheckedAt ? new Date(s.lastCheckedAt).toLocaleString() : undefined}>
        {s.lastCheckedAt ? `Read ${ago(s.lastCheckedAt)}` : "Not read yet"}
      </span>
      {ctx.menu}
      <MoreButton items={items} title={s.name} label={`More for ${s.name}`} />
      {names || check.error || remove.error ? (
        <div className="col-span-full flex flex-col gap-2 pb-3 text-[13px]">
          {names ? (
            names.length ? (
              <span className="flex flex-wrap gap-x-3 gap-y-1">
                <span className="flex items-center gap-1.5 text-ink">
                  <Icons.CheckIcon size={16} className="text-good" />
                  <span className="font-mono">{names.length}</span> names
                </span>
                {names.slice(0, 12).map((n) => (
                  <span key={n} className="font-mono text-muted">
                    {n}
                  </span>
                ))}
                {names.length > 12 ? <span className="text-muted">and {names.length - 12} more</span> : null}
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-ink">
                <Icons.CheckIcon size={16} className="text-good" />
                Signed in · no names to list
              </span>
            )
          ) : null}
          <ErrorNote error={check.error ?? remove.error} />
        </div>
      ) : null}
    </li>
  );
}

function StoreDialog({ editing, onClose }: { editing: SecretStoreDto | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<SecretStoreKind>(editing?.kind ?? "vault");
  const spec = SECRET_STORE_KINDS.find((k) => k.kind === kind)!;
  const [name, setName] = useState(editing?.name ?? "");
  const [key, setKey] = useState(editing?.key ?? "");
  const [config, setConfig] = useState<Record<string, string>>(editing?.config ?? { authMethod: "token" });
  const [secret, setSecret] = useState("");
  const [usableBy, setUsableBy] = useState<"owners" | "editors">(editing?.usableBy ?? "owners");
  const save = useMutation({
    mutationFn: () => {
      const cfg = Object.fromEntries(spec.fields.map((f) => [f.key, (config[f.key] ?? "").trim()]).filter(([, v]) => v));
      const body = { name: name.trim() || spec.name, config: cfg, usableBy, ...(secret.trim() ? { secret: secret.trim() } : {}) };
      return editing ? api.updateSecretStore(editing.id, body) : api.createSecretStore({ ...body, kind, key: key.trim() || kind });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["secret-stores"] });
      onClose();
    },
  });
  const label = editing ? `Edit ${editing.name}` : "Add secret store";
  return (
    <Modal open onClose={onClose} label={label} width={560} height={640}>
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
            <Field label="Store" htmlFor="store-kind">
              <ChoiceMenu label="Store" value={kind} onChange={setKind} options={SECRET_STORE_KINDS.map((k) => ({ value: k.kind, label: k.name }))} className="w-full" />
            </Field>
          ) : null}
          <div className="grid grid-cols-[minmax(0,1fr)_160px] gap-3">
            <Field label="Name" htmlFor="store-name">
              <Input id="store-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={spec.name} autoFocus />
            </Field>
            <Field label="Key" htmlFor="store-key" help={`Used in references: {{secret:${key || kind}.${spec.names}}}`}>
              <Input
                id="store-key"
                disabled={!!editing}
                className="font-mono text-[13px]"
                placeholder={kind}
                value={key}
                onChange={(e) => setKey(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40))}
              />
            </Field>
          </div>
          {spec.fields
            .filter((f) => !(kind === "vault" && f.key === "roleId" && config.authMethod !== "approle"))
            .map((f) =>
              f.options ? (
                <Field key={f.key} label={f.label} htmlFor={`store-${f.key}`}>
                  <ChoiceMenu label={f.label} value={config[f.key] ?? f.options[0]!.value} onChange={(v) => setConfig({ ...config, [f.key]: v })} options={f.options} className="w-full" />
                </Field>
              ) : (
                <Field key={f.key} label={f.optional ? `${f.label} (optional)` : f.label} htmlFor={`store-${f.key}`}>
                  <Input
                    id={`store-${f.key}`}
                    required={!f.optional}
                    className="font-mono text-[13px]"
                    placeholder={f.placeholder}
                    value={config[f.key] ?? ""}
                    onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })}
                  />
                </Field>
              ),
            )}
          <Field label={spec.secret.label} htmlFor="store-secret">
            {spec.secret.multiline ? (
              <Textarea
                id="store-secret"
                rows={5}
                required={!editing?.hasSecret}
                className="font-mono text-[12px]"
                placeholder={editing?.hasSecret ? "Saved. Paste a new one to change it" : '{ "type": "service_account", … }'}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            ) : (
              <Input
                id="store-secret"
                type="password"
                autoComplete="off"
                required={!editing?.hasSecret}
                className="font-mono text-[13px]"
                placeholder={editing?.hasSecret ? "Saved. Type a new one to change it" : ""}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            )}
          </Field>
          <Field
            label="Who can use it"
            help="Owners only: only owners can point connections and credentials at it, or change ones that read from it. Editors too: editors can as well, and can list its names"
          >
            <Segmented
              label="Who can use it"
              value={usableBy}
              onChange={setUsableBy}
              options={[
                { value: "owners", label: "Owners only" },
                { value: "editors", label: "Editors too" },
              ]}
            />
          </Field>
          <ErrorNote error={save.error} />
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-line px-6 py-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending ? "Saving…" : editing ? "Save" : "Add secret store"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

const SEVERITY: Record<SecuritySeverity, { word: string; mark: string }> = {
  high: { word: "High", mark: "text-bad" },
  medium: { word: "Medium", mark: "text-warn" },
  low: { word: "Low", mark: "text-muted" },
};

/** The security check (MVP item 50): what in this organisation is open wider than it needs to be. */
export function SecurityCheckSection() {
  const report = useQuery({ queryKey: ["security-check"], queryFn: api.securityCheck });
  const r = report.data;
  return (
    <div className="flex max-w-[860px] flex-col gap-5">
      <Card as="section" aria-labelledby="check-title" className="flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="check-title" className="m-0 flex items-center gap-1.5 text-[15px] font-medium">
            Security check
            <Info label="About the security check">
              Reads connections, credentials, triggers, tokens, members, workflows and this server's settings, and lists
              what is open wider than it needs to be. It changes nothing. The same report comes from ubyss check on the
              command line
            </Info>
          </h3>
          {r ? (
            <span className="flex items-center gap-3 text-[13px] text-ink-2">
              {(["high", "medium", "low"] as const).map((s) => (
                <span key={s} className="flex items-center gap-1">
                  <span className="font-mono">{r.counts[s]}</span> {SEVERITY[s].word.toLowerCase()}
                </span>
              ))}
            </span>
          ) : null}
          <span className="flex-1" />
          {r ? <span className="text-xs text-muted">Checked {ago(r.at)}</span> : null}
          <Button onClick={() => void report.refetch()} disabled={report.isFetching}>
            {report.isFetching ? "Checking…" : "Check again"}
          </Button>
        </div>
        <ErrorNote error={report.error} />
        {report.isPending ? <LoadingScreen label="Checking" motion="curious" /> : null}
        {r && !r.findings.length ? (
          <p className="m-0 flex items-center gap-1.5 text-[13px] text-ink">
            <Icons.CheckIcon size={16} className="text-good" />
            Nothing found
          </p>
        ) : null}
        {r?.findings.length ? (
          <ul className="m-0 list-none overflow-hidden rounded-xl border border-line p-0">
            {r.findings.map((f, i) => (
              <FindingRow key={f.id} f={f} first={i === 0} />
            ))}
          </ul>
        ) : null}
      </Card>
    </div>
  );
}

function FindingRow({ f, first }: { f: SecurityFindingDto; first: boolean }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  return (
    <li className={cx(!first && "border-t border-line-soft")}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="grid min-h-[52px] w-full grid-cols-[88px_minmax(0,1fr)_auto_16px] items-center gap-3 px-4 text-left transition-colors hover:bg-surface-2 max-md:grid-cols-[72px_minmax(0,1fr)_16px]"
      >
        <span className="flex items-center gap-1.5 text-[13px] text-ink">
          <Icons.WarnIcon size={16} className={SEVERITY[f.severity].mark} />
          {SEVERITY[f.severity].word}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5 py-2.5">
          <span className="truncate text-ink">{f.title}</span>
          <span className="truncate text-[13px] text-muted">{f.subject}</span>
        </span>
        <span className="text-xs text-muted max-md:hidden">{SECURITY_AREA_NAMES[f.area]}</span>
        <Icons.ChevronIcon size={16} className={cx("text-muted transition-transform", open && "rotate-90")} />
      </button>
      {open ? (
        <div className="flex flex-wrap items-center gap-3 px-4 pb-3 pl-[116px] text-[13px] text-ink-2 max-md:pl-4">
          <span className="min-w-0 flex-1">{f.detail}</span>
          {f.href ? (
            <button type="button" onClick={() => void navigate({ to: f.href! })} className="text-accent-ink hover:underline">
              Open
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** Git environments (MVP item 48): keep workspaces in a repository, push from development and pull into production. */
export function GitSection() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["git-settings"], queryFn: api.gitSettings });
  const s = settings.data;
  const ready = !!s?.repoUrl && !s.unavailable;
  const status = useQuery({ queryKey: ["git-status"], queryFn: api.gitStatus, enabled: ready, retry: false });
  const [form, setForm] = useState<{ repoUrl: string; branch: string; username: string; token: string; authorName: string; authorEmail: string } | null>(null);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const after = (text: string) => {
    setDone(text);
    void qc.invalidateQueries({ queryKey: ["git-settings"] });
    void qc.invalidateQueries({ queryKey: ["git-status"] });
  };
  const saveSettings = useMutation({
    mutationFn: () =>
      api.setGitSettings({
        repoUrl: form!.repoUrl.trim() || null,
        branch: form!.branch.trim() || "main",
        username: form!.username.trim() || null,
        authorName: form!.authorName.trim() || "Ubyss",
        authorEmail: form!.authorEmail.trim() || "ubyss@localhost",
        ...(form!.token ? { token: form!.token } : {}),
      }),
    onSuccess: (d) => {
      qc.setQueryData(["git-settings"], d);
      setForm(null);
      void qc.invalidateQueries({ queryKey: ["git-status"] });
    },
  });
  const setReadOnly = useMutation({ mutationFn: (readOnly: boolean) => api.setGitSettings({ readOnly }), onSuccess: (d) => qc.setQueryData(["git-settings"], d) });
  const push = useMutation({ mutationFn: (force: boolean) => api.gitPush({ ...(message.trim() ? { message: message.trim() } : {}), force }), onSuccess: (d) => (setMessage(""), after(`Pushed ${d.pushed} file${d.pushed === 1 ? "" : "s"} · ${d.commit ?? ""}`)) });
  const pull = useMutation({
    mutationFn: (force: boolean) => api.gitPull({ force }),
    onSuccess: (d) => after(`Pulled ${d.pulled} file${d.pulled === 1 ? "" : "s"} · ${d.commit ?? ""}${d.problems.length ? ` · ${d.problems.length} not applied: ${d.problems.join("; ")}` : ""}`),
  });
  const st = status.data;
  const conflicts = st?.conflicts ?? [];
  const editForm = () =>
    setForm({ repoUrl: s?.repoUrl ?? "", branch: s?.branch ?? "main", username: "", token: "", authorName: s?.authorName ?? "Ubyss", authorEmail: s?.authorEmail ?? "" });
  const askForce = (what: "push" | "pull") =>
    void confirmAction({
      title: what === "push" ? "Push anyway?" : "Pull anyway?",
      body:
        what === "push"
          ? `The repository's copy of ${conflicts.length} file${conflicts.length === 1 ? "" : "s"} changed since your last pull. Pushing replaces it with this instance's`
          : `${conflicts.length} file${conflicts.length === 1 ? "" : "s"} changed here since the last push. Pulling replaces them with the repository's`,
      confirm: what === "push" ? "Push anyway" : "Pull anyway",
      danger: true,
    }).then((ok) => ok && (what === "push" ? push.mutate(true) : pull.mutate(true)));

  return (
    <div className="flex max-w-[860px] flex-col gap-5">
      <Card as="section" aria-labelledby="git-title" className="flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="git-title" className="m-0 flex items-center gap-1.5 text-[15px] font-medium">
            Repository
            <Info label="About Git environments">
              Workspaces and task types are kept as files, one folder per workspace. Push from a development instance;
              pull into production. Secrets, connections and model choices are never written. Private workspaces are left
              out. GitHub, GitLab, Bitbucket, Gitea and Azure DevOps work with an access token over https
            </Info>
          </h3>
          <span className="flex-1" />
          {s && !form ? (
            <Button onClick={editForm} disabled={!!s.unavailable}>
              {s.repoUrl ? "Change…" : "Set up…"}
            </Button>
          ) : null}
        </div>
        <ErrorNote error={settings.error} />
        {s?.unavailable ? (
          <p className="m-0 flex items-center gap-1.5 text-[13px] text-ink">
            <Icons.WarnIcon size={16} className="text-warn" />
            {s.unavailable}
          </p>
        ) : null}
        {s && !form ? (
          s.repoUrl ? (
            <dl className="m-0 grid grid-cols-[120px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px]">
              <dt className="text-muted">Address</dt>
              <dd className="m-0 truncate font-mono text-ink">{s.repoUrl}</dd>
              <dt className="text-muted">Branch</dt>
              <dd className="m-0 font-mono text-ink">{s.branch}</dd>
              <dt className="text-muted">Token</dt>
              <dd className="m-0 text-ink">{s.hasToken ? "Saved" : "None"}</dd>
              <dt className="text-muted">Last change</dt>
              <dd className="m-0 text-ink-2">
                {s.lastCommit ? <span className="font-mono">{s.lastCommit}</span> : "None yet"}
                {s.lastPushAt ? ` · pushed ${ago(s.lastPushAt)}` : ""}
                {s.lastPullAt ? ` · pulled ${ago(s.lastPullAt)}` : ""}
              </dd>
            </dl>
          ) : (
            <p className="m-0 text-[13px] text-muted">No repository yet</p>
          )
        ) : null}
        {form ? (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              saveSettings.mutate();
            }}
          >
            <div className="grid grid-cols-[minmax(0,1fr)_160px] gap-3 max-md:grid-cols-1">
              <Field label="Address" htmlFor="git-url">
                <Input id="git-url" type="url" required className="font-mono text-[13px]" placeholder="https://github.com/acme/ubyss-config.git" value={form.repoUrl} onChange={(e) => setForm({ ...form, repoUrl: e.target.value })} autoFocus />
              </Field>
              <Field label="Branch" htmlFor="git-branch">
                <Input id="git-branch" className="font-mono text-[13px]" value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })} />
              </Field>
            </div>
            <div className="grid grid-cols-[160px_minmax(0,1fr)] gap-3 max-md:grid-cols-1">
              <Field label="User name (optional)" htmlFor="git-user" help="Most hosts take any name with a token. Bitbucket wants your user name">
                <Input id="git-user" className="font-mono text-[13px]" placeholder="x-access-token" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
              </Field>
              <Field label="Access token" htmlFor="git-token" help="It needs to read and write the repository's contents, and nothing else">
                <Input id="git-token" type="password" autoComplete="off" className="font-mono text-[13px]" placeholder={s?.hasToken ? "Saved. Type a new one to change it" : ""} value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3 max-md:grid-cols-1">
              <Field label="Commit author" htmlFor="git-author">
                <Input id="git-author" value={form.authorName} onChange={(e) => setForm({ ...form, authorName: e.target.value })} />
              </Field>
              <Field label="Author email" htmlFor="git-email">
                <Input id="git-email" type="email" placeholder="ubyss@localhost" value={form.authorEmail} onChange={(e) => setForm({ ...form, authorEmail: e.target.value })} />
              </Field>
            </div>
            <ErrorNote error={saveSettings.error} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setForm(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={saveSettings.isPending}>
                {saveSettings.isPending ? "Saving…" : "Save"}
              </Button>
            </div>
          </form>
        ) : null}
        {s?.repoUrl ? (
          <label className="flex items-center gap-2.5 border-t border-line-soft pt-4 text-sm">
            <input type="checkbox" role="switch" checked={s.readOnly} disabled={setReadOnly.isPending} onChange={(e) => setReadOnly.mutate(e.target.checked)} className="size-4 accent-[var(--accent)]" />
            Read-only: task types change only by pulling
            <Info label="About read-only">For production: nobody can edit, publish, restore or delete a task type here. Push stays off; pull brings changes in</Info>
          </label>
        ) : null}
        <ErrorNote error={setReadOnly.error} />
      </Card>

      {ready ? (
        <Card as="section" aria-labelledby="changes-title" className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id="changes-title" className="m-0 text-[15px] font-medium">
              Changes
            </h3>
            {st?.commit ? <span className="font-mono text-xs text-muted">{st.commit}</span> : null}
            <span className="flex-1" />
            <Button variant="ghost" onClick={() => void status.refetch()} disabled={status.isFetching}>
              {status.isFetching ? "Reading…" : "Read again"}
            </Button>
          </div>
          <ErrorNote error={status.error} />
          {status.isPending ? <LoadingScreen label="Reading the repository" motion="signal" /> : null}
          {st ? (
            <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
              <ChangeList title="To push" items={st.outgoing} conflicts={conflicts} />
              <ChangeList title="To pull" items={st.incoming} conflicts={conflicts} />
            </div>
          ) : null}
          {conflicts.length ? (
            <p className="m-0 flex items-center gap-1.5 text-[13px] text-ink">
              <Icons.WarnIcon size={16} className="text-warn" />
              <span className="font-mono">{conflicts.length}</span> changed on both sides
            </p>
          ) : null}
          {st ? (
            <div className="flex flex-wrap items-end gap-3 border-t border-line-soft pt-4">
              {!s?.readOnly ? (
                <Field label="Commit message (optional)" htmlFor="git-message">
                  <Input id="git-message" className="w-[320px] max-md:w-full" placeholder={`Update ${st.outgoing.length} files from Ubyss`} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={500} />
                </Field>
              ) : null}
              <span className="flex-1" />
              <Button
                disabled={!st.incoming.length || pull.isPending}
                onClick={() => (conflicts.length ? askForce("pull") : pull.mutate(false))}
              >
                {pull.isPending ? "Pulling…" : "Pull"}
              </Button>
              {!s?.readOnly ? (
                <Button variant="primary" disabled={!st.outgoing.length || push.isPending} onClick={() => (conflicts.length ? askForce("push") : push.mutate(false))}>
                  {push.isPending ? "Pushing…" : "Push"}
                </Button>
              ) : null}
            </div>
          ) : null}
          {done ? (
            <p className="m-0 flex items-center gap-1.5 text-[13px] text-ink">
              <Icons.CheckIcon size={16} className="text-good" />
              {done}
            </p>
          ) : null}
          <ErrorNote error={push.error ?? pull.error} />
        </Card>
      ) : null}
    </div>
  );
}

function ChangeList({ title, items, conflicts }: { title: string; items: { path: string; change: string }[]; conflicts: string[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 flex items-center gap-2 text-sm font-medium">
        {title}
        <span className="font-mono text-xs font-normal text-muted">{items.length}</span>
      </h3>
      {items.length ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px]">
          {items.slice(0, 40).map((c) => (
            <li key={c.path} className="flex min-w-0 items-center gap-2">
              <span className={cx("w-14 shrink-0 text-xs", c.change === "deleted" ? "text-bad" : "text-muted")}>{c.change}</span>
              <span className="truncate font-mono text-ink-2" title={c.path}>
                {c.path.replace(/^workspaces\//, "")}
              </span>
              {conflicts.includes(c.path) ? <Icons.WarnIcon size={14} className="shrink-0 text-warn" title="Changed on both sides" /> : null}
            </li>
          ))}
          {items.length > 40 ? <li className="text-muted">and {items.length - 40} more</li> : null}
        </ul>
      ) : (
        <p className="m-0 text-[13px] text-muted">Nothing</p>
      )}
    </section>
  );
}
