/** Splits `[[target#heading|alias]]`; null for anything that is not one wikilink. */
export function parseWikilink(value: string): { target: string; alias?: string } | null {
  const m = /^\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]*))?\]\]$/.exec(value.trim());
  return m ? { target: m[1].trim(), alias: m[3] } : null;
}
