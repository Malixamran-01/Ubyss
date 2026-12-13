/**
 * Settings named before the rename from Conclave (CONCLAVE_PUBLIC_URL and the rest) still work:
 * each one is read as its UBYSS_ name unless that is set too. Imported first, before anything reads
 * the environment.
 */
for (const [name, value] of Object.entries(process.env)) {
  if (!name.startsWith("CONCLAVE_") || value === undefined) continue;
  const current = `UBYSS_${name.slice("CONCLAVE_".length)}`;
  if (process.env[current] === undefined) process.env[current] = value;
}

export {};
