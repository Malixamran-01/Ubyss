import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { confirmAction } from "../../ui/confirm";
import { useState } from "react";
import { api } from "../../lib/api";
import { ago } from "../../lib/format";
import { useBridgeCommands } from "../connections/PlanBridgeSetup";
import { Button, Card, ErrorNote, Field, Input, Info } from "../../ui";

/**
 * Local Bridge devices (SRS 8.8): computers that let this server use modules
 * and apps on them. Nothing on a computer is reachable until its person adds
 * it there as a target.
 */
export function DevicesSection() {
  const qc = useQueryClient();
  const bridge = useBridgeCommands();
  const devices = useQuery({
    queryKey: ["devices"],
    queryFn: api.devices,
    refetchInterval: 15_000,
  });
  // The desktop app opens this page with ?pair=<code> when someone chooses "Pair this computer" in its tray.
  const [fromDesktop] = useState(() => new URLSearchParams(location.search).has("pair"));
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get("pair")?.slice(0, 32) ?? "");
  const claim = useMutation({
    mutationFn: () => api.claimDevice(code.trim()),
    onSuccess: () => {
      setCode("");
      void qc.invalidateQueries({ queryKey: ["devices"] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeDevice(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["devices"] }),
  });

  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      <Card
        as="section"
        className="flex flex-col gap-3 p-5"
        aria-labelledby="pair-title"
      >
        <h2 id="pair-title" className="m-0 text-base font-semibold">
          Pair a device
        </h2>
        <p className="m-0 text-[13px] text-muted">
          {bridge.where.replace("your computer", "the computer")}, run{" "}
          <code className="text-[12px]">
            {bridge.run(`pair ${location.origin}`)}
          </code>
          . It prints a pairing code; enter that code here, then type y in the
          terminal to confirm. With the Ubyss desktop app, choose Pair this
          computer in its tray menu instead: the code is filled in for you
        </p>
        {bridge.install ? (
          <p className="m-0 text-[13px] text-muted">
            Install the bridge first, once per computer (Node 22 or newer):{" "}
            <code className="text-[12px]">{bridge.install}</code>
          </p>
        ) : null}
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim()) claim.mutate();
          }}
        >
          <Field label={fromDesktop ? "Pairing code from the desktop app" : "Pairing code from the terminal"} htmlFor="device-code">
            <Input
              id="device-code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="ABCD-EFGH"
              autoComplete="off"
              className="w-40 font-mono tracking-wider"
            />
          </Field>
          <Button
            type="submit"
            variant="primary"
            disabled={!code.trim() || claim.isPending}
          >
            Pair
          </Button>
        </form>
        {claim.data ? (
          <p role="status" className="m-0 text-[13px] font-semibold text-good">
            {fromDesktop
              ? `Now choose Allow in the Ubyss app on “${claim.data.name}”. It appears below once confirmed`
              : `Now type y in the terminal on “${claim.data.name}” to confirm. It appears below once confirmed`}
          </p>
        ) : null}
        <ErrorNote error={claim.error} />
      </Card>

      <Card
        as="section"
        className="flex flex-col gap-3 p-5"
        aria-labelledby="devices-title"
      >
        <h2 id="devices-title" className="m-0 text-base font-semibold">
          Paired devices
        </h2>
        {devices.error ? <ErrorNote error={devices.error} /> : null}
        {devices.data?.length === 0 ? (
          <p className="m-0 text-[13px] text-muted">None yet.</p>
        ) : null}
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {devices.data?.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center gap-3 rounded-lg border border-line px-3 py-2.5"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-2 text-sm font-semibold">
                  {d.name}
                  <span
                    className={`flex items-center gap-1.5 text-xs font-normal ${d.online ? "text-good" : "text-muted"}`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${d.online ? "bg-good" : "bg-line-strong"}`}
                      aria-hidden
                    />
                    {d.online ? "Bridge running" : "Bridge not running"}
                  </span>
                </span>
                <span className="text-xs text-muted">
                  {d.targets.length
                    ? `Targets: ${d.targets.map((t) => t.name).join(", ")}`
                    : d.online
                      ? "No targets added on it yet"
                      : `Last seen ${d.lastSeenAt ? ago(d.lastSeenAt) : "never"}`}
                </span>
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="!text-bad"
                disabled={remove.isPending}
                onClick={() => {
                  void confirmAction({
                    title: `Remove ${d.name}?`,
                    body: "This server can no longer reach it until it is paired again.",
                    confirm: "Remove",
                    danger: true,
                  }).then((ok) => ok && remove.mutate(d.id));
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
        <ErrorNote error={remove.error} />
      </Card>

      <Card
        as="section"
        className="flex flex-col gap-2 p-5"
        aria-labelledby="targets-title"
      >
        <h2 id="targets-title" className="flex items-center gap-1.5 m-0 text-base font-semibold">
          Adding targets on a device
          <Info label="About adding targets on a device">Only the person at the computer can add a target; this server cannot.
          To use your own Claude, ChatGPT or Copilot plan, add it from
          Connections, which walks you through it. For anything else, add a
          “Local Bridge target” connection with the device and target name</Info>
        </h2>
        {/* Long commands scroll sideways on a phone, so the block takes keyboard focus. */}
        <pre
          tabIndex={0}
          aria-label="Commands to run on the device"
          className="m-0 overflow-x-auto rounded-lg bg-sunken p-3 text-[12px] focus-visible:outline-2 focus-visible:outline-accent"
        >
          {[
            bridge.run("plan add claude"),
            bridge.run(
              'target add my-agent --stdio "node agent.js" --egress api.example.com',
            ),
            bridge.run(
              "target add local-app --http http://127.0.0.1:8642/cmp --secret-env APP_SECRET",
            ),
            bridge.run("run"),
          ].join("\n")}
        </pre>
      </Card>
    </div>
  );
}
