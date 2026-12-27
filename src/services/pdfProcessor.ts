import { localEngine, type LocalEngine } from '@embedpdf/engine';
import {
  canvasToWebpBytes,
  COVER_MAX_HEIGHT,
  COVER_TARGET_WIDTH,
  MAX_RASTER_COVER_DIMENSION,
  MAX_RASTER_COVER_PIXELS,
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
export const PDF_PROCESSOR_IDLE_TTL_MS = 20_000;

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

export interface ProcessPdfForImportOptions extends ExtractPdfTextOptions {
  /** When false, skips per-page full-text extraction and returns empty sections. Defaults to true. */
  extractText?: boolean;
  /** Optional pre-created canvas element to reuse across batch cover renders. */
  canvas?: HTMLCanvasElement;
}

export interface ProcessPdfForImportResult extends ExtractedDocumentMeta {
  sections: BookContentSectionInput[];
  truncated: boolean;
  textExtractionError: string | null;
}

interface PdfProcessorPoolConfig {
  idleTtlMs: number;
  createEngine: () => LocalEngine;
  destroyEngine: (engine: LocalEngine | null | undefined) => void;
}

const defaultPoolConfig: PdfProcessorPoolConfig = {
  idleTtlMs: PDF_PROCESSOR_IDLE_TTL_MS,
  createEngine: createPdfEngine,
  destroyEngine: destroyPdfEngine,
};

let poolConfig: PdfProcessorPoolConfig = defaultPoolConfig;
let pooledEngine: LocalEngine | null = null;
let pooledActiveUses = 0;
let pooledIdleTimer: ReturnType<typeof setTimeout> | null = null;

function clearPooledIdleTimer(): void {
  if (pooledIdleTimer !== null) {
    clearTimeout(pooledIdleTimer);
    pooledIdleTimer = null;
  }
}

export function __setPdfProcessorPoolConfigForTest(
  overrides: Partial<PdfProcessorPoolConfig> | null,
): void {
  destroyPdfProcessorEngine();
  poolConfig = overrides
    ? { ...defaultPoolConfig, ...overrides }
    : defaultPoolConfig;
}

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

/**
 * Borrows the shared idle-TTL EmbedPDF LocalEngine used by import and indexing.
 * Keeps WASM warm across consecutive PDFs and automatically destroys it after
 * `PDF_PROCESSOR_IDLE_TTL_MS` of inactivity.
 */
export function acquirePooledPdfEngine(): LocalEngine {
  clearPooledIdleTimer();
  if (!pooledEngine) {
    pooledEngine = poolConfig.createEngine();
  }
  pooledActiveUses += 1;
  return pooledEngine;
}

/**
 * Releases a borrow acquired via `acquirePooledPdfEngine()`.
 * Once all active borrows end, schedules automatic teardown after the idle TTL.
 */
export function releasePooledPdfEngine(engine: LocalEngine | null | undefined): void {
  if (!engine || engine !== pooledEngine) {
    return;
  }
  pooledActiveUses = Math.max(0, pooledActiveUses - 1);
  if (pooledActiveUses > 0) {
    return;
  }
  clearPooledIdleTimer();
  pooledIdleTimer = setTimeout(() => {
    pooledIdleTimer = null;
    if (pooledActiveUses === 0) {
      destroyPdfProcessorEngine();
    }
  }, poolConfig.idleTtlMs);
  if (
    pooledIdleTimer &&
    typeof pooledIdleTimer === 'object' &&
    'unref' in pooledIdleTimer &&
    typeof pooledIdleTimer.unref === 'function'
  ) {
    pooledIdleTimer.unref();
  }
}

/**
 * Immediately cancels any pending idle TTL timer and destroys the shared PDF processor engine.
 */
export function destroyPdfProcessorEngine(): void {
  clearPooledIdleTimer();
  const engine = pooledEngine;
  pooledEngine = null;
  pooledActiveUses = 0;
  if (engine) {
    poolConfig.destroyEngine(engine);
  }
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

function blendOverWhite(channel: number, alpha: number): number {
  if (alpha >= 255) return channel;
  if (alpha <= 0) return 255;
  return (channel * alpha + 255 * (255 - alpha)) / 255;
}

/**
 * Checks whether a raw straight-RGBA raster contains meaningful visual variation
 * relative to its top-left corner pixel (composited over white for alpha parity
 * with a white cover canvas), avoiding GPU `getImageData()` readback entirely.
 */
export function hasMeaningfulVisualContentInRgba(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride = width * 4,
): boolean {
  if (width <= 0 || height <= 0 || stride < width * 4 || data.length === 0) {
    return false;
  }

  const baseA = data.length >= 4 ? (data[3] ?? 255) : 255;
  const baseR = blendOverWhite(data[0] ?? 255, baseA);
  const baseG = blendOverWhite(data[1] ?? 255, baseA);
  const baseB = blendOverWhite(data[2] ?? 255, baseA);

  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 32));
  let totalSamples = 0;
  let differing = 0;

  for (let y = 0; y < height; y += stepY) {
    const rowOffset = y * stride;
    for (let x = 0; x < width; x += stepX) {
      const idx = rowOffset + x * 4;
      const a = idx + 3 < data.length ? (data[idx + 3] ?? 255) : 255;
      const r =
        idx < data.length ? blendOverWhite(data[idx] ?? 255, a) : baseR;
      const g =
        idx + 1 < data.length ? blendOverWhite(data[idx + 1] ?? 255, a) : baseG;
      const b =
        idx + 2 < data.length ? blendOverWhite(data[idx + 2] ?? 255, a) : baseB;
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

function compositeRowOverWhite(
  srcBytes: Uint8ClampedArray,
  srcRowStart: number,
  dstBytes: Uint8ClampedArray,
  dstRowStart: number,
  rowBytes: number,
): void {
  for (let offset = 0; offset < rowBytes; offset += 4) {
    const si = srcRowStart + offset;
    const di = dstRowStart + offset;
    const a = srcBytes[si + 3] ?? 255;
    if (a === 255) {
      dstBytes[di] = srcBytes[si] ?? 255;
      dstBytes[di + 1] = srcBytes[si + 1] ?? 255;
      dstBytes[di + 2] = srcBytes[si + 2] ?? 255;
      dstBytes[di + 3] = 255;
    } else if (a === 0) {
      dstBytes[di] = 255;
      dstBytes[di + 1] = 255;
      dstBytes[di + 2] = 255;
      dstBytes[di + 3] = 255;
    } else {
      const inv = 255 - a;
      dstBytes[di] = ((srcBytes[si] ?? 255) * a + 255 * inv) / 255;
      dstBytes[di + 1] = ((srcBytes[si + 1] ?? 255) * a + 255 * inv) / 255;
      dstBytes[di + 2] = ((srcBytes[si + 2] ?? 255) * a + 255 * inv) / 255;
      dstBytes[di + 3] = 255;
    }
  }
}

function drawRasterToWhiteCanvas(
  raster: { width: number; height: number; stride: number; data: ArrayBuffer },
  srcBytes: Uint8ClampedArray,
  targetCanvas: HTMLCanvasElement,
): boolean {
  if (
    !Number.isInteger(raster.width) ||
    !Number.isInteger(raster.height) ||
    !Number.isInteger(raster.stride) ||
    raster.width <= 0 ||
    raster.height <= 0 ||
    raster.width > MAX_RASTER_COVER_DIMENSION ||
    raster.height > MAX_RASTER_COVER_DIMENSION ||
    raster.width * raster.height > MAX_RASTER_COVER_PIXELS
  ) {
    return false;
  }

  const targetWidth = Math.max(1, Math.min(COVER_TARGET_WIDTH, raster.width));
  const targetHeight = Math.max(1, Math.min(COVER_MAX_HEIGHT, raster.height));
  const rowBytes = raster.width * 4;
  if (raster.stride < rowBytes) {
    return false;
  }
  const expectedBytes = (raster.height - 1) * raster.stride + rowBytes;
  if (srcBytes.byteLength < expectedBytes) {
    return false;
  }

  // Fast path: raster already fits cover bounds, so composite directly onto the target
  // canvas ImageData with zero intermediate canvas allocation and zero drawImage copy.
  if (raster.width === targetWidth && raster.height === targetHeight) {
    targetCanvas.width = targetWidth;
    targetCanvas.height = targetHeight;
    const dstCtx = targetCanvas.getContext('2d');
    if (!dstCtx) {
      return false;
    }
    const imgData = dstCtx.createImageData(targetWidth, targetHeight);
    for (let y = 0; y < raster.height; y += 1) {
      compositeRowOverWhite(
        srcBytes,
        y * raster.stride,
        imgData.data,
        y * rowBytes,
        rowBytes,
      );
    }
    dstCtx.putImageData(imgData, 0, 0);
    return true;
  }

  // Fallback downscale path when PDFium returns a raster larger than the cover bounds.
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = raster.width;
  srcCanvas.height = raster.height;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) {
    return false;
  }

  try {
    const imgData = srcCtx.createImageData(raster.width, raster.height);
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

    targetCanvas.width = targetWidth;
    targetCanvas.height = targetHeight;
    const dstCtx = targetCanvas.getContext('2d');
    if (!dstCtx) {
      return false;
    }
    dstCtx.fillStyle = '#ffffff';
    dstCtx.fillRect(0, 0, targetWidth, targetHeight);
    dstCtx.drawImage(srcCanvas, 0, 0, targetWidth, targetHeight);
    return true;
  } finally {
    srcCanvas.width = 0;
    srcCanvas.height = 0;
  }
}

type OpenedPdfDoc = Awaited<ReturnType<LocalEngine['open']>>;
type PdfPageList = Awaited<ReturnType<OpenedPdfDoc['pages']['list']>>;

async function extractCoverFromOpenDoc(
  doc: OpenedPdfDoc,
  firstPage: PdfPageList['pages'][number] | undefined,
  reusableCanvas?: HTMLCanvasElement,
): Promise<Uint8Array | null> {
  if (
    !firstPage ||
    !Number.isFinite(firstPage.size.width) ||
    !Number.isFinite(firstPage.size.height) ||
    firstPage.size.width <= 0 ||
    firstPage.size.height <= 0
  ) {
    return null;
  }

  const scale = Math.min(
    2.5,
    COVER_TARGET_WIDTH / firstPage.size.width,
    COVER_MAX_HEIGHT / firstPage.size.height,
  );
  const renderWidth = Math.max(
    1,
    Math.min(COVER_TARGET_WIDTH, Math.round(firstPage.size.width * scale)),
  );
  const renderTask = doc.page(firstPage.ref).render.raw({
    viewport: { kind: 'width', width: renderWidth },
    includeAnnotations: false,
    includeFormFields: false,
    maxOutputPixels: COVER_TARGET_WIDTH * COVER_MAX_HEIGHT * 2,
  });

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  let ownedCanvas: HTMLCanvasElement | null = null;
  try {
    const raster = await Promise.race([
      renderTask,
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => {
          renderTask.abort();
          reject(new Error('Tiempo agotado renderizando portada PDF.'));
        }, PDF_COVER_RENDER_TIMEOUT_MS);
      }),
    ]);

    const srcBytes = new Uint8ClampedArray(raster.data);
    if (
      !hasMeaningfulVisualContentInRgba(
        srcBytes,
        raster.width,
        raster.height,
        raster.stride,
      )
    ) {
      return null;
    }

    const targetCanvas = reusableCanvas ?? document.createElement('canvas');
    if (!reusableCanvas) {
      ownedCanvas = targetCanvas;
    }
    if (drawRasterToWhiteCanvas(raster, srcBytes, targetCanvas)) {
      return await canvasToWebpBytes(targetCanvas);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
    if (ownedCanvas) {
      ownedCanvas.width = 0;
      ownedCanvas.height = 0;
    }
  }
}

async function extractTextFromOpenDoc(
  doc: OpenedPdfDoc,
  pageList: PdfPageList,
  options?: ExtractBookTextOptions,
): Promise<{ sections: BookContentSectionInput[]; truncated: boolean }> {
  const sections: BookContentSectionInput[] = [];
  const total = Math.min(pageList.pages.length, MAX_INDEX_SECTIONS);
  let truncated = pageList.pages.length > MAX_INDEX_SECTIONS;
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
        truncated = true;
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

  return { sections, truncated };
}

/**
 * Single-pass PDF import processor: opens the document ONCE on the shared pooled
 * EmbedPDF engine to extract metadata, page-1 WebP cover (with raw RGBA blank check),
 * and bounded full-text FTS5 sections from the same document handle.
 */
export async function processPdfForImport(
  pdfBytes: Uint8Array,
  options?: ProcessPdfForImportOptions,
): Promise<ProcessPdfForImportResult> {
  if (options?.signal?.aborted) {
    throw new DOMException('Indexación cancelada', 'AbortError');
  }

  const borrowFromPool = !options?.engine;
  const engine = options?.engine ?? acquirePooledPdfEngine();
  const shouldExtractText = options?.extractText !== false;

  let doc: OpenedPdfDoc | null = null;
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

    const coverWebpBytes = await extractCoverFromOpenDoc(
      doc,
      pageList.pages[0],
      options?.canvas,
    );

    let sections: BookContentSectionInput[] = [];
    let truncated = false;
    let textExtractionError: string | null = null;

    if (shouldExtractText) {
      try {
        const extractedText = await extractTextFromOpenDoc(
          doc,
          pageList,
          options,
        );
        sections = extractedText.sections;
        truncated = extractedText.truncated;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
        textExtractionError =
          err instanceof Error && err.message
            ? err.message
            : 'No se pudo extraer texto legible del PDF.';
      }
    }

    return {
      title,
      author,
      publicationYear: null,
      pageCount: pageList.pageCount,
      coverWebpBytes,
      sections,
      truncated,
      textExtractionError,
    };
  } finally {
    if (doc) {
      await doc.close().catch(() => {});
    }
    if (borrowFromPool) {
      releasePooledPdfEngine(engine);
    }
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
  const result = await processPdfForImport(pdfBytes, {
    ...options,
    extractText: false,
  });
  return {
    title: result.title,
    author: result.author,
    publicationYear: result.publicationYear,
    pageCount: result.pageCount,
    coverWebpBytes: result.coverWebpBytes,
  };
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

  const borrowFromPool = !options?.engine;
  const engine = options?.engine ?? acquirePooledPdfEngine();
  let doc: OpenedPdfDoc | null = null;

  try {
    doc = await engine.open({
      kind: 'bytes',
      bytes: options?.transferData ? pdfBytes : pdfBytes.slice(),
    });
    const pageList = await doc.pages.list();
    const { sections } = await extractTextFromOpenDoc(doc, pageList, options);
    return sections;
  } finally {
    if (doc) {
      await doc.close().catch(() => {});
    }
    if (borrowFromPool) {
      releasePooledPdfEngine(engine);
    }
  }
}
