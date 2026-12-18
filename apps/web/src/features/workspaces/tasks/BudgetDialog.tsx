import type { Effort, PlanDto } from "@ubyss/contract";
import { useId, type CSSProperties } from "react";
import { money, stepLabel } from "../../../lib/format";
import { Button, CloseButton, ErrorNote, Field, Input, Loader, Modal, Select, cx } from "../../../ui";

export type BudgetSettings = { scope: string; amount: string; effort: Effort | null; keep: string[] };

const levels = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Maximum" };
const numberStyle = "font-mono tabular-nums";
const digits = new Intl.NumberFormat("en-US");

export function BudgetDialog({ value, limit, plan, valid, busy, error, change, cancel, apply, remove }: {
  value: BudgetSettings;
  limit: number;
  plan: PlanDto | undefined;
  valid: boolean;
  busy: boolean;
  error: unknown;
  change: (value: BudgetSettings) => void;
  cancel: () => void;
  apply: () => void;
  remove: (() => void) | undefined;
}) {
  const id = useId();
  const amount = value.amount === "" ? limit : Number(value.amount);
  const setAmount = (amount: string) => change({ ...value, amount });
  const canApply = !!plan?.fits && valid && !busy && !error;
  return (
    <Modal open label="Task budget" width={576} onClose={cancel}>
      <div className="flex min-h-0 flex-col text-[13px]">
        <header className="shrink-0 px-4 pt-4 sm:px-6 sm:pt-6">
          <div className="flex items-center gap-2">
            <h2 className="m-0 text-base font-medium">Task budget</h2>
            <span className="text-xs text-muted">Beta</span>
            <div className="ml-auto"><CloseButton onClick={cancel} label="Cancel changes" /></div>
          </div>
        </header>
        <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-4 pb-5 sm:px-6">
          <p className="m-0 text-ink-2">Check the proposed models before starting. Actual costs may vary.</p>
          <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2">
            <Field label="Budget in USD" htmlFor={id}>
              <Input id={id} type="number" min="0.000001" max={limit} step="any" inputMode="decimal"
                aria-invalid={!valid} placeholder={String(limit)} value={value.amount}
                className={cx(numberStyle, "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none")}
                onChange={e => setAmount(e.target.value)} />
              <input type="range" className="slider" aria-label="Task budget in dollars" min={0.000001}
                max={limit} step={0.000001} value={amount} aria-valuetext={money(amount)}
                style={{ "--fill": Math.max(0, Math.min(100, 100 * amount / limit)) + "%" } as CSSProperties}
                onChange={e => setAmount(e.target.value)} />
              <div className="flex justify-between text-xs text-muted">
                <span>Workspace limit</span><span className={numberStyle}>{money(limit)}</span>
              </div>
            </Field>
            <Field label="Effort" htmlFor={id + "-effort"}>
              <Select id={id + "-effort"} className="w-full" value={value.effort ?? ""}
                onChange={e => change({ ...value, effort: (e.target.value || null) as Effort | null })}>
                <option value="">Workflow default</option>
                {(Object.keys(levels) as Effort[]).map(level => {
                  const cost = plan?.byEffort.find(e => e.effort === level);
                  return <option key={level} value={level}>{levels[level] + (cost ? " · " + money(cost.usd) : "")}</option>;
                })}
              </Select>
              <p className="m-0 text-xs leading-5 text-muted">Estimates use the default models.</p>
            </Field>
          </div>
          <div aria-live="polite" aria-busy={busy && valid}>
            {!valid ? <p>Enter a positive amount up to {money(limit)} with at most six decimal places.</p>
              : error ? <ErrorNote error={error} />
              : !plan ? <div className="flex items-center gap-2 text-muted"><Loader size={16} /> Calculating costs</div>
              : <>
                <dl className="m-0 grid gap-2 border-y border-line py-4 min-[480px]:grid-cols-3">
                  {([["Estimated", plan.plannedUsd], ["Usual", plan.usualUsd], ["Lowest", plan.floorUsd]] as const).map(([label, usd], i) => (
                    <div key={label} className={cx("flex min-w-0 items-baseline justify-between gap-2 min-[480px]:block", i ? "text-ink-2" : "text-ink")}>
                      <dt className="text-xs">{label}</dt>
                      <dd className={cx("m-0 break-words text-sm min-[480px]:mt-1 sm:text-base", numberStyle, !i && "font-medium")}>{money(usd)}</dd>
                    </div>
                  ))}
                </dl>
                {!plan.fits && <p className="mb-0 mt-3">The lowest estimate is above your budget. Raise the limit or unlock a step.</p>}
                {plan.unpriced > 0 && <p className="mb-0 mt-3">Estimates exclude {plan.unpriced} unpriced {plan.unpriced === 1 ? "step" : "steps"}.</p>}
              </>}
          </div>
          {plan && valid && !error && <div className="divide-y divide-line-soft">
            {plan.steps.map(({ key, chosen, usual, kept }) => {
              const changed = chosen.model !== usual.model || chosen.connectionId !== usual.connectionId || chosen.effort !== usual.effort;
              const quality = chosen.quality;
              return <section key={key} className="space-y-2 py-3 first:pt-0 last:pb-0">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="m-0 break-all text-[13px] font-medium">{stepLabel(key)}</h3>
                  <span className={cx("shrink-0", numberStyle)}>{chosen.usd === null ? "Unknown" : money(chosen.usd)}</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 break-words text-ink-2">
                    {changed && <div className="text-xs text-muted">Default · {usual.connectionName} / {usual.model}{usual.effort && " · " + levels[usual.effort]}</div>}
                    {chosen.connectionName} / {chosen.model} {chosen.effort && " · " + levels[chosen.effort]}
                  </div>
                  {kept === "workflow" || kept === "media" ? <span className="text-xs text-muted">Locked</span> : kept !== "none" &&
                    <label className="flex cursor-pointer items-center gap-2 text-xs">
                      <input type="checkbox" checked={value.keep.includes(key)} onChange={e => change({ ...value,
                        keep: e.target.checked ? [...value.keep, key] : value.keep.filter(k => k !== key) })} />Keep default
                    </label>}
                </div>
                <div className="space-y-1 text-xs text-muted">
                  <div><span className={numberStyle}>{digits.format(chosen.inputTokens)}</span> tokens in · <span className={numberStyle}>{digits.format(chosen.outputTokens)}</span> out
                    {chosen.reviewAllowanceUsd && <> · Allowance for review <span className={numberStyle}>{money(chosen.reviewAllowanceUsd)}</span></>}
                  </div>
                  <div>{chosen.performance ? <><span className={numberStyle}>{chosen.performance.successes} of {chosen.performance.attempts}</span> successful attempts</> : "No past attempts"}
                    {changed && usual.performance && <> · Default <span className={numberStyle}>{usual.performance.successes} of {usual.performance.attempts}</span></>}
                  </div>
                  {quality && <div>Reviewed <span className={numberStyle}>{quality.samples}</span> · Human rated <span className={numberStyle}>{quality.humanSamples}</span> · Requirements <span className={numberStyle}>{quality.requirements}/100</span>
                    {quality.grounding !== null && <> · Grounding <span className={numberStyle}>{quality.grounding}/100</span></>}
                    {quality.creativity !== null && <> · Creativity <span className={numberStyle}>{quality.creativity}/100</span></>}</div>}
                </div>
              </section>;
            })}
          </div>}
        </div>
        <footer className="mx-4 flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line py-4 sm:mx-6">
          {busy && valid && plan && <Loader size={16} label="Updating estimate" />}
          {remove && <Button variant="quiet" className="mr-auto" onClick={remove}>Remove plan</Button>}
          <Button onClick={cancel}>Cancel</Button>
          <Button variant="primary" disabled={!canApply} onClick={apply}>Apply plan</Button>
        </footer>
      </div>
    </Modal>
  );
}
