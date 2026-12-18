import * as Icons from "./icons";
import { useEffect, useRef, type ReactNode, type Ref } from "react";
import { cx, Loader } from "./index";
import { Dictation } from "./Dictation";
import { useDictation } from "./use-dictation";

/** Icon buttons that sit inside the bar, beside the text: one size, quiet until hovered. */
export const barButton =
  "flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-lg px-1.5 text-ink-2 transition-colors hover:bg-raised-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";

/**
 * The one text box for anything you send: a brief, an answer, a note asking for changes.
 * A single line that grows as you type (up to about eight lines, then scrolls), with optional
 * buttons on the left, and Send on the right. Enter sends, Shift+Enter adds a line.
 */
export function MessageBar({
  id,
  label,
  value,
  onChange,
  onSend,
  canSend,
  sending = false,
  placeholder,
  sendLabel = "Send",
  disabled = false,
  leading,
  trailing,
  inputRef,
  className,
}: {
  id: string;
  /** Read by screen readers; the placeholder says it on screen. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  canSend: boolean;
  sending?: boolean;
  placeholder?: string;
  sendLabel?: string;
  disabled?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  inputRef?: Ref<HTMLTextAreaElement>;
  className?: string;
}) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  const voice = useDictation(own, onChange, disabled || sending);
  useEffect(() => {
    const el = own.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 208)}px`;
  }, [value, voice.status]);
  const send = () => canSend && !sending && !disabled && !voice.status && onSend();

  return (
    <div
      onMouseDown={(e) => {
        // A click on the bar's padding puts the cursor in the text, as if the bar were one field.
        if (e.target === e.currentTarget) {
          e.preventDefault();
          own.current?.focus();
        }
      }}
      className={cx(
        "flex cursor-text items-end gap-1 rounded-xl border border-line-strong bg-raised p-1.5 transition-colors focus-within:border-accent-line",
        voice.error && "flex-wrap",
        disabled && "opacity-60",
        className,
      )}
    >
      {voice.error && <div className="flex w-full items-center justify-between gap-2 px-2 text-[13px]" role="alert">
        {voice.error}
        <button type="button" className={barButton} onClick={() => voice.cancel()}>Dismiss</button>
      </div>}
      {!voice.status && leading}
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <textarea
        id={id}
        ref={(el) => {
          own.current = el;
          if (typeof inputRef === "function") inputRef(el);
          else if (inputRef) (inputRef as { current: HTMLTextAreaElement | null }).current = el;
        }}
        rows={1}
        hidden={!!voice.status}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        placeholder={placeholder}
        className="max-h-52 min-h-8 min-w-0 flex-1 resize-none self-center bg-transparent px-1.5 py-[5px] text-[15px] leading-[22px] text-ink outline-none placeholder:text-muted disabled:cursor-not-allowed"
      />
      {!voice.status && trailing}
      {!disabled && !sending && <Dictation voice={voice} />}
      {!voice.status && <button
        type="button"
        onClick={send}
        disabled={!canSend || sending || disabled}
        aria-label={sendLabel}
        title={`${sendLabel} (Enter). Shift+Enter adds a line`}
        className={cx(
          "press flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-[background-color,color,transform]",
          canSend && !disabled ? "bg-accent text-on-accent hover:bg-accent-fill-hover" : "text-muted",
          "disabled:cursor-not-allowed",
        )}
      >
        {sending ? (
          <Loader size={14} />
        ) : (
          <Icons.EnterIcon size={16} />
        )}
      </button>}
    </div>
  );
}
