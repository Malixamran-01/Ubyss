import type { RunDetailDto } from "@ubyss/contract";
import { waitingLabel } from "../../../lib/waiting";

export function canvasWait(run: Pick<RunDetailDto, "createdBy" | "status">, viewerId: string) {
  if (run.status !== "waiting") return undefined;
  return run.createdBy ? waitingLabel(run, viewerId) : "Waiting for a response";
}

export function elapsedTime(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours) return `${hours}h ${minutes % 60}m`;
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}
