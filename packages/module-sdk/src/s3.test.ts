import { describe, expect, it } from "vitest";
import { S3Client, signV4 } from "./s3";

/** AWS's own worked examples for Signature Version 4 with S3 (header auth), from the S3 API reference. */
const creds = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" };
const at = new Date("2013-05-24T00:00:00Z");
const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const sig = (h: Record<string, string>) => /Signature=([0-9a-f]+)/.exec(h.authorization!)![1];

describe("SigV4", () => {
  it("signs AWS's GET object example", () => {
    const h = signV4({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { range: "bytes=0-9" }, payloadHash: EMPTY }, creds, at);
    expect(sig(h)).toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
    expect(h.authorization).toContain("SignedHeaders=host;range;x-amz-content-sha256;x-amz-date");
  });

  it("signs AWS's PUT object example, with an encoded name", () => {
    const h = signV4(
      {
        method: "PUT",
        url: new URL("https://examplebucket.s3.amazonaws.com/test%24file.text"),
        headers: { date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
        payloadHash: "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072",
      },
      creds,
      at,
    );
    expect(sig(h)).toBe("98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
  });

  it("signs AWS's list example, with a query", () => {
    const list = signV4({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J"), headers: {}, payloadHash: EMPTY }, creds, at);
    expect(sig(list)).toBe("34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });
});

describe("S3Client", () => {
  it("puts, gets and deletes in path style or by host, and says what the bucket refused", async () => {
    const calls: { method: string; url: string; auth: string }[] = [];
    const store = new Map<string, Uint8Array>();
    const fake = (async (url: URL, init: RequestInit) => {
      const h = init.headers as Record<string, string>;
      calls.push({ method: init.method!, url: String(url), auth: h.authorization ?? "" });
      if (url.pathname.includes("denied")) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
      if (init.method === "PUT") store.set(url.pathname, new Uint8Array(await new Response(init.body).arrayBuffer()));
      if (init.method === "GET") return store.has(url.pathname) ? new Response(store.get(url.pathname)) : new Response("", { status: 404 });
      if (init.method === "DELETE") store.delete(url.pathname);
      if (init.method === "HEAD") return new Response(null, { status: 404 });
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const path = new S3Client({ endpoint: "http://minio:9000", region: "us-east-1", bucket: "files", accessKeyId: "k", secretAccessKey: "s", pathStyle: true }, fake);
    await path.put("ws/a b.png", new Uint8Array([1, 2, 3]), "image/png");
    expect([...(await path.get("ws/a b.png"))]).toEqual([1, 2, 3]);
    expect(calls[0]!.url).toBe("http://minio:9000/files/ws/a%20b.png");
    expect(calls[0]!.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=k\/\d{8}\/us-east-1\/s3\/aws4_request/);
    await path.delete("ws/a b.png");
    await path.delete("ws/a b.png");
    await path.check();
    const host = new S3Client({ region: "eu-west-1", bucket: "files", accessKeyId: "k", secretAccessKey: "s" }, fake);
    expect(host.host).toBe("files.s3.eu-west-1.amazonaws.com");
    await expect(host.put("denied/x", new Uint8Array([1]), "text/plain")).rejects.toThrow("AccessDenied from the storage bucket");
  });
});
