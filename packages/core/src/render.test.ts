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

describe("template paths and filters", () => {
  const now = new Date("2026-12-15T20:30:00Z"); // a Tuesday; already Wednesday 02:00 in India
  const plan = JSON.stringify({ format: "reel", reel: { voiceover: "Winter skin, sorted" }, items: [{ title: "One" }, { title: "Two" }] });
  const ctx = {
    input: { topic: "Lotion", brand: '{"name":"NEFOL","tone":"warm"}', empty: "" },
    steps: { plan: { output: plan }, fenced: { output: 'Here it is:\n```json\n{"pick":"carousel"}\n```' }, pic: { output: "", files: "https://x/a.png\nhttps://x/b.png" } },
    vars: { brand_tone: "plain" },
    now,
  };
  const r = (t: string) => render(t, ctx);

  it("reads fields and list items out of JSON outputs and brief fields", () => {
    expect(r("{{steps.plan.output.reel.voiceover}}")).toBe("Winter skin, sorted");
    expect(r("{{steps.plan.output.items[1].title}} {{steps.plan.output.items[-1].title}}")).toBe("Two Two");
    expect(r("{{steps.plan.output.items.length}}")).toBe("2");
    expect(r("{{input.brand.name}}")).toBe("NEFOL");
    expect(r("{{steps.fenced.output.pick}}")).toBe("carousel");
    expect(r("{{steps.pic.files[0]}}")).toBe("https://x/a.png");
    expect(r("{{vars.brand_tone}}")).toBe("plain");
    // A missing field reads as empty; a whole object is written as JSON.
    expect(r("[{{steps.plan.output.nope.deeper}}]")).toBe("[]");
    expect(r("{{steps.plan.output.items[0]}}")).toBe('{"title":"One"}');
  });

  it("does date maths in a time zone", () => {
    expect(r("{{now}}")).toBe("2026-12-15T20:30:00.000Z");
    expect(r('{{now | tz:"Asia/Kolkata" | date:"EEE d MMM HH:mm"}}')).toBe("Wed 16 Dec 02:00");
    expect(r('{{today | tz:"Asia/Kolkata"}}')).toBe("2026-12-16");
    expect(r("{{today | addDays:2}}")).toBe("2026-12-17");
    // Next Tuesday to Thursday after today: Wednesday in UTC, Thursday in India.
    expect(r('{{today | nextWeekday:"tue,wed,thu" | date:"EEEE"}}')).toBe("Wednesday");
    expect(r('{{now | tz:"Asia/Kolkata" | nextWeekday:"tue,wed,thu" | date:"EEEE d"}}')).toBe("Thursday 17");
    expect(r('{{"2026-03-01" | date:"d MMMM yyyy"}}')).toBe("1 March 2026");
  });

  it("shapes text and lists", () => {
    expect(r('{{steps.plan.output.items | count}} {{input.empty | default:"none"}} {{input.topic | upper}}')).toBe("2 none LOTION");
    expect(r('{{"Winter Care: Lotion!" | slug}}')).toBe("winter-care-lotion");
    expect(r('{{"a, b ,c" | split:"," | join:" / "}}')).toBe("a / b / c");
    expect(r("{{steps.plan.output.items | first | json}}")).toBe('{"title":"One"}');
    expect(r('{{"abcdefghij" | truncate:5}}')).toBe("abcd…");
    expect(r("{{3.14159 | round:2}}")).toBe("3.14");
  });

  it("leaves what it cannot read as written, and says why before it runs", async () => {
    const { templateProblems } = await import("./render");
    expect(r("{{input.topic | shout}} {{weather.today}} {{now | tz:\"Mars/Base\"}} {{ not a ref }}")).toBe(
      '{{input.topic | shout}} {{weather.today}} {{now | tz:"Mars/Base"}} {{ not a ref }}',
    );
    const problems = templateProblems('{{input.topic | shout}} {{weather.today}} {{now | tz:"Mars/Base"}} {{steps.plan.result}} {{steps.plan.output.ok}}');
    expect(problems.map((p) => p.ref)).toEqual(["{{input.topic | shout}}", "{{weather.today}}", '{{now | tz:"Mars/Base"}}', "{{steps.plan.result}}"]);
  });
});
