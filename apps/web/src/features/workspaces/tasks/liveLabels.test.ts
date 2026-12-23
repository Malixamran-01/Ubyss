import { expect, test } from "vitest";
import { canvasWait, elapsedTime } from "./liveLabels";

test("only the task starter sees the personal waiting label", () => {
  const run = { status: "waiting", createdBy: { id: "a", name: "Ana Ruiz" } } as const;
  expect(canvasWait(run, "b")).toBe("Waiting on Ana Ruiz");
  expect(canvasWait(run, "a")).toBe("Waiting on you");
  expect(canvasWait({ status: "waiting" }, "b")).toBe("Waiting for a response");
  expect(canvasWait({ ...run, status: "succeeded" }, "a")).toBeUndefined();
});

test.each([
  [-1, "0s"], [59, "59s"], [60, "1m 0s"], [3599, "59m 59s"],
  [3600, "1h 0m"], [86399, "23h 59m"], [86400, "1d 0h"], [21559 * 60, "14d 23h"],
] as const)("formats %i seconds as %s", (seconds, expected) => {
  expect(elapsedTime(seconds * 1000)).toBe(expected);
});
