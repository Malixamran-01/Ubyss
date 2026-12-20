import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * Send a stored file, honouring one byte range so video and sound can be scrubbed and resumed. The file is never
 * run as a page: no type sniffing, and a sandbox policy for anything a browser would render.
 */
export function sendFile(
  req: FastifyRequest,
  reply: FastifyReply,
  file: { name: string; mimeType: string; data: Buffer },
  opts: { cache: string; extra?: Record<string, string> },
) {
  const download = (req.query as { download?: string } | undefined)?.download !== undefined;
  const safeName = file.name.replace(/["\\\r\n]/g, "");
  reply
    .type(file.mimeType)
    .header("cache-control", opts.cache)
    .header("accept-ranges", "bytes")
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", "default-src 'none'; sandbox")
    .header("content-disposition", `${download ? "attachment" : "inline"}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  for (const [k, v] of Object.entries(opts.extra ?? {})) reply.header(k, v);
  const size = file.data.byteLength;
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? "").trim());
  if (!range || (!range[1] && !range[2])) return reply.send(file.data);
  let start: number;
  let end: number;
  if (!range[1]) {
    start = Math.max(0, size - Number(range[2]));
    end = size - 1;
  } else {
    start = Number(range[1]);
    end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  }
  if (start >= size || start > end) return reply.code(416).header("content-range", `bytes */${size}`).send();
  return reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`).send(file.data.subarray(start, end + 1));
}

/** True when a request starts reading a file (no range, or one from the first byte), so seeking is not counted as opening. */
export const isFirstRead = (req: FastifyRequest) => {
  const range = String(req.headers.range ?? "").trim();
  return req.method === "GET" && (!range || /^bytes=0+-/.test(range));
};
