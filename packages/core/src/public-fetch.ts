import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { invalid } from "./errors";

/**
 * Whether an address is one the server must never fetch for a user: this machine, a private or link-local
 * network, the cloud metadata address, or a reserved range.
 */
export function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return isPrivateAddress(mapped[1]!);
  if (isIP(v) === 4) {
    const [a, b] = v.split(".").map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (isIP(v) === 6) return v === "::" || v === "::1" || /^(fc|fd)/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v);
  return true;
}

/**
 * Fetch a public URL for a user (MVP item 24): http or https, every address its host resolves to must be public,
 * redirects are followed by hand (three at most) and checked the same way, and the body is cut off at `maxBytes`.
 */
export async function fetchPublic(raw: string, opts: { maxBytes?: number; timeoutMs?: number; fetch?: typeof fetch } = {}): Promise<{ url: string; type: string; text: string }> {
  const maxBytes = opts.maxBytes ?? 1_000_000;
  const doFetch = opts.fetch ?? fetch;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid(["This is not a web address."]);
  }
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== "https:" && url.protocol !== "http:") throw invalid(["Only http and https addresses can be read."]);
    if (url.username || url.password) throw invalid(["Leave sign-in details out of the address."]);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
    if (!addresses.length) throw invalid([`${url.hostname} could not be found.`]);
    if (addresses.some(isPrivateAddress)) throw invalid([`${url.hostname} is on a private network, which this server does not read for you.`]);
    const res = await doFetch(url, { redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000), headers: { accept: "application/json, text/plain;q=0.9, */*;q=0.1" } });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) throw invalid([`${url.hostname} answered with a redirect to nowhere.`]);
      url = new URL(next, url);
      continue;
    }
    if (!res.ok) throw invalid([`${url.hostname} answered ${res.status}.`]);
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > maxBytes) throw invalid([`The file is larger than ${Math.round(maxBytes / 1000)} kB.`]);
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw invalid([`The file is larger than ${Math.round(maxBytes / 1000)} kB.`]);
        }
        chunks.push(value);
      }
    }
    return { url: url.href, type: res.headers.get("content-type") ?? "", text: Buffer.concat(chunks).toString("utf8") };
  }
  throw invalid(["Too many redirects."]);
}
