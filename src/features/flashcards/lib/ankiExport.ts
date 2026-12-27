import { normalizeClozeForAnki } from '@/features/flashcards/lib/cloze';
import { normalizeForSearch } from '@/lib/text';
import { exportAnkiTsvFromDb } from '@/services/fileService';
import type { AnkiExportReport, FlashcardWithItem } from '@/types/domain';

const ANKI_HEADERS = [
  '#separator:tab',
  '#html:true',
  '#notetype column:1',
  '#tags column:4',
];

const UNORDERED_LIST_RE = /^[-*]\s+(.+)$/;
const ORDERED_LIST_RE = /^\d+\.\s+(.+)$/;
const HEADING_RE = /^#{1,6}\s+(.+)$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const BOLD_RE = /\*\*([^*\n]+)\*\*/g;
const STRIKE_RE = /~~([^~\n]+)~~/g;
const ITALIC_ASTERISK_RE = /(^|[^\w*])\*([^*\n]+)\*(?=[^\w*]|$)/g;
const ITALIC_UNDERSCORE_RE = /(^|[^\w_])_([^_\n]+)_(?=[^\w_]|$)/g;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeHtmlAndBreaks(raw: string): string {
  return escapeHtml(raw)
    .replace(/\t+/g, '    ')
    .replace(/\r\n|\r|\n/g, '<br>');
}

function formatPlainInlineMarkdown(raw: string): string {
  if (!raw) return '';
  let out = escapeHtml(raw);
  out = out.replace(BOLD_RE, '<strong>$1</strong>');
  out = out.replace(STRIKE_RE, '<del>$1</del>');
  out = out.replace(ITALIC_ASTERISK_RE, '$1<em>$2</em>');
  out = out.replace(ITALIC_UNDERSCORE_RE, '$1<em>$2</em>');
  return out;
}

function formatInlineMarkdown(rawLine: string): string {
  if (!rawLine) return '';
  let out = '';
  let cursor = 0;

  while (cursor < rawLine.length) {
    const tickIdx = rawLine.indexOf('`', cursor);
    if (tickIdx === -1) {
      out += formatPlainInlineMarkdown(rawLine.slice(cursor));
      break;
    }

    const closeIdx = rawLine.indexOf('`', tickIdx + 1);
    if (closeIdx === -1) {
      out += formatPlainInlineMarkdown(rawLine.slice(cursor));
      break;
    }

    if (tickIdx > cursor) {
      out += formatPlainInlineMarkdown(rawLine.slice(cursor, tickIdx));
    }
    const codeText = rawLine.slice(tickIdx + 1, closeIdx);
    out += `<code>${escapeHtml(codeText)}</code>`;
    cursor = closeIdx + 1;
  }

  return out;
}

function renderLinesSegment(segment: string): string {
  const lines = segment.split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (UNORDERED_LIST_RE.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const match = UNORDERED_LIST_RE.exec(lines[i]!.trim());
        if (!match) break;
        items.push(`<li>${formatInlineMarkdown(match[1]!)}</li>`);
        i += 1;
      }
      blocks.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    if (ORDERED_LIST_RE.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const match = ORDERED_LIST_RE.exec(lines[i]!.trim());
        if (!match) break;
        items.push(`<li>${formatInlineMarkdown(match[1]!)}</li>`);
        i += 1;
      }
      blocks.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    if (BLOCKQUOTE_RE.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const match = BLOCKQUOTE_RE.exec(lines[i]!.trim());
        if (!match) break;
        quoteLines.push(formatInlineMarkdown(match[1]!));
        i += 1;
      }
      blocks.push(`<blockquote>${quoteLines.join('<br>')}</blockquote>`);
      continue;
    }

    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      blocks.push(`<strong>${formatInlineMarkdown(headingMatch[1]!)}</strong>`);
      i += 1;
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!;
      const curTrimmed = cur.trim();
      if (
        !curTrimmed ||
        UNORDERED_LIST_RE.test(curTrimmed) ||
        ORDERED_LIST_RE.test(curTrimmed) ||
        BLOCKQUOTE_RE.test(curTrimmed) ||
        HEADING_RE.test(curTrimmed)
      ) {
        break;
      }
      paraLines.push(formatInlineMarkdown(cur));
      i += 1;
    }
    blocks.push(paraLines.join('<br>'));
  }

  return blocks.join('<br>');
}

/**
 * Converts a subset of Markdown into escaped single-line HTML safe for Anki TSV import.
 * Runs in O(N) without regex backtracking and preserves Cloze tokens (`{{c1::...}}`).
 */
export function renderMarkdownToAnkiHtml(raw: string): string {
  const normalized = raw
    .replace(/\r\n|\r/g, '\n')
    .replace(/\t+/g, '    ')
    .trim();
  if (!normalized) return '';

  const htmlParts: string[] = [];
  let cursor = 0;

  while (cursor < normalized.length) {
    const fenceStart = normalized.indexOf('```', cursor);
    if (fenceStart === -1) {
      const rendered = renderLinesSegment(normalized.slice(cursor));
      if (rendered) htmlParts.push(rendered);
      break;
    }

    const fenceEnd = normalized.indexOf('```', fenceStart + 3);
    if (fenceEnd === -1) {
      const rendered = renderLinesSegment(normalized.slice(cursor));
      if (rendered) htmlParts.push(rendered);
      break;
    }

    if (fenceStart > cursor) {
      const rendered = renderLinesSegment(normalized.slice(cursor, fenceStart));
      if (rendered) htmlParts.push(rendered);
    }

    let codeBody = normalized.slice(fenceStart + 3, fenceEnd);
    const firstNewline = codeBody.indexOf('\n');
    if (firstNewline !== -1) {
      const langLine = codeBody.slice(0, firstNewline).trim();
      if (/^[A-Za-z0-9_+-]{0,24}$/.test(langLine)) {
        codeBody = codeBody.slice(firstNewline + 1);
      }
    }
    codeBody = codeBody.replace(/^\n+|\n+$/g, '');
    htmlParts.push(
      `<pre><code>${escapeHtml(codeBody).replace(/\n/g, '<br>')}</code></pre>`,
    );
    cursor = fenceEnd + 3;
  }

  return htmlParts
    .join('<br>')
    .replace(/[\r\n]/g, '<br>')
    .replace(/\t+/g, '    ');
}

function sanitizeAnkiTagSegment(raw: string): string {
  const normalized = normalizeForSearch(raw);
  let out = '';
  let lastUnderscore = false;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    const isAlphaNum =
      (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
    if (isAlphaNum) {
      out += normalized[i];
      lastUnderscore = false;
    } else if (!lastUnderscore && out.length > 0) {
      out += '_';
      lastUnderscore = true;
    }
    if (out.length >= 40) break;
  }
  return out.endsWith('_') ? out.slice(0, -1) : out;
}

function sanitizeCardType(raw: string): 'qa' | 'cloze' | 'recall' {
  if (raw === 'cloze' || raw === 'recall' || raw === 'qa') {
    return raw;
  }
  return 'qa';
}

function buildCardTags(card: FlashcardWithItem): string {
  const safeCardType = sanitizeCardType(card.card_type);
  const tags = ['librory', `librory::${safeCardType}`];
  if (card.item_title) {
    const slug = sanitizeAnkiTagSegment(card.item_title);
    if (slug) {
      tags.push(`book::${slug}`);
    }
  }
  return tags.join(' ');
}

/**
 * Formats flashcards as an Anki-ready UTF-8 TSV file
 * (`#separator:tab`, `#html:true`, `#notetype column:1`, `#tags column:4`)
 * with strict HTML entity escaping, Markdown rendering, and Cloze normalization.
 */
export function buildAnkiTsv(cards: FlashcardWithItem[]): string {
  const lines = [...ANKI_HEADERS];

  for (const card of cards) {
    const safeCardType = sanitizeCardType(card.card_type);
    const noteType = safeCardType === 'cloze' ? 'Cloze' : 'Basic';
    const rawFront =
      safeCardType === 'cloze'
        ? normalizeClozeForAnki(card.front_markdown.trim())
        : card.front_markdown.trim();
    const frontHtml = renderMarkdownToAnkiHtml(rawFront);

    const backParts: string[] = [];
    const trimmedBack = card.back_markdown.trim();
    if (trimmedBack) {
      backParts.push(renderMarkdownToAnkiHtml(trimmedBack));
    }

    const trimmedQuote = card.source_quote.trim();
    if (
      trimmedQuote &&
      trimmedQuote !== card.front_markdown.trim() &&
      trimmedQuote !== trimmedBack
    ) {
      backParts.push(
        `<blockquote>${renderMarkdownToAnkiHtml(trimmedQuote)}</blockquote>`,
      );
    }

    if (card.item_title || (card.page_number !== null && card.page_number > 0)) {
      const unitLabel = card.item_file_format === 'epub' ? 'cap.' : 'pág.';
      const titlePart = card.item_title
        ? escapeHtmlAndBreaks(card.item_title)
        : '';
      const authorPart = card.item_author
        ? ` (${escapeHtmlAndBreaks(card.item_author)})`
        : '';
      const pagePart =
        card.page_number !== null && card.page_number > 0
          ? `${titlePart ? ', ' : ''}${unitLabel} ${card.page_number}`
          : '';
      backParts.push(`<em>${titlePart}${authorPart}${pagePart}</em>`);
    }

    const backHtml = backParts
      .join('<br><br>')
      .replace(/[\r\n]/g, '<br>')
      .replace(/\t+/g, '    ');
    const tags = buildCardTags(card);
    lines.push(`${noteType}\t${frontHtml}\t${backHtml}\t${tags}`);
  }

  return `${lines.join('\n')}\n`;
}

export async function exportFlashcardsToAnkiTsv(options?: {
  itemId?: string | null;
  suggestedFilename?: string | null;
}): Promise<AnkiExportReport | null> {
  return exportAnkiTsvFromDb(options);
}
