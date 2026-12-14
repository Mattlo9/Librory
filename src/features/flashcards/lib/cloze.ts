export type ClozeSegment =
  | { kind: 'text'; text: string }
  | {
      kind: 'cloze';
      index: number;
      answer: string;
      hint: string | null;
      raw: string;
    };

function parseAnkiClozeInner(inner: string): {
  index: number;
  answer: string;
  hint: string | null;
} {
  let index = 1;
  let body = inner;

  if (
    (inner[0] === 'c' || inner[0] === 'C') &&
    inner.length >= 4
  ) {
    const colonIdx = inner.indexOf('::', 1);
    if (colonIdx > 1 && colonIdx <= 4) {
      const numPart = inner.slice(1, colonIdx);
      if (/^\d+$/.test(numPart)) {
        const parsed = Number.parseInt(numPart, 10);
        if (parsed >= 1 && parsed <= 999) {
          index = parsed;
          body = inner.slice(colonIdx + 2);
        }
      }
    }
  }

  const hintIdx = body.indexOf('::');
  if (hintIdx >= 0) {
    const answer = body.slice(0, hintIdx);
    const hint = body.slice(hintIdx + 2).trim();
    return { index, answer, hint: hint || null };
  }

  return { index, answer: body, hint: null };
}

/**
 * Parses `{{answer}}`, `{{c1::answer}}`, and `{{c1::answer::hint}}` tokens in strict O(N) time
 * without regular expression backtracking.
 */
export function parseClozeSegments(text: string): ClozeSegment[] {
  if (!text) return [];

  const segments: ClozeSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const openIdx = text.indexOf('{{', cursor);
    if (openIdx === -1) {
      segments.push({ kind: 'text', text: text.slice(cursor) });
      break;
    }

    if (openIdx > cursor) {
      segments.push({ kind: 'text', text: text.slice(cursor, openIdx) });
    }

    const closeIdx = text.indexOf('}}', openIdx + 2);
    if (closeIdx === -1) {
      segments.push({ kind: 'text', text: text.slice(openIdx) });
      break;
    }

    const nestedOpenIdx = text.indexOf('{{', openIdx + 2);
    if (nestedOpenIdx !== -1 && nestedOpenIdx < closeIdx) {
      segments.push({ kind: 'text', text: text.slice(openIdx, nestedOpenIdx) });
      cursor = nestedOpenIdx;
      continue;
    }

    const raw = text.slice(openIdx, closeIdx + 2);
    const inner = text.slice(openIdx + 2, closeIdx);
    const parsed = parseAnkiClozeInner(inner);

    if (!parsed.answer.trim()) {
      segments.push({ kind: 'text', text: raw });
    } else {
      segments.push({
        kind: 'cloze',
        index: parsed.index,
        answer: parsed.answer,
        hint: parsed.hint,
        raw,
      });
    }

    cursor = closeIdx + 2;
  }

  return segments;
}

export function hasClozeTokens(text: string): boolean {
  return parseClozeSegments(text).some((seg) => seg.kind === 'cloze');
}

export function normalizeClozeForAnki(text: string): string {
  const segments = parseClozeSegments(text);
  if (segments.length === 0) return text;
  return segments
    .map((seg) => {
      if (seg.kind === 'text') return seg.text;
      return seg.hint
        ? `{{c${seg.index}::${seg.answer}::${seg.hint}}}`
        : `{{c${seg.index}::${seg.answer}}}`;
    })
    .join('');
}

export function wrapSelectionInCloze(
  text: string,
  selectionStart: number,
  selectionEnd: number,
): { nextText: string; cursorStart: number; cursorEnd: number } | null {
  const start = Math.max(0, Math.min(selectionStart, selectionEnd));
  const end = Math.min(text.length, Math.max(selectionStart, selectionEnd));
  const rawSlice = text.slice(start, end);
  const trimmed = rawSlice.trim();
  if (!trimmed) return null;

  const leadingWs = rawSlice.indexOf(trimmed);
  const actualStart = start + leadingWs;
  const actualEnd = actualStart + trimmed.length;

  const wrapped = `{{${trimmed}}}`;
  const nextText =
    text.slice(0, actualStart) + wrapped + text.slice(actualEnd);
  return {
    nextText,
    cursorStart: actualStart + 2,
    cursorEnd: actualStart + 2 + trimmed.length,
  };
}
