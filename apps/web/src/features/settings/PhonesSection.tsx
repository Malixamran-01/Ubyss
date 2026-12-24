import type { PhonePairingDto, TokenDto } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCan } from "../../lib/auth";
import { ago } from "../../lib/format";
import { Button, Card, ErrorNote, Info, SectionTitle } from "../../ui";
import { confirmAction } from "../../ui/confirm";

/** Phones paired with this Ubyss, and whether they can reach it when it runs on this computer. */
export function PhonesSection() {
  const qc = useQueryClient();
  const canManage = useCan("org:manage");
  const phones = useQuery({ queryKey: ["phones"], queryFn: api.phones, refetchInterval: 10_000 });
  const remote = phones.data?.remote ?? null;
  const [made, setMade] = useState<PhonePairingDto | null>(null);
  const turn = useMutation({
    mutationFn: (on: boolean) => api.setRemoteAccess(on),
    onSuccess: () => {
      setMade(null);
      void qc.invalidateQueries({ queryKey: ["phones"] });
    },
  });
  const paired = usePhones(made ? 2_000 : 10_000);
  const [before, setBefore] = useState<string[]>([]);
  const pair = useMutation({
    mutationFn: api.pairPhone,
    onSuccess: (code) => {
      setBefore(paired.map((t) => t.id));
      setMade(code);
    },
  });
  // Someone has used the code: it is spent, and the phone in the list below says it worked.
  const arrived = !!made && paired.some((t) => !before.includes(t.id));
  useEffect(() => {
    if (arrived) setMade(null);
  }, [arrived]);

  // A code that ran out is taken off the screen, so nobody scans one that cannot work.
  useEffect(() => {
    if (!made) return;
    const timer = setTimeout(() => setMade(null), Math.max(0, new Date(made.expiresAt).getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [made]);

  const ready = !!phones.data && (phones.data.direct || !!remote?.on);
  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      {remote ? (
        <Card as="section" className="flex flex-col gap-3 p-5" aria-label="Remote access">
          <div className="flex min-h-8 items-center gap-3">
            <SectionTitle info="Paired phones can use this Ubyss while this computer is awake. The connection is encrypted from the phone to this computer.">
              Remote access
            </SectionTitle>
            <span className="flex-1" />
            <span className="text-[13px] text-ink-2">{remote.on ? "On" : "Off"}</span>
            {canManage ? (
              <Button
                size="sm"
                disabled={turn.isPending}
                onClick={() => {
                  if (!remote.on) return turn.mutate(true);
                  void confirmAction({
                    title: "Turn off remote access?",
                    body: "Phones lose their connection to this computer at once. They stay paired.",
                    confirm: "Turn off",
                  }).then((ok) => ok && turn.mutate(false));
                }}
              >
                {remote.on ? "Turn off" : "Turn on"}
              </Button>
            ) : null}
          </div>
          {remote.on ? (
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-[13px]">
              <dt className="text-muted">On this network</dt>
              <dd className="m-0 font-mono text-xs leading-5 text-ink-2">{remote.hosts.join(", ") || "Not reachable"}</dd>
              <dt className="text-muted">Anywhere else</dt>
              <dd className="m-0 text-ink-2">
                {{ connected: "Through the relay", connecting: "Connecting to the relay", none: "No relay set" }[remote.relay]}
              </dd>
            </dl>
          ) : null}
          {remote.problem ? <ErrorNote error={new Error(remote.problem)} /> : null}
          <ErrorNote error={turn.error} />
        </Card>
      ) : null}

      <Card as="section" className="flex flex-col gap-4 p-5" aria-label="Pair a phone">
        <div className="flex min-h-8 items-center gap-3">
          <SectionTitle info="The phone gets its own access token for everyday work, as you. It ends after 90 days, or when you revoke it in Access tokens.">
            Pair a phone
          </SectionTitle>
          <span className="flex-1" />
          <Button variant="primary" size="sm" disabled={!ready || pair.isPending} onClick={() => pair.mutate()}>
            {made ? "New code" : "Show code"}
          </Button>
        </div>
        {made ? (
          <div className="flex flex-wrap items-center gap-5">
            <img src={made.qr} alt="Code to scan with the Ubyss app on your phone" width={232} height={232} className="rounded-lg bg-white" />
            <div className="flex flex-col gap-3 text-[13px] text-ink-2">
              <span>Scan with the Ubyss app</span>
              <span className="text-muted">
                Works once, until {new Date(made.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
              </span>
              <Button size="sm" className="self-start" onClick={() => void navigator.clipboard.writeText(made.link)}>
                Copy pairing link
              </Button>
            </div>
          </div>
        ) : null}
        <ErrorNote error={pair.error ?? phones.error} />
      </Card>
      <PairedPhones list={paired} />
    </div>
  );
}

/** Phones hold ordinary access tokens, so this is the same list as Access tokens, narrowed to phones. */
function usePhones(every: number): TokenDto[] {
  return useQuery({ queryKey: ["tokens"], queryFn: api.tokens, refetchInterval: every }).data?.filter((t) => t.phone) ?? [];
}

function PairedPhones({ list }: { list: TokenDto[] }) {
  const qc = useQueryClient();
  const revoke = useMutation({ mutationFn: api.revokeToken, onSettled: () => void qc.invalidateQueries({ queryKey: ["tokens"] }) });
  if (!list.length) return null;
  return (
    <Card as="section" className="flex flex-col p-0" aria-label="Paired phones">
      {list.map((t) => (
        <div key={t.id} className="flex min-h-14 items-center gap-3 border-t border-line-soft first:border-t-0">
          <span className="min-w-0 flex-1 truncate text-sm">{t.name.replace(/ \(connected .*\)$/, "")}</span>
          <span className="text-xs text-muted">{t.lastUsedAt ? `Used ${ago(t.lastUsedAt)}` : "Not used yet"}</span>
          <Button
            size="sm"
            variant="ghost"
            className="!text-bad"
            onClick={() => {
              void confirmAction({
                title: `Remove ${t.name.replace(/ \(connected .*\)$/, "")}?`,
                body: "It is signed out at once and has to be paired again.",
                confirm: "Remove",
                danger: true,
              }).then((ok) => ok && revoke.mutate(t.id));
            }}
          >
            Remove…
          </Button>
        </div>
      ))}
      <ErrorNote error={revoke.error} />
    </Card>
  );
}
