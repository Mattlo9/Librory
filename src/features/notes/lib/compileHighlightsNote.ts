import { formatHighlightAsMarkdown } from '@/features/notes/lib/obsidianExport';
import type { CreateNoteInput, Highlight } from '@/types/domain';

export const COMPILED_HIGHLIGHTS_FOLDER = 'Lecturas';
export const COMPILED_HIGHLIGHTS_TAG = 'subrayados';

function getSortablePageNumber(pageNumber: number | null): number | null {
  return typeof pageNumber === 'number' &&
    Number.isFinite(pageNumber) &&
    pageNumber > 0
    ? pageNumber
    : null;
}

/**
 * Sorts highlights by ascending `page_number` (missing/non-positive pages last),
 * breaking ties chronologically by `created_at`.
 */
export function sortHighlightsForNote<
  T extends Pick<Highlight, 'page_number' | 'created_at'>,
>(highlights: readonly T[]): T[] {
  return [...highlights].sort((a, b) => {
    const pageA = getSortablePageNumber(a.page_number);
    const pageB = getSortablePageNumber(b.page_number);

    if (pageA !== null && pageB !== null && pageA !== pageB) {
      return pageA - pageB;
    }
    if (pageA !== null && pageB === null) {
      return -1;
    }
    if (pageA === null && pageB !== null) {
      return 1;
    }

    return a.created_at.localeCompare(b.created_at);
  });
}

export function buildCompiledHighlightsNoteTitle(bookTitle: string): string {
  const cleaned = bookTitle.trim() || 'Libro sin título';
  return `Subrayados — ${cleaned}`;
}

/**
 * Compiles a book's highlights into a clean Markdown document ready to store as a new note.
 */
export function compileHighlightsNoteMarkdown(params: {
  title: string;
  author?: string;
  highlights: readonly Highlight[];
}): string {
  const bookTitle = params.title.trim() || 'Libro sin título';
  const bookAuthor = params.author?.trim() ?? '';
  const sorted = sortHighlightsForNote(params.highlights);

  const lines: string[] = [`# ${bookTitle}`];
  if (bookAuthor) {
    lines.push('', `**Autor:** ${bookAuthor}`);
  }

  const withNotesCount = sorted.filter(
    (entry) => entry.note_markdown.trim().length > 0,
  ).length;
  const summaryParts = [
    `${sorted.length} ${sorted.length === 1 ? 'subrayado compilado' : 'subrayados compilados'}`,
  ];
  if (withNotesCount > 0) {
    summaryParts.push(`${withNotesCount} con nota propia`);
  }

  lines.push('', '## Resumen', '', summaryParts.join(' · '));

  if (sorted.length > 0) {
    lines.push('', '## Subrayados', '');
    lines.push(sorted.map(formatHighlightAsMarkdown).join('\n\n---\n\n'));
  } else {
    lines.push('', '_Este libro aún no tiene subrayados guardados._');
  }

  return `${lines.join('\n')}\n`;
}

export function buildCompiledHighlightsNoteInput(params: {
  itemId: string;
  title: string;
  author?: string;
  highlights: readonly Highlight[];
}): CreateNoteInput {
  return {
    item_id: params.itemId,
    title: buildCompiledHighlightsNoteTitle(params.title),
    folder: COMPILED_HIGHLIGHTS_FOLDER,
    tags: [COMPILED_HIGHLIGHTS_TAG],
    content: compileHighlightsNoteMarkdown({
      title: params.title,
      author: params.author,
      highlights: params.highlights,
    }),
  };
}
