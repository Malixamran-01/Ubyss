#!/usr/bin/env node
// Signs a module marketplace list (MVP item 41).
//   node scripts/marketplace-sign.mjs keygen <name>          writes <name>.key (keep secret) and prints the public key
//   node scripts/marketplace-sign.mjs hash <module.mjs>       prints the SHA-256 to put in the list
//   node scripts/marketplace-sign.mjs sign <name>.key index.json   writes index.json.sig
// Servers trust the printed public key with UBYSS_MARKETPLACE_KEYS=<name>:<base64>.
import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "keygen" && a) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  const id = basename(a);
  writeFileSync(`${a}.key`, JSON.stringify({ id, key: privateKey.export({ format: "pem", type: "pkcs8" }) }), { mode: 0o600 });
  console.log(`${id}:${raw}`);
} else if (cmd === "hash" && a) {
  console.log(createHash("sha256").update(readFileSync(a, "utf8"), "utf8").digest("hex"));
} else if (cmd === "sign" && a && b) {
  const { id, key } = JSON.parse(readFileSync(a, "utf8"));
  const sig = sign(null, readFileSync(b), createPrivateKey(key)).toString("base64");
  writeFileSync(`${b}.sig`, `${id}:${sig}\n`);
  console.log(`Wrote ${b}.sig, signed by ${id}`);
} else {
  console.error("Usage: keygen <name> | hash <module.mjs> | sign <name>.key <index.json>");
  process.exit(1);
}
