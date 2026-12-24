import { PlanSection } from "./PlanSection";
import type { PermissionName, RoleName } from "@ubyss/contract";
import { confirmAction } from "../../ui/confirm";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { authKey, replaceSession, useCan, useMe } from "../../lib/auth";
import { PhonesSection } from "./PhonesSection";
import { DevicesSection } from "./DevicesSection";
import { OperationsSection } from "./OperationsSection";
import { GitSection, SecretStoresSection, SecurityCheckSection } from "./AdminSection";
import { DictationSection } from "./DictationSection";
import { FeedbackSection } from "./FeedbackSection";
import { VariablesPanel } from "./VariablesPanel";
import { SsoSection } from "./SsoSection";
import { ago } from "../../lib/format";
import { initials } from "../../lib/palette";
import {
  Button,
  CloseButton,
  Modal,
  MoreButton,
  Card,
  cx,
  ErrorNote,
  Field,
  Input,

  Pill,
  Select, Info, ScrollRow,
} from "../../ui";
import { NotificationsSection } from "./NotificationsSection";
import { SecuritySection } from "./SecuritySection";
import { useKept } from "../../lib/kept";
import * as Icons from "../../ui/icons";
import { CheckIcon, WarnIcon } from "../../ui/icons";

const ROLE_HELP: Record<RoleName, string> = {
  owner: "Everything, including members and the organisation",
  editor: "Builds workspaces and manages connections",
  runner: "Runs tasks and answers approvals",
  viewer: "Reads workspaces, tasks and results",
};

export const SCOPES: { value: PermissionName; label: string; help?: string }[] = [
  { value: "workspace:read", label: "Read workspaces and tasks" },
  { value: "task:run", label: "Start and cancel tasks" },
  {
    value: "approval:decide",
    label: "Approve tasks and answer their questions",
    help: "An agent with this token can approve work for you, including tasks it started. The history names the token",
  },
  { value: "workspace:edit", label: "Change workspaces" },
  { value: "connection:read", label: "Read connections" },
  { value: "connection:manage", label: "Change connections" },
  { value: "member:manage", label: "Manage members" },
];

type Tab =
  | "plan"
  | "account"
  | "operations"
  | "secret-stores"
  | "security-check"
  | "git"
  | "security"
  | "notifications"
  | "members"
  | "tokens"
  | "devices"
  | "phones"
  | "sso"
  | "dictation"
  | "variables"
  | "feedback";

function AccountSection() {
  const registration=useQuery({queryKey:authKey,queryFn:api.authState,staleTime:60000}).data?.registration;
  const me = useMe();
  const qc = useQueryClient();
  const [name, setName] = useState(me.user.name);
  const [pw, setPw] = useState({ current: "", next: "" });
  const [orgName, setOrgName] = useState("");
  const refresh = () => qc.invalidateQueries();
  const saveName = useMutation({
    mutationFn: () => api.updateMe({ name }),
    onSuccess: refresh,
  });
  const changePw = useMutation({
    mutationFn: () => api.changePassword(pw),
    onSuccess: () => setPw({ current: "", next: "" }),
  });
  const switchOrg = useMutation({
    mutationFn: (id: string) => api.switchOrg(id),
    onSuccess: (next) => replaceSession(qc, next),
  });
  const createOrg = useMutation({
    mutationFn: () => api.createOrg(orgName),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: authKey }).then(() => setOrgName("")),
  });

  return (
    <div className="grid min-w-0 gap-4">
      <Card as="section" className="flex flex-col gap-4 p-5">
        <h3 className="m-0 text-[15px] font-medium">Profile</h3>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            saveName.mutate();
          }}
        >
          <Field label="Name" htmlFor="me-name">
            <Input
              id="me-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </Field>
          <Field label="Email" htmlFor="me-email">
            <Input
              id="me-email"
              value={me.user.email}
              readOnly
              className="bg-sunken text-muted"
            />
          </Field>
          <ErrorNote error={saveName.error} />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            className="self-start"
            busy={saveName.isPending} disabled={name === me.user.name}
          >
            Save
          </Button>
        </form>
      </Card>

      <Card as="section" className="flex flex-col gap-4 p-5">
        <h3 className="m-0 text-[15px] font-medium">
          {me.user.hasPassword ? "Change password" : "Set a password"}
        </h3>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            changePw.mutate();
          }}
        >
          {me.user.hasPassword ? (
            <Field label="Current password" htmlFor="pw-current">
              <Input
                id="pw-current"
                type="password"
                autoComplete="current-password"
                value={pw.current}
                onChange={(e) =>
                  setPw((p) => ({ ...p, current: e.target.value }))
                }
                required
              />
            </Field>
          ) : null}
          <Field
            label="New password"
            htmlFor="pw-next"
            help="At least 10 characters."
          >
            <Input
              id="pw-next"
              type="password"
              autoComplete="new-password"
              minLength={10}
              value={pw.next}
              onChange={(e) => setPw((p) => ({ ...p, next: e.target.value }))}
              required
            />
          </Field>
          <ErrorNote error={changePw.error} />
          {changePw.isSuccess ? (
            <p role="status" className="m-0 flex items-center gap-1.5 text-[13px] text-ink">
              <CheckIcon size={14} className="text-good" />
              Password changed
            </p>
          ) : null}
          <Button
            type="submit"
            variant="primary"
            size="sm"
            className="self-start"
            busy={changePw.isPending}
          >
            Change password
          </Button>
        </form>
      </Card>

      <Card as="section" className="flex flex-col gap-3 p-5">
        <h3 className="m-0 text-[15px] font-medium">Organisations</h3>
        <ul className="m-0 flex list-none flex-col gap-0 p-0">
          {me.orgs.map((o) => (
            <li
              key={o.id}
              className="flex items-center gap-3 border-t border-line-soft py-2.5 first:border-t-0"
            >
              <span
                className="flex h-7 w-7 items-center justify-center rounded-lg bg-line-soft text-xs font-medium"
                aria-hidden
              >
                {initials(o.name, 1)}
              </span>
              <span className="flex-1 text-sm font-semibold">{o.name}</span>
              <Pill>{o.role}</Pill>
              {o.id === me.org.id ? (
                <span className="w-16 text-right text-xs text-muted">
                  Current
                </span>
              ) : (
                <Button
                  size="sm"
                  className="w-16"
                  disabled={switchOrg.isPending}
                  onClick={() => switchOrg.mutate(o.id)}
                >
                  Switch
                </Button>
              )}
            </li>
          ))}
        </ul>
        {me.canCreateOrg===false?<p className="m-0 text-sm text-muted">{registration==="closed"?"Registration is closed.":registration==="invite_only"?"You need an invitation to join another organisation.":"You’ve reached your organisation limit. You can still join by invitation."}</p>:<form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            createOrg.mutate();
          }}
        >
          <label htmlFor="new-org" className="sr-only">
            New organisation name
          </label>
          <Input
            id="new-org"
            placeholder="New organisation name"
            value={orgName}
            onChange={(e) => setOrgName(e.target.value)}
            className="!w-64"
            required
          />
          <Button
            type="submit"
            disabled={!orgName.trim() || createOrg.isPending}
          >
            Create organisation
          </Button>
        </form>}
        <ErrorNote error={createOrg.error ?? switchOrg.error} />
      </Card>
    </div>
  );
}

function MembersSection() {
  const policy=useQuery({queryKey:authKey,queryFn:api.authState,staleTime:60000}).data;
  const qc = useQueryClient();
  const canManage = useCan("member:manage");
  const me = useMe();
  const members = useQuery({ queryKey: ["members"], queryFn: api.members });
  const invites = useQuery({
    queryKey: ["invites"],
    queryFn: api.invites,
    enabled: canManage,
  });
  const [email, setEmail] = useKept("settings:invite-email", "");
  const [role, setRole] = useKept<RoleName>("settings:invite-role", "runner");
  const [link, setLink] = useState<string | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["members"] });
    void qc.invalidateQueries({ queryKey: ["invites"] });
  };
  const invite = useMutation({
    mutationFn: () => api.createInvite({ email: email.trim() || null, role }),
    onSuccess: (r) => {
      setLink(r.link);
      setEmail("");
      refresh();
    },
  });
  const setMemberRole = useMutation({
    mutationFn: (v: { userId: string; role: RoleName }) =>
      api.setMemberRole(v.userId, v.role),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.removeMember(userId),
    onSettled: refresh,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeInvite(id),
    onSettled: refresh,
  });
  // A single-use link to choose a new password, for the owner to hand over (ACC-007).
  const [resetFor, setResetFor] = useState<{ name: string; url: string; expiresAt: string } | null>(null);
  const resetLink = useMutation({
    mutationFn: (m: { userId: string; name: string }) => api.memberPasswordReset(m.userId).then((r) => ({ name: m.name, ...r })),
    onSuccess: setResetFor,
  });

  return (
    <div className="flex flex-wrap items-start gap-6">
      <div className="flex min-w-0 flex-[999_1_520px] flex-col gap-3">
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full min-w-[560px] border-collapse text-[13px]">
            <thead>
              <tr className="bg-surface-2 text-left text-xs text-muted">
                <th className="px-4 py-3 font-medium">Person</th>
                <th className="px-2 py-3 font-medium">
                  <span className="inline-flex items-center gap-1.5">
                    Role
                    <Info label="About roles">
                      <ul className="m-0 flex list-none flex-col gap-1 p-0">
                        {(Object.keys(ROLE_HELP) as RoleName[]).map((r) => (
                          <li key={r}>
                            <span className="capitalize">{r}</span>: {ROLE_HELP[r]}
                          </li>
                        ))}
                      </ul>
                    </Info>
                  </span>
                </th>
                <th className="px-2 py-3 font-medium">Last sign-in</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {members.data?.map((m) => (
                <tr key={m.userId} className="border-t border-line-soft">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="flex h-8 w-8 items-center justify-center rounded-full bg-inverse text-xs font-medium text-on-inverse"
                        aria-hidden
                      >
                        {initials(m.name)}
                      </span>
                      <span className="flex flex-col">
                        <span className="font-semibold">
                          {m.name}{" "}
                          {m.you ? (
                            <span className="font-normal text-muted">
                              (you)
                            </span>
                          ) : null}
                        </span>
                        <span className="text-xs text-muted">{m.email}</span>
                      </span>
                    </div>
                  </td>
                  <td className="px-2 py-3">
                    {canManage ? (
                      <Select
                        aria-label={`${m.name}'s role`}
                        value={m.role}
                        className="!h-[34px] !w-auto text-[13px] font-semibold"
                        disabled={
                          setMemberRole.isPending ||
                          (m.role === "owner" && me.role !== "owner")
                        }
                        onChange={(e) =>
                          setMemberRole.mutate({
                            userId: m.userId,
                            role: e.target.value as RoleName,
                          })
                        }
                      >
                        {(["owner", "editor", "runner", "viewer"] as const).map(
                          (r) => (
                            <option
                              key={r}
                              value={r}
                              disabled={r === "owner" && me.role !== "owner"}
                            >
                              {r}
                            </option>
                          ),
                        )}
                      </Select>
                    ) : (
                      <Pill>{m.role}</Pill>
                    )}
                  </td>
                  <td className="px-2 py-3 text-muted">
                    {m.lastSignInAt ? ago(m.lastSignInAt) : "Never"}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canManage && !m.you ? (
                      <span className="inline-flex">
                        <MoreButton
                          label={`Actions for ${m.name}`}
                          title={m.name}
                          items={[
                            {
                              label: "Create a password reset link",
                              description: "Works once, for a day. You hand it over",
                              disabled: m.role === "owner" && me.role !== "owner",
                              onSelect: () => resetLink.mutate({ userId: m.userId, name: m.name }),
                            },
                            {
                              label: "Remove…",
                              danger: true,
                              divider: true,
                              onSelect: () => {
                                void confirmAction({ title: `Remove ${m.name}?`, body: "They are signed out, and their access tokens stop working. Their past work stays.", confirm: "Remove", danger: true }).then((ok) => ok && remove.mutate(m.userId));
                              },
                            },
                          ]}
                        />
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ErrorNote error={setMemberRole.error ?? remove.error ?? resetLink.error} />
        <Modal open={!!resetFor} onClose={() => setResetFor(null)} label="Password reset link">
          {resetFor ? (
            <div className="flex flex-col gap-4 p-6">
              <div className="flex items-start justify-between gap-3">
                <h2 className="m-0 text-[17px] font-medium">A reset link for {resetFor.name}</h2>
                <CloseButton onClick={() => setResetFor(null)} />
              </div>
              <p className="m-0 text-sm text-ink-2">
                Send it to them yourself. It works once, until {new Date(resetFor.expiresAt).toLocaleString()}, and signs
                them out everywhere when they use it. Anyone with the link can set the password, so send it privately.
              </p>
              <Input readOnly value={resetFor.url} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
              <div className="flex justify-end gap-2">
                <Button onClick={() => setResetFor(null)}>Done</Button>
                <Button variant="primary" onClick={() => void navigator.clipboard.writeText(resetFor.url)}>Copy link</Button>
              </div>
            </div>
          ) : null}
        </Modal>
      </div>

      {canManage ? (
        <aside className="flex max-w-[380px] flex-[1_1_300px] flex-col gap-3.5">
          <Card as="section" className="flex flex-col gap-3 p-5">
            <h3 className="m-0 text-[15px] font-medium">Invite someone</h3>
            {policy?.registration==="closed"?<p className="m-0 text-sm text-muted">Registration is closed.</p>:<form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                invite.mutate();
              }}
            >
              <Field
                label={policy?.edition==="cloud"?"Email":"Email (optional)"}
                htmlFor="inv-email"
                help={policy?.edition==="cloud"?"Only this email address can accept the invitation.":"With an email, only that person can use the link."}
              >
                <Input
                  id="inv-email"
                  required={policy?.edition==="cloud"}
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              <Field label="Role" htmlFor="inv-role" help={ROLE_HELP[role]}>
                <Select
                  id="inv-role"
                  value={role}
                  onChange={(e) => setRole(e.target.value as RoleName)}
                >
                  {(["viewer", "runner", "editor", "owner"] as const).map(
                    (r) => (
                      <option
                        key={r}
                        value={r}
                        disabled={r === "owner" && me.role !== "owner"}
                      >
                        {r}
                      </option>
                    ),
                  )}
                </Select>
              </Field>
              <ErrorNote error={invite.error} />
              <Button
                type="submit"
                variant="primary"
                disabled={invite.isPending}
              >
                Create invite link
              </Button>
            </form>}
            {link ? (
              <OneTimeValue value={link} copy="Copy link" note="Works once, for 7 days. Shown only now" />
            ) : null}
          </Card>
          {invites.data && invites.data.length > 0 ? (
            <Card as="section" className="flex flex-col gap-2 p-5">
              <h3 className="m-0 text-[15px] font-medium">Pending invites</h3>
              {invites.data.map((i) => (
                <div key={i.id} className="flex items-center gap-2 text-[13px]">
                  <span className="flex-1 truncate">
                    {i.email ?? "Anyone with the link"}
                  </span>
                  <Pill>{i.role}</Pill>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="!text-bad"
                    onClick={() => {
                      void confirmAction({
                        title: "Revoke this invite?",
                        body: "The link stops working at once.",
                        confirm: "Revoke",
                        danger: true,
                      }).then((ok) => ok && revoke.mutate(i.id));
                    }}
                  >
                    Revoke…
                  </Button>
                </div>
              ))}
            </Card>
          ) : null}
        </aside>
      ) : null}
    </div>
  );
}

function TokensSection() {
  const qc = useQueryClient();
  const me = useMe();
  const tokens = useQuery({ queryKey: ["tokens"], queryFn: api.tokens });
  const [name, setName] = useKept("settings:token-name", "");
  const [scopes, setScopes] = useKept<PermissionName[]>(
    "settings:token-scopes",
    ["workspace:read"],
  );
  const [days, setDays] = useKept("settings:token-days", "90");
  const [made, setMade] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () =>
      api.createToken({
        name,
        scopes,
        expiresInDays: days ? Number(days) : null,
      }),
    onSuccess: (r) => {
      setMade(r.token);
      setName("");
      void qc.invalidateQueries({ queryKey: ["tokens"] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeToken(id),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["tokens"] }),
  });

  return (
    <div className="flex flex-wrap items-start gap-6">
      <div className="flex min-w-0 flex-[999_1_520px] flex-col gap-3">
        <p className="m-0 flex items-center gap-1.5 text-sm text-ink-2">
          For scripts and outside agents
          <Info label="About access tokens">
            Tokens let scripts and outside agents call Ubyss as you, limited to the scopes you pick. Send them as{" "}
            <code className="font-mono text-xs">Authorization: Bearer cnc_…</code>
          </Info>
        </p>
        <div className="overflow-hidden rounded-xl border border-line bg-surface">
          {tokens.data?.map((t, i) => (
            <div
              key={t.id}
              className={cx(
                "flex flex-wrap items-center gap-3 px-4 py-3",
                i > 0 && "border-t border-line-soft",
              )}
            >
              <span className="flex min-w-[200px] flex-1 flex-col gap-0.5">
                <span className="text-sm font-medium">{t.name}</span>
                <span className="font-mono text-xs text-muted">
                  {t.prefix}…
                </span>
              </span>
              <span className="max-w-[320px] truncate text-xs text-ink-2" title={t.scopes.join(", ")}>
                {t.scopes.map((s) => SCOPES.find((x) => x.value === s)?.label ?? s).join(", ")}
              </span>
              <span className="w-28 text-right text-xs text-muted">
                {t.lastUsedAt ? `used ${ago(t.lastUsedAt)}` : "never used"}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="!text-bad"
                onClick={() => {
                  void confirmAction({
                    title: `Revoke ${t.name}?`,
                    body: "Anything using it stops working at once, such as a connected agent or a script.",
                    confirm: "Revoke",
                    danger: true,
                  }).then((ok) => ok && revoke.mutate(t.id));
                }}
              >
                Revoke…
              </Button>
            </div>
          ))}
          {tokens.data?.length === 0 ? (
            <p className="m-0 px-4 py-6 text-center text-[13px] text-muted">
              No tokens yet
            </p>
          ) : null}
        </div>
      </div>
      <aside className="flex max-w-[380px] flex-[1_1_300px] flex-col gap-3.5">
        <Card as="section" className="flex flex-col gap-3 p-5">
          <h3 className="m-0 text-[15px] font-medium">Create a token</h3>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <Field label="Name" htmlFor="tok-name">
              <Input
                id="tok-name"
                placeholder="Nightly report script"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </Field>
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-2 p-0 text-[13px] font-semibold">
                Scopes
              </legend>
              {SCOPES.filter((s) => me.permissions.includes(s.value)).map(
                (s) => (
                  <label
                    key={s.value}
                    className="flex items-start gap-2 text-[13px]"
                  >
                    <input
                      type="checkbox"
                      checked={scopes.includes(s.value)}
                      onChange={(e) =>
                        setScopes((cur) =>
                          e.target.checked
                            ? [...cur, s.value]
                            : cur.filter((x) => x !== s.value),
                        )
                      }
                      className="mt-px h-[18px] w-[18px] shrink-0 accent-[var(--accent)]"
                    />
                    <span className="flex flex-col gap-0.5">
                      <span>{s.label}</span>
                      {s.help ? (
                        <span className="text-xs text-muted">{s.help}</span>
                      ) : null}
                    </span>
                  </label>
                ),
              )}
            </fieldset>
            <Field
              label="Expires after (days)"
              htmlFor="tok-days"
              help="Leave empty for no expiry."
            >
              <Input
                id="tok-days"
                inputMode="numeric"
                value={days}
                onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))}
              />
            </Field>
            <ErrorNote error={create.error} />
            <Button
              type="submit"
              variant="primary"
              disabled={!name.trim() || scopes.length === 0 || create.isPending}
            >
              Create token
            </Button>
          </form>
          {made ? (
            <OneTimeValue value={made} copy="Copy token" note="Shown only now" />
          ) : null}
        </Card>
      </aside>
    </div>
  );
}

/** A link or token shown once: the value, a copy button, and when it stops being shown. */
function OneTimeValue({ value, copy, note }: { value: string; copy: string; note: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-raised p-3">
      <code className="font-mono text-xs break-all text-ink">{value}</code>
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          onClick={() =>
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
            })
          }
        >
          {copied ? "Copied" : copy}
        </Button>
        <span className="flex items-center gap-1.5 text-xs text-muted">
          <WarnIcon size={14} className="text-warn-ink" />
          {note}
        </span>
      </div>
    </div>
  );
}

type Group = { label: string; items: { key: Tab; label: string }[] };

const sections = {
  plan: [Icons.GaugeIcon, "edition plan usage limits runs storage seats"],
  account: [Icons.TeamIcon, "profile password email organisations"],
  security: [Icons.ShieldIcon, "passkeys sessions authentication"],
  notifications: [Icons.MegaphoneIcon, "alerts push email"],
  phones: [Icons.PhoneIcon, "pair mobile app qr remote access"],
  devices: [Icons.DeviceIcon, "pair bridge computers"],
  tokens: [Icons.KeyIcon, "api scripts"],
  members: [Icons.TeamIcon, "invite people roles"],
  variables: [Icons.CodeIcon, "values"],
  operations: [Icons.ActivityIcon, "audit concurrency log streams"],
  dictation: [Icons.MicIcon, "voice microphone speech whisper"],
  feedback: [Icons.ChatIcon, "errors reports"],
  sso: [Icons.SignInIcon, "sso saml oidc"],
  "secret-stores": [Icons.StorageIcon, "vault credentials"],
  "security-check": [Icons.ResultIcon, "audit"],
  git: [Icons.BranchIcon, "repository version control"],
} as const;

export function SettingsPage() {
  const [query, setQuery] = useState("");
  const matches = (item: {key: Tab; label: string}) =>
    (item.label + " " + sections[item.key][1]).toLowerCase().includes(query.trim().toLowerCase());
  const sectionIcon = (key: Tab) => {
    const Icon = sections[key][0];
    return <Icon size={17} />;
  };
  const [kept, setTab] = useKept<Tab>("settings:tab", "account");
  // ?tab=feedback (the link in a feedback email) opens that tab; a pairing code from the tray opens Devices.
  const asked = new URLSearchParams(location.search).get("tab") as Tab | null;
  const wanted: Tab = asked ?? (new URLSearchParams(location.search).has("pair") && kept === "account" ? "devices" : kept);
  const me = useMe();
  const canManageOrg = useCan("org:manage");
  const canEditWorkflows = useCan("workspace:edit");
  const groups: Group[] = [
    {
      label: "You",
      items: [
        { key: "account", label: "Account" },
        { key: "security", label: "Security" },
        { key: "notifications", label: "Notifications" },
        { key: "phones", label: "Phones" },
        { key: "devices", label: "Devices" },
        { key: "tokens", label: "Access tokens" },
      ],
    },
    {
      label: "Organisation",
      items: [
        { key: "members", label: "Members" },
        ...(canManageOrg ? [{ key: "plan" as const, label: "Plan and usage" }] : []),
        // Editors read the organisation's variables; owners change them.
        ...(canEditWorkflows ? [{ key: "variables" as const, label: "Variables" }] : []),
        // Owners set how many tasks run at once and where the audit trail goes.
        ...(canManageOrg ? [{ key: "operations" as const, label: "Operations" }] : []),
        // Owners download or remove on-device speech for the server.
        ...(canManageOrg ? [{ key: "dictation" as const, label: "Dictation" }] : []),
        // Owners read what testers send and the errors Ubyss caught.
        ...(canManageOrg ? [{ key: "feedback" as const, label: "Feedback" }] : []),
      ],
    },
    // Owners decide how people sign in, where secrets live, and keep workspaces in Git.
    ...(canManageOrg
      ? [
          {
            label: "Access and code",
            items: [
              { key: "sso" as const, label: "Single sign-on" },
              { key: "secret-stores" as const, label: "Secret stores" },
              { key: "security-check" as const, label: "Security check" },
              { key: "git" as const, label: "Git" },
            ],
          },
        ]
      : []),
  ];
  const filtered = groups.map(g => ({ ...g, items: g.items.filter(matches) })).filter(g => g.items.length);
  const results = filtered.flatMap(g => g.items);
  const all = groups.flatMap((g) => g.items);
  const tab: Tab = all.some((t) => t.key === wanted) ? wanted : "account";
  const pane = useRef<HTMLElement>(null);
  useLayoutEffect(() => { pane.current?.scrollTo(0, 0); }, [tab]);
  const current = all.find((t) => t.key === tab)!;
  const pick = (key: Tab) => {
    setQuery("");
    if (asked || location.search.includes("pair=")) history.replaceState(history.state, "", location.pathname);
    setTab(key);
  };
  return (
    <main className="flex h-[calc(100dvh-var(--bar-h)-3.5rem)] w-full flex-col md:h-[calc(100dvh-var(--bar-h))]">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
        <header className="flex h-14 shrink-0 items-center gap-4 border-b border-line px-4">
          <h1 className="m-0 text-lg font-medium">Settings</h1>
          <span className="min-w-0 flex-1 truncate text-right text-xs text-muted">{me.org.name}</span>
        </header>
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 shrink-0 flex-col border-line bg-sunken px-3 pt-3 max-lg:border-b lg:w-56 lg:border-r">
          <label className="orbit-search relative mb-2 block shrink-0">
            <Icons.SearchIcon size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" />
            <Input type="search" aria-label="Search settings" placeholder="Search settings" className="pl-9" value={query}
              onChange={e=>setQuery(e.target.value)}
              onKeyDown={e=>{
                if(e.key==="Escape") setQuery("");
                if(e.key==="Enter" && results[0]) pick(results[0].key);
              }} />
          </label>
          {!results.length && <p role="status" className="p-2 text-sm text-muted">No matching settings</p>}
      <ScrollRow
        aria-label="Settings sections"
        active={tab}
        wrapClassName="lg:hidden"
        className="gap-5 border-b border-line"
      >
        {results.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-current={tab === t.key ? "page" : undefined}
            onClick={() => pick(t.key)}
            className={cx(
              "relative -mb-px shrink-0 border-b-2 py-2.5 text-sm transition-colors",
              tab === t.key ? "border-transparent text-ink" : "border-transparent text-ink-2 hover:text-ink",
            )}
          >
            {tab === t.key && <span aria-hidden data-glide className="pointer-events-none absolute inset-x-0 -bottom-0.5 h-0.5 origin-left bg-chart" />}
              {t.label}
          </button>
        ))}
      </ScrollRow>

        <nav
          aria-label="Settings sections"
          className="hidden min-h-0 flex-col overflow-y-auto overscroll-contain lg:flex"
        >
          {filtered.map((g) => (
            <div key={g.label} className="flex shrink-0 flex-col gap-0.5 border-line py-3 not-first:border-t last:pb-0">
              <span className="px-3 pb-1 text-xs text-muted">{g.label}</span>
              {g.items.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  aria-current={tab === t.key ? "page" : undefined}
                  onClick={() => pick(t.key)}
                  className={cx(
                    "flex h-9 items-center gap-3 rounded-lg px-3 text-left text-sm transition-colors",
                    tab === t.key
                      ? "bg-selected text-ink shadow-[inset_0_0_0_1px_var(--accent-line)]"
                      : "text-ink-2 hover:bg-surface-2 hover:text-ink",
                  )}
                >
                  {sectionIcon(t.key)}{t.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        </div>
        <section ref={pane} key={tab} data-scroll-restoration-id={"settings-" + tab} aria-label={current.label} tabIndex={0} className="settings-body min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-4 md:p-6">
          <div className="mx-auto flex max-w-[840px] flex-col gap-4">
          <h2 className="m-0 text-lg font-medium max-lg:sr-only">{current.label}</h2>
          {tab === "plan" ? <PlanSection/> : tab === "account" ? (
            <AccountSection />
          ) : tab === "security" ? (
            <SecuritySection />
          ) : tab === "notifications" ? (
            <NotificationsSection />
          ) : tab === "members" ? (
            <MembersSection />
          ) : tab === "sso" ? (
            <SsoSection />
          ) : tab === "phones" ? (
            <PhonesSection />
          ) : tab === "devices" ? (
            <DevicesSection />
          ) : tab === "dictation" ? (
            <DictationSection />
          ) : tab === "variables" ? (
            <VariablesPanel canEdit={canManageOrg} />
          ) : tab === "operations" ? (
            <OperationsSection />
          ) : tab === "secret-stores" ? (
            <SecretStoresSection />
          ) : tab === "security-check" ? (
            <SecurityCheckSection />
          ) : tab === "git" ? (
            <GitSection />
          ) : tab === "feedback" ? (
            <FeedbackSection />
          ) : (
            <TokensSection />
          )}
          </div>
        </section>
        </div>
      </div>
    </main>
  );
}
