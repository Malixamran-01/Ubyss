import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "./index";
import { Modal } from "./overlay";

export interface ConfirmOptions {
  /** The question, short: "Reject this result?" */
  title: string;
  /** What happens next, in plain words: the consequence comes before the button. */
  body?: ReactNode;
  /** The button that goes ahead, naming the act: "Reject", "Delete trigger". */
  confirm: string;
  cancel?: string;
  /** Destructive: the button is red text, and Cancel has the focus so Enter does not destroy anything. */
  danger?: boolean;
  /** Not destructive, but Cancel has the focus (giving access, say). */
  careful?: boolean;
  /** One button only: a notice to acknowledge, not a question. */
  only?: boolean;
}

type Ask = ConfirmOptions & { resolve: (ok: boolean) => void };
let show: ((ask: Ask) => void) | null = null;

/**
 * Asks before something that cannot be taken back, in Ubyss's own dialog instead of the browser's.
 * Resolves true when the person goes ahead; false on Cancel, Escape or a click outside.
 *   if (await confirmAction({ title: "Delete trigger?", body: "…", confirm: "Delete", danger: true })) remove();
 */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    if (show) show({ ...options, resolve });
    // Nothing mounted to ask with (a page outside the app shell): the browser's own box, rather than no question.
    else resolve(window.confirm([options.title, typeof options.body === "string" ? options.body : ""].filter(Boolean).join("\n\n")));
  });
}

/** The one place confirmations draw. Mounted once, in the app shell. */
export function ConfirmHost() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const safe = useRef<HTMLButtonElement>(null);
  const go = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    show = (next) =>
      setAsk((current) => {
        current?.resolve(false);
        return next;
      });
    return () => {
      show = null;
    };
  }, []);
  // Focus lands on the safe choice for destructive questions, on the action otherwise.
  useEffect(() => {
    if (ask) setTimeout(() => (ask.danger || ask.careful ? safe : go).current?.focus({ preventScroll: true }), 0);
  }, [ask]);

  const answer = (ok: boolean) => {
    ask?.resolve(ok);
    setAsk(null);
  };

  return (
    <Modal open={!!ask} onClose={() => answer(false)} label={ask?.title ?? "Confirm"} width={440} top>
      {ask ? (
        <div role="alertdialog" aria-describedby={ask.body ? "confirm-body" : undefined} className="flex flex-col gap-5 p-6">
          <div className="flex flex-col gap-2">
            <h2 className="m-0 text-[17px] font-medium text-ink">{ask.title}</h2>
            {ask.body ? (
              <div id="confirm-body" className="m-0 text-sm leading-relaxed text-ink-2">
                {ask.body}
              </div>
            ) : null}
          </div>
          <div className="flex justify-end gap-2">
            {ask.only ? null : (
              <Button ref={safe} onClick={() => answer(false)}>
                {ask.cancel ?? "Cancel"}
              </Button>
            )}
            <Button ref={go} variant={ask.danger ? "danger" : ask.only ? "secondary" : "primary"} onClick={() => answer(!ask.only)}>
              {ask.confirm}
            </Button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
