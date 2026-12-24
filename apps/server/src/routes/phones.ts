import { UbyssError, type Ubyss } from "@ubyss/core";
import type { PhonePairingDto, RemoteAccessDto } from "@ubyss/contract";
import type { FastifyInstance, FastifyRequest } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { principal, RateLimiter } from "../auth/guard";
import type { RemoteAccess } from "../remote-access";

/** Pairing a phone with this Ubyss, and letting phones reach a Ubyss on someone's own computer. */
export function phoneRoutes(app: FastifyInstance, ubyss: Ubyss, publicUrl: string, remote: RemoteAccess | null): void {
  const limiter = new RateLimiter(20, 10 * 60_000);
  // An https address is reachable as it is: the phone uses it directly and checks its certificate as usual.
  const direct = publicUrl.startsWith("https://");
  const fromBrowser = (req: FastifyRequest) => {
    const p = principal(req);
    if (p.via !== "session") throw new UbyssError(403, "Not allowed", "Phones are paired from a signed-in browser.");
    return p;
  };
  const off: RemoteAccessDto = { on: false, hosts: [], relay: "none", problem: null };

  // How phones reach this Ubyss: directly at its https address, or through remote access on this computer.
  app.get("/v1/phones", { config: { guard: { auth: "user" } } }, async (): Promise<{ direct: boolean; remote: RemoteAccessDto | null }> => ({
    direct,
    remote: direct ? null : (remote?.status() ?? off),
  }));

  // Turn remote access on or off for this computer. Off drops every phone connection at once; pairings are kept.
  app.put("/v1/phones/remote", { config: { guard: { auth: "user", perm: "org:manage" } } }, async (req) => {
    fromBrowser(req);
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    if (direct || !remote) throw new UbyssError(409, "Remote access is not used here", "Phones reach this Ubyss at its own address.");
    return remote.set(on);
  });

  // Make a code that pairs one phone as you. It works once, for ten minutes, and gives the phone its own access token.
  app.post("/v1/phones/pairings", { config: { guard: { auth: "user" } } }, async (req, reply) => {
    const p = fromBrowser(req);
    limiter.check(p.userId);
    const route = direct ? null : remote?.route();
    if (!direct && !route) throw new UbyssError(409, "Remote access is off", "Turn it on first, so a phone can reach this computer.");
    const { code, expiresAt } = await ubyss.agentConnects.pairPhone(p);
    const q = new URLSearchParams({ v: "1", code });
    if (route) {
      q.set("pin", route.pin);
      if (route.hosts.length) q.set("at", route.hosts.join(","));
      if (route.relay) {
        q.set("relay", route.relay);
        q.set("room", route.room);
      }
    } else q.set("url", publicUrl);
    const link = `ubyss://pair?${q}`;
    const svg = await QRCode.toString(link, { type: "svg", margin: 2, errorCorrectionLevel: "L" });
    const made: PhonePairingDto = { link, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, expiresAt };
    return reply.header("cache-control", "no-store").code(201).send(made);
  });
}
