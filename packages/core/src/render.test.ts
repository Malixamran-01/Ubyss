import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "./render";

afterEach(() => vi.useRealTimers());

describe("templates", () => {
  it("fills the brief, earlier steps and today's date, and leaves unknown references empty", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T09:30:00Z"));
    const out = render("Today is {{ today }}. {{input.topic}}: {{steps.draft.output}} {{steps.gone.output}}", {
      input: { topic: "Queues" },
      steps: { draft: { output: "pg-boss" } },
    });
    expect(out).toBe("Today is 2026-12-15. Queues: pg-boss ");
  });
});
