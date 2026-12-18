import type { RunSummaryDto } from "@ubyss/contract";

/**
 * Whose answer a waiting task needs. Approvals go to the person who started the task; a task a
 * schedule, webhook, channel or event started has no such person and waits on whoever can approve.
 */
export function isMine(t: Pick<RunSummaryDto, "createdBy">, meId: string): boolean {
  return !t.createdBy || t.createdBy.id === meId;
}

/** "you", or the name of the person the task waits on. */
export function waiterOf(t: Pick<RunSummaryDto, "createdBy">, meId: string): string {
  return isMine(t, meId) ? "you" : t.createdBy!.name;
}

/** "Waiting on you" or "Waiting on Ana Ruiz", for a task whose status is waiting. */
export function waitingLabel(t: Pick<RunSummaryDto, "createdBy">, meId: string): string {
  return `Waiting on ${waiterOf(t, meId)}`;
}
