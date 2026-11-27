/** Splits `[[target#heading|alias]]`; null for anything that is not one wikilink. */
/**
 * How well a query fits a note, by its names: 0 one of them is the query, 1 one starts with it,
 * 2 one contains it, 3 none does (a fuzzy match only). Lower sorts first.
 */
export function matchRank(query: string, names: Array<string | undefined>): number {
  const q = query.trim().toLowerCase();
  if (q === "") return 3;
  const lower = names.filter((n): n is string => typeof n === "string").map((n) => n.toLowerCase());
  if (lower.some((n) => n === q)) return 0;
  if (lower.some((n) => n.startsWith(q))) return 1;
  if (lower.some((n) => n.includes(q))) return 2;
  return 3;
}

export function parseWikilink(value: string): { target: string; alias?: string } | null {
  const m = /^\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]*))?\]\]$/.exec(value.trim());
  return m ? { target: m[1].trim(), alias: m[3] } : null;
}
