import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { confirmAction } from "../../ui/confirm";
import type { LocalSpeechDto } from "@ubyss/contract";
import { api } from "../../lib/api";
import { Button, Card, ErrorNote, Loader, Meter, PlainErrorText, Info } from "../../ui";
import { CheckIcon } from "../../ui/icons";

const mb = (n: number) => `${Math.round(n / 2 ** 20)} MB`;

/**
 * On-device speech for dictation (owners). It is never part of a build or an image: the server
 * downloads the pinned Whisper Small files into its data folder when an owner asks, checks every
 * hash, and serves them to the browser. Removing it frees the space.
 */
export function DictationSection() {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ["speech-local"],
    queryFn: api.localSpeech,
    // Progress while it downloads; otherwise it only changes when someone presses a button.
    refetchInterval: (q) => (q.state.data?.downloading ? 1000 : false),
  });
  const set = (s: LocalSpeechDto) => qc.setQueryData(["speech-local"], s);
  const install = useMutation({ mutationFn: api.installLocalSpeech, onSuccess: set });
  const remove = useMutation({ mutationFn: api.removeLocalSpeech, onSuccess: set });
  const s = status.data;

  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      <Card as="section" className="flex flex-col gap-3 p-5" aria-labelledby="speech-title">
        <h2 id="speech-title" className="flex items-center gap-1.5 m-0 text-base font-semibold">
          On-device speech
          <Info label="About on-device speech">Dictation can turn speech into text in the browser, with nothing sent to a speech service. It needs{" "}
          {s?.model ?? "Whisper Small"} on this server
          {s ? <> (<span className="font-mono tabular-nums">{mb(s.sizeBytes)}</span>)</> : null}. Without it,
          people choose a speech connection instead</Info>
        </h2>
        <ErrorNote error={status.error ?? install.error ?? remove.error} />
        {!s ? (
          <Loader />
        ) : s.downloading ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-[13px] text-ink">
              <Loader size={12} />
              Downloading
              <span className="ml-auto font-mono text-xs tabular-nums text-muted">
                {mb(s.downloading.doneBytes)} of {mb(s.downloading.totalBytes)}
              </span>
            </div>
            <Meter used={s.downloading.doneBytes} of={s.downloading.totalBytes} tone="accent" />
            <Button size="sm" className="self-start" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Stop
            </Button>
          </div>
        ) : s.installed ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-2 text-[13px] text-ink">
              <CheckIcon size={14} className="text-good" />
              {s.installed === "downloaded" ? "Installed on this server" : "Installed with this copy of Ubyss"}
            </span>
            {s.installed === "downloaded" ? (
              <Button
                size="sm"
                className="ml-auto"
                disabled={remove.isPending}
                onClick={() => {
                  void confirmAction({ title: "Remove on-device speech?", body: `Dictation in the browser stops working until it is downloaded again. ${mb(s.sizeBytes)} is freed.`, confirm: "Remove", danger: true }).then((ok) => ok && remove.mutate());
                }}
              >
                Remove…
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {s.error ? <PlainErrorText raw={s.error} /> : null}
            <Button variant="primary" size="sm" className="self-start" disabled={install.isPending} onClick={() => install.mutate()}>
              {s.error ? "Try again" : `Download ${mb(s.sizeBytes)}`}
            </Button>
            <span className="text-xs text-muted">Needs internet, from Hugging Face. Every file is checked against a pinned hash</span>
          </div>
        )}
      </Card>
    </div>
  );
}
