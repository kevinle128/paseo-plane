const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name[0] === "#") {
      const code = name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    return ENTITIES[name.toLowerCase()] ?? match;
  });
}

/**
 * Plain text of a work item description: script and style dropped, a new line for `br`, `p`, `li` and
 * headings, `- ` before a list item, tags stripped, entities decoded, blank lines collapsed.
 */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    // Plane's editor wraps the text of a list item in a paragraph; the bullet stays on the line of that text.
    .replace(/<li\b[^>]*>(?:\s*<p\b[^>]*>)?/gi, "\n- ")
    .replace(/<\/(p|li|h[1-6]|div|ul|ol|pre|blockquote|tr)\s*>/gi, "\n")
    .replace(/<(p|h[1-6]|div|ul|ol|pre|blockquote|tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}
