import { NodeCallError, speechSampleRate, speechSeconds, type SpeechChoice } from "@ubyss/contract";
import { audit, UbyssError, type Ubyss } from "@ubyss/core";
import { createReadStream, statSync } from "node:fs";
import type { LocalSpeech } from "../speech-model";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { principal } from "../auth/guard";

export function waveFile(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(speechSampleRate, 24);
  header.writeUInt32LE(speechSampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const query = z.object({
  connection: z.string().uuid(), model: z.string().min(1).max(200),
  destination: z.string().min(1).max(256), language: z.string().regex(/^[a-z]{2,3}$/).optional(),
});

export function speechRoutes(app: FastifyInstance, ubyss: Ubyss, local: LocalSpeech) {
  const guard = { auth: "user", perm: "connection:read" } as const;
  const owner = { auth: "user", perm: "org:manage" } as const;

  // Whether on-device speech (Whisper Small) is on this server, its size, and a download in progress.
  app.get("/v1/speech/local", { config: { guard } }, async () => local.status());
  // Download on-device speech into the server's data folder (owners; needs internet, about 250 MB). Answers at once; read progress from GET.
  app.post("/v1/speech/local", { config: { guard: owner } }, async (req, reply) => {
    const before = local.status();
    const status = local.install();
    if (!before.downloading && status.downloading) await audit(ubyss.db, principal(req), "speech.download", status.model, { bytes: status.sizeBytes });
    return reply.code(202).send(status);
  });
  // Stop a download and delete the downloaded on-device speech model (owners).
  app.delete("/v1/speech/local", { config: { guard: owner } }, async (req) => {
    const status = await local.remove();
    await audit(ubyss.db, principal(req), "speech.remove", status.model, {});
    return status;
  });
  // The model's files for the browser's dictation worker: pinned, public data, so no sign-in is needed.
  app.get("/speech/*", { config: { guard: { auth: "public" } } }, async (req, reply) => {
    const rel = decodeURIComponent((req.params as { "*": string })["*"] ?? "");
    const path = local.resolveFile(rel);
    if (!path) return reply.code(404).send({ type: "about:blank", title: "Not found", status: 404 });
    const type = path.endsWith(".json") ? "application/json" : "application/octet-stream";
    return reply
      .header("content-type", type)
      .header("content-length", statSync(path).size)
      .header("cache-control", "public, max-age=86400")
      .send(createReadStream(path));
  });
  const bodyLimit = speechSeconds * speechSampleRate * 2;
  app.addContentTypeParser("audio/pcm", { parseAs: "buffer", bodyLimit }, (_, body, done) => done(null, body));
  app.get("/v1/speech/models", { config: { guard } }, async req => {
    const actor = principal(req);
    const [policies, connections] = await Promise.all([ubyss.policies.forOrg(actor), ubyss.connections.list(actor)]);
    const usable = connections.filter(c => c.personal?.userId === actor.userId && c.ports.includes("speech@1") && !c.disabled
      && !policies.some(r => r.connectionId === c.id && r.tool === null && r.effect !== "allow"));
    // One connection that cannot start (a revoked key, a module gone) leaves the others listed.
    const read = await Promise.allSettled(usable.map(async c => {
      const speech = (await ubyss.connections.instance(actor, c.id)).instance.ports.speech;
      return (speech?.models ?? []).map((model): SpeechChoice => ({ ...model, connectionId: c.id, connectionName: c.name, destination: speech!.destination }));
    }));
    return read.flatMap(r => r.status === "fulfilled" ? r.value : []);
  });

  const active = new Set<string>();
  app.post("/v1/speech/transcribe", { bodyLimit, config: { guard } }, async (req, reply) => {
    const actor = principal(req);
    const { connection, model, destination, language } = query.parse(req.query);
    const pcm = req.body;
    if (!Buffer.isBuffer(pcm) || pcm.length % 2 || pcm.length < speechSampleRate / 2)
      throw new UbyssError(422, "Invalid recording", "Expected mono 16 kHz PCM.");
    const c = await ubyss.connections.get(actor, connection);
    const policies = await ubyss.policies.forOrg(actor);
    if (policies.some(r => r.connectionId === c.id && r.tool === null && r.effect !== "allow"))
      throw new UbyssError(403, "Unavailable", "Your organisation restricts this connection.");
    if (!c.ports.includes("speech@1") || c.personal?.userId !== actor.userId || c.disabled)
      throw new UbyssError(403, "Unavailable", "Choose an enabled personal speech connection.");
    const { instance, revision } = await ubyss.connections.instance(actor, connection);
    const speech = instance.ports.speech;
    const choice = speech?.models.find(item => item.id === model);
    if (!speech || !choice || speech.destination !== destination || (language && choice.languages && !choice.languages.includes(language)))
      throw new UbyssError(422, "Unavailable", "Select a supported speech model and language.");
    if (pcm.length > choice.maxSeconds * speechSampleRate * 2)
      throw new UbyssError(422, "Recording too long", "This model allows " + choice.maxSeconds + " seconds.");
    if (active.has(actor.userId)) throw new UbyssError(429, "Busy", "Another recording is being transcribed.");
    active.add(actor.userId);
    const controller = new AbortController();
    const abort = () => controller.abort();
    reply.raw.once("close", abort);
    const record = async (status: string, detail: string) => {
      // Ignore completions from a previous key. A failed health write must not lose a transcript.
      await ubyss.db.query(`update connections set status = $3, status_detail = $4, last_checked_at = now()
        where id = $1 and config_revision = $2 and disabled_at is null`, [connection, revision, status, detail])
        .catch(() => req.log.warn("Could not save dictation health"));
    };
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]);
      const text = await speech.transcribe({ model, language, wav: waveFile(pcm), signal });
      await record("working", "Verified by dictation.");
      reply.header("Cache-Control", "no-store");
      return { text };
    } catch (error) {
      if (!controller.signal.aborted) {
        const code = error instanceof NodeCallError ? error.code : "unavailable";
        if (code === "auth") await record("signed_out", "Check your speech API key.");
        else if (code === "rate_limited") await record("rate_limited", "Check your quota or try again later.");
        else await record("unreachable", "The last transcription failed. Try dictating again.");
      }
      throw error;
    } finally {
      reply.raw.off("close", abort);
      active.delete(actor.userId);
    }
  });
}
