import { expect, it } from "vitest";
import { cronDates } from "./cron";

it("keeps weekday wall time across daylight saving", () => {
  const dates = cronDates("0 9 * * 1-5", "America/New_York", new Date("2026-03-06T13:59Z"));
  expect(dates).toHaveLength(5);
  expect(dates.slice(0, 2).map(d => d.toISOString())).toEqual(["2026-03-06T14:00:00.000Z", "2026-03-09T13:00:00.000Z"]);
});
it("rejects malformed, second-level and too-frequent schedules", () => {
  for (const expr of ["x", "* * * * * *", "*/2 * * * *", "0,59 * * * *"])
    expect(() => cronDates(expr, "UTC", new Date())).toThrow();
  expect(() => cronDates("0 9 * * *", "Mars/Olympus", new Date())).toThrow();
});
