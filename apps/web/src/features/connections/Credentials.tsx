import {
  CREDENTIAL_KIND_NAMES,
  CREDENTIAL_PARTS,
  CREDENTIAL_REF,
  CREDENTIAL_SERVICES,
  credentialRef,
  detectCredential,
  SECRET_STORE_KINDS,
  type CredentialDto,
  type CredentialKind,
  type CredentialService,
} from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../lib/api";
import { useCan } from "../../lib/auth";
import { ago } from "../../lib/format";
import { moduleLook } from "../../lib/palette";
import { Button, CloseButton, cx, ErrorNote, Field, Info, Input, MenuButton, type MenuItem, Modal, MoreButton, Segmented, Tile, useContextMenu } from "../../ui";
import { confirmAction } from "../../ui/confirm";
import * as Icons from "../../ui/icons";

/**
 * Saved credentials: a key, a username and password, a header or an OAuth app, saved once and used by any number of
 * connections. A connection's secret field points at one, so rotating it here reaches every connection at once.
 */

const GENERIC: { kind: CredentialKind; name: string; line: string }[] = [
  { kind: "key", name: "Any API key or token", line: "One secret value" },
  { kind: "basic", name: "Username and password", line: "Basic sign-in" },
  { kind: "header", name: "Header", line: "A header name and its value" },
  { kind: "oauth-app", name: "OAuth app", line: "A client ID and secret for signing in" },
];

/** A service from the built-in list or the open catalogue (@ubyss/credential-catalogue), with its logo when it has one. */
type PickService = CredentialService & { icon?: { slug: string; color: string }; sentAs?: { in: "header" | "query"; name: string; prefix?: string } };
type Logo = { path: string; hex: string; title: string };

// The catalogue and its logos load on demand (a few hundred entries); built-in services win over it.
let catalogue: PickService[] = [];
const BUILT_IN_IDS = new Set(CREDENTIAL_SERVICES.map((s) => s.id));
async function loadCatalogue(): Promise<{ services: PickService[]; logos: Record<string, Logo> }> {
  const mod = await import("@ubyss/credential-catalogue");
  const services = mod.SERVICES.filter(
    (c) => !BUILT_IN_IDS.has(c.id) && !CREDENTIAL_SERVICES.some((b) => b.kind === c.kind && b.hosts.some((h) => c.hosts.includes(h))),
  ).map((c): PickService => ({ id: c.id, name: c.name, kind: c.kind, hosts: c.hosts, ...(c.icon ? { icon: c.icon } : {}), ...(c.sentAs ? { sentAs: c.sentAs } : {}) }));
  catalogue = services;
  return { services, logos: await mod.loadIcons() };
}
function useCatalogue() {
  return useQuery({ queryKey: ["credential-catalogue"], queryFn: loadCatalogue, staleTime: Infinity, gcTime: Infinity, retry: false });
}

const serviceOf = (id: string | null): PickService | null => CREDENTIAL_SERVICES.find((s) => s.id === id) ?? catalogue.find((s) => s.id === id) ?? null;
const lookOf = (c: { service: string | null; name: string }) => {
  const s = serviceOf(c.service);
  return moduleLook(`credential:${c.service ?? c.name}`, s?.name ?? c.name);
};

export function CredentialsView() {
  const list = useQuery({ queryKey: ["credentials"], queryFn: api.credentials });
  // Names of catalogue services on saved rows.
  useCatalogue();
  const canManage = useCan("connection:manage");
  const [open, setOpen] = useState<{ editing: CredentialDto | null } | null>(null);
  const rows = list.data ?? [];
  return (
    <section aria-label="Credentials" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="m-0 flex items-center gap-1.5 text-sm font-medium">
          Saved credentials
          <Info label="About saved credentials">
            Keys and sign-in details saved once and used by any number of connections. Change one here and every
            connection using it gets the new value. Each is sent only to the hosts it allows
          </Info>
        </h2>
        <span className="font-mono text-xs text-muted">{rows.length}</span>
        <span className="flex-1" />
        {canManage ? (
          <Button variant="primary" onClick={() => setOpen({ editing: null })}>
            New credential
          </Button>
        ) : null}
      </div>
      <ErrorNote error={list.error} />
      {list.data && !rows.length ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-line px-4 py-5 text-[13px] text-muted">
          No saved credentials yet
        </div>
      ) : null}
      {rows.length ? (
        <ul className="m-0 list-none overflow-hidden rounded-xl border border-line bg-surface p-0">
          {rows.map((c, i) => (
            <CredentialRow key={c.id} c={c} first={i === 0} canManage={canManage} onEdit={() => setOpen({ editing: c })} />
          ))}
        </ul>
      ) : null}
      {open ? <CredentialDialog editing={open.editing} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

function CredentialRow({ c, first, canManage, onEdit }: { c: CredentialDto; first: boolean; canManage: boolean; onEdit: () => void }) {
  const qc = useQueryClient();
  const look = lookOf(c);
  const s = serviceOf(c.service);
  const remove = useMutation({
    mutationFn: () => api.deleteCredential(c.id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["credentials"] }),
  });
  const items: MenuItem[] = [
    ...(canManage ? [{ label: "Edit or rotate…", onSelect: onEdit }] : []),
    { label: "Copy id", onSelect: () => void navigator.clipboard.writeText(c.id), divider: canManage },
    ...(canManage
      ? [
          {
            label: "Delete credential…",
            danger: true,
            divider: true,
            onSelect: () =>
              void confirmAction({
                title: `Delete ${c.name}?`,
                body: c.usedBy.length
                  ? `${c.usedBy.map((u) => u.name).join(", ")} ${c.usedBy.length === 1 ? "uses" : "use"} it. Give ${c.usedBy.length === 1 ? "that connection" : "those connections"} another key first`
                  : "Its values are erased. This can't be undone",
                confirm: "Delete",
                danger: true,
              }).then((ok) => ok && remove.mutate()),
          },
        ]
      : []),
  ];
  const ctx = useContextMenu(() => ({ title: c.name, items }));
  return (
    <li
      {...ctx.bind(null)}
      tabIndex={0}
      aria-label={c.name}
      className={cx(
        "grid min-h-[60px] grid-cols-[32px_minmax(0,1fr)_auto_auto_32px] items-center gap-4 px-4 outline-none transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 max-md:grid-cols-[32px_minmax(0,1fr)_32px]",
        !first && "border-t border-line-soft",
      )}
    >
      <Tile text={look.short} palette={look.palette} mark={look.mark} size={32} />
      <span className="flex min-w-0 flex-col gap-0.5 py-3">
        <span className="truncate text-ink">{c.name}</span>
        <span className="truncate text-[13px] text-muted">
          {s?.name ?? CREDENTIAL_KIND_NAMES[c.kind]}
          {c.config.username ? ` · ${c.config.username}` : c.config.clientId ? ` · ${c.config.clientId}` : c.config.name ? ` · ${c.config.name}` : ""}
          {" · "}
          {c.allowedHosts ? `only ${c.allowedHosts.join(", ")}` : "any host"}
        </span>
      </span>
      <span className="text-[13px] text-ink-2 max-md:hidden" title={c.usedBy.map((u) => u.name).join(", ") || undefined}>
        {c.usedBy.length ? (
          <>
            <span className="font-mono">{c.usedBy.length}</span> {c.usedBy.length === 1 ? "connection" : "connections"}
          </>
        ) : (
          <span className="text-muted">Not used yet</span>
        )}
      </span>
      <span className="w-28 text-right text-xs text-muted max-md:hidden" title={new Date(c.updatedAt).toLocaleString()}>
        Changed {ago(c.updatedAt)}
      </span>
      {ctx.menu}
      <MoreButton items={items} title={c.name} label={`More for ${c.name}`} />
      {remove.error ? (
        <div className="col-span-full pb-3">
          <ErrorNote error={remove.error} />
        </div>
      ) : null}
    </li>
  );
}

type HostsChoice = "service" | "any" | "custom";

/** Pick a service (or paste a key and let it tell), then fill in the parts. Editing skips the pick. */
export function CredentialDialog({ editing, onClose, onSaved, start }: { editing: CredentialDto | null; onClose: () => void; onSaved?: (c: CredentialDto) => void; start?: string }) {
  const qc = useQueryClient();
  const [typed, setTyped] = useState(start ?? "");
  const more = useCatalogue();
  const logos = more.data?.logos ?? {};
  const [chosen, setChosen] = useState<{ kind: CredentialKind; service: PickService | null } | null>(
    editing ? { kind: editing.kind, service: serviceOf(editing.service) } : null,
  );
  const [name, setName] = useState(editing?.name ?? "");
  const [values, setValues] = useState<Record<string, string>>(editing ? { ...editing.config } : {});
  const [hosts, setHosts] = useState<HostsChoice>(editing ? (editing.allowedHosts ? (editing.service && sameHosts(editing.allowedHosts, serviceOf(editing.service)?.hosts) ? "service" : "custom") : "any") : "service");
  const [hostList, setHostList] = useState((editing?.allowedHosts ?? []).join(", "));
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), [chosen]);

  const detected = useMemo(() => detectCredential(typed), [typed]);
  const q = typed.trim().toLowerCase();
  const matches = (s: PickService) => !q || s.name.toLowerCase().includes(q) || s.id.includes(q) || s.hosts.some((h) => h.includes(q));
  const services = detected ? [] : CREDENTIAL_SERVICES.filter(matches);
  const others = detected ? [] : (more.data?.services ?? []).filter(matches);
  const generic = detected ? [] : GENERIC.filter((g) => !q || g.name.toLowerCase().includes(q));
  // Something pasted that no service claims is most likely a key of one's own.
  const looksLikeKey = !detected && typed.trim().length >= 16 && !/\s/.test(typed.trim()) && !services.length && !others.length && !generic.length;

  const choose = (kind: CredentialKind, service: PickService | null, key?: string) => {
    setChosen({ kind, service });
    const base = service?.name.replace(/ OAuth app$/, "");
    setName(service ? `${base} ${kind === "oauth-app" ? "app" : kind === "basic" ? "account" : "key"}` : CREDENTIAL_KIND_NAMES[kind]);
    // A catalogue service that names its header fills the header's name in.
    const preset: Record<string, string> = kind === "header" && service?.sentAs?.in === "header" ? { name: service.sentAs.name } : {};
    setValues(key ? { ...preset, [CREDENTIAL_PARTS[kind].find((p) => p.secret)!.key]: key } : preset);
    setHosts(service ? "service" : "any");
  };

  const save = useMutation({
    mutationFn: async () => {
      const allowedHosts =
        hosts === "any" ? null : hosts === "service" ? (chosen!.service?.hosts ?? null) : hostList.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean);
      const parts = CREDENTIAL_PARTS[chosen!.kind];
      // Editing: a secret left empty keeps its value.
      const sent = Object.fromEntries(parts.filter((p) => (values[p.key] ?? "").trim() || !editing).map((p) => [p.key, (values[p.key] ?? "").trim()]));
      return editing
        ? api.updateCredential(editing.id, { name: name.trim(), values: sent, allowedHosts })
        : api.createCredential({ name: name.trim(), kind: chosen!.kind, service: chosen!.service?.id ?? null, values: sent, allowedHosts });
    },
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ["credentials"] });
      void qc.invalidateQueries({ queryKey: ["connections"] });
      onSaved?.(c);
      onClose();
    },
  });

  return (
    <Modal open onClose={onClose} label={editing ? `Edit ${editing.name}` : "New credential"} width={600} height={640}>
      <div className="flex items-center gap-3 border-b border-line py-4 pr-4 pl-6">
        {chosen && !editing ? (
          <button type="button" onClick={() => setChosen(null)} aria-label="Back to services" className="-ml-2 flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-ink">
            <Icons.BackIcon size={16} />
          </button>
        ) : null}
        <h2 className="m-0 flex-1 text-base font-medium">{editing ? `Edit ${editing.name}` : chosen ? (chosen.service?.name ?? CREDENTIAL_KIND_NAMES[chosen.kind]) : "New credential"}</h2>
        <CloseButton onClick={onClose} />
      </div>

      {!chosen ? (
        <>
          <div className="border-b border-line px-6 py-4">
            <label className="relative block">
              <Icons.SearchIcon size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
              <Input
                ref={search}
                aria-label="Search services, or paste a key"
                placeholder="Search services, or paste a key"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="pl-9 font-mono text-[13px]"
              />
            </label>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-3">
            {detected ? (
              <PickRow
                service={detected}
                line={`Looks like ${articleFor(detected.name)} ${detected.name} key`}
                strong
                onPick={() => choose(detected.kind, detected, typed.trim())}
              />
            ) : null}
            {looksLikeKey ? <PickRow line="Save it as a key of your own" name="Any API key or token" onPick={() => choose("key", null, typed.trim())} strong /> : null}
            {services.length ? <GroupLabel>Services</GroupLabel> : null}
            {services.map((s) => (
              <PickRow key={s.id} service={s} logo={logos[s.id]} line={CREDENTIAL_KIND_NAMES[s.kind]} onPick={() => choose(s.kind, s)} />
            ))}
            {others.length ? (
              <GroupLabel count={others.length} info="From open API directories. Logos are trademarks of their owners, shown for identification only">
                More services
              </GroupLabel>
            ) : null}
            {others.map((s) => (
              <PickRow key={s.id} service={s} logo={s.icon ? logos[s.icon.slug] : undefined} line={`${CREDENTIAL_KIND_NAMES[s.kind]} · ${s.hosts[0]}`} onPick={() => choose(s.kind, s)} />
            ))}
            {generic.length ? <GroupLabel>Any service</GroupLabel> : null}
            {generic.map((g) => (
              <PickRow key={g.kind} name={g.name} line={g.line} onPick={() => choose(g.kind, null)} />
            ))}
            {!detected && !looksLikeKey && !services.length && !others.length && !generic.length ? <p className="m-0 px-3 py-6 text-center text-[13px] text-muted">No services match</p> : null}
          </div>
        </>
      ) : (
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-6 py-5">
            <Field label="Name" htmlFor="cred-name">
              <Input id="cred-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
            </Field>
            {CREDENTIAL_PARTS[chosen.kind].map((p) => (
              <Field key={p.key} label={p.label} htmlFor={`cred-part-${p.key}`}>
                <Input
                  id={`cred-part-${p.key}`}
                  type={p.secret ? "password" : "text"}
                  autoComplete="off"
                  spellCheck={false}
                  required={!editing || !p.secret}
                  placeholder={editing && p.secret ? "Saved. Paste a new one to rotate it" : p.secret ? "Paste it here" : ""}
                  value={values[p.key] ?? ""}
                  onChange={(e) => setValues((v) => ({ ...v, [p.key]: e.target.value }))}
                  className="font-mono text-[13px]"
                />
              </Field>
            ))}
            {chosen.service?.docs ? (
              <a href={chosen.service.docs} target="_blank" rel="noreferrer" className="-mt-2 self-start text-[13px] text-accent-ink hover:underline">
                Where to get {chosen.kind === "oauth-app" ? "the app's client ID" : "it"}
              </a>
            ) : null}
            <div className="flex flex-col gap-2">
              <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                Where it may be sent
                <Info label="About where it may be sent">
                  A connection that would send this credential to any other host is refused, when it is made and every time it runs
                </Info>
              </span>
              <Segmented
                label="Where it may be sent"
                value={hosts}
                onChange={setHosts}
                options={[
                  ...(chosen.service ? [{ value: "service" as const, label: `Only ${chosen.service.hosts.join(", ")}` }] : []),
                  { value: "custom" as const, label: "Only these hosts" },
                  { value: "any" as const, label: "Any host" },
                ]}
              />
              {hosts === "custom" ? (
                <Input aria-label="Hosts" placeholder="api.example.com, *.example.org" value={hostList} onChange={(e) => setHostList(e.target.value)} className="font-mono text-[13px]" required />
              ) : null}
            </div>
            {editing?.usedBy.length ? (
              <p className="m-0 text-[13px] text-ink-2">
                Used by {editing.usedBy.map((u) => u.name).join(", ")}. A change reaches {editing.usedBy.length === 1 ? "it" : "them"} at once
              </p>
            ) : null}
            <ErrorNote error={save.error} />
          </div>
          <div className="flex justify-end gap-2 border-t border-line px-6 py-4">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={save.isPending || !name.trim()}>
              {save.isPending ? "Saving" : editing ? "Save changes" : "Save credential"}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

const sameHosts = (a: string[], b: string[] | undefined) => !!b && a.length === b.length && a.every((h) => b.includes(h));
const articleFor = (word: string) => (/^[aeiou]/i.test(word) ? "an" : "a");

function GroupLabel({ children, count, info }: { children: string; count?: number; info?: string }) {
  return (
    <div className="flex items-center gap-1.5 px-3 pt-3 pb-1 text-xs text-muted">
      {children}
      {count !== undefined ? <span className="font-mono">{count}</span> : null}
      {info ? <Info label={`About ${children.toLowerCase()}`}>{info}</Info> : null}
    </div>
  );
}

/** A brand's logo in its colour; one too dark or too pale to see on the page is drawn in the text colour. */
function BrandLogo({ logo, size = 18 }: { logo: Logo; size?: number }) {
  const n = parseInt(logo.hex, 16);
  const lum = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  return (
    <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center">
      <svg viewBox="0 0 24 24" width={size} height={size} fill={lum < 0.28 || lum > 0.85 ? "var(--ink-2)" : `#${logo.hex}`}>
        <path d={logo.path} />
      </svg>
    </span>
  );
}

function PickRow({ service, name, line, strong, logo, onPick }: { service?: PickService; name?: string; line: string; strong?: boolean; logo?: Logo; onPick: () => void }) {
  const label = service?.name ?? name ?? "";
  const look = moduleLook(`credential:${service?.id ?? label}`, label);
  return (
    <button
      type="button"
      onClick={onPick}
      className={cx(
        "flex min-h-[52px] w-full items-center gap-3 rounded-lg px-3 text-left transition-colors hover:bg-raised focus-visible:bg-raised focus-visible:outline-none",
        strong && "border border-accent-line bg-selected",
      )}
    >
      {logo ? <BrandLogo logo={logo} /> : <Tile text={look.short} palette={look.palette} mark={look.mark} size={30} />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[14px] text-ink">{label}</span>
        <span className="truncate text-[13px] text-muted">{line}</span>
      </span>
      {strong ? <Icons.RightIcon size={16} className="text-ink-2" /> : null}
    </button>
  );
}

// ------------------------------------------------------------------ in connection forms

/** Which part of a credential goes into a secret field, and which plain fields it fills beside it. */
function partFor(kind: CredentialKind): { secret: string; plain?: { part: string; fields: string[] } } {
  if (kind === "basic") return { secret: "password", plain: { part: "username", fields: ["username", "user"] } };
  if (kind === "header") return { secret: "value", plain: { part: "name", fields: ["authName", "header"] } };
  if (kind === "oauth-app") return { secret: "clientSecret", plain: { part: "clientId", fields: ["clientId"] } };
  return { secret: "key" };
}

/** Whether a secret field's value points at a saved credential, and which. */
export function savedRef(value: string | undefined): { id: string; part: string } | null {
  const m = CREDENTIAL_REF.exec((value ?? "").trim());
  return m ? { id: m[1]!, part: m[2]! } : null;
}

/**
 * Beside a secret field: use a saved credential instead of pasting the value. `hint` is the app or module (an id,
 * a name, an address) so the credentials for that service come first.
 */
export function SavedCredentialField({
  id,
  value,
  onChange,
  onFill,
  hint,
  required,
  placeholder,
  inputRef,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  /** Plain fields a credential fills too, such as a username beside a password. */
  onFill?: (fields: Record<string, string>) => void;
  hint: string;
  required?: boolean;
  placeholder?: string;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const list = useQuery({ queryKey: ["credentials"], queryFn: api.credentials, staleTime: 30_000 });
  // Outside secret stores (MVP item 47): pick one and type the key's name in its reference.
  const stores = useQuery({ queryKey: ["secret-stores"], queryFn: api.secretStores, staleTime: 60_000, retry: false });
  const ownRef = useRef<HTMLInputElement | null>(null);
  const fromStore = /^\{\{secret:[^}]*\}\}$/.test(value.trim());
  const ref = savedRef(value);
  const using = ref ? list.data?.find((c) => c.id === ref.id) : undefined;
  const h = hint.toLowerCase();
  const ranked = [...(list.data ?? [])].sort((a, b) => score(b, h) - score(a, h) || a.name.localeCompare(b.name));
  const items: MenuItem[] = ranked.length
    ? ranked.map((c) => {
        const s = serviceOf(c.service);
        return {
          label: c.name,
          description: `${s?.name ?? CREDENTIAL_KIND_NAMES[c.kind]}${c.allowedHosts ? ` · only ${c.allowedHosts.join(", ")}` : ""}`,
          checked: ref?.id === c.id,
          onSelect: () => {
            const p = partFor(c.kind);
            onChange(credentialRef(c.id, p.secret));
            if (p.plain && c.config[p.plain.part] && onFill) onFill(Object.fromEntries(p.plain.fields.map((f) => [f, c.config[p.plain!.part]!])));
          },
        };
      })
    : [{ label: "No saved credentials yet", disabled: true, description: "Save one under Connections, Credentials" }];
  // Only stores the caller may point things at.
  (stores.data ?? []).filter((s) => s.canUse).forEach((s, i) =>
    items.push({
      label: `From ${s.name}`,
      description: `Type the name: ${s.key}.${SECRET_STORE_KINDS.find((k) => k.kind === s.kind)?.names ?? "name"}`,
      divider: i === 0,
      onSelect: () => {
        const text = `{{secret:${s.key}.}}`;
        onChange(text);
        setTimeout(() => {
          ownRef.current?.focus();
          ownRef.current?.setSelectionRange(text.length - 2, text.length - 2);
        }, 0);
      },
    }),
  );

  return (
    <div className="flex gap-2">
      {ref ? (
        <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line-strong bg-raised px-3 text-[13px]">
          <Icons.KeyIcon size={16} className="shrink-0 text-ink-2" />
          <span className="min-w-0 flex-1 truncate text-ink">{using?.name ?? "Saved credential"}</span>
          <button type="button" onClick={() => onChange("")} className="text-xs text-muted transition-colors hover:text-ink">
            Type a key instead
          </button>
        </div>
      ) : (
        <Input
          id={id}
          ref={(el) => {
            ownRef.current = el;
            if (typeof inputRef === "function") inputRef(el);
            else if (inputRef) (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = el;
          }}
          type={fromStore ? "text" : "password"}
          autoComplete="off"
          required={required}
          placeholder={placeholder ?? "Paste it here"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="min-w-0 flex-1 font-mono text-[13px]"
        />
      )}
      <MenuButton items={items} title="Saved credentials" label="Use a saved credential" width={300}>
        <span className="flex h-10 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-[13px] text-ink-2 transition-colors hover:bg-raised hover:text-ink">
          <Icons.KeyIcon size={16} />
          Saved
        </span>
      </MenuButton>
    </div>
  );
}

/** Credentials for the service the form is about come first. */
function score(c: CredentialDto, hint: string): number {
  const s = serviceOf(c.service);
  if (!s) return 0;
  if (hint.includes(s.id) || hint.includes(s.name.toLowerCase())) return 3;
  return s.hosts.some((host) => hint.includes(host.split(".")[0]!)) ? 2 : 0;
}
