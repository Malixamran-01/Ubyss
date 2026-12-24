import * as Icons from "../../../ui/icons";
import { WorkspaceAvatar } from "../../../ui/WorkspaceAvatar";
import { BudgetDialog, type BudgetSettings } from "./BudgetDialog";
import { BriefInput } from "./BriefInput";
import type { StepSettingDto, TaskPlanInput, WorkspaceDetailDto, WorkspaceDto } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, cleanBrief } from "../../../lib/api";
import { useWorkspaceCan } from "../../../lib/auth";
import { money } from "../../../lib/format";
import { cx, ErrorNote, Info, MenuButton, Meter, PopoverButton, Select } from "../../../ui";
import { MessageBar } from "../../../ui/message-bar";
import { useKept } from "../../../lib/kept";
import { Loader } from "../../../ui/Loader";

/** A brief's file field: choose a file, which is uploaded at once; the field keeps its link. */
function BriefFile({ workspaceId, label, value, onChange }: { workspaceId: string; label: string; value: string; onChange: (link: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: (file: File) => api.uploadFile(workspaceId, file),
    onSuccess: (f) => {
      setName(f.name);
      onChange(f.url);
    },
  });
  return (
    <span className="flex flex-col gap-1">
      <span className="flex h-8 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-[13px]">
        <Icons.FolderIcon size={16} className="shrink-0 text-muted" />
        {upload.isPending ? (
          <Loader size={14} label="Uploading" />
        ) : (
          <span className={cx("min-w-0 flex-1 truncate", value ? "text-ink" : "text-muted")}>{value ? (name ?? "File chosen") : "No file yet"}</span>
        )}
        <span className="flex-1" />
        {value && !upload.isPending ? (
          <button type="button" className="text-xs text-ink-2 transition-colors hover:text-ink" onClick={() => { onChange(""); setName(null); }}>
            Clear
          </button>
        ) : null}
        <button type="button" className="text-xs text-accent-ink transition-colors hover:text-ink" disabled={upload.isPending} onClick={() => input.current?.click()}>
          {value ? "Change" : "Choose file"}
        </button>
      </span>
      <input
        ref={input}
        type="file"
        aria-label={label}
        className="hidden"
        accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/*,.csv,.json,.md,audio/*,video/mp4,video/webm"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) upload.mutate(file);
        }}
      />
      {upload.error ? <ErrorNote error={upload.error} /> : null}
    </span>
  );
}

/**
 * The composer, docked at the foot of the task list so it stays in reach while the list scrolls.
 * One box: the brief grows as you type, the workflow's other fields sit above it, and the bottom
 * row holds the workflow, the estimate and Start. Enter starts the task, Shift+Enter adds a line;
 * N or a link to #new-task puts the cursor in it.
 */
export function NewTaskCard({
  ws,
  docked = true,
  workspaces,
  onWorkspace,
}: {
  ws: WorkspaceDetailDto;
  /** Docked at the foot of a workspace's task list; on Home it sits in the page instead. */
  docked?: boolean;
  /** On Home: every workspace, so the row under the box can switch between them. */
  workspaces?: WorkspaceDto[];
  onWorkspace?: (id: string) => void;
}) {
  const navigate = useNavigate();
  const canRun = useWorkspaceCan(ws, "task:run");
  const qc = useQueryClient();
  // The workflow chosen and what was typed stay put while you look elsewhere.
  const [typeId, setTypeId] = useKept(`task:workflow:${ws.id}`, ws.taskTypes[0]?.id ?? "");
  const taskType = ws.taskTypes.find((t) => t.id === typeId) ?? ws.taskTypes[0];
  const [brief, setBrief, clearBrief] = useKept<Record<string, string>>(`task:brief:${ws.id}`, {});
  // Step settings picked for this task; a new workflow starts from its own.
  const [picked, setPicked] = useState<Record<string, Record<string, string>>>({});
  useEffect(() => setPicked({}), [typeId]);
  const chosenSettings = () => {
    const out: Record<string, Record<string, string>> = {};
    for (const [step, args] of Object.entries(picked)) for (const [arg, v] of Object.entries(args)) if (v) (out[step] ??= {})[arg] = v;
    return out;
  };
  const mainRef = useRef<HTMLTextAreaElement>(null);
  const focus = () => mainRef.current?.focus();
  useEffect(() => {
    if (!docked) return;
    if (location.hash === "#new-task") focus();
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key.toLowerCase() !== "n" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      focus();
    };
    const onHash = () => location.hash === "#new-task" && focus();
    window.addEventListener("keydown", onKey);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("hashchange", onHash);
    };
  }, [docked]);
  // The draft keeps what was typed for every workflow, so switching back loses nothing, but only the
  // chosen workflow's own fields are sent: another workflow's fields would be refused as unknown.
  const fieldKeys = (taskType?.inputFields ?? []).map((f) => f.key).join("\n");
  const own = (b: Record<string, string>) => {
    const keys = new Set(fieldKeys.split("\n"));
    return Object.fromEntries(Object.entries(b).filter(([k]) => keys.has(k)));
  };
  const [debounced, setDebounced] = useState(brief);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(brief), 400);
    return () => clearTimeout(t);
  }, [brief]);
  const main = taskType?.inputFields[0];
  const text = main ? (brief[main.key] ?? "") : "";

  const scope = ws.id + "/" + taskType?.id;
  const [saved, savePlan] = useState<BudgetSettings | null>(null);
  const [draft, editPlan] = useState<BudgetSettings | null>(null);
  const cancel = useCallback(() => editPlan(null), []);
  const settings = draft ?? saved;
  const active = ws.plannerEnabled && settings?.scope === scope ? settings : null;
  useEffect(() => {
    if (!ws.plannerEnabled || settings?.scope !== scope) {
      editPlan(null);
      savePlan(null);
    }
  }, [ws.plannerEnabled, scope, settings?.scope]);
  const [settled, settle] = useState(settings);
  useEffect(() => {
    const timer = setTimeout(() => settle(settings), 250);
    return () => clearTimeout(timer);
  }, [settings]);
  const amount = active?.amount ? Number(active.amount) : null;
  const valid = amount === null || (amount >= 0.000001 && amount <= ws.budgetTaskUsd && Number(amount.toFixed(6)) === amount);
  const current = !!active && active === settled && brief === debounced && valid;
  const preview = useQuery({
    queryKey: ["plan", scope, cleanBrief(own(debounced)), settled],
    queryFn: () => api.plan(ws.id, taskType!.id, {
      brief: cleanBrief(own(debounced)), budgetUsd: amount, effort: active!.effort, keep: active!.keep,
    }),
    enabled: current && canRun && !!taskType,
    placeholderData: (prior, query) => query?.queryKey[1] === scope ? prior : undefined,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const plan = current && !preview.isPlaceholderData ? preview.data : undefined;
  const submission: TaskPlanInput | undefined = plan ? {
    ...(amount !== null ? { budgetUsd: amount } : {}),
    steps: Object.fromEntries(plan.steps.flatMap(({ key, usual, chosen: c }) =>
      usual.connectionId === c.connectionId && usual.model === c.model && usual.effort === c.effort
        ? [] : [[key, { connectionId: c.connectionId, model: c.model, effort: c.effort }]],
    )),
  } : undefined;
  const estimate = useQuery({
    queryKey: ["estimate", ws.id, taskType?.id, cleanBrief(own(debounced))],
    queryFn: () => api.estimate(ws.id, taskType!.id, cleanBrief(own(debounced))),
    enabled: !!taskType && !active,
  });
  const start = useMutation({
    mutationFn: () => api.startTask(ws.id, taskType!.id, cleanBrief(own(brief)), submission, chosenSettings()),
    onSuccess: (run) => {
      qc.setQueryData(["task", run.id], run);
      void qc.invalidateQueries({ queryKey: ["tasks", ws.id] });
      savePlan(null);
      clearBrief();
      setPicked({});
      void navigate({ to: `/workspaces/${ws.id}/tasks/${run.id}` });
    },
  });

  // Settings found from the tools the workflow's steps call (a model, a quality), changed for this task only.
  const stepSettings = useQuery({
    queryKey: ["step-settings", ws.id, taskType?.key, taskType?.version],
    queryFn: () => api.stepSettings(ws.id, taskType!.key),
    enabled: !!taskType,
    staleTime: 60_000,
  });
  const settingsList = stepSettings.data ?? [];

  // Connections the workflow's roles run on, to warn before a task that would stop at one that is down.
  const connections = useQuery({ queryKey: ["connections"], queryFn: api.connections, staleTime: 60_000 });
  if (!taskType) return null;
  const rest = taskType.inputFields.slice(1);
  // Only roles that required steps call must have a node; optional steps are skipped without one.
  const requiredRoles = new Set(taskType.steps.flatMap((s) => ("role" in s && !s.optional && !s.disabled ? [s.role] : [])));
  const unfilled = ws.roles.filter((r) => requiredRoles.has(r.key) && (!r.connectionId || !r.model));
  const down = new Map<string, { name: string; status: string; roles: string[] }>();
  for (const r of ws.roles) {
    if (!requiredRoles.has(r.key) || !r.connectionId || !r.model) continue;
    const c = connections.data?.find((x) => x.id === r.connectionId);
    if (!c || (c.status !== "unreachable" && c.status !== "signed_out")) continue;
    const entry = down.get(c.id) ?? { name: c.name, status: c.status, roles: [] };
    entry.roles.push(r.name);
    down.set(c.id, entry);
  }
  const set = (key: string, value: string) => setBrief((b) => ({ ...b, [key]: value }));
  const ready = !draft && (!active || (plan?.fits && !preview.isFetching && !preview.isError) === true) && canRun && !!main && !!text.trim() && unfilled.length === 0;
  const missing = rest.filter((f) => f.required && !f.default && !(brief[f.key] ?? "").trim());
  const go = () => ready && missing.length === 0 && !start.isPending && start.mutate();
  // What the brief details are set to, shown on their button so the choices and their defaults are in view.
  const settingShown = settingsList.map((s) => picked[s.step]?.[s.arg] || (s.dynamic ? s.current : null)).filter((v): v is string => !!v);
  const detailsSummary = missing.length > 0
    ? `${missing.map((f) => f.label).join(", ")} needed`
    : [...rest.map((f) => { const v = (brief[f.key] ?? "").trim() || f.default || ""; return f.type === "file" && v ? f.label : v; }), ...settingShown].filter(Boolean).join(" · ") || "Settings";
  const pct = ws.budgetMonthUsd > 0 ? Math.min(1, ws.monthSpendUsd / ws.budgetMonthUsd) : 0;
  const quiet = "flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-ink-2 transition-colors hover:bg-raised hover:text-ink";

  return (
    <section
      id={docked ? "new-task" : undefined}
      aria-label="New task"
      className={cx("flex flex-col gap-2", docked && "sticky bottom-0 z-10 mt-auto bg-bg pt-2 pb-3")}
    >
      {!canRun ? <p className="m-0 px-1 text-[13px] text-muted">Your role here can read tasks but not run them</p> : null}
      {unfilled.length > 0 ? (
        <Notice>
          {unfilled.map((r) => r.name).join(", ")} {unfilled.length === 1 ? "has" : "have"} no model ·{" "}
          <Link to={`/workspaces/${ws.id}/team`}>Choose one</Link>
        </Notice>
      ) : null}
      {[...down.values()].map((d) => (
        <Notice
          key={d.name}
          info={`${d.roles.length > 1 ? `${d.roles.slice(0, -1).join(", ")} and ${d.roles.at(-1)} use` : `${d.roles[0]} uses`} ${d.name}, which ${d.status === "signed_out" ? "was signed out" : "couldn't be reached"} at its last check, so the task may stop there.`}
        >
          {d.name} {d.status === "signed_out" ? "is signed out" : "is unreachable"} · <Link to="/connections">Check it</Link>
        </Notice>
      ))}
      {missing.length > 0 && text.trim() ? (
        <Notice info="Fill it in under the details beside the workflow, or give it a default in the workflow.">
          {missing.map((f) => f.label).join(", ")} {missing.length === 1 ? "is" : "are"} needed
        </Notice>
      ) : null}
      <ErrorNote error={start.error} />
      {draft && active && <BudgetDialog value={draft} limit={ws.budgetTaskUsd} plan={plan ?? preview.data} valid={valid}
        busy={!current || preview.isFetching || preview.isPlaceholderData} error={current ? preview.error : null} change={editPlan} cancel={cancel}
        apply={() => { savePlan(draft); cancel(); }}
        remove={saved ? () => { savePlan(null); cancel(); } : undefined} />}
      {saved && !draft && plan && !plan.fits && <p className="m-0 text-[13px]">The brief now exceeds the budget. Edit the plan before starting.</p>}
      {saved && !draft && <ErrorNote error={preview.error} />}

      {main ? (
        <MessageBar
          key={taskType.id}
          id={docked ? "brief-main" : "home-brief"}
          inputRef={mainRef}
          label={main.label}
          value={text}
          onChange={(v) => set(main.key, v)}
          onSend={go}
          canSend={ready && missing.length === 0}
          sending={start.isPending}
          disabled={!canRun}
          sendLabel="Start task"
          placeholder={main.placeholder ?? `${main.label} for ${taskType.name}`}
        />
      ) : null}

      {/* Under the box, like a model and its usage under a chat box: what it costs, which workflow runs it, and this month's spend. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1 px-1 text-[13px]">
        <span className="min-w-0 basis-full truncate font-mono text-xs text-muted empty:hidden sm:flex-1" aria-live="polite">
          {active ? (plan ? '≈ ' + money(plan.plannedUsd) : 'Budget') : estimate.data
            ? `≈ ${money(estimate.data.medianUsd)}–${money(estimate.data.p90Usd)}${estimate.data.confidence === "none" ? " rough" : ""}${
                estimate.data.medianSeconds ? ` · ${Math.max(1, Math.round(estimate.data.medianSeconds / 60))} min` : ""
              }`
            : "Estimating…"}
        </span>
        {ws.plannerEnabled && canRun && <button type="button" className={cx(quiet, "shrink-0")} aria-haspopup="dialog" aria-expanded={!!draft}
          onClick={() => editPlan(saved ?? { scope, amount: "", effort: null, keep: [] })}>
          {saved ? "Edit budget" : "Budget"} <span className="text-xs text-muted">Beta</span>
        </button>}
        {/* The brief details sit before the workflow, so the workflow picker keeps its place whether or not a workflow has any. */}
        {rest.length || settingsList.length ? (
          <PopoverButton
            label={`Brief details: ${detailsSummary}`}
            width={340}
            className={cx(quiet, "min-w-0", missing.length > 0 && "text-ink")}
            card={
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-col gap-0.5">
                        <span className="text-sm font-medium text-ink">Brief details</span>
                        <span className="text-xs text-muted">For this task only. Empty fields use the workflow's default</span>
                      </div>
                      {rest.map((f) => {
                        const props = {
                          "aria-label": f.label,
                          value: brief[f.key] ?? "",
                          placeholder: f.default ? `Default: ${f.default}` : (f.placeholder ?? (f.required ? "Needed" : "Optional")),
                          className:
                            "w-full rounded-lg border border-line bg-surface px-2.5 text-[13px] text-ink transition-colors outline-none placeholder:text-muted hover:border-line-strong focus:border-accent-ink",
                        };
                        return (
                          <label key={f.key} className="flex flex-col gap-1 text-xs text-ink-2">
                            {f.label}
                            {f.type === "file" ? (
                              <BriefFile workspaceId={ws.id} label={f.label} value={brief[f.key] ?? ""} onChange={(v) => set(f.key, v)} />
                            ) : (
                              <BriefInput field={f} workspaceId={ws.id} value={props.value} placeholder={props.placeholder} onChange={(v) => set(f.key, v)} />
                            )}
                          </label>
                        );
                      })}
                      {[...new Set(settingsList.map((s) => s.step))].map((step) => {
                        const group = settingsList.filter((s) => s.step === step);
                        return (
                          <div key={step} className="flex flex-col gap-3 border-t border-line pt-3">
                            <span className="text-xs text-muted">{group[0]!.stepName}</span>
                            {group.map((s) => (
                              <label key={s.arg} className="flex flex-col gap-1 text-xs text-ink-2">
                                <span className="flex items-center gap-1">
                                  {s.label}
                                  {s.description ? <Info label={`About ${s.label}`}>{s.description}</Info> : null}
                                </span>
                                <StepSettingInput workspaceId={ws.id} taskTypeKey={taskType.key} setting={s} value={picked[s.step]?.[s.arg] ?? ""}
                                  onChange={(v) => setPicked((all) => ({ ...all, [s.step]: { ...all[s.step], [s.arg]: v } }))} />
                              </label>
                            ))}
                          </div>
                        );
                      })}
                    </div>
            }
          >
            {missing.length > 0 ? <Icons.WarnIcon size={14} className="shrink-0 text-warn-ink" /> : <Icons.TuneIcon size={16} className="shrink-0 text-muted" />}
            <span className="max-w-[260px] truncate font-mono text-xs">{detailsSummary}</span>
            <Icons.DownIcon size={14} className="shrink-0 text-muted" />
          </PopoverButton>
        ) : null}
        {workspaces && onWorkspace ? (
          <MenuButton
            label={`Workspace: ${ws.name}`}
            title="Workspace"
            width={260}
            items={workspaces.map((w, n) => ({
              label: w.name,
              icon: <WorkspaceAvatar id={w.id} size={16} />,
              checked: w.id === ws.id ? true : undefined,
              hint: n < 9 ? String(n + 1) : undefined,
              onSelect: () => onWorkspace(w.id),
            }))}
            className={quiet}
          >
            <WorkspaceAvatar id={ws.id} size={16} />
            <span className="max-w-[160px] truncate">{ws.name}</span>
            <Icons.DownIcon size={14} className="text-muted" />
          </MenuButton>
        ) : null}
        <MenuButton
          label={`Workflow: ${taskType.name}`}
          title="Workflow"
          width={280}
          items={[
            ...ws.taskTypes.map((t, n) => ({
              label: t.name,
              description: `${t.steps.length} step${t.steps.length === 1 ? "" : "s"}`,
              checked: t.id === taskType.id ? true : undefined,
              hint: n < 9 ? String(n + 1) : undefined,
              onSelect: () => setTypeId(t.id),
            })),
            { label: "Edit this workflow", to: `/workspaces/${ws.id}/workflows/${taskType.id}`, divider: true },
            { label: "All workflows", to: `/workspaces/${ws.id}/workflows` },
          ]}
          className={quiet}
        >
          <Icons.LibraryIcon size={16} className="text-muted" />
          <span className="max-w-[200px] truncate">{taskType.name}</span>
          <Icons.DownIcon size={14} className="text-muted" />
        </MenuButton>
        <PopoverButton
          label={`Spend this month ${money(ws.monthSpendUsd)}`}
          className={quiet}
          card={
            <div className="flex flex-col gap-3 text-[13px]">
              <span className="text-sm font-medium text-ink">Spend this month</span>
              <div className="flex items-baseline justify-between">
                <span className="text-ink">{Math.round(pct * 100)}% used</span>
                <span className="font-mono text-xs text-ink-2">
                  {money(ws.monthSpendUsd)} / {money(ws.budgetMonthUsd)}
                </span>
              </div>
              <Meter used={ws.monthSpendUsd} of={ws.budgetMonthUsd} />
              <dl className="m-0 grid grid-cols-[1fr_auto] gap-y-1.5">
                <dt className="text-ink-2">Left this month</dt>
                <dd className="m-0 font-mono text-xs text-ink">{money(Math.max(0, ws.budgetMonthUsd - ws.monthSpendUsd))}</dd>
                <dt className="text-ink-2">Limit per task</dt>
                <dd className="m-0 font-mono text-xs text-ink">{money(ws.budgetTaskUsd)}</dd>
                <dt className="text-ink-2">This task, estimated</dt>
                <dd className="m-0 font-mono text-xs text-ink">{active && plan ? money(plan.plannedUsd) : estimate.data ? `${money(estimate.data.medianUsd)}–${money(estimate.data.p90Usd)}` : "—"}</dd>
              </dl>
              <p className="m-0 text-xs text-muted">Resets on the 1st. Owners hear about it at 80%; at the limit, new tasks wait until an owner allows them</p>
              <Link to="/insights" className="self-start text-[13px] text-accent-ink no-underline hover:text-ink">
                Spend and activity
              </Link>
            </div>
          }
        >
          <SpendRing pct={pct} />
          <span className="font-mono text-xs">{money(ws.monthSpendUsd)}</span>
        </PopoverButton>
      </div>
    </section>
  );
}

/** A small ring that fills as the month's budget is spent: navy, amber from 80%, red at the limit. */
function SpendRing({ pct }: { pct: number }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  const tone = pct >= 1 ? "var(--bad)" : pct >= 0.8 ? "var(--warn-strong)" : "var(--chart)";
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="-rotate-90">
      <circle cx="8" cy="8" r={r} fill="none" stroke="var(--line-strong)" strokeWidth="2" />
      <circle cx="8" cy="8" r={r} fill="none" stroke={tone} strokeWidth="2" strokeLinecap="round" strokeDasharray={`${Math.max(pct > 0 ? 1.5 : 0, pct * c)} ${c}`} />
    </svg>
  );
}

/** A short warning above the task box: a small mark and a few words, with the reason behind an info icon. */
function Notice({ children, info }: { children: React.ReactNode; info?: React.ReactNode }) {
  return (
    <p className="m-0 flex items-center gap-1.5 px-1 text-[13px] text-ink-2">
      <Icons.WarnIcon size={14} className="shrink-0 text-warn-ink" />
      <span className="min-w-0">{children}</span>
      {info ? <Info label="Why">{info}</Info> : null}
    </p>
  );
}

/** One step setting: its fixed choices, or the ones its connection lists. Empty keeps what the workflow sets. */
function StepSettingInput({ workspaceId, taskTypeKey, setting, value, onChange }: {
  workspaceId: string; taskTypeKey: string; setting: StepSettingDto; value: string; onChange: (v: string) => void;
}) {
  const loaded = useQuery({
    queryKey: ["step-setting-options", workspaceId, taskTypeKey, setting.step, setting.arg],
    queryFn: () => api.stepSettingOptions(workspaceId, taskTypeKey, setting.step, setting.arg),
    enabled: !!setting.dynamic,
    staleTime: 60_000,
    retry: false,
  });
  const list = setting.dynamic ? (loaded.data ?? []) : (setting.options ?? []).map((v) => ({ value: v, label: v }));
  const options = list.filter((o) => o.value !== setting.current);
  if (value && value !== setting.current && !options.some((o) => o.value === value)) options.unshift({ value, label: value });
  const keep = setting.current ? `${setting.current} (default)` : loaded.isLoading ? "Loading choices" : "As the workflow sets it";
  return (
    <span className="flex flex-col gap-1">
      <Select aria-label={setting.label} value={value === setting.current ? "" : value} onChange={(e) => onChange(e.target.value)} className="h-9 w-full">
        <option value="">{keep}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </Select>
      {loaded.error ? <ErrorNote error={loaded.error} /> : null}
    </span>
  );
}
