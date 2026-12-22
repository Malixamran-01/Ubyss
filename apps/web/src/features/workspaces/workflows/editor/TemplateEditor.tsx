import { autocompletion, closeBrackets, completionKeymap, startCompletion, type Completion, type CompletionContext } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { linter, type Diagnostic } from "@codemirror/lint";
import { EditorState, Transaction } from "@codemirror/state";
import { Decoration, EditorView, keymap, MatchDecorator, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { FILTERS, templateProblems } from "@ubyss/contract/render";
import { useEffect, useRef } from "react";

/** A path a template can read, offered inside {{ }}. */
export interface TemplateName {
  label: string;
  detail?: string;
}

const theme = EditorView.theme(
  {
    "&": { backgroundColor: "var(--surface)", color: "var(--ink)", fontSize: "13px", borderRadius: "10px", border: "1px solid var(--line-strong)" },
    "&.cm-focused": { outline: "2px solid var(--focus)", outlineOffset: "1px" },
    ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.6", maxHeight: "50vh", overflow: "auto" },
    ".cm-content": { padding: "8px 12px", caretColor: "var(--ink)" },
    ".cm-line": { padding: "0" },
    ".cm-ref": { color: "var(--accent-ink)", fontFamily: "var(--font-mono)", fontSize: "12px" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--selected) !important" },
    ".cm-cursor": { borderLeftColor: "var(--ink)" },
    ".cm-tooltip": { backgroundColor: "var(--raised)", border: "1px solid var(--line)", borderRadius: "8px", color: "var(--ink)" },
    ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono)", fontSize: "12px", maxHeight: "14em" },
    ".cm-tooltip-autocomplete > ul > li": { padding: "2px 8px" },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--selected)", color: "var(--ink)" },
    ".cm-completionDetail": { color: "var(--muted)", fontStyle: "normal", marginLeft: "8px" },
    ".cm-completionInfo": { backgroundColor: "var(--raised)", border: "1px solid var(--line)", borderRadius: "8px", padding: "6px 8px", fontFamily: "var(--font-sans)", fontSize: "12px" },
    ".cm-diagnostic": { borderLeft: "none", padding: "4px 8px", color: "var(--ink)" },
    ".cm-diagnostic-error": { borderLeft: "2px solid var(--bad)" },
    ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--bad)", textUnderlineOffset: "3px" },
  },
  { dark: true },
);

/** References in braces read as references: mono, in the navy text colour. */
const refMarks = new MatchDecorator({ regexp: /\{\{[^{}]*\}\}/g, decoration: Decoration.mark({ class: "cm-ref" }) });
const refPlugin = ViewPlugin.fromClass(
  class {
    marks: DecorationSet;
    constructor(view: EditorView) {
      this.marks = refMarks.createDeco(view);
    }
    update(u: ViewUpdate) {
      this.marks = refMarks.updateDeco(u, this.marks);
    }
  },
  { decorations: (v) => v.marks },
);

/** The same checks the server runs before saving, as you type. */
const templateLint = linter(
  (view) => {
    const text = view.state.doc.toString();
    const found: Diagnostic[] = [];
    let from = 0;
    for (const p of templateProblems(text)) {
      const at = text.indexOf(p.ref, from);
      if (at < 0) continue;
      from = at + p.ref.length;
      found.push({ from: at, to: at + p.ref.length, severity: "error", message: p.problem });
    }
    return found;
  },
  { delay: 300 },
);

const FILTER_OPTIONS: Completion[] = Object.entries(FILTERS).map(([name, f]) => ({ label: name, info: f.help, type: "function" }));

function completer(names: () => TemplateName[]) {
  return (ctx: CompletionContext) => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);
    const open = before.lastIndexOf("{{");
    if (open < 0 || before.lastIndexOf("}}") > open) return null;
    const inner = before.slice(open + 2);
    const bar = inner.lastIndexOf("|");
    if (bar >= 0) {
      const word = ctx.matchBefore(/[a-z_]*/i);
      return { from: word ? word.from : ctx.pos, options: FILTER_OPTIONS, validFor: /^[a-z_]*$/i };
    }
    const word = ctx.matchBefore(/[\w.[\]"]*/);
    const from = word ? word.from : ctx.pos;
    const typed = ctx.state.sliceDoc(from, ctx.pos);
    const options: Completion[] = names()
      .filter((n) => n.label.startsWith(typed) || !typed)
      .map((n) => ({ label: n.label, detail: n.detail, type: "variable", boost: n.label.split(/[.[]/).length * -1 }));
    return { from, options, validFor: /^[\w.[\]"]*$/ };
  };
}

/**
 * A template box (MVP item 19): plain text with {{references}} marked, completion of what the step can read (the
 * brief, earlier steps and the fields of their JSON output, variables, loop values) and of filters after a bar, and
 * the server's own template checks as you type. Typing "{{" opens the list. Loaded with the step it belongs to.
 */
export default function TemplateEditor({
  id,
  value,
  onChange,
  names,
  label,
  rows,
  mono,
  onReady,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  names: TemplateName[];
  label: string;
  rows: number;
  mono?: boolean;
  onReady?: (edit: { insert: (text: string) => void }) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ onChange, names });
  latest.current = { onChange, names };

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          EditorView.lineWrapping,
          history(),
          closeBrackets(),
          theme,
          refPlugin,
          templateLint,
          autocompletion({ override: [completer(() => latest.current.names)], icons: false, activateOnTyping: true }),
          keymap.of([...completionKeymap, ...historyKeymap, ...defaultKeymap]),
          EditorView.contentAttributes.of({ "aria-label": label, id, "aria-multiline": "true", spellcheck: "true" }),
          EditorView.theme({ ".cm-content": { minHeight: `${rows * 1.6 * 13 + 16}px`, ...(mono ? { fontFamily: "var(--font-mono)", fontSize: "12px" } : {}) } }),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged) return;
            if (!u.transactions.some((tr) => tr.annotation(Transaction.remote))) latest.current.onChange(u.state.doc.toString());
            // "{{" opens the list of what the step can read.
            const at = u.state.selection.main.head;
            if (u.state.sliceDoc(at - 2, at) === "{{") startCompletion(u.view);
          }),
        ],
      }),
    });
    view.current = v;
    onReady?.({
      insert: (text) => {
        v.dispatch(v.state.replaceSelection(text));
        v.focus();
      },
    });
    return () => {
      v.destroy();
      view.current = null;
    };
    // The view is made once; value changes from outside are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The workflow's Undo, or a chip, changes the value from outside: bring the view in line.
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value)
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: value },
        annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
      });
  }, [value]);

  return <div ref={host} />;
}
