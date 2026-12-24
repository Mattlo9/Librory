import { isSafeHttpUrl } from '@/lib/validation';
import type { CitationFormat, LibraryItem } from '@/types/domain';

export type CitationSource = Pick<
  LibraryItem,
  'title' | 'author' | 'type' | 'publication_year' | 'source_url'
>;

export const CITATION_FORMAT_LABELS: Record<CitationFormat, string> = {
  apa: 'APA 7',
  mla: 'MLA 9',
  bibtex: 'BibTeX',
};

interface ParsedAuthor {
  first: string;
  last: string;
  raw: string;
}

const BIBTEX_STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'el',
  'la',
  'los',
  'las',
  'un',
  'una',
  'unos',
  'unas',
  'de',
  'del',
  'of',
  'in',
  'on',
  'for',
  'to',
  'and',
  'y',
  'en',
]);

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function stripTrailingPeriod(value: string): string {
  return value.trim().replace(/\.+$/, '').trim();
}

function ensureSentenceEnd(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function parseAuthorList(rawAuthor: string): {
  authors: ParsedAuthor[];
  hasEtAl: boolean;
} {
  let cleaned = normalizeWhitespace(rawAuthor);
  if (!cleaned) {
    return { authors: [], hasEtAl: false };
  }

  let hasEtAl = false;
  const etAlRe = /(?:,\s*|\s+)et\s+al\.?$/i;
  if (etAlRe.test(cleaned)) {
    hasEtAl = true;
    cleaned = cleaned.replace(etAlRe, '').trim();
  }

  const rawParts = cleaned
    .split(';')
    .flatMap((chunk) => chunk.split(/\s*(?:&|\band\b|\by\b)\s*/i));

  const authors: ParsedAuthor[] = [];
  for (const part of rawParts) {
    const trimmed = part.trim().replace(/,+$/, '').trim();
    if (!trimmed) continue;

    if (trimmed.includes(',')) {
      const [lastPart = '', ...firstParts] = trimmed.split(',');
      const last = normalizeWhitespace(lastPart);
      const first = normalizeWhitespace(firstParts.join(' '));
      if (last || first) {
        authors.push({ first, last: last || first, raw: trimmed });
      }
      continue;
    }

    const tokens = trimmed.split(/\s+/);
    if (tokens.length === 1) {
      authors.push({ first: '', last: tokens[0] ?? trimmed, raw: trimmed });
    } else {
      const last = tokens[tokens.length - 1] ?? trimmed;
      const first = tokens.slice(0, -1).join(' ');
      authors.push({ first, last, raw: trimmed });
    }
  }

  return { authors, hasEtAl };
}

function formatApaInitials(firstNames: string): string {
  const parts = firstNames
    .split(/[\s-]+/)
    .map((p) => p.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ]/g, ''))
    .filter(Boolean);
  if (parts.length === 0) return '';
  return parts.map((p) => `${p.charAt(0).toUpperCase()}.`).join(' ');
}

function formatApaAuthor(author: ParsedAuthor): string {
  if (!author.first) {
    return stripTrailingPeriod(author.last);
  }
  const initials = formatApaInitials(author.first);
  return initials ? `${author.last}, ${initials}` : author.last;
}

function getSafeUrl(source: CitationSource): string | null {
  const url = source.source_url?.trim() ?? '';
  return url && isSafeHttpUrl(url) ? url : null;
}

function formatApaAuthors(rawAuthor: string): string {
  const { authors, hasEtAl } = parseAuthorList(rawAuthor);
  if (authors.length === 0) return '';
  const formatted = authors.map(formatApaAuthor);

  if (hasEtAl) {
    if (formatted.length === 1) {
      return `${formatted[0]}, et al.`;
    }
    return `${formatted.join(', ')}, ...`;
  }

  if (formatted.length === 1) {
    return ensureSentenceEnd(formatted[0] ?? '');
  }
  if (formatted.length === 2) {
    return ensureSentenceEnd(`${formatted[0]} y ${formatted[1]}`);
  }
  if (formatted.length <= 20) {
    const head = formatted.slice(0, -1).join(', ');
    const last = formatted[formatted.length - 1] ?? '';
    return ensureSentenceEnd(`${head}, y ${last}`);
  }
  return ensureSentenceEnd(
    `${formatted.slice(0, 19).join(', ')}, ... ${formatted[formatted.length - 1]}`,
  );
}

/**
 * Formats a library item as an APA 7th edition citation (Spanish conventions).
 */
export function formatApaCitation(source: CitationSource): string {
  const title = normalizeWhitespace(source.title) || 'Sin título';
  const yearToken = source.publication_year
    ? `(${source.publication_year}).`
    : '(s.f.).';
  const authors = formatApaAuthors(source.author);
  const url = getSafeUrl(source);

  const parts: string[] = [];
  if (authors) {
    parts.push(authors, yearToken, ensureSentenceEnd(title));
  } else {
    parts.push(ensureSentenceEnd(title), yearToken);
  }
  if (url) {
    parts.push(url);
  }

  return parts.join(' ');
}

function formatMlaAuthors(rawAuthor: string): string {
  const { authors, hasEtAl } = parseAuthorList(rawAuthor);
  if (authors.length === 0) return '';

  const first = authors[0]!;
  const firstInverted = first.first
    ? `${first.last}, ${stripTrailingPeriod(first.first)}`
    : stripTrailingPeriod(first.last);

  if (hasEtAl || authors.length >= 3) {
    return `${firstInverted}, et al.`;
  }
  if (authors.length === 2) {
    const second = authors[1]!;
    const secondNatural = second.first
      ? `${stripTrailingPeriod(second.first)} ${second.last}`
      : stripTrailingPeriod(second.last);
    return ensureSentenceEnd(`${firstInverted}, y ${secondNatural}`);
  }
  return ensureSentenceEnd(firstInverted);
}

/**
 * Formats a library item as an MLA 9th edition citation (Spanish conventions).
 */
export function formatMlaCitation(source: CitationSource): string {
  const title = normalizeWhitespace(source.title) || 'Sin título';
  const isQuotedTitle = source.type === 'article' || source.type === 'paper';
  const formattedTitle = isQuotedTitle
    ? `"${ensureSentenceEnd(title)}"`
    : ensureSentenceEnd(title);

  const authors = formatMlaAuthors(source.author);
  const url = getSafeUrl(source);

  const parts: string[] = [];
  if (authors) {
    parts.push(authors);
  }
  parts.push(formattedTitle);

  if (source.publication_year) {
    parts.push(`${source.publication_year}.`);
  }
  if (url) {
    parts.push(`${url}.`);
  }

  return parts.join(' ');
}

function toAsciiSlug(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function buildBibtexKey(source: CitationSource): string {
  const { authors } = parseAuthorList(source.author);
  const surnameSlug = authors[0] ? toAsciiSlug(authors[0].last) : 'anon';
  const yearSlug = source.publication_year
    ? String(source.publication_year)
    : 'nd';

  const titleWords = normalizeWhitespace(source.title)
    .split(/\s+/)
    .map((word) => toAsciiSlug(word))
    .filter((word) => word.length > 0);
  const significantWord =
    titleWords.find((w) => !BIBTEX_STOP_WORDS.has(w)) ??
    titleWords[0] ??
    'untitled';

  return `${surnameSlug || 'anon'}${yearSlug}${significantWord.slice(0, 20)}`;
}

function escapeBibtexValue(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\{}%$#&_^~]/g, (ch) => {
      switch (ch) {
        case '\\':
          return '\\textbackslash{}';
        case '^':
          return '\\textasciicircum{}';
        case '~':
          return '\\textasciitilde{}';
        default:
          return `\\${ch}`;
      }
    })
    .trim();
}

function formatBibtexAuthor(rawAuthor: string): string {
  const { authors, hasEtAl } = parseAuthorList(rawAuthor);
  if (authors.length === 0) return '';
  const formatted = authors.map((a) =>
    a.first ? `${a.last}, ${a.first}` : a.last,
  );
  if (hasEtAl) {
    formatted.push('others');
  }
  return formatted.map(escapeBibtexValue).join(' and ');
}

function resolveBibtexEntryType(type: LibraryItem['type']): string {
  if (type === 'book') return 'book';
  if (type === 'article' || type === 'paper') return 'article';
  return 'misc';
}

/**
 * Formats a library item as a deterministic, LaTeX-escaped BibTeX entry.
 */
export function formatBibtexCitation(source: CitationSource): string {
  const entryType = resolveBibtexEntryType(source.type);
  const key = buildBibtexKey(source);
  const title = normalizeWhitespace(source.title) || 'Sin título';
  const author = formatBibtexAuthor(source.author);
  const url = getSafeUrl(source);

  const fields: string[] = [];
  if (author) {
    fields.push(`  author = {${author}}`);
  }
  fields.push(`  title = {${escapeBibtexValue(title)}}`);
  if (source.publication_year) {
    fields.push(`  year = {${source.publication_year}}`);
  }
  if (url) {
    fields.push(`  url = {${escapeBibtexValue(url)}}`);
  }

  return `@${entryType}{${key},\n${fields.join(',\n')}\n}`;
}

export function formatCitation(
  source: CitationSource,
  format: CitationFormat,
): string {
  switch (format) {
    case 'apa':
      return formatApaCitation(source);
    case 'mla':
      return formatMlaCitation(source);
    case 'bibtex':
      return formatBibtexCitation(source);
  }
}

/**
 * Copies plain text to the clipboard using Clipboard API with a legacy fallback.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback below.
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);

  try {
    textarea.focus();
    textarea.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}
