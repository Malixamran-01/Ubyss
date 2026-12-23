import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { invalid } from "./errors";

/**
 * Whether an address is one the server must never fetch for a user: this machine, a private or link-local
 * network, the cloud metadata address, or a reserved range.
 */
export function isPrivateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (isIP(v) === 4) return privateV4(v.split(".").map(Number));
  if (isIP(v) !== 6) return true;
  const b = ipv6Bytes(v);
  if (!b) return true;
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  const v4 = (at: number) => privateV4([...b.slice(at, at + 4)]);
  // ::, ::1, and IPv4 written inside IPv6: mapped (::ffff:a.b.c.d), compatible (::a.b.c.d), translated (::ffff:0:a.b.c.d).
  if (zero(0, 15) && (b[15] === 0 || b[15] === 1)) return true;
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return v4(12);
  if (zero(0, 12)) return v4(12);
  if (zero(0, 8) && b[8] === 0xff && b[9] === 0xff && zero(10, 12)) return v4(12);
  // NAT64 (64:ff9b::/96 and 64:ff9b:1::/48) and 6to4 (2002::/16) carry an IPv4 address too.
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return b[4] === 0 && b[5] === 1 ? true : v4(12);
  if (b[0] === 0x20 && b[1] === 0x02) return v4(2);
  // Teredo (2001::/32) hides the address; discard-only (100::/64) and documentation (2001:db8::/32) go nowhere real.
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return true;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true;
  if (b[0] === 0x01 && zero(1, 8)) return true;
  // Unique local (fc00::/7), link-local (fe80::/10), site-local (fec0::/10), multicast (ff00::/8).
  return (b[0]! & 0xfe) === 0xfc || (b[0] === 0xfe && (b[1]! & 0xc0) >= 0x80) || b[0] === 0xff;
}

function privateV4(parts: number[]): boolean {
  const [a, b, c] = parts as [number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** An IPv6 address as 16 bytes, or null when it isn't one. Accepts :: and a dotted IPv4 tail. */
function ipv6Bytes(v: string): number[] | null {
  let s = v;
  const tail: number[] = [];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const p = dotted[1]!.split(".").map(Number);
    if (p.some((x) => x > 255)) return null;
    tail.push(...p);
    s = s.slice(0, -dotted[1]!.length) + "0:0";
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (x: string) => (x ? x.split(":") : []);
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 0) return null;
  const all = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...rest];
  const out: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const n = parseInt(g, 16);
    out.push(n >> 8, n & 0xff);
  }
  if (tail.length) out.splice(12, 4, ...tail);
  return out.length === 16 ? out : null;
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
