import { localEngine, type LocalEngine } from '@embedpdf/engine';
import {
  canvasToWebpBytes,
  COVER_MAX_HEIGHT,
  COVER_TARGET_WIDTH,
} from '@/lib/imageEncoding';
import { cleanMetadataString } from '@/lib/validation';
import type {
  BookContentSectionInput,
  ExtractedDocumentMeta,
} from '@/types/domain';

export const MAX_INDEX_SECTIONS = 2_000;
export const MAX_SECTION_CHARS = 65_536;
export const MAX_BOOK_CHARS = 12_000_000;

const PDF_COVER_RENDER_TIMEOUT_MS = 10_000;
const PDF_TEXT_YIELD_INTERVAL = 6;

export interface ExtractBookTextOptions {
  signal?: AbortSignal;
  onProgress?: (current: number, total: number) => void;
}

export interface ExtractPdfOptions {
  /** Optional reusable EmbedPDF LocalEngine instance for batch imports. */
  engine?: LocalEngine;
  /** Kept for API symmetry when caller gives up ownership of bytes. */
  transferData?: boolean;
}

export interface ExtractPdfTextOptions
  extends ExtractPdfOptions,
    ExtractBookTextOptions {}

export function createPdfEngine(): LocalEngine {
  return localEngine({
    defaultFallbackFonts: false,
    encoderWorker: false,
  });
}

export function destroyPdfEngine(
  engine: LocalEngine | null | undefined,
): void {
  if (!engine) return;
  void engine.destroy().catch(() => {});
}

function cleanPdfMetaString(
  raw: unknown,
  maxLength: number,
  rejectFilenames = false,
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = cleanMetadataString(raw, maxLength);
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (
    lower === 'untitled' ||
    lower === 'sin título' ||
    lower === 'unknown'
  ) {
    return null;
  }

  if (
    rejectFilenames &&
    (/\.(pdf|docx?|pptx?|txt)$/i.test(trimmed) ||
      lower.startsWith('microsoft word -') ||
      lower.startsWith('microsoft powerpoint -'))
  ) {
    return null;
  }

  return trimmed;
}

function stripForbiddenSearchChars(text: string): string {
  if (
    !text.includes('\0') &&
    !text.includes('\uE000') &&
    !text.includes('\uE001')
  ) {
    return text;
  }
  return text.replace(/[\0\uE000\uE001]/g, '');
}

function normalizeExtractedPageText(raw: string): string {
  const withoutForbidden = stripForbiddenSearchChars(raw);
  const collapsed = withoutForbidden.replace(/\s+/g, ' ').trim();
  return collapsed.length > MAX_SECTION_CHARS
    ? collapsed.slice(0, MAX_SECTION_CHARS).trim()
    : collapsed;
}

function hasMeaningfulVisualContent(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return true;

  const { width, height } = canvas;
  if (width === 0 || height === 0) return false;

  const data = ctx.getImageData(0, 0, width, height).data;
  const baseR = data[0] ?? 255;
  const baseG = data[1] ?? 255;
  const baseB = data[2] ?? 255;

  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 32));
  let totalSamples = 0;
  let differing = 0;

  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      const r = data[idx] ?? baseR;
      const g = data[idx + 1] ?? baseG;
      const b = data[idx + 2] ?? baseB;
      totalSamples += 1;

      if (
        Math.abs(r - baseR) + Math.abs(g - baseG) + Math.abs(b - baseB) >
        14
      ) {
        differing += 1;
      }
    }
  }

  return totalSamples > 0 && differing / totalSamples >= 0.006;
}

function drawRasterToWhiteCanvas(
  raster: { width: number; height: number; stride: number; data: ArrayBuffer },
  targetCanvas: HTMLCanvasElement,
): boolean {
  if (raster.width <= 0 || raster.height <= 0) {
    return false;
  }

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = raster.width;
  srcCanvas.height = raster.height;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) {
    return false;
  }

  try {
    const imgData = srcCtx.createImageData(raster.width, raster.height);
    const srcBytes = new Uint8ClampedArray(raster.data);
    const rowBytes = raster.width * 4;

    if (raster.stride === rowBytes) {
      imgData.data.set(srcBytes.subarray(0, rowBytes * raster.height));
    } else {
      for (let y = 0; y < raster.height; y += 1) {
        const srcStart = y * raster.stride;
        imgData.data.set(
          srcBytes.subarray(srcStart, srcStart + rowBytes),
          y * rowBytes,
        );
      }
    }
    srcCtx.putImageData(imgData, 0, 0);

    targetCanvas.width = Math.max(
      1,
      Math.min(COVER_TARGET_WIDTH, raster.width),
    );
    targetCanvas.height = Math.max(
      1,
      Math.min(COVER_MAX_HEIGHT, raster.height),
    );
    const dstCtx = targetCanvas.getContext('2d', { willReadFrequently: true });
    if (!dstCtx) {
      return false;
    }
    dstCtx.fillStyle = '#ffffff';
    dstCtx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
    dstCtx.drawImage(
      srcCanvas,
      0,
      0,
      targetCanvas.width,
      targetCanvas.height,
    );
    return true;
  } finally {
    srcCanvas.width = 0;
    srcCanvas.height = 0;
  }
}

/**
 * Extracts PDF metadata, page count, and bounded page-1 WebP thumbnail using
 * the single EmbedPDF PDFium WASM engine (eliminating `pdfjs-dist` completely).
 */
export async function extractPdfMetadataAndCover(
  pdfBytes: Uint8Array,
  options?: ExtractPdfOptions,
): Promise<ExtractedDocumentMeta> {
  const ownedEngine = !options?.engine;
  const engine = options?.engine ?? createPdfEngine();
  const canvas = document.createElement('canvas');

  let doc: Awaited<ReturnType<LocalEngine['open']>> | null = null;
  try {
    doc = await engine.open({
      kind: 'bytes',
      bytes: options?.transferData ? pdfBytes : pdfBytes.slice(),
    });

    const [metaResult, pageList] = await Promise.all([
      doc.metadata.get().catch(() => null),
      doc.pages.list(),
    ]);

    const title = metaResult
      ? cleanPdfMetaString(metaResult.title, 512, true)
      : null;
    const author = metaResult
      ? cleanPdfMetaString(metaResult.author, 256, false)
      : null;

    let coverWebpBytes: Uint8Array | null = null;
    const firstPage = pageList.pages[0];

    if (
      firstPage &&
      Number.isFinite(firstPage.size.width) &&
      Number.isFinite(firstPage.size.height) &&
      firstPage.size.width > 0 &&
      firstPage.size.height > 0
    ) {
      const scale = Math.min(
        2.5,
        COVER_TARGET_WIDTH / firstPage.size.width,
        COVER_MAX_HEIGHT / firstPage.size.height,
      );
      const renderWidth = Math.max(
        1,
        Math.min(
          COVER_TARGET_WIDTH,
          Math.round(firstPage.size.width * scale),
        ),
      );
      const renderTask = doc.page(firstPage.ref).render.raw({
        viewport: { kind: 'width', width: renderWidth },
        includeAnnotations: false,
        includeFormFields: false,
        maxOutputPixels: COVER_TARGET_WIDTH * COVER_MAX_HEIGHT * 2,
      });

      let timeoutId: number | null = null;
      try {
        const raster = await Promise.race([
          renderTask,
          new Promise<never>((_, reject) => {
            timeoutId = window.setTimeout(() => {
              renderTask.abort();
              reject(new Error('Tiempo agotado renderizando portada PDF.'));
            }, PDF_COVER_RENDER_TIMEOUT_MS);
          }),
        ]);
        if (
          drawRasterToWhiteCanvas(raster, canvas) &&
          hasMeaningfulVisualContent(canvas)
        ) {
          coverWebpBytes = await canvasToWebpBytes(canvas);
        }
      } catch {
        coverWebpBytes = null;
      } finally {
        if (timeoutId !== null) {
          window.clearTimeout(timeoutId);
        }
      }
    }

    return {
      title,
      author,
      publicationYear: null,
      pageCount: pageList.pageCount,
      coverWebpBytes,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    if (doc) {
      await doc.close().catch(() => {});
    }
    if (ownedEngine) {
      destroyPdfEngine(engine);
    }
  }
}

/**
 * Extracts bounded per-page plain text sections from a PDF via `@embedpdf/engine`
 * for SQLite FTS5 indexing.
 */
export async function extractPdfTextSections(
  pdfBytes: Uint8Array,
  options?: ExtractPdfTextOptions,
): Promise<BookContentSectionInput[]> {
  if (options?.signal?.aborted) {
    throw new DOMException('Indexación cancelada', 'AbortError');
  }

  const ownedEngine = !options?.engine;
  const engine = options?.engine ?? createPdfEngine();
  const sections: BookContentSectionInput[] = [];
  let doc: Awaited<ReturnType<LocalEngine['open']>> | null = null;

  try {
    doc = await engine.open({
      kind: 'bytes',
      bytes: options?.transferData ? pdfBytes : pdfBytes.slice(),
    });
    const pageList = await doc.pages.list();
    const total = Math.min(pageList.pages.length, MAX_INDEX_SECTIONS);
    let totalChars = 0;

    for (let idx = 0; idx < total; idx += 1) {
      if (options?.signal?.aborted) {
        throw new DOMException('Indexación cancelada', 'AbortError');
      }

      const pageNumber = idx + 1;
      options?.onProgress?.(pageNumber, total);

      const layout = pageList.pages[idx];
      if (!layout) continue;

      const snapshot = await doc.page(layout.ref).text.get();
      const bounded = normalizeExtractedPageText(snapshot.text);
      if (bounded) {
        if (totalChars + bounded.length > MAX_BOOK_CHARS) {
          break;
        }
        totalChars += bounded.length;
        sections.push({
          page_number: pageNumber,
          section_title: `Página ${pageNumber}`,
          content: bounded,
        });
      }

      if (pageNumber % PDF_TEXT_YIELD_INTERVAL === 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });
      }
    }

    return sections;
  } finally {
    if (doc) {
      await doc.close().catch(() => {});
    }
    if (ownedEngine) {
      destroyPdfEngine(engine);
    }
  }
}
