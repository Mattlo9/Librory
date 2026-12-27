export const COVER_TARGET_WIDTH = 480;
export const COVER_MAX_HEIGHT = 720;
export const NORMALIZED_COVER_WIDTH = 480;
export const NORMALIZED_COVER_HEIGHT = 720;
export const COVER_WEBP_QUALITY = 0.84;
const SMART_FILL_MIN_RATIO = 0.56;
const SMART_FILL_MAX_RATIO = 0.82;
const MAX_RASTER_COVER_BYTES = 15 * 1024 * 1024;
const MAX_RASTER_COVER_PIXELS = 25_000_000;

export type CoverEditorFitMode = 'fill' | 'contain';
export type CoverBackdropMode = 'blur' | 'solid';

export interface NormalizedCoverComposeOptions {
  fitMode: CoverEditorFitMode;
  backdropMode: CoverBackdropMode;
  backdropColor: string;
  zoom: number;
  offsetX: number;
  offsetY: number;
}

export interface CoverDrawRect {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function isNearStandardCoverRatio(
  sourceWidth: number,
  sourceHeight: number,
): boolean {
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0
  ) {
    return true;
  }
  const ratio = sourceWidth / sourceHeight;
  return ratio >= SMART_FILL_MIN_RATIO && ratio <= SMART_FILL_MAX_RATIO;
}

/**
 * Pure geometry helper computing the draw rectangle for an image inside a target frame
 * under either 'fill' (crop-to-cover) or 'contain' (letterbox/backdrop) mode with zoom and pan.
 */
export function computeCoverDrawRect(
  sourceWidth: number,
  sourceHeight: number,
  frameWidth: number,
  frameHeight: number,
  options: Pick<
    NormalizedCoverComposeOptions,
    'fitMode' | 'zoom' | 'offsetX' | 'offsetY'
  >,
): CoverDrawRect {
  const safeSrcW = Math.max(1, sourceWidth);
  const safeSrcH = Math.max(1, sourceHeight);
  const safeFrameW = Math.max(1, frameWidth);
  const safeFrameH = Math.max(1, frameHeight);
  const zoom = clamp(options.zoom, 1, 3);
  const offsetX = clamp(options.offsetX, -1, 1);
  const offsetY = clamp(options.offsetY, -1, 1);

  const baseScale =
    options.fitMode === 'fill'
      ? Math.max(safeFrameW / safeSrcW, safeFrameH / safeSrcH)
      : Math.min(safeFrameW / safeSrcW, safeFrameH / safeSrcH);
  const scale = baseScale * zoom;
  const width = safeSrcW * scale;
  const height = safeSrcH * scale;
  const maxShiftX =
    options.fitMode === 'fill'
      ? Math.max(0, (width - safeFrameW) / 2)
      : Math.abs(width - safeFrameW) / 2;
  const maxShiftY =
    options.fitMode === 'fill'
      ? Math.max(0, (height - safeFrameH) / 2)
      : Math.abs(height - safeFrameH) / 2;

  return {
    x: (safeFrameW - width) / 2 + offsetX * maxShiftX,
    y: (safeFrameH - height) / 2 + offsetY * maxShiftY,
    width,
    height,
    scale,
  };
}

/**
 * Renders the blurred backdrop layer into its own cacheable canvas so interactive
 * drag/pan redraws never re-execute Canvas 2D Gaussian blur filters on every frame.
 */
export function renderCoverBackdropCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  options: Pick<NormalizedCoverComposeOptions, 'fitMode' | 'backdropMode' | 'backdropColor'>,
  targetWidth: number,
  targetHeight: number,
  existingCanvas?: HTMLCanvasElement | null,
): HTMLCanvasElement | null {
  const safeTargetW = Math.max(1, Math.round(targetWidth));
  const safeTargetH = Math.max(1, Math.round(targetHeight));
  const canvas = existingCanvas ?? document.createElement('canvas');
  if (canvas.width !== safeTargetW) canvas.width = safeTargetW;
  if (canvas.height !== safeTargetH) canvas.height = safeTargetH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.save();
  ctx.clearRect(0, 0, safeTargetW, safeTargetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (options.fitMode === 'contain') {
    if (options.backdropMode === 'solid') {
      ctx.fillStyle = options.backdropColor || '#18181b';
      ctx.fillRect(0, 0, safeTargetW, safeTargetH);
    } else {
      const bgScale = Math.max(
        safeTargetW / Math.max(1, sourceWidth),
        safeTargetH / Math.max(1, sourceHeight),
      );
      const overscan = 1.18;
      const bgW = sourceWidth * bgScale * overscan;
      const bgH = sourceHeight * bgScale * overscan;
      const bgX = (safeTargetW - bgW) / 2;
      const bgY = (safeTargetH - bgH) / 2;
      const blurPx = Math.max(8, Math.round((safeTargetW / 640) * 26));

      ctx.fillStyle = '#09090b';
      ctx.fillRect(0, 0, safeTargetW, safeTargetH);
      ctx.save();
      ctx.filter = `blur(${blurPx}px) brightness(0.68) saturate(1.12)`;
      ctx.drawImage(source, bgX, bgY, bgW, bgH);
      ctx.restore();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
      ctx.fillRect(0, 0, safeTargetW, safeTargetH);
    }
  } else {
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, safeTargetW, safeTargetH);
  }

  ctx.restore();
  return canvas;
}

/**
 * Renders a normalized 2:3 cover canvas (480x720 by default) shared between the live
 * interactive editor preview and final WebP export so preview and output match 1:1.
 */
export function renderNormalizedCoverCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  options: NormalizedCoverComposeOptions,
  targetWidth = NORMALIZED_COVER_WIDTH,
  targetHeight = NORMALIZED_COVER_HEIGHT,
  existingCanvas?: HTMLCanvasElement | null,
): HTMLCanvasElement | null {
  const safeTargetW = Math.max(1, Math.round(targetWidth));
  const safeTargetH = Math.max(1, Math.round(targetHeight));
  const canvas = existingCanvas ?? document.createElement('canvas');
  if (canvas.width !== safeTargetW) canvas.width = safeTargetW;
  if (canvas.height !== safeTargetH) canvas.height = safeTargetH;

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const backdrop = renderCoverBackdropCanvas(
    source,
    sourceWidth,
    sourceHeight,
    options,
    safeTargetW,
    safeTargetH,
  );
  if (!backdrop) return null;

  const drawRect = computeCoverDrawRect(
    sourceWidth,
    sourceHeight,
    safeTargetW,
    safeTargetH,
    options,
  );

  ctx.save();
  ctx.clearRect(0, 0, safeTargetW, safeTargetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(backdrop, 0, 0, safeTargetW, safeTargetH);
  backdrop.width = 0;
  backdrop.height = 0;

  let scaledSource: HTMLCanvasElement | null = null;
  try {
    const needsHalving =
      sourceWidth > drawRect.width * 1.9 && sourceHeight > drawRect.height * 1.9;
    if (needsHalving) {
      scaledSource = drawImageHighQuality(
        source,
        sourceWidth,
        sourceHeight,
        Math.max(1, Math.round(drawRect.width)),
        Math.max(1, Math.round(drawRect.height)),
      );
    }

    if (options.fitMode === 'contain') {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = Math.max(6, Math.round((safeTargetW / 640) * 22));
      ctx.shadowOffsetY = Math.max(2, Math.round((safeTargetW / 640) * 8));
      ctx.drawImage(
        scaledSource ?? source,
        drawRect.x,
        drawRect.y,
        drawRect.width,
        drawRect.height,
      );
      ctx.restore();
    } else {
      ctx.drawImage(
        scaledSource ?? source,
        drawRect.x,
        drawRect.y,
        drawRect.width,
        drawRect.height,
      );
    }
  } finally {
    if (scaledSource) {
      scaledSource.width = 0;
      scaledSource.height = 0;
    }
    ctx.restore();
  }

  return canvas;
}

/**
 * Decodes raster image bytes and composes them into an exact 480x720 (2:3) WebP cover.
 */
export async function encodeNormalizedCoverToWebp(
  imageBytes: Uint8Array,
  options: NormalizedCoverComposeOptions,
): Promise<Uint8Array | null> {
  if (
    imageBytes.byteLength === 0 ||
    imageBytes.byteLength > MAX_RASTER_COVER_BYTES
  ) {
    return null;
  }

  const blob = new Blob([imageBytes as Uint8Array<ArrayBuffer>]);
  let bitmap: ImageBitmap | null = null;
  let canvas: HTMLCanvasElement | null = null;

  try {
    bitmap = await createImageBitmap(blob);
    if (
      bitmap.width === 0 ||
      bitmap.height === 0 ||
      bitmap.width * bitmap.height > MAX_RASTER_COVER_PIXELS
    ) {
      return null;
    }

    canvas = renderNormalizedCoverCanvas(
      bitmap,
      bitmap.width,
      bitmap.height,
      options,
      NORMALIZED_COVER_WIDTH,
      NORMALIZED_COVER_HEIGHT,
    );
    if (!canvas) return null;

    return await canvasToWebpBytes(canvas);
  } catch {
    return null;
  } finally {
    bitmap?.close();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

/**
 * Downscales an image source to target dimensions using progressive 2x halving passes
 * with high-quality smoothing to prevent Canvas 2D single-pass blur and aliasing.
 */
export function drawImageHighQuality(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
): HTMLCanvasElement | null {
  const safeTargetW = Math.max(1, Math.round(targetWidth));
  const safeTargetH = Math.max(1, Math.round(targetHeight));

  let currentSource: CanvasImageSource = source;
  let currentW = Math.max(1, Math.round(sourceWidth));
  let currentH = Math.max(1, Math.round(sourceHeight));
  const intermediateCanvases: HTMLCanvasElement[] = [];

  try {
    while (currentW * 0.5 > safeTargetW && currentH * 0.5 > safeTargetH) {
      const nextW = Math.max(safeTargetW, Math.round(currentW * 0.5));
      const nextH = Math.max(safeTargetH, Math.round(currentH * 0.5));
      const stepCanvas = document.createElement('canvas');
      stepCanvas.width = nextW;
      stepCanvas.height = nextH;
      const stepCtx = stepCanvas.getContext('2d');
      if (!stepCtx) {
        return null;
      }
      stepCtx.imageSmoothingEnabled = true;
      stepCtx.imageSmoothingQuality = 'high';
      stepCtx.drawImage(currentSource, 0, 0, nextW, nextH);
      intermediateCanvases.push(stepCanvas);
      currentSource = stepCanvas;
      currentW = nextW;
      currentH = nextH;
    }

    const outCanvas = document.createElement('canvas');
    outCanvas.width = safeTargetW;
    outCanvas.height = safeTargetH;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) {
      return null;
    }
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = 'high';
    outCtx.drawImage(currentSource, 0, 0, safeTargetW, safeTargetH);
    return outCanvas;
  } finally {
    for (const c of intermediateCanvases) {
      c.width = 0;
      c.height = 0;
    }
  }
}

/**
 * Encodes an HTMLCanvasElement into WebP bytes without Base64 conversion.
 */
export async function canvasToWebpBytes(
  canvas: HTMLCanvasElement,
  quality = COVER_WEBP_QUALITY,
): Promise<Uint8Array | null> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((result) => resolve(result), 'image/webp', quality);
  });

  if (!blob || blob.size === 0) {
    return null;
  }

  const buffer = await blob.arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Decodes an untrusted raster image buffer (JPEG/PNG/WebP/GIF/AVIF/BMP), bounds its
 * pixel dimensions, downscales cleanly via 2x halving, pre-bakes a blurred backdrop
 * for non-2:3 covers, and re-encodes as WebP (480x720 max, q=0.84).
 */
export async function encodeRasterBytesToWebp(
  imageBytes: Uint8Array,
): Promise<Uint8Array | null> {
  if (
    imageBytes.byteLength === 0 ||
    imageBytes.byteLength > MAX_RASTER_COVER_BYTES
  ) {
    return null;
  }

  const blob = new Blob([imageBytes as Uint8Array<ArrayBuffer>]);
  let bitmap: ImageBitmap | null = null;
  let canvas: HTMLCanvasElement | null = null;

  try {
    bitmap = await createImageBitmap(blob);
    if (
      bitmap.width === 0 ||
      bitmap.height === 0 ||
      bitmap.width * bitmap.height > MAX_RASTER_COVER_PIXELS
    ) {
      return null;
    }

    if (!isNearStandardCoverRatio(bitmap.width, bitmap.height)) {
      canvas = renderNormalizedCoverCanvas(
        bitmap,
        bitmap.width,
        bitmap.height,
        {
          fitMode: 'contain',
          backdropMode: 'blur',
          backdropColor: '#18181b',
          zoom: 1,
          offsetX: 0,
          offsetY: 0,
        },
        NORMALIZED_COVER_WIDTH,
        NORMALIZED_COVER_HEIGHT,
      );
      if (!canvas) return null;
      return await canvasToWebpBytes(canvas);
    }

    const scale = Math.min(
      1,
      COVER_TARGET_WIDTH / bitmap.width,
      COVER_MAX_HEIGHT / bitmap.height,
    );
    const targetWidth = Math.max(
      1,
      Math.min(COVER_TARGET_WIDTH, Math.round(bitmap.width * scale)),
    );
    const targetHeight = Math.max(
      1,
      Math.min(COVER_MAX_HEIGHT, Math.round(bitmap.height * scale)),
    );

    canvas = drawImageHighQuality(
      bitmap,
      bitmap.width,
      bitmap.height,
      targetWidth,
      targetHeight,
    );
    if (!canvas) return null;

    return await canvasToWebpBytes(canvas);
  } catch {
    return null;
  } finally {
    bitmap?.close();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}
