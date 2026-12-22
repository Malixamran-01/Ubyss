import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../lib/api";
import { useCan } from "../../lib/auth";
import { moduleLook } from "../../lib/palette";
import { Button, Card, ErrorNote, SectionTitle, Tile } from "../../ui";
import { ResultIcon } from "../../ui/icons";
import { Preview } from "./InstallModule";

/**
 * Reviewed modules from the server's marketplace (MVP item 41). The list is signed and each package pinned by its
 * hash; installing shows what the module may reach first, then runs it through the same checks as an upload.
 */
export function MarketplaceCard() {
  const qc = useQueryClient();
  const canInstall = useCan("org:manage");
  const market = useQuery({ queryKey: ["marketplace"], queryFn: api.marketplace, staleTime: 5 * 60_000, retry: false });
  const [looking, setLooking] = useState<string | null>(null);
  const inspect = useMutation({ mutationFn: (id: string) => api.inspectMarket(id) });
  const install = useMutation({
    mutationFn: (id: string) => api.installMarket(id),
    onSuccess: () => {
      setLooking(null);
      inspect.reset();
      void qc.invalidateQueries({ queryKey: ["marketplace"] });
      void qc.invalidateQueries({ queryKey: ["module-uploads"] });
      void qc.invalidateQueries({ queryKey: ["modules"] });
    },
  });
  if (market.isPending || (market.data && !market.data.configured)) return null;
  const modules = market.data?.modules ?? [];
  return (
    <Card as="section" className="flex flex-col gap-3 p-[18px]" aria-label="Marketplace">
      <SectionTitle count={modules.length || undefined} info="Modules reviewed by the marketplace's publisher. Its list is signed with a key this server trusts, and each package must match the hash that was reviewed before it installs.">
        Marketplace
      </SectionTitle>
      <ErrorNote error={market.error ?? inspect.error ?? install.error} />
      {market.data && !market.data.enabled && canInstall ? <p className="m-0 text-[13px] text-ink-2">Installing modules is turned off on this server</p> : null}
      {modules.length ? (
        <ul className="m-0 flex list-none flex-col p-0">
          {modules.map((m) => {
            const look = moduleLook(m.id, m.name);
            const current = m.installedVersion === m.version;
            return (
              <li key={m.id} className="flex flex-col gap-2 border-t border-line-soft py-2.5 text-[13px] first:border-t-0 first:pt-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Tile text={look.short} palette={look.palette} mark={look.mark} size={30} />
                  <span className="flex min-w-[160px] flex-1 flex-col">
                    <span className="font-medium">
                      {m.name} <span className="font-mono font-normal text-muted">{m.version}</span>
                    </span>
                    <span className="text-xs text-muted">
                      {m.publisher}
                      {m.description ? ` · ${m.description}` : ""}
                    </span>
                  </span>
                  {m.verified ? (
                    <span className="flex items-center gap-1 text-xs text-ink-2">
                      <span className="text-good">
                        <ResultIcon size={14} />
                      </span>
                      Verified
                    </span>
                  ) : null}
                  {canInstall && market.data?.enabled && !current ? (
                    <Button
                      size="sm"
                      disabled={inspect.isPending || install.isPending}
                      onClick={() => {
                        setLooking(m.id);
                        inspect.mutate(m.id);
                      }}
                    >
                      {m.installedVersion ? `Update from ${m.installedVersion}` : "Install"}
                    </Button>
                  ) : null}
                </div>
                {looking === m.id && inspect.data ? (
                  <div className="flex flex-col gap-2">
                    <Preview {...inspect.data} />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setLooking(null)}>
                        Cancel
                      </Button>
                      <Button size="sm" variant="primary" disabled={!!inspect.data.blocked || install.isPending} onClick={() => install.mutate(m.id)}>
                        {install.isPending ? "Installing" : `Install ${m.name}`}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="m-0 text-[13px] text-muted">No modules listed yet</p>
      )}
    </Card>
  );
}
