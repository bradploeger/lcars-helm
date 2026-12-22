// Search over everything Helm can do.

export const normal = (s) => s.toLowerCase().split(/[\s\-_.():]+/).filter(Boolean).join(' ');

function rank(entry, q, words) {
  if (words[q] === entry.id) return 5;
  const name = normal(entry.name);
  if (name.startsWith(q)) return 4;
  const parts = name.split(' ');
  // Each typed word has to start a word of the name, in order, so "and st" finds Android Studio.
  let at = 0;
  if (q.split(' ').filter(Boolean).every((w) => (at = parts.findIndex((p, i) => i >= at && p.startsWith(w)) + 1))) return 3;
  if (Object.entries(words).some(([word, id]) => id === entry.id && word.startsWith(q))) return 2;
  return 0;
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/** @param use how much an entry is used; more comes first among equals */
export function find(all, query, words, use) {
  const q = normal(query);
  if (!q) return [...all].sort((a, b) => use(b) - use(a) || byName(a, b));
  return all
    .map((e) => ({ e, r: rank(e, q, words) }))
    .filter((x) => x.r > 0)
    .sort((a, b) => b.r - a.r || use(b.e) - use(a.e) || byName(a.e, b.e))
    .map((x) => x.e);
}

/** The keys that still lead to something when typed after the query. */
export function nextKeys(all, query, words) {
  const start = normal(query) + (/\s$/.test(query) && normal(query) ? ' ' : '');
  return [...'abcdefghijklmnopqrstuvwxyz0123456789'].filter((c) => all.some((e) => rank(e, start + c, words) > 0));
}
