import { Cron, CronPattern } from "croner";

/** A calculator only. The durable trigger scheduler owns execution. */
export function cronDates(expression: string, timeZone: string, from: Date, count = 5) {
  if (typeof expression !== "string" || expression.length > 128 || !timeZone || typeof timeZone !== "string" || timeZone.length > 80)
    throw Error("Enter a cron expression and time zone.");
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5 || fields.some(f => !/^[a-z0-9*,/-]+$/i.test(f)))
    throw Error("Use five cron fields, starting with minutes.");
  new Intl.DateTimeFormat("en", { timeZone });
  // Check the entire minute pattern, including the wrap into the next hour.
  const minutes = new CronPattern(fields.join(" ")).minute;
  for (let i = 0; i < 60; i++) {
    if (!minutes[i]) continue;
    for (let gap = 1; gap < 5; gap++)
      if (minutes[(i + gap) % 60]) throw Error("Leave at least five minutes between scheduled runs.");
  }
  const dates = new Cron(fields.join(" "), { timezone: timeZone, paused: true }).nextRuns(count, from);
  if (dates.length !== count) throw Error("This schedule has no matching date.");
  return dates;
}
