import { createHash, createHmac } from "node:crypto";

/**
 * A small S3 client: put, get, delete and head one object, signed with AWS Signature Version 4.
 * It speaks to any S3-compatible store (AWS, Cloudflare R2, Backblaze B2, Wasabi, MinIO) over fetch,
 * so nothing native and no SDK is needed for the few calls file storage makes.
 */
export interface S3Config {
  /** https://s3.eu-west-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com, http://minio:9000. Empty: AWS for the region. */
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Bucket in the path (MinIO and most self-hosted stores) instead of the host name. */
  pathStyle?: boolean;
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();
/** RFC 3986 encoding, as SigV4 wants: everything but unreserved characters, and "/" kept in paths. */
const enc = (s: string, path = false) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(path ? /%2F/g : /$^/, "/");

/** The headers that sign a request (exported for the AWS example in the tests). */
export function signV4(
  req: { method: string; url: URL; headers: Record<string, string>; payloadHash: string },
  creds: { accessKeyId: string; secretAccessKey: string; region: string; service?: string },
  now = new Date(),
): Record<string, string> {
  const service = creds.service ?? "s3";
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...req.headers, host: req.url.host, "x-amz-date": amzDate, "x-amz-content-sha256": req.payloadHash };
  const names = Object.keys(headers).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")]));
  const query = [...req.url.searchParams.entries()]
    .map(([k, v]) => [enc(k), enc(v)] as const)
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonical = [
    req.method,
    enc(decodeURIComponent(req.url.pathname), true),
    query,
    names.map((n) => `${n}:${lower[n]}\n`).join(""),
    names.join(";"),
    req.payloadHash,
  ].join("\n");
  const scope = `${day}/${creds.region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${creds.secretAccessKey}`, day), creds.region), service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

export class S3Error extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class S3Client {
  private readonly base: URL;
  constructor(
    private readonly cfg: S3Config,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    const endpoint = cfg.endpoint?.replace(/\/+$/, "") || `https://s3.${cfg.region}.amazonaws.com`;
    const u = new URL(endpoint);
    this.base = cfg.pathStyle ? new URL(`${u.origin}/${cfg.bucket}/`) : new URL(`${u.protocol}//${cfg.bucket}.${u.host}/`);
  }

  /** The host this client calls, for egress rules. */
  get host(): string {
    return this.base.host;
  }

  private async send(method: string, key: string, body?: Uint8Array, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> {
    const url = new URL(key.split("/").map((p) => enc(p)).join("/"), this.base);
    const signed = signV4({ method, url, headers, payloadHash: sha256(body ?? "") }, { ...this.cfg });
    delete signed.host;
    const res = await this.fetchImpl(url, { method, headers: signed, ...(body ? { body: body as unknown as RequestInit["body"] } : {}), redirect: "error", signal: signal ?? AbortSignal.timeout(120_000) });
    if (!res.ok && !(method === "DELETE" && res.status === 404)) {
      const text = await res.text().catch(() => "");
      const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
      throw new S3Error(res.status, `${code ?? `HTTP ${res.status}`} from the storage bucket`);
    }
    return res;
  }

  async put(key: string, data: Uint8Array, contentType: string, signal?: AbortSignal): Promise<void> {
    await this.send("PUT", key, data, { "content-type": contentType, "content-length": String(data.byteLength) }, signal);
  }

  async get(key: string, signal?: AbortSignal): Promise<Buffer> {
    return Buffer.from(await (await this.send("GET", key, undefined, {}, signal)).arrayBuffer());
  }

  async delete(key: string, signal?: AbortSignal): Promise<void> {
    await this.send("DELETE", key, undefined, {}, signal);
  }

  /** Checks the bucket answers with these keys: a HEAD of a key that is not there is fine (404), a refusal is not. */
  async check(signal?: AbortSignal): Promise<void> {
    try {
      await this.send("HEAD", ".ubyss-check", undefined, {}, signal);
    } catch (e) {
      if (e instanceof S3Error && e.status === 404) return;
      throw e;
    }
  }
}
