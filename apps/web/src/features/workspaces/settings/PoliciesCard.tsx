import type {
  Decider,
  PolicyEffect,
  PolicyRuleDto,
  WorkspaceDetailDto,
} from "@ubyss/contract";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { useWorkspaceCan } from "../../../lib/auth";
import { moduleLook } from "../../../lib/palette";
import { useEffect, useId, useState } from "react";
import { Button, Card, cx, ErrorNote, Field, Pill, Segmented, Select, Textarea, Tile, Info } from "../../../ui";

const CHOICES: { value: PolicyEffect; label: string }[] = [
  { value: "allow", label: "Allow" },
  { value: "ask", label: "Ask first" },
  { value: "deny", label: "Never" },
];
const STRICT: Record<PolicyEffect, number> = { allow: 0, ask: 1, deny: 2 };

function Choice({
  label,
  value,
  locked,
  disabled,
  onChange,
}: {
  label: string;
  value: PolicyEffect;
  locked: PolicyEffect | null;
  disabled: boolean;
  onChange: (v: PolicyEffect) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex shrink-0 overflow-hidden rounded-lg border border-line-strong"
    >
      {CHOICES.map((c) => {
        // A choice looser than the organisation's rule would do nothing, so it is not offered.
        const blocked = locked !== null && STRICT[c.value] < STRICT[locked];
        return (
          <button
            key={c.value}
            type="button"
            aria-pressed={value === c.value}
            disabled={disabled || blocked}
            onClick={() => onChange(c.value)}
            className={cx(
              "h-8 border-l border-line-strong px-2.5 text-xs first:border-l-0 disabled:cursor-not-allowed disabled:opacity-50",
              value === c.value
                ? c.value === "deny"
                  ? "bg-bad-soft font-semibold text-bad"
                  : c.value === "ask"
                    ? "bg-warn-soft font-semibold text-warn-ink"
                    : "bg-good-soft font-semibold text-good"
                : "bg-surface text-ink-2 hover:bg-sunken",
            )}
          >
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

/** What this workspace's tasks may use (SRS 4.12): each connection, and each tool, is allowed, needs a person first, or is never used. */
export function PoliciesCard({ ws }: { ws: WorkspaceDetailDto }) {
  const qc = useQueryClient();
  const canEdit = useWorkspaceCan(ws, "workspace:edit");
  const key = ["policies", ws.id];
  const policies = useQuery({
    queryKey: key,
    queryFn: () => api.workspacePolicies(ws.id),
  });
  const withTools =
    policies.data?.connections.filter((c) => c.tools.length) ?? [];
  const toolLists = useQueries({
    queries: withTools.map((c) => ({
      queryKey: ["tools", c.id],
      queryFn: () => api.tools(c.id),
    })),
  });
  const set = useMutation({
    mutationFn: (body: {
      connectionId: string;
      tool?: string | null;
      effect: PolicyEffect | "default";
    }) => api.setWorkspacePolicy(ws.id, body),
    onSuccess: (data) => qc.setQueryData(key, data),
  });

  const rules = policies.data?.rules ?? [];
  const find = (
    scope: PolicyRuleDto["scope"],
    connectionId: string,
    tool: string | null,
  ) =>
    rules.find(
      (r) =>
        r.scope === scope && r.connectionId === connectionId && r.tool === tool,
    );
  const sensitive = (connectionId: string, tool: string) => {
    const i = withTools.findIndex((c) => c.id === connectionId);
    return toolLists[i]?.data?.find((t) => t.name === tool)?.sensitive === true;
  };

  return (
    <Card as="section" className="flex flex-col gap-3 p-[18px] col-span-full">
      <div className="flex flex-col gap-1">
        <h2 className="flex items-center gap-1.5 m-0 text-[15px] font-semibold">
          What this workspace may use
          <Info label="About these limits">These limits are checked before a step runs and before any money is
          held. They also follow the work: a task this workspace starts in
          another workspace keeps them, so handing work on never gives it more
          than you had.</Info>
        </h2>
      </div>
      <ErrorNote error={policies.error ?? set.error} />
      {policies.data?.connections.length === 0 ? (
        <p className="m-0 text-[13px] text-muted">
          No role here has a node yet. Choose nodes in Team, and they show up
          here.
        </p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-0 p-0">
        {policies.data?.connections.map((c) => {
          const look = moduleLook(c.moduleId, c.name);
          const own = find("workspace", c.id, null);
          const org = find("org", c.id, null);
          return (
            <li
              key={c.id}
              className="flex flex-col gap-2 border-t border-line-soft py-3 first:border-t-0 first:pt-0"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <Tile
                  text={look.short}
                  palette={look.palette}
                  mark={look.mark}
                  size={30}
                />
                <span className="flex min-w-[160px] flex-1 flex-col">
                  <span className="text-[13px] font-semibold">{c.name}</span>
                  <span className="text-xs text-muted">
                    Used by {c.roles.join(", ")}
                  </span>
                </span>
                {org && org.effect !== "allow" ? (
                  <Pill tone={org.effect === "deny" ? "bad" : "warn"}>
                    Organisation:{" "}
                    {org.effect === "deny" ? "never" : "ask first"}
                  </Pill>
                ) : null}
                <Choice
                  label={`Rule for ${c.name}`}
                  value={
                    org && STRICT[org.effect] > STRICT[own?.effect ?? "allow"]
                      ? org.effect
                      : (own?.effect ?? "allow")
                  }
                  locked={org?.effect ?? null}
                  disabled={!canEdit || set.isPending}
                  onChange={(effect) =>
                    set.mutate({
                      connectionId: c.id,
                      effect: effect === "allow" ? "default" : effect,
                    })
                  }
                />
              </div>
              {c.tools.map((tool) => {
                const writes = sensitive(c.id, tool);
                const natural: PolicyEffect = writes ? "ask" : "allow";
                const rule = find("workspace", c.id, tool);
                const orgTool = find("org", c.id, tool) ?? org;
                const mine = rule?.effect ?? natural;
                return (
                  <div
                    key={tool}
                    className="ml-10 flex flex-wrap items-center gap-2.5"
                  >
                    <span className="flex min-w-[160px] flex-1 flex-col">
                      <span className="text-[13px]">
                        Tool <code className="font-mono text-xs">{tool}</code>
                      </span>
                      <span className="text-xs text-muted">
                        {writes
                          ? rule?.effect === "allow"
                            ? "Can change things outside Ubyss. Reviewed: it runs without asking."
                            : "Can change things outside Ubyss, so the task asks a person before it runs."
                          : "Read-only, as far as its server says."}
                      </span>
                    </span>
                    <Choice
                      label={`Rule for the tool ${tool}`}
                      value={
                        orgTool && STRICT[orgTool.effect] > STRICT[mine]
                          ? orgTool.effect
                          : mine
                      }
                      locked={orgTool?.effect ?? null}
                      disabled={!canEdit || set.isPending}
                      onChange={(effect) =>
                        set.mutate({
                          connectionId: c.id,
                          tool,
                          effect: effect === natural ? "default" : effect,
                        })
                      }
                    />
                  </div>
                );
              })}
            </li>
          );
        })}
      </ul>
      <p className="m-0 flex items-center gap-1.5 text-xs text-muted">
        Ask first and Never
        <Info label="About Ask first and Never">
          <strong>Ask first</strong> pauses the step and asks in the inbox; it runs once someone allows it. An approved Approval step earlier in
          the same task counts as asked. <strong>Never</strong> stops the step with the reason, in the task and in its trace.
        </Info>
      </p>
      <AskFirstDecider ws={ws} canEdit={canEdit} />
    </Card>
  );
}

/**
 * Who answers "Ask first": people in the inbox, or a model role of this workspace that checks each
 * request against the conditions and passes anything it is unsure of to people.
 */
function AskFirstDecider({ ws, canEdit }: { ws: WorkspaceDetailDto; canEdit: boolean }) {
  const qc = useQueryClient();
  const roleId = useId();
  const criteriaId = useId();
  const models = ws.roles.filter((r) => r.port === "model@1");
  const saved = ws.permissionDecider;
  const [draft, setDraft] = useState<Decider | null>(saved);
  useEffect(() => setDraft(saved), [saved]);
  const save = useMutation({
    mutationFn: (decider: Decider | null) => api.setPermissionDecider(ws.id, decider),
    onSuccess: (next) => qc.setQueryData(["workspace", ws.id], next),
  });
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  return (
    <section className="flex flex-col gap-3 border-t border-line-soft pt-3">
      <div className="flex flex-col gap-1">
        <h3 className="flex items-center gap-1.5 m-0 text-[13px] font-medium">Who answers Ask first
        <Info label="About who answers">A model can answer for you: it reads what the step is about to do and your conditions, allows or rejects it
          with its reason, and asks a person only when it is unsure. Any model role works, local or hosted</Info>
        </h3>
      </div>
      <Segmented
        label="Who answers Ask first"
        disabled={!canEdit}
        value={draft ? "model" : "person"}
        onChange={(v) => setDraft(v === "model" ? { role: models[0]?.key ?? "", criteria: "", whenUnsure: "ask" } : null)}
        options={[
          { value: "person", label: "A person" },
          { value: "model", label: "A model" },
        ]}
      />
      {draft ? (
        <>
          {models.length === 0 ? <p className="m-0 text-xs text-muted">This workspace has no model role yet. Add one in Team</p> : null}
          <Field label="Role" htmlFor={roleId}>
            <Select id={roleId} disabled={!canEdit} value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value })}>
              {models.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Allow when" htmlFor={criteriaId}>
            <Textarea
              id={criteriaId}
              rows={3}
              disabled={!canEdit}
              placeholder="Read-only lookups on public repositories. Reject anything that posts, deletes or spends money"
              value={draft.criteria}
              onChange={(e) => setDraft({ ...draft, criteria: e.target.value })}
            />
          </Field>
          <span className="-mb-2 text-[13px] font-medium">When it is unsure</span>
          <Segmented
            label="When it is unsure"
            disabled={!canEdit}
            value={draft.whenUnsure}
            onChange={(whenUnsure) => setDraft({ ...draft, whenUnsure })}
            options={[
              { value: "ask", label: "Ask a person" },
              { value: "reject", label: "Reject" },
            ]}
          />
        </>
      ) : null}
      <ErrorNote error={save.error} />
      {canEdit && dirty ? (
        <div className="flex gap-2">
          <Button variant="primary" size="sm" disabled={save.isPending || (!!draft && (!draft.role || !draft.criteria.trim()))} onClick={() => save.mutate(draft)}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setDraft(saved)}>
            Cancel
          </Button>
        </div>
      ) : null}
    </section>
  );
}
