import { DEFAULT_RETENTION, type RunRetention, type TaskTypeDto } from "@ubyss/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../lib/api";
import { Button, CloseButton, ErrorNote, Field, Info, Input, Modal } from "../../../ui";

const digits = (v: string, max = 6) => v.replace(/[^0-9]/g, "").slice(0, max);
const numOrNull = (v: string) => (v.trim() ? Number(v) : null);

/**
 * A task type's run settings (Phase 7): how many of its tasks run at once, how long finished tasks keep their
 * contents, and how much of a person's time one successful task saves.
 */
export function RunSettingsDialog({ workspaceId, tt, onClose }: { workspaceId: string; tt: TaskTypeDto; onClose: () => void }) {
  const qc = useQueryClient();
  const runs = tt.runs ?? { maxRunning: null, retention: DEFAULT_RETENTION, minutesSaved: null };
  const [maxRunning, setMaxRunning] = useState(runs.maxRunning ? String(runs.maxRunning) : "");
  const [minutes, setMinutes] = useState(runs.minutesSaved !== null ? String(runs.minutesSaved) : "");
  const [keep, setKeep] = useState<RunRetention>(runs.retention);
  const [maxAge, setMaxAge] = useState(runs.retention.maxAgeDays ? String(runs.retention.maxAgeDays) : "");
  const [keepLast, setKeepLast] = useState(runs.retention.keepLast ? String(runs.retention.keepLast) : "");
  const save = useMutation({
    mutationFn: () =>
      api.setRunSettings(workspaceId, tt.key, {
        maxRunning: numOrNull(maxRunning),
        minutesSaved: minutes.trim() ? Number(minutes) : null,
        retention: { ...keep, maxAgeDays: numOrNull(maxAge), keepLast: numOrNull(keepLast) },
      }),
    onSuccess: (next) => {
      qc.setQueryData(["workspace", next.id], next);
      onClose();
    },
  });
  const check = (key: "saveSucceeded" | "saveFailed" | "saveTests", label: string) => (
    <label className="flex min-h-9 cursor-pointer items-center gap-3 text-[13px] text-ink">
      <input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--accent)]" checked={keep[key]} onChange={(e) => setKeep({ ...keep, [key]: e.target.checked })} />
      {label}
    </label>
  );
  const label = `Run settings for ${tt.name}`;
  return (
    <Modal open onClose={onClose} label={label} width={560} height={620}>
      <div className="flex items-center gap-3 border-b border-line py-4 pr-4 pl-6">
        <h2 className="m-0 min-w-0 flex-1 truncate text-base font-medium">{label}</h2>
        <CloseButton onClick={onClose} />
      </div>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-6 py-5">
          <section className="flex flex-col gap-3" aria-labelledby="rs-running">
            <h3 id="rs-running" className="m-0 text-sm font-medium">
              Running
            </h3>
            <Field
              label="Most at once"
              htmlFor="rs-max"
              help="Past this many tasks of this type, new ones wait in the queue and start as others finish. The organisation's own limit, in Settings, applies as well"
            >
              <Input id="rs-max" inputMode="numeric" placeholder="No limit" className="w-40 font-mono" value={maxRunning} onChange={(e) => setMaxRunning(digits(e.target.value, 4))} />
            </Field>
          </section>

          <section className="flex flex-col gap-2" aria-labelledby="rs-keep">
            <h3 id="rs-keep" className="m-0 flex items-center gap-1.5 text-sm font-medium">
              Keep contents of finished tasks
              <Info label="About keeping contents">
                Contents are the brief, the result, files, approvals' text and each step's input and output. Removing
                them keeps the task in the history with its cost, timings and steps. Unticked kinds lose their contents
                two minutes after they finish
              </Info>
            </h3>
            <div className="flex flex-col">
              {check("saveSucceeded", "Tasks that succeeded")}
              {check("saveFailed", "Tasks that failed or were cancelled")}
              {check("saveTests", "Test runs from the editor")}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <Field label="For at most (days)" htmlFor="rs-age" help="Contents of older finished tasks are removed. Empty keeps them for as long as the server's own default allows">
                <Input id="rs-age" inputMode="numeric" placeholder="No limit" className="font-mono" value={maxAge} onChange={(e) => setMaxAge(digits(e.target.value, 4))} />
              </Field>
              <Field label="Only the last" htmlFor="rs-last" help="Keep the contents of only this many most recent finished tasks">
                <Input id="rs-last" inputMode="numeric" placeholder="All" className="font-mono" value={keepLast} onChange={(e) => setKeepLast(digits(e.target.value, 6))} />
              </Field>
            </div>
          </section>

          <section className="flex flex-col gap-3" aria-labelledby="rs-saved">
            <h3 id="rs-saved" className="m-0 text-sm font-medium">
              Insights
            </h3>
            <Field label="Minutes saved per task" htmlFor="rs-minutes" help="How long a person would take to do what one successful task does. Insights multiply it by the tasks that succeeded">
              <Input
                id="rs-minutes"
                inputMode="decimal"
                placeholder="Not set"
                className="w-40 font-mono"
                value={minutes}
                onChange={(e) => setMinutes(e.target.value.replace(/[^0-9.]/g, "").slice(0, 7))}
              />
            </Field>
          </section>
          <ErrorNote error={save.error} />
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-line px-6 py-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
