import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionContext } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView, highlightActiveLine, keymap, lineNumbers, placeholder as placeholderExt } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../../../ui";

/** A name the code can read, offered as you type. */
export interface CodeName {
  label: string;
  detail?: string;
  info?: string;
  type?: "variable" | "function" | "property";
}

/** Quiet colours from the theme: one navy for keywords, the rest in neutral steps and the soft status hues. */
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], color: "var(--accent-ink)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--good)" },
  { tag: [t.number, t.bool, t.null], color: "var(--warn-ink)" },
  { tag: [t.lineComment, t.blockComment], color: "var(--muted)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--ink)" },
  { tag: [t.propertyName, t.variableName], color: "var(--ink)" },
  { tag: [t.punctuation, t.bracket, t.operator], color: "var(--ink-2)" },
]);

const theme = EditorView.theme(
  {
    "&": { backgroundColor: "var(--surface)", color: "var(--ink)", fontSize: "12px", borderRadius: "10px", border: "1px solid var(--line-strong)" },
    "&.cm-focused": { outline: "2px solid var(--focus)", outlineOffset: "1px" },
    ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6", maxHeight: "60vh", overflow: "auto" },
    ".cm-content": { padding: "8px 0", caretColor: "var(--ink)" },
    ".cm-gutters": { backgroundColor: "var(--surface)", color: "var(--muted)", border: "none", borderTopLeftRadius: "10px", borderBottomLeftRadius: "10px" },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 10px" },
    ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--raised) 55%, transparent)" },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ink-2)" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--selected) !important" },
    ".cm-matchingBracket": { backgroundColor: "var(--raised-2)", color: "var(--ink)" },
    ".cm-cursor": { borderLeftColor: "var(--ink)" },
    ".cm-placeholder": { color: "var(--muted)" },
    ".cm-tooltip": { backgroundColor: "var(--raised)", border: "1px solid var(--line)", borderRadius: "8px", color: "var(--ink)" },
    ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono)", fontSize: "12px", maxHeight: "14em" },
    ".cm-tooltip-autocomplete > ul > li": { padding: "2px 8px" },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--selected)", color: "var(--ink)" },
    ".cm-completionDetail": { color: "var(--muted)", fontStyle: "normal", marginLeft: "8px" },
    ".cm-completionInfo": { backgroundColor: "var(--raised)", border: "1px solid var(--line)", borderRadius: "8px", padding: "6px 8px", fontFamily: "var(--font-sans)", fontSize: "12px" },
    ".cm-diagnostic": { borderLeft: "none", padding: "4px 8px", color: "var(--ink)" },
    ".cm-diagnostic-error": { borderLeft: "2px solid var(--bad)" },
    ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--bad)", textUnderlineOffset: "3px" },
    ".cm-gutter-lint": { width: "12px" },
    ".cm-lint-marker": { width: "8px", height: "8px" },
  },
  { dark: true },
);

/** Marks what does not parse, from the parser's own error nodes: quick, local, and nothing is run. */
const syntaxLint = linter(
  (view) => {
    const found: Diagnostic[] = [];
    syntaxTree(view.state).cursor().iterate((node) => {
      if (!node.type.isError || found.length >= 5) return;
      const from = Math.min(node.from, view.state.doc.length);
      const to = Math.min(Math.max(node.to, from + 1), view.state.doc.length);
      found.push({ from: to > from ? from : Math.max(0, from - 1), to: Math.max(to, from), severity: "error", message: "This does not parse here" });
    });
    return found;
  },
  { delay: 400 },
);

function completer(names: () => CodeName[]) {
  return (ctx: CompletionContext) => {
    const word = ctx.matchBefore(/[\w$.]+/);
    if (!word || (word.from === word.to && !ctx.explicit)) return null;
    const options: Completion[] = names().map((n) => ({ label: n.label, detail: n.detail, info: n.info, type: n.type ?? "variable" }));
    return { from: word.from, options, validFor: /^[\w$.]*$/ };
  };
}

/**
 * The code step's editor: CodeMirror 6 with JavaScript colouring, bracket matching, a syntax mark and completion
 * of what the step can read. Tab indents; Escape then Tab (or Ctrl+M) leaves the editor, as CodeMirror's own
 * focus rule. Loaded only when a code step is opened, so the rest of the app does not carry it.
 */
export default function CodeEditor({
  id,
  value,
  onChange,
  names,
  label,
  minLines = 10,
  onReady,
  toolbar,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  names: CodeName[];
  label: string;
  minLines?: number;
  onReady?: (edit: { insert: (text: string) => void; replace: (code: string) => void }) => void;
  /** Shown at the right of the code's own Undo and Redo. */
  toolbar?: ReactNode;
}) {
  // The code keeps its own history: these buttons and Ctrl+Z inside the editor undo the code only.
  const [depth, setDepth] = useState({ undo: 0, redo: 0 });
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
          lineNumbers(),
          EditorView.lineWrapping,
          history(),
          highlightActiveLine(),
          bracketMatching(),
          closeBrackets(),
          indentOnInput(),
          EditorState.tabSize.of(2),
          javascript(),
          syntaxHighlighting(highlight),
          theme,
          syntaxLint,
          lintGutter(),
          autocompletion({ override: [completer(() => latest.current.names)], icons: false }),
          placeholderExt("return { … };"),
          keymap.of([...closeBracketsKeymap, ...completionKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ "aria-label": label, ...(id ? { id } : {}), spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
          EditorView.theme({ ".cm-content, .cm-gutter": { minHeight: `${minLines * 1.6 * 12 + 16}px` } }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) {
              // A change from outside (the workflow's Undo) is mirrored, not handed back.
              if (!u.transactions.some((tr) => tr.annotation(Transaction.remote))) latest.current.onChange(u.state.doc.toString());
              setDepth({ undo: undoDepth(u.state), redo: redoDepth(u.state) });
            }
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
      // A starter replaces the code as one edit the code's Undo can take back.
      replace: (code) => {
        v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: code } });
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

  // Undo in the workflow editor, or a chip, changes the value from outside: bring the view in line.
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value)
      v.dispatch({
        changes: { from: 0, to: v.state.doc.length, insert: value },
        annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
      });
  }, [value]);

  const run = (cmd: typeof undo) => {
    const v = view.current;
    if (!v) return;
    cmd(v);
    v.focus();
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" onClick={() => run(undo)} disabled={!depth.undo} aria-label="Undo in the code" title="Undo in the code (Ctrl+Z in the editor)">
          Undo
        </Button>
        <Button size="sm" variant="ghost" onClick={() => run(redo)} disabled={!depth.redo} aria-label="Redo in the code" title="Redo in the code (Ctrl+Shift+Z in the editor)">
          Redo
        </Button>
        <span className="ml-auto">{toolbar}</span>
      </div>
      <div ref={host} />
    </div>
  );
}
