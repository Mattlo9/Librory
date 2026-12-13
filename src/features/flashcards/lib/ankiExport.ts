import { invoke } from '@tauri-apps/api/core';
import { normalizeClozeForAnki } from '@/features/flashcards/lib/srs';
import { normalizeForSearch } from '@/lib/text';
import type { FlashcardWithItem } from '@/types/domain';

const ANKI_HEADERS = [
  '#separator:tab',
  '#html:true',
  '#tags column:3',
];

function escapeHtmlAndBreaks(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\t+/g, '    ')
    .replace(/\r?\n/g, '<br>');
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

function buildCardTags(card: FlashcardWithItem): string {
  const tags = ['librory', `librory::${card.card_type}`];
  if (card.item_title) {
    const slug = sanitizeAnkiTagSegment(card.item_title);
    if (slug) {
      tags.push(`book::${slug}`);
    }
  }
  return tags.join(' ');
}

/**
 * Formats flashcards as an Anki-ready UTF-8 TSV file (`#separator:tab`, `#html:true`, `#tags column:3`)
 * with strict HTML entity escaping and Cloze normalization (`{{c1::...}}`).
 */
export function buildAnkiTsv(cards: FlashcardWithItem[]): string {
  const lines = [...ANKI_HEADERS];

  for (const card of cards) {
    const rawFront =
      card.card_type === 'cloze'
        ? normalizeClozeForAnki(card.front_markdown.trim())
        : card.front_markdown.trim();
    const frontHtml = escapeHtmlAndBreaks(rawFront);

    const backParts: string[] = [];
    const trimmedBack = card.back_markdown.trim();
    if (trimmedBack) {
      backParts.push(escapeHtmlAndBreaks(trimmedBack));
    }

    const trimmedQuote = card.source_quote.trim();
    if (
      card.card_type === 'cloze' &&
      trimmedQuote &&
      trimmedQuote !== card.front_markdown.trim() &&
      trimmedQuote !== trimmedBack
    ) {
      backParts.push(
        `<blockquote>${escapeHtmlAndBreaks(trimmedQuote)}</blockquote>`,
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

    const backHtml = backParts.join('<br><br>');
    const tags = buildCardTags(card);
    lines.push(`${frontHtml}\t${backHtml}\t${tags}`);
  }

  return `${lines.join('\n')}\n`;
}

export async function exportFlashcardsToAnkiTsv(
  cards: FlashcardWithItem[],
  suggestedFilename = 'librory-flashcards.tsv',
): Promise<string | null> {
  if (cards.length === 0) {
    return null;
  }
  const content = buildAnkiTsv(cards);
  return invoke<string | null>('export_anki_tsv', {
    suggestedFilename,
    content,
  });
}
