export const COVER_TARGET_WIDTH = 640;
export const COVER_MAX_HEIGHT = 1280;
export const COVER_WEBP_QUALITY = 0.9;
const MAX_RASTER_COVER_BYTES = 15 * 1024 * 1024;
const MAX_RASTER_COVER_PIXELS = 25_000_000;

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
 * pixel dimensions, downscales cleanly via 2x halving, and re-encodes as WebP.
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
