import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { context } from "../lib/feedback";
import { Button, CloseButton, ErrorNote, Field, Modal, Textarea } from "../ui";

/**
 * "Send feedback": a few lines to the owners of the organisation, who read it in Settings, Feedback (and get an
 * email when the server sends email). Opens from the account menu, the palette and the desktop bar.
 */
export function FeedbackDialog() {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [details, setDetails] = useState(true);
  const qc = useQueryClient();
  const send = useMutation({
    mutationFn: () =>
      api.sendFeedback({ message, page: location.pathname, ...(details ? { detail: context() } : {}) }),
    onSuccess: () => {
      setMessage("");
      // An owner sending one sees it in Settings, Feedback without reloading.
      void qc.invalidateQueries({ queryKey: ["feedback"] });
    },
  });
  useEffect(() => {
    const show = () => {
      send.reset();
      setOpen(true);
    };
    window.addEventListener("ubyss:feedback", show);
    return () => window.removeEventListener("ubyss:feedback", show);
  }, [send]);
  const close = () => setOpen(false);

  return (
    <Modal open={open} onClose={close} label="Send feedback" width={520}>
      <form
        className="flex flex-col gap-4 p-6"
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate();
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 className="m-0 text-[17px] font-medium">Send feedback</h2>
            <p className="m-0 text-sm text-muted">Goes to the owners of your organisation</p>
          </div>
          <CloseButton onClick={close} />
        </div>
        {send.isSuccess ? (
          <>
            <p className="m-0 text-sm text-ink-2">Sent. Thank you: the owners will read it.</p>
            <div className="flex justify-end">
              <Button variant="primary" onClick={close}>Done</Button>
            </div>
          </>
        ) : (
          <>
            <Field label="What happened, or what would help" htmlFor="feedback-message">
              <Textarea
                id="feedback-message"
                rows={6}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="What you did, what you expected, and what you saw instead"
                maxLength={4000}
                required
                autoFocus
              />
            </Field>
            <label className="flex items-start gap-2.5 text-sm text-ink-2">
              <input type="checkbox" className="mt-1" checked={details} onChange={(e) => setDetails(e.target.checked)} />
              <span>
                Include this page and my browser
                <span className="block text-xs text-muted">{location.pathname} · window size · app version</span>
              </span>
            </label>
            <ErrorNote error={send.error} />
            <div className="flex justify-end gap-2">
              <Button onClick={close}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={send.isPending || !message.trim()}>
                {send.isPending ? "Sending…" : "Send"}
              </Button>
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}
