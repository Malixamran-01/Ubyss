import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { plainText, Prose } from "./Prose";

const html = (text: string) => renderToStaticMarkup(<Prose text={text} />);

describe("Prose", () => {
  it("draws a Markdown table, with alignment and inline marks in cells", () => {
    const out = html("## Ranking\n| Repo | Fit | Why |\n|---|---:|:---:|\n| **adaltas/node-csv** | 8 | Streams, a \\| in text |\n| C2FO/fast-csv | 7 |\n\nAfter");
    expect(out).toContain("<th style=\"text-align:left\">Repo</th>");
    expect(out).toContain("<td style=\"text-align:right\">8</td>");
    expect(out).toContain("<strong>adaltas/node-csv</strong>");
    expect(out).toContain("Streams, a | in text");
    // A short row still fills every column.
    expect(out.match(/<td/g)).toHaveLength(6);
    expect(out).toContain("<p>After</p>");
    expect(out).not.toContain("---");
  });

  it("keeps a line with a pipe as text when no divider follows", () => {
    expect(html("a | b")).toBe('<div class="prose-text"><p>a | b</p></div>');
  });

  it("keeps underscores inside words, and italics between words", () => {
    expect(html("the tool ask_wiki_question and _this_")).toContain("ask_wiki_question and <em>this</em>");
  });

  it("flattens a table for one-line previews", () => {
    expect(plainText("| A | B |\n|---|---|\n| 1 | 2 |")).toBe("A · B\n\n1 · 2");
    expect(plainText("cats | dogs")).toBe("cats | dogs");
  });
});
