import { extractYearFromDateString } from '@/lib/date';
import { encodeRasterBytesToWebp } from '@/lib/imageEncoding';
import { cleanMetadataString, normalizeArticleUrl } from '@/lib/validation';
import { indexEpubBook } from '@/services/bookContentRepository';
import { createItem } from '@/services/bookRepository';
import {
  epubReadCoverImage,
  removeStoredFile,
  saveWebArticleEpub,
  writeCoverWebp,
} from '@/services/fileService';
import { assignItemToShelf } from '@/services/shelfRepository';
import { assignTagToItem } from '@/services/tagRepository';
import type { ExtractedWebArticle } from '@/services/articleExtractor';
import type { ItemStatus, LibraryItem } from '@/types/domain';

export interface SaveWebArticleDraft {
  article: ExtractedWebArticle;
  title: string;
  author: string;
  status: ItemStatus;
  shelfIds: string[];
  tagIds: string[];
  includeImages: boolean;
  useExtractedCover: boolean;
  previewCoverBytes: Uint8Array | null;
}

export interface SaveWebArticleResult {
  item: LibraryItem;
  embeddedImages: number;
  failedImages: number;
}

/**
 * Generates an offline EPUB 3 archive for the extracted web article, optionally
 * saves a WebP cover image, inserts the SQLite item record (`type = 'article'`,
 * `file_format = 'epub'`), assigns shelves/tags, and triggers FTS5 indexing.
 */
export async function saveWebArticleToLibrary(
  draft: SaveWebArticleDraft,
): Promise<SaveWebArticleResult> {
  const title = cleanMetadataString(draft.title, 512);
  if (!title) {
    throw new Error('El título del artículo no puede estar vacío.');
  }
  const author = cleanMetadataString(draft.author, 256) ?? '';
  const sourceUrl = draft.article.sourceUrl
    ? normalizeArticleUrl(draft.article.sourceUrl)
    : null;
  const itemId = crypto.randomUUID();

  const hasPreviewCoverBytes =
    draft.useExtractedCover &&
    draft.previewCoverBytes !== null &&
    draft.previewCoverBytes.byteLength > 0;
  const leadImageUrl = draft.article.leadImageUrl;
  const isLeadImageInBody =
    draft.includeImages &&
    Boolean(leadImageUrl) &&
    draft.article.imageUrls.includes(leadImageUrl as string);
  // Skip re-downloading leadImageUrl in Rust when previewCoverBytes is already cached,
  // unless Rust is already fetching that same URL as a deduplicated body image.
  const coverImageUrl =
    draft.useExtractedCover && (!hasPreviewCoverBytes || isLeadImageInBody)
      ? leadImageUrl
      : null;

  const epubReport = await saveWebArticleEpub({
    itemId,
    title,
    author,
    siteName: draft.article.siteName || null,
    sourceUrl,
    publishedAt: draft.article.publishedAt,
    language: draft.article.language || 'es',
    readingMinutes: draft.article.readingMinutes,
    bodyXhtml: draft.article.bodyXhtml,
    imageUrls: draft.includeImages ? draft.article.imageUrls : [],
    coverImageUrl,
    tocEntries: draft.article.tocEntries,
  });

  let coverPath: string | null = null;
  let createdItem: LibraryItem;

  try {
    if (draft.useExtractedCover) {
      let rawCoverBytes: Uint8Array | null = draft.previewCoverBytes;
      if (!rawCoverBytes && epubReport.hasCover) {
        try {
          rawCoverBytes = await epubReadCoverImage(epubReport.filePath);
        } catch {
          rawCoverBytes = null;
        }
      }
      if (rawCoverBytes && rawCoverBytes.byteLength > 0) {
        try {
          const webpBytes = await encodeRasterBytesToWebp(rawCoverBytes);
          if (webpBytes && webpBytes.byteLength > 0) {
            coverPath = await writeCoverWebp(itemId, webpBytes);
          }
        } catch {
          coverPath = null;
        }
      }
    }

    createdItem = await createItem({
      id: itemId,
      title,
      author,
      type: 'article',
      status: draft.status,
      file_path: epubReport.filePath,
      cover_path: coverPath,
      file_format: 'epub',
      file_hash: epubReport.fileHash,
      file_size: epubReport.fileSize,
      page_count: 1,
      current_page: 0,
      source_url: sourceUrl,
      publication_year: extractYearFromDateString(draft.article.publishedAt),
    });
  } catch (error) {
    if (coverPath) {
      await removeStoredFile(coverPath);
    }
    await removeStoredFile(epubReport.filePath);
    throw error;
  }

  // Assign shelves and tags best-effort after the item exists.
  const relationTasks: Promise<void>[] = [];
  for (const shelfId of draft.shelfIds) {
    relationTasks.push(
      assignItemToShelf(createdItem.id, shelfId).catch(() => {}),
    );
  }
  for (const tagId of draft.tagIds) {
    relationTasks.push(assignTagToItem(createdItem.id, tagId).catch(() => {}));
  }
  if (relationTasks.length > 0) {
    await Promise.all(relationTasks);
  }

  // Index immediately into FTS5 full-text search (best-effort, non-blocking failure).
  try {
    await indexEpubBook(createdItem.id, epubReport.filePath);
  } catch {
    // Background indexing engine will retry later if needed.
  }

  return {
    item: createdItem,
    embeddedImages: epubReport.embeddedImages,
    failedImages: epubReport.failedImages,
  };
}
