export const SNIPPET_MARK_START = '\uE000';
export const SNIPPET_MARK_END = '\uE001';

export interface SnippetSegment {
  text: string;
  highlighted: boolean;
}

/**
 * Splits a SQLite FTS5 snippet delimited by Private Use markers (`\uE000` / `\uE001`)
 * into safe React segments in O(N) time without using HTML injection.
 */
export function parseHighlightedSnippet(raw: string): SnippetSegment[] {
  if (!raw) return [];

  const segments: SnippetSegment[] = [];
  const len = raw.length;
  let i = 0;

  while (i < len) {
    const startIdx = raw.indexOf(SNIPPET_MARK_START, i);
    if (startIdx === -1) {
      const tail = raw.slice(i).replace(/\uE001/g, '');
      if (tail) {
        segments.push({ text: tail, highlighted: false });
      }
      break;
    }

    if (startIdx > i) {
      const prefix = raw.slice(i, startIdx).replace(/\uE001/g, '');
      if (prefix) {
        segments.push({ text: prefix, highlighted: false });
      }
    }

    const markStart = startIdx + 1;
    const endIdx = raw.indexOf(SNIPPET_MARK_END, markStart);
    if (endIdx === -1) {
      const rest = raw.slice(markStart).replace(/[\uE000\uE001]/g, '');
      if (rest) {
        segments.push({ text: rest, highlighted: true });
      }
      break;
    }

    const matchText = raw.slice(markStart, endIdx).replace(/\uE000/g, '');
    if (matchText) {
      segments.push({ text: matchText, highlighted: true });
    }
    i = endIdx + 1;
  }

  return segments;
}

/**
 * Extracts normalized search tokens from a user query for safe in-reader text matching.
 */
export function extractSearchTokens(query: string): string[] {
  const cleaned = query
    .replace(/[\u0000-\u001F\u007F"*^():']/g, ' ')
    .trim();
  if (!cleaned) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of cleaned.split(/\s+/)) {
    const norm = part
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (norm.length >= 2 && !seen.has(norm)) {
      seen.add(norm);
      tokens.push(norm);
    }
    if (tokens.length >= 8) break;
  }
  if (tokens.length === 0 && cleaned.length > 0) {
    const fallback = cleaned
      .split(/\s+/)[0]
      ?.normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (fallback) tokens.push(fallback);
  }
  return tokens;
}
