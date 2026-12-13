/**
 * Settings this browser saved before the rename from Conclave (theme, folded groups, panel widths)
 * move to their Ubyss names once. Imported first, before anything reads them.
 */
try {
  const moves: [string, string][] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith("conclave.") || key?.startsWith("conclave:")) moves.push([key, `ubyss${key.slice("conclave".length)}`]);
  }
  for (const [from, to] of moves) {
    const value = localStorage.getItem(from);
    if (value !== null && localStorage.getItem(to) === null) localStorage.setItem(to, value);
    localStorage.removeItem(from);
  }
} catch {
  /* Storage blocked: nothing to move. */
}

export {};
