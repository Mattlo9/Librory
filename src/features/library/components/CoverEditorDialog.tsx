import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ClipboardPaste,
  Eye,
  EyeOff,
  ImageDown,
  ImagePlus,
  Loader2,
  Move,
  Palette,
  RotateCcw,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Button } from '@/components/ui/button';
import { resolveSmartCoverFit } from '@/components/ui/cover-image';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Slider } from '@/components/ui/slider';
import { TypographicCover } from '@/components/ui/typographic-cover';
import { useAssetUrl } from '@/features/library/hooks/useAssetUrl';
import {
  useApplyItemCoverPreset,
  useSaveCustomItemCover,
} from '@/features/library/hooks/useLibraryMutations';
import { useItemDetail } from '@/features/library/hooks/useLibraryQueries';
import { isTauriRuntime } from '@/ipc/client';
import {
  buildEffectiveCoverPalette,
  formatCoverPreset,
  getCoverPresetStyle,
  resolveCoverPreset,
  type CoverPresetAlign,
  type CoverPresetFont,
  type CoverPresetPalette,
  type CoverPresetPattern,
  type CoverPresetStyle,
  type CoverPresetTitleSize,
} from '@/lib/coverPresets';
import {
  COVER_PRESET_ALIGNS,
  COVER_PRESET_FONTS,
  COVER_PRESET_PALETTES,
  COVER_PRESET_PATTERNS,
  COVER_PRESET_SIZES,
  COVER_PRESET_STYLES,
  FEATURED_COVER_PRESETS,
  type FeaturedCoverPreset,
} from '@/lib/coverPresetsCatalog';
import {
  canvasToWebpBytes,
  computeCoverDrawRect,
  drawImageHighQuality,
  NORMALIZED_COVER_HEIGHT,
  NORMALIZED_COVER_WIDTH,
  renderCoverBackdropCanvas,
  renderNormalizedCoverCanvas,
  type CoverBackdropMode,
  type CoverEditorFitMode,
} from '@/lib/imageEncoding';
import { isSafeStoredBookPath } from '@/lib/validation';
import { cn } from '@/lib/utils';
import {
  pickCoverImageBytes,
  readDroppedCoverImageBytes,
  readStoredCoverBytes,
  subscribeToFileDrops,
} from '@/services/fileService';
import type { LibraryItemWithRelations } from '@/types/domain';

interface CoverEditorDialogProps {
  itemId: string | null;
  onClose: () => void;
}

type EditorTab = 'image' | 'template';

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const SUPPORTED_IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;
const SUPPORTED_IMAGE_MIME_RE = /^image\/(png|jpe?g|webp)$/i;

const BACKDROP_SWATCHES = [
  '#09090b',
  '#18181b',
  '#1e293b',
  '#142620',
  '#2d151b',
  '#241e14',
  '#f2eee6',
  '#ffffff',
] as const;

const PREVIEW_CANVAS_W = 320;
const PREVIEW_CANVAS_H = 480;

const FeaturedPresetThumb = memo(function FeaturedPresetThumb({
  featured,
  active,
  id,
  title,
  author,
  type,
  fileFormat,
  onSelect,
}: {
  featured: FeaturedCoverPreset;
  active: boolean;
  id: string;
  title: string;
  author: string;
  type: LibraryItemWithRelations['type'];
  fileFormat: LibraryItemWithRelations['file_format'];
  onSelect: (preset: FeaturedCoverPreset) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Diseño destacado ${featured.label}`}
      aria-pressed={active}
      onClick={() => onSelect(featured)}
      className={cn(
        'group flex min-w-0 flex-col items-center gap-1 rounded-lg border p-1.5 transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring',
        active
          ? 'border-accent-brand bg-accent-brand/10 ring-1 ring-accent-brand/40'
          : 'border-border/80 bg-secondary/20 hover:border-border hover:bg-secondary/50',
      )}
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-[5px] shadow-xs">
        <TypographicCover
          id={id}
          title={title}
          author={author}
          type={type}
          fileFormat={fileFormat}
          coverPreset={featured.presetKey}
          className="rounded-none"
        />
      </div>
      <span
        className={cn(
          'w-full truncate text-center text-[10.5px]',
          active
            ? 'font-medium text-foreground'
            : 'text-muted-foreground group-hover:text-foreground',
        )}
      >
        {featured.label}
      </span>
    </button>
  );
});

function clampOffset(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(-1, value));
}

function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(3, Math.max(1, value));
}

function CoverEditorBody({
  item,
  onClose,
}: {
  item: LibraryItemWithRelations;
  onClose: () => void;
}) {
  const saveCustomCover = useSaveCustomItemCover();
  const applyPreset = useApplyItemCoverPreset();
  const existingCoverAssetUrl = useAssetUrl(item.cover_path);

  const initialResolvedPreset = useMemo(
    () => resolveCoverPreset(item.cover_preset),
    [item.cover_preset],
  );

  const [activeTab, setActiveTab] = useState<EditorTab>(() =>
    !item.cover_path && item.cover_preset ? 'template' : 'image',
  );

  // Image editor state (pan offsets live in refs to keep drag at 60 FPS with zero React re-renders)
  const [sourceBitmap, setSourceBitmap] = useState<ImageBitmap | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [fitMode, setFitMode] = useState<CoverEditorFitMode>('fill');
  const [backdropMode, setBackdropMode] = useState<CoverBackdropMode>('blur');
  const [backdropColor, setBackdropColor] = useState('#18181b');
  const [zoom, setZoom] = useState(1);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isDraggingPan, setIsDraggingPan] = useState(false);
  const [imageDirty, setImageDirty] = useState(false);

  // Template editor state
  const [useAutoTemplate, setUseAutoTemplate] = useState(
    () => !initialResolvedPreset,
  );
  const [selectedStyle, setSelectedStyle] = useState<CoverPresetStyle>(
    () => initialResolvedPreset?.style ?? 'collage',
  );
  const [selectedPalette, setSelectedPalette] = useState<CoverPresetPalette>(
    () => initialResolvedPreset?.palette ?? 'sand',
  );
  const [selectedFont, setSelectedFont] = useState<CoverPresetFont>(
    () =>
      initialResolvedPreset?.font ??
      getCoverPresetStyle(initialResolvedPreset?.style ?? 'collage').defaultFont,
  );
  const [selectedSize, setSelectedSize] = useState<CoverPresetTitleSize>(
    () => initialResolvedPreset?.size ?? 'md',
  );
  const [selectedAlign, setSelectedAlign] = useState<CoverPresetAlign>(
    () =>
      initialResolvedPreset?.align ??
      getCoverPresetStyle(initialResolvedPreset?.style ?? 'collage').defaultAlign,
  );
  const [selectedPattern, setSelectedPattern] = useState<CoverPresetPattern>(
    () =>
      initialResolvedPreset?.pattern ??
      getCoverPresetStyle(initialResolvedPreset?.style ?? 'collage').defaultPattern,
  );
  const [customBg, setCustomBg] = useState<string | null>(
    () => initialResolvedPreset?.bg ?? null,
  );
  const [customAccent, setCustomAccent] = useState<string | null>(
    () => initialResolvedPreset?.accent ?? null,
  );
  const [showAuthor, setShowAuthor] = useState<boolean>(
    () => initialResolvedPreset?.showAuthor ?? true,
  );
  const [showBadge, setShowBadge] = useState<boolean>(
    () => initialResolvedPreset?.showBadge ?? true,
  );

  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewFrameRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bitmapRef = useRef<ImageBitmap | null>(null);
  const loadTokenRef = useRef(0);
  const offsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const panRafRef = useRef<number | null>(null);
  const backdropCacheRef = useRef<{
    key: string;
    canvas: HTMLCanvasElement;
  } | null>(null);
  const fgCacheRef = useRef<{
    key: string;
    canvas: HTMLCanvasElement | null;
    width: number;
    height: number;
  } | null>(null);
  const latestPreviewConfigRef = useRef({
    fitMode,
    backdropMode,
    backdropColor,
    zoom,
  });
  latestPreviewConfigRef.current = { fitMode, backdropMode, backdropColor, zoom };
  const panStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startOffsetX: number;
    startOffsetY: number;
  } | null>(null);

  const hasLocalBookFile = isSafeStoredBookPath(item.file_path);

  const releaseCanvasCaches = useCallback(() => {
    if (backdropCacheRef.current) {
      backdropCacheRef.current.canvas.width = 0;
      backdropCacheRef.current.canvas.height = 0;
      backdropCacheRef.current = null;
    }
    if (fgCacheRef.current?.canvas) {
      fgCacheRef.current.canvas.width = 0;
      fgCacheRef.current.canvas.height = 0;
    }
    fgCacheRef.current = null;
  }, []);

  const replaceBitmap = useCallback(
    (next: ImageBitmap | null) => {
      const previous = bitmapRef.current;
      bitmapRef.current = next;
      releaseCanvasCaches();
      setSourceBitmap(next);
      if (previous && previous !== next) {
        previous.close();
      }
    },
    [releaseCanvasCaches],
  );

  const drawPreviewFrame = useCallback(() => {
    const bitmap = bitmapRef.current;
    const canvas = canvasRef.current;
    if (!bitmap || !canvas) return;

    if (canvas.width !== PREVIEW_CANVAS_W) canvas.width = PREVIEW_CANVAS_W;
    if (canvas.height !== PREVIEW_CANVAS_H) canvas.height = PREVIEW_CANVAS_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cfg = latestPreviewConfigRef.current;
    const backdropKey = `${bitmap.width}x${bitmap.height}|${cfg.fitMode}|${cfg.backdropMode}|${cfg.backdropColor}`;
    let backdropCanvas = backdropCacheRef.current?.canvas ?? null;
    if (backdropCacheRef.current?.key !== backdropKey || !backdropCanvas) {
      const rendered = renderCoverBackdropCanvas(
        bitmap,
        bitmap.width,
        bitmap.height,
        {
          fitMode: cfg.fitMode,
          backdropMode: cfg.backdropMode,
          backdropColor: cfg.backdropColor,
        },
        PREVIEW_CANVAS_W,
        PREVIEW_CANVAS_H,
        backdropCanvas,
      );
      if (!rendered) return;
      backdropCanvas = rendered;
      backdropCacheRef.current = { key: backdropKey, canvas: rendered };
    }

    const drawRect = computeCoverDrawRect(
      bitmap.width,
      bitmap.height,
      PREVIEW_CANVAS_W,
      PREVIEW_CANVAS_H,
      {
        fitMode: cfg.fitMode,
        zoom: cfg.zoom,
        offsetX: offsetRef.current.x,
        offsetY: offsetRef.current.y,
      },
    );

    const targetFgW = Math.max(1, Math.round(drawRect.width));
    const targetFgH = Math.max(1, Math.round(drawRect.height));
    const fgKey = `${bitmap.width}x${bitmap.height}|${cfg.fitMode}|${cfg.zoom.toFixed(3)}|${targetFgW}x${targetFgH}`;
    let fgSource: CanvasImageSource = bitmap;
    if (fgCacheRef.current?.key !== fgKey) {
      if (fgCacheRef.current?.canvas) {
        fgCacheRef.current.canvas.width = 0;
        fgCacheRef.current.canvas.height = 0;
      }
      const needsHalving =
        bitmap.width > drawRect.width * 1.9 &&
        bitmap.height > drawRect.height * 1.9;
      const halved = needsHalving
        ? drawImageHighQuality(
            bitmap,
            bitmap.width,
            bitmap.height,
            targetFgW,
            targetFgH,
          )
        : null;
      fgCacheRef.current = {
        key: fgKey,
        canvas: halved,
        width: targetFgW,
        height: targetFgH,
      };
    }
    if (fgCacheRef.current?.canvas) {
      fgSource = fgCacheRef.current.canvas;
    }

    ctx.save();
    ctx.clearRect(0, 0, PREVIEW_CANVAS_W, PREVIEW_CANVAS_H);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(backdropCanvas, 0, 0, PREVIEW_CANVAS_W, PREVIEW_CANVAS_H);

    if (cfg.fitMode === 'contain') {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = Math.max(6, Math.round((PREVIEW_CANVAS_W / 640) * 22));
      ctx.shadowOffsetY = Math.max(2, Math.round((PREVIEW_CANVAS_W / 640) * 8));
      ctx.drawImage(fgSource, drawRect.x, drawRect.y, drawRect.width, drawRect.height);
      ctx.restore();
    } else {
      ctx.drawImage(fgSource, drawRect.x, drawRect.y, drawRect.width, drawRect.height);
    }
    ctx.restore();
  }, []);

  const schedulePreviewDraw = useCallback(() => {
    if (panRafRef.current !== null) return;
    panRafRef.current = window.requestAnimationFrame(() => {
      panRafRef.current = null;
      drawPreviewFrame();
    });
  }, [drawPreviewFrame]);

  useEffect(() => {
    return () => {
      loadTokenRef.current += 1;
      if (panRafRef.current !== null) {
        window.cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
      releaseCanvasCaches();
      bitmapRef.current?.close();
      bitmapRef.current = null;
    };
  }, [releaseCanvasCaches]);

  const loadImageBytes = useCallback(
    async (
      bytes: Uint8Array,
      { markDirty }: { markDirty: boolean },
    ): Promise<boolean> => {
      if (bytes.byteLength === 0) return false;
      if (bytes.byteLength > MAX_UPLOAD_BYTES) {
        setError('La imagen supera el tamaño máximo permitido (15 MB).');
        return false;
      }

      const token = loadTokenRef.current + 1;
      loadTokenRef.current = token;
      setImageLoading(true);
      setError(null);

      try {
        const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
        const bitmap = await createImageBitmap(blob);
        if (loadTokenRef.current !== token) {
          bitmap.close();
          return false;
        }
        if (
          bitmap.width <= 0 ||
          bitmap.height <= 0 ||
          bitmap.width * bitmap.height > 25_000_000
        ) {
          bitmap.close();
          setError('La imagen tiene dimensiones inválidas o demasiado grandes.');
          return false;
        }

        const smartFit = resolveSmartCoverFit(bitmap.width, bitmap.height);
        offsetRef.current = { x: 0, y: 0 };
        replaceBitmap(bitmap);
        setFitMode(smartFit === 'contain-blur' ? 'contain' : 'fill');
        setBackdropMode('blur');
        setZoom(1);
        setActiveTab('image');
        if (markDirty) {
          setImageDirty(true);
        }
        return true;
      } catch {
        if (loadTokenRef.current === token) {
          setError(
            'No se pudo decodificar la imagen. Usa un archivo PNG, JPG o WebP válido.',
          );
        }
        return false;
      } finally {
        if (loadTokenRef.current === token) {
          setImageLoading(false);
        }
      }
    },
    [replaceBitmap],
  );

  // Load current stored cover via assetUrl first, falling back to binary IPC.
  useEffect(() => {
    if (!item.cover_path || !isTauriRuntime()) return;
    let cancelled = false;
    setImageLoading(true);

    const loadExistingCover = async (): Promise<Uint8Array | null> => {
      if (existingCoverAssetUrl) {
        try {
          const response = await fetch(existingCoverAssetUrl);
          if (response.ok) {
            const buffer = await response.arrayBuffer();
            if (buffer.byteLength > 0) {
              return new Uint8Array(buffer);
            }
          }
        } catch {
          // Fall back to binary IPC if asset protocol fetch fails.
        }
      }
      return readStoredCoverBytes(item.cover_path!);
    };

    void loadExistingCover()
      .then((bytes) => {
        if (cancelled || !bytes) {
          if (!cancelled) setImageLoading(false);
          return;
        }
        return loadImageBytes(bytes, { markDirty: false });
      })
      .catch(() => {
        if (!cancelled) {
          setImageLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [existingCoverAssetUrl, item.cover_path, loadImageBytes]);

  // Render live 2:3 preview canvas whenever image or framing controls change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Re-draw cached backdrop + foreground whenever framing controls update.
  useEffect(() => {
    if (activeTab !== 'image' || !sourceBitmap || !canvasRef.current) return;
    drawPreviewFrame();
  }, [activeTab, backdropColor, backdropMode, drawPreviewFrame, fitMode, sourceBitmap, zoom]);

  // Mouse wheel zoom on the preview frame (non-passive to prevent dialog scroll).
  useEffect(() => {
    const el = previewFrameRef.current;
    if (!el || activeTab !== 'image' || !sourceBitmap) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const step = event.deltaY < 0 ? 0.1 : -0.1;
      setZoom((prev) => clampZoom(Math.round((prev + step) * 100) / 100));
      setImageDirty(true);
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [activeTab, sourceBitmap]);

  // Coordinate OS file drops via Tauri while this dialog is open.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void subscribeToFileDrops({
      onEnter: () => setIsDragOver(true),
      onLeave: () => setIsDragOver(false),
      onDrop: (paths) => {
        setIsDragOver(false);
        const targetPath = paths[0];
        if (!targetPath) return;
        if (!SUPPORTED_IMAGE_EXT_RE.test(targetPath)) {
          setError('Formato no soportado. Arrastra una imagen PNG, JPG o WebP.');
          return;
        }
        setError(null);
        void readDroppedCoverImageBytes(targetPath)
          .then((bytes) => {
            if (disposed || !bytes) return;
            return loadImageBytes(bytes, { markDirty: true });
          })
          .catch((err: unknown) => {
            if (!disposed) {
              setError(err instanceof Error ? err.message : String(err));
            }
          });
      },
    })
      .then((cleanup) => {
        if (disposed) {
          cleanup();
        } else {
          unlisten = cleanup;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadImageBytes]);

  // Support Ctrl+V clipboard image paste anywhere inside the open dialog.
  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const clipboardItems = event.clipboardData?.items;
      if (!clipboardItems) return;

      let imageFile: File | null = null;
      for (let i = 0; i < clipboardItems.length; i += 1) {
        const entry = clipboardItems[i];
        if (entry?.kind !== 'file') continue;
        if (entry.type.startsWith('image/')) {
          if (!SUPPORTED_IMAGE_MIME_RE.test(entry.type)) {
            setError(
              'Formato de imagen del portapapeles no compatible. Usa PNG, JPG o WebP.',
            );
            return;
          }
          imageFile = entry.getAsFile();
          break;
        }
      }
      if (!imageFile) return;

      event.preventDefault();
      void imageFile
        .arrayBuffer()
        .then((buf) => loadImageBytes(new Uint8Array(buf), { markDirty: true }))
        .catch(() => {
          setError('No se pudo leer la imagen desde el portapapeles.');
        });
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [loadImageBytes]);

  const handlePickImage = async () => {
    setError(null);
    if (isTauriRuntime()) {
      try {
        const bytes = await pickCoverImageBytes();
        if (bytes) {
          await loadImageBytes(bytes, { markDirty: true });
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleBrowserFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!SUPPORTED_IMAGE_MIME_RE.test(file.type)) {
      setError('Formato no soportado. Usa una imagen PNG, JPG o WebP.');
      return;
    }
    void file
      .arrayBuffer()
      .then((buf) => loadImageBytes(new Uint8Array(buf), { markDirty: true }))
      .catch(() => {
        setError('No se pudo leer el archivo seleccionado.');
      });
  };

  const handleDomDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setIsDragOver(true);
  };

  const handleDomDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setIsDragOver(false);
  };

  const handleDomDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.files || event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    setIsDragOver(false);
    const file = event.dataTransfer.files[0];
    if (!file) return;
    if (
      !SUPPORTED_IMAGE_MIME_RE.test(file.type) &&
      !SUPPORTED_IMAGE_EXT_RE.test(file.name)
    ) {
      setError('Formato no soportado. Arrastra una imagen PNG, JPG o WebP.');
      return;
    }
    void file
      .arrayBuffer()
      .then((buf) => loadImageBytes(new Uint8Array(buf), { markDirty: true }))
      .catch(() => {
        setError('No se pudo leer la imagen arrastrada.');
      });
  };

  const handleExtractFromBook = async () => {
    if (!hasLocalBookFile || extracting) return;
    setExtracting(true);
    setError(null);
    try {
      const { extractCoverBytesFromBookFile } = await import(
        '@/services/importService'
      );
      const bytes = await extractCoverBytesFromBookFile(item);
      if (!bytes) {
        setError('Este archivo no incluye una imagen de portada extraíble.');
        return;
      }
      await loadImageBytes(bytes, { markDirty: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExtracting(false);
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!sourceBitmap) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    panStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffsetX: offsetRef.current.x,
      startOffsetY: offsetRef.current.y,
    };
    setIsDraggingPan(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== event.pointerId || !sourceBitmap) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const currentRect = computeCoverDrawRect(
      sourceBitmap.width,
      sourceBitmap.height,
      rect.width,
      rect.height,
      { fitMode, zoom, offsetX: 0, offsetY: 0 },
    );
    const maxShiftX =
      fitMode === 'fill'
        ? Math.max(0, (currentRect.width - rect.width) / 2)
        : Math.abs(currentRect.width - rect.width) / 2;
    const maxShiftY =
      fitMode === 'fill'
        ? Math.max(0, (currentRect.height - rect.height) / 2)
        : Math.abs(currentRect.height - rect.height) / 2;

    const dx = event.clientX - pan.startX;
    const dy = event.clientY - pan.startY;
    let moved = false;
    if (maxShiftX > 0.5) {
      offsetRef.current.x = clampOffset(pan.startOffsetX + dx / maxShiftX);
      moved = true;
    }
    if (maxShiftY > 0.5) {
      offsetRef.current.y = clampOffset(pan.startOffsetY + dy / maxShiftY);
      moved = true;
    }
    if (moved) {
      schedulePreviewDraw();
    }
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const pan = panStateRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    panStateRef.current = null;
    setIsDraggingPan(false);
    setImageDirty(true);
  };

  const handleResetFraming = () => {
    offsetRef.current = { x: 0, y: 0 };
    setZoom(1);
    setImageDirty(true);
    schedulePreviewDraw();
  };

  const handleSelectStyle = useCallback(
    (nextStyle: CoverPresetStyle) => {
      const prevSpec = getCoverPresetStyle(selectedStyle);
      const nextSpec = getCoverPresetStyle(nextStyle);
      setUseAutoTemplate(false);
      setSelectedStyle(nextStyle);
      if (selectedFont === prevSpec.defaultFont) {
        setSelectedFont(nextSpec.defaultFont);
      }
      if (selectedAlign === prevSpec.defaultAlign) {
        setSelectedAlign(nextSpec.defaultAlign);
      }
      if (selectedPattern === prevSpec.defaultPattern) {
        setSelectedPattern(nextSpec.defaultPattern);
      }
    },
    [selectedAlign, selectedFont, selectedPattern, selectedStyle],
  );

  const handleSelectFeaturedPreset = useCallback(
    (featured: FeaturedCoverPreset) => {
      const styleSpec = getCoverPresetStyle(featured.style);
      setUseAutoTemplate(false);
      setSelectedStyle(featured.style);
      setSelectedPalette(featured.palette);
      setSelectedFont(featured.options?.font ?? styleSpec.defaultFont);
      setSelectedAlign(featured.options?.align ?? styleSpec.defaultAlign);
      setSelectedPattern(featured.options?.pattern ?? styleSpec.defaultPattern);
      setCustomBg(featured.options?.bg ?? null);
      setCustomAccent(featured.options?.accent ?? null);
    },
    [],
  );

  const handleResetTemplateCustomizations = useCallback(() => {
    const spec = getCoverPresetStyle(selectedStyle);
    setSelectedFont(spec.defaultFont);
    setSelectedSize('md');
    setSelectedAlign(spec.defaultAlign);
    setSelectedPattern(spec.defaultPattern);
    setCustomBg(null);
    setCustomAccent(null);
    setShowAuthor(true);
    setShowBadge(true);
  }, [selectedStyle]);

  const effectiveTemplatePalette = useMemo(
    () =>
      buildEffectiveCoverPalette(
        selectedPalette,
        customBg ?? undefined,
        customAccent ?? undefined,
      ),
    [customAccent, customBg, selectedPalette],
  );

  const hasTemplateCustomizations = useMemo(() => {
    const spec = getCoverPresetStyle(selectedStyle);
    return (
      selectedFont !== spec.defaultFont ||
      selectedSize !== 'md' ||
      selectedAlign !== spec.defaultAlign ||
      selectedPattern !== spec.defaultPattern ||
      customBg !== null ||
      customAccent !== null ||
      !showAuthor ||
      !showBadge
    );
  }, [
    customAccent,
    customBg,
    selectedAlign,
    selectedFont,
    selectedPattern,
    selectedSize,
    selectedStyle,
    showAuthor,
    showBadge,
  ]);

  const selectedPresetKey = useMemo(() => {
    if (useAutoTemplate) return null;
    return formatCoverPreset(selectedStyle, selectedPalette, {
      font: selectedFont,
      size: selectedSize,
      align: selectedAlign,
      pattern: selectedPattern,
      bg: customBg ?? undefined,
      accent: customAccent ?? undefined,
      showAuthor,
      showBadge,
    });
  }, [
    customAccent,
    customBg,
    selectedAlign,
    selectedFont,
    selectedPalette,
    selectedPattern,
    selectedSize,
    selectedStyle,
    showAuthor,
    showBadge,
    useAutoTemplate,
  ]);

  const handleSave = async () => {
    if (isSaving) return;
    setError(null);
    setIsSaving(true);

    try {
      if (activeTab === 'template') {
        await applyPreset.mutateAsync({
          item,
          coverPreset: selectedPresetKey,
        });
        onClose();
        return;
      }

      if (!sourceBitmap) {
        setError('Selecciona una imagen o cambia a la pestaña de Plantillas.');
        return;
      }

      const outCanvas = renderNormalizedCoverCanvas(
        sourceBitmap,
        sourceBitmap.width,
        sourceBitmap.height,
        {
          fitMode,
          backdropMode,
          backdropColor,
          zoom,
          offsetX: offsetRef.current.x,
          offsetY: offsetRef.current.y,
        },
        NORMALIZED_COVER_WIDTH,
        NORMALIZED_COVER_HEIGHT,
      );
      if (!outCanvas) {
        throw new Error('No se pudo componer la imagen de portada.');
      }

      let webpBytes: Uint8Array | null = null;
      try {
        webpBytes = await canvasToWebpBytes(outCanvas);
      } finally {
        outCanvas.width = 0;
        outCanvas.height = 0;
      }

      if (!webpBytes) {
        throw new Error('No se pudo codificar la portada en formato WebP.');
      }

      await saveCustomCover.mutateAsync({ item, webpBytes });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSaving(false);
    }
  };

  const canSave =
    !isSaving &&
    !imageLoading &&
    !extracting &&
    (activeTab === 'template' || Boolean(sourceBitmap));

  const zoomSliderValue = useMemo(() => [zoom], [zoom]);

  return (
    <DialogContent
      showCloseButton={!isSaving}
      onDragOver={handleDomDragOver}
      onDragLeave={handleDomDragLeave}
      onDrop={handleDomDrop}
      className={cn(
        'flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[840px]',
        isDragOver && 'ring-2 ring-accent-brand',
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={handleBrowserFileChange}
        className="hidden"
      />

      <DialogHeader className="min-w-0 shrink-0 border-b border-border px-6 py-4 pr-12">
        <DialogTitle className="text-base font-semibold tracking-tight">
          Cambiar portada
        </DialogTitle>
        <DialogDescription className="truncate text-xs">
          {item.title} · Todas las portadas se normalizan a proporción 2:3.
        </DialogDescription>
      </DialogHeader>

      <div className="grid min-h-0 min-w-0 flex-1 overflow-y-auto md:grid-cols-[264px_minmax(0,1fr)] md:overflow-hidden">
        {/* Left column: live 2:3 preview (pinned on desktop while right controls scroll) */}
        <div className="flex flex-col items-center gap-3 p-6 md:border-r md:border-border/60 md:bg-secondary/15">
          <div
            ref={previewFrameRef}
            className={cn(
              'relative aspect-[2/3] w-full max-w-[240px] overflow-hidden rounded-lg border bg-secondary/50 shadow-lg ring-1 ring-black/10 dark:ring-white/10',
              isDragOver ? 'border-accent-brand ring-2 ring-accent-brand/50' : 'border-border',
            )}
          >
            {activeTab === 'image' ? (
              sourceBitmap ? (
                <>
                  <canvas
                    ref={canvasRef}
                    width={PREVIEW_CANVAS_W}
                    height={PREVIEW_CANVAS_H}
                    aria-label="Vista previa interactiva de portada 2:3"
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerEnd}
                    onPointerCancel={handlePointerEnd}
                    className={cn(
                      'block h-full w-full touch-none select-none',
                      isDraggingPan ? 'cursor-grabbing' : 'cursor-grab',
                    )}
                  />
                  {imageLoading ? (
                    <div className="absolute inset-0 flex items-center justify-center bg-background/60 backdrop-blur-xs">
                      <Loader2 className="size-5 animate-spin text-accent-brand" />
                    </div>
                  ) : null}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void handlePickImage()}
                  className="flex h-full w-full flex-col items-center justify-center gap-2.5 p-5 text-center text-muted-foreground outline-none transition-colors hover:bg-secondary/80 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {imageLoading ? (
                    <Loader2 className="size-6 animate-spin text-accent-brand" />
                  ) : (
                    <ImagePlus className="size-7 stroke-[1.5]" />
                  )}
                  <span className="text-xs font-medium">
                    Sube o arrastra una imagen aquí
                  </span>
                  <span className="text-[10.5px] leading-snug text-muted-foreground/80">
                    PNG, JPG o WebP · También puedes pegar con Ctrl+V
                  </span>
                </button>
              )
            ) : (
              <TypographicCover
                id={item.id}
                title={item.title}
                author={item.author}
                type={item.type}
                fileFormat={item.file_format}
                coverPreset={selectedPresetKey}
                className="rounded-none ring-0"
              />
            )}

            {isDragOver ? (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-accent-brand/20 backdrop-blur-[2px]">
                <span className="rounded-md bg-popover px-3 py-1.5 text-xs font-medium text-foreground shadow-md">
                  Suelta la imagen aquí
                </span>
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            {activeTab === 'image' && sourceBitmap ? (
              <>
                <Move className="size-3 shrink-0" />
                <span>Arrastra para encuadrar · Rueda para zoom</span>
              </>
            ) : activeTab === 'template' ? (
              <span className="text-center">
                Se actualiza sola si editas el título o autor.
              </span>
            ) : (
              <span className="flex items-center gap-1">
                <ClipboardPaste className="size-3" />
                Ctrl+V para pegar desde el portapapeles
              </span>
            )}
          </div>
        </div>

        {/* Right column: tabs and controls */}
        <div className="flex min-h-0 min-w-0 flex-col gap-4 p-6 md:overflow-y-auto">
          <div
            role="tablist"
            aria-label="Modo de portada"
            className="grid grid-cols-2 rounded-lg border border-border bg-secondary/45 p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'image'}
              onClick={() => {
                setError(null);
                setActiveTab('image');
              }}
              className={cn(
                'inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                activeTab === 'image'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Upload className="size-3.5" />
              Imagen
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'template'}
              onClick={() => {
                setError(null);
                setActiveTab('template');
              }}
              className={cn(
                'inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                activeTab === 'template'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Palette className="size-3.5" />
              Plantillas
            </button>
          </div>

          {activeTab === 'image' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={imageLoading || extracting || isSaving}
                  onClick={() => void handlePickImage()}
                  className="gap-1.5 text-xs"
                >
                  <ImagePlus className="size-3.5" />
                  Subir imagen
                </Button>

                {hasLocalBookFile ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={imageLoading || extracting || isSaving}
                    onClick={() => void handleExtractFromBook()}
                    className="gap-1.5 text-xs"
                  >
                    {extracting ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <ImageDown className="size-3.5" />
                    )}
                    {extracting ? 'Extrayendo...' : 'Extraer del archivo'}
                  </Button>
                ) : null}
              </div>

              <div className="space-y-2 rounded-lg border border-border/80 bg-secondary/25 p-3.5">
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-foreground">
                    Ajuste dentro del marco 2:3
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={!sourceBitmap}
                      onClick={() => {
                        setFitMode('fill');
                        setImageDirty(true);
                      }}
                      className={cn(
                        'rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50',
                        fitMode === 'fill'
                          ? 'border-accent-brand bg-accent-brand/12 text-foreground'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground',
                      )}
                    >
                      Recortar para llenar
                    </button>
                    <button
                      type="button"
                      disabled={!sourceBitmap}
                      onClick={() => {
                        setFitMode('contain');
                        setImageDirty(true);
                      }}
                      className={cn(
                        'rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50',
                        fitMode === 'contain'
                          ? 'border-accent-brand bg-accent-brand/12 text-foreground'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground',
                      )}
                    >
                      Encajar completa
                    </button>
                  </div>
                </div>

                {fitMode === 'contain' ? (
                  <div className="space-y-2 border-t border-border/60 pt-3">
                    <p className="text-[11px] font-medium text-foreground">
                      Fondo de relleno
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        disabled={!sourceBitmap}
                        onClick={() => {
                          setBackdropMode('blur');
                          setImageDirty(true);
                        }}
                        className={cn(
                          'rounded-md border px-2.5 py-1 text-xs transition-colors disabled:opacity-50',
                          backdropMode === 'blur'
                            ? 'border-accent-brand bg-accent-brand/12 font-medium text-foreground'
                            : 'border-border bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        Desenfocado
                      </button>
                      <button
                        type="button"
                        disabled={!sourceBitmap}
                        onClick={() => {
                          setBackdropMode('solid');
                          setImageDirty(true);
                        }}
                        className={cn(
                          'rounded-md border px-2.5 py-1 text-xs transition-colors disabled:opacity-50',
                          backdropMode === 'solid'
                            ? 'border-accent-brand bg-accent-brand/12 font-medium text-foreground'
                            : 'border-border bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        Color sólido
                      </button>
                    </div>

                    {backdropMode === 'solid' ? (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {BACKDROP_SWATCHES.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            aria-label={`Color de fondo ${hex}`}
                            onClick={() => {
                              setBackdropColor(hex);
                              setImageDirty(true);
                            }}
                            style={{ backgroundColor: hex }}
                            className={cn(
                              'size-6 rounded-md border border-border/80 outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring',
                              backdropColor.toLowerCase() === hex.toLowerCase() &&
                                'ring-2 ring-accent-brand ring-offset-2 ring-offset-background',
                            )}
                          />
                        ))}
                        <input
                          type="color"
                          aria-label="Color de fondo personalizado"
                          value={backdropColor}
                          onChange={(e) => {
                            setBackdropColor(e.target.value);
                            setImageDirty(true);
                          }}
                          className="h-6 w-8 cursor-pointer rounded border border-border bg-transparent p-0"
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="space-y-2 border-t border-border/60 pt-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-foreground">
                      Zoom
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {Math.round(zoom * 100)}%
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Slider
                      aria-label="Zoom de la portada"
                      disabled={!sourceBitmap}
                      min={1}
                      max={3}
                      step={0.05}
                      value={zoomSliderValue}
                      onValueChange={(values) => {
                        const next = values[0];
                        if (typeof next === 'number') {
                          setZoom(clampZoom(next));
                          setImageDirty(true);
                        }
                      }}
                      className="flex-1 [&_[data-slot=slider-range]]:bg-accent-brand [&_[data-slot=slider-thumb]]:border-accent-brand"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={!sourceBitmap}
                      title="Restablecer encuadre"
                      aria-label="Restablecer encuadre"
                      onClick={handleResetFraming}
                    >
                      <RotateCcw className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-muted-foreground">
                Al guardar se genera una portada WebP optimizada en {NORMALIZED_COVER_WIDTH}×{NORMALIZED_COVER_HEIGHT} (2:3).
                {imageDirty ? '' : hasLocalBookFile ? ' También puedes pulsar «Extraer del archivo» para recuperar la original.' : ''}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Automatic preset toggle */}
              <button
                type="button"
                onClick={() => setUseAutoTemplate(true)}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  useAutoTemplate
                    ? 'border-accent-brand bg-accent-brand/10'
                    : 'border-border bg-secondary/25 hover:bg-secondary/50',
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Sparkles className="size-4 shrink-0 text-accent-brand" />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground">
                      Automática según tipo
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      Diseño ilustrado elegido automáticamente para este recurso.
                    </p>
                  </div>
                </div>
                {useAutoTemplate ? (
                  <span className="shrink-0 rounded-full bg-accent-brand/15 px-2 py-0.5 text-[10px] font-medium text-accent-brand">
                    Activa
                  </span>
                ) : null}
              </button>

              {/* Visual gallery of 8 signature illustrated designs */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    Diseños destacados
                  </p>
                  <span className="text-[10.5px] text-muted-foreground">
                    Ilustraciones vectoriales
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {FEATURED_COVER_PRESETS.map((featured) => {
                    const active =
                      !useAutoTemplate &&
                      selectedStyle === featured.style &&
                      selectedPalette === featured.palette &&
                      (customBg ?? undefined) === featured.options?.bg &&
                      (customAccent ?? undefined) === featured.options?.accent;
                    return (
                      <FeaturedPresetThumb
                        key={featured.id}
                        featured={featured}
                        active={active}
                        id={item.id}
                        title={item.title}
                        author={item.author}
                        type={item.type}
                        fileFormat={item.file_format}
                        onSelect={handleSelectFeaturedPreset}
                      />
                    );
                  })}
                </div>
              </div>

              {/* Typography & layout controls */}
              <div className="space-y-3 rounded-lg border border-border/80 bg-secondary/20 p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    Tipografía y diseño
                  </p>
                  {!useAutoTemplate && hasTemplateCustomizations ? (
                    <button
                      type="button"
                      onClick={handleResetTemplateCustomizations}
                      className="inline-flex items-center gap-1 text-[10.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <RotateCcw className="size-3" />
                      Restablecer
                    </button>
                  ) : null}
                </div>

                {/* Title letter size */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-foreground">
                    Tamaño de letra del título
                  </p>
                  <div className="grid grid-cols-4 gap-1.5">
                    {COVER_PRESET_SIZES.map((sizeSpec) => {
                      const active =
                        !useAutoTemplate && selectedSize === sizeSpec.id;
                      return (
                        <button
                          key={sizeSpec.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            setUseAutoTemplate(false);
                            setSelectedSize(sizeSpec.id);
                          }}
                          className={cn(
                            'flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            active
                              ? 'border-accent-brand bg-accent-brand/12 font-semibold text-foreground'
                              : 'border-border bg-background text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <span>{sizeSpec.shortLabel}</span>
                          <span className="hidden text-[10px] font-normal opacity-75 sm:inline">
                            {sizeSpec.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Font family & Alignment */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-medium text-foreground">
                      Fuente
                    </p>
                    <div className="grid grid-cols-3 gap-1">
                      {COVER_PRESET_FONTS.map((fontSpec) => {
                        const active =
                          !useAutoTemplate && selectedFont === fontSpec.id;
                        return (
                          <button
                            key={fontSpec.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => {
                              setUseAutoTemplate(false);
                              setSelectedFont(fontSpec.id);
                            }}
                            className={cn(
                              'rounded-md border px-2 py-1 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              fontSpec.id === 'serif' && 'font-serif',
                              fontSpec.id === 'sans' && 'font-sans',
                              fontSpec.id === 'mono' && 'font-mono',
                              active
                                ? 'border-accent-brand bg-accent-brand/12 font-medium text-foreground'
                                : 'border-border bg-background text-muted-foreground hover:text-foreground',
                            )}
                          >
                            {fontSpec.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-[11px] font-medium text-foreground">
                      Alineación
                    </p>
                    <div className="grid grid-cols-3 gap-1">
                      {COVER_PRESET_ALIGNS.map((alignSpec) => {
                        const active =
                          !useAutoTemplate && selectedAlign === alignSpec.id;
                        const Icon =
                          alignSpec.id === 'left'
                            ? AlignLeft
                            : alignSpec.id === 'center'
                              ? AlignCenter
                              : AlignRight;
                        return (
                          <button
                            key={alignSpec.id}
                            type="button"
                            title={alignSpec.label}
                            aria-label={`Alineación ${alignSpec.label}`}
                            aria-pressed={active}
                            onClick={() => {
                              setUseAutoTemplate(false);
                              setSelectedAlign(alignSpec.id);
                            }}
                            className={cn(
                              'inline-flex items-center justify-center rounded-md border px-2 py-1.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                              active
                                ? 'border-accent-brand bg-accent-brand/12 text-foreground'
                                : 'border-border bg-background text-muted-foreground hover:text-foreground',
                            )}
                          >
                            <Icon className="size-3.5" />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Background texture pattern */}
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-foreground">
                    Trama de fondo
                  </p>
                  <div className="grid grid-cols-5 gap-1">
                    {COVER_PRESET_PATTERNS.map((patternSpec) => {
                      const active =
                        !useAutoTemplate && selectedPattern === patternSpec.id;
                      return (
                        <button
                          key={patternSpec.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            setUseAutoTemplate(false);
                            setSelectedPattern(patternSpec.id);
                          }}
                          className={cn(
                            'truncate rounded-md border px-1.5 py-1 text-[11px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            active
                              ? 'border-accent-brand bg-accent-brand/12 font-medium text-foreground'
                              : 'border-border bg-background text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {patternSpec.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Visibility toggles */}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    aria-pressed={showAuthor}
                    onClick={() => {
                      setUseAutoTemplate(false);
                      setShowAuthor((prev) => !prev);
                    }}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      !useAutoTemplate && showAuthor
                        ? 'border-accent-brand/70 bg-accent-brand/10 text-foreground'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {showAuthor ? (
                      <Eye className="size-3" />
                    ) : (
                      <EyeOff className="size-3" />
                    )}
                    Mostrar autor
                  </button>
                  <button
                    type="button"
                    aria-pressed={showBadge}
                    onClick={() => {
                      setUseAutoTemplate(false);
                      setShowBadge((prev) => !prev);
                    }}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      !useAutoTemplate && showBadge
                        ? 'border-accent-brand/70 bg-accent-brand/10 text-foreground'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {showBadge ? (
                      <Eye className="size-3" />
                    ) : (
                      <EyeOff className="size-3" />
                    )}
                    Mostrar etiqueta
                  </button>
                </div>
              </div>

              {/* Full list of 15 styles */}
              <div className="space-y-2">
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  Todos los estilos
                </p>
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
                  {COVER_PRESET_STYLES.map((styleSpec) => {
                    const active =
                      !useAutoTemplate && selectedStyle === styleSpec.id;
                    return (
                      <button
                        key={styleSpec.id}
                        type="button"
                        title={styleSpec.description}
                        aria-pressed={active}
                        onClick={() => handleSelectStyle(styleSpec.id)}
                        className={cn(
                          'truncate rounded-md border px-2 py-1.5 text-center text-[11.5px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          active
                            ? 'border-accent-brand bg-accent-brand/12 font-medium text-foreground'
                            : 'border-border bg-secondary/25 text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                        )}
                      >
                        {styleSpec.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Curated palettes + custom color pickers */}
              <div className="space-y-2.5">
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  Paleta de color
                </p>
                <div className="grid grid-cols-5 gap-1.5">
                  {COVER_PRESET_PALETTES.map((paletteSpec) => {
                    const active =
                      !useAutoTemplate &&
                      selectedPalette === paletteSpec.id &&
                      customBg === null &&
                      customAccent === null;
                    return (
                      <button
                        key={paletteSpec.id}
                        type="button"
                        title={paletteSpec.label}
                        aria-label={`Paleta ${paletteSpec.label}`}
                        aria-pressed={active}
                        onClick={() => {
                          setUseAutoTemplate(false);
                          setSelectedPalette(paletteSpec.id);
                          setCustomBg(null);
                          setCustomAccent(null);
                        }}
                        className={cn(
                          'group flex min-w-0 flex-col items-center gap-1 rounded-md border p-1.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          active
                            ? 'border-accent-brand bg-accent-brand/10'
                            : 'border-border/80 bg-secondary/20 hover:border-border hover:bg-secondary/50',
                        )}
                      >
                        <span
                          className="relative flex h-5 w-full items-center justify-center overflow-hidden rounded-sm border border-black/15"
                          style={{ backgroundColor: paletteSpec.bg }}
                        >
                          <span
                            className="h-1.5 w-4 rounded-full"
                            style={{ backgroundColor: paletteSpec.accent }}
                          />
                        </span>
                        <span className="w-full truncate text-center text-[10px] text-muted-foreground group-hover:text-foreground">
                          {paletteSpec.label}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Custom background & accent hex color pickers */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-secondary/20 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-foreground">
                      <span>Fondo</span>
                      <input
                        type="color"
                        aria-label="Color de fondo personalizado de plantilla"
                        value={effectiveTemplatePalette.bg}
                        onChange={(e) => {
                          setUseAutoTemplate(false);
                          setCustomBg(e.target.value.toLowerCase());
                        }}
                        className="h-6 w-7 cursor-pointer rounded border border-border bg-transparent p-0"
                      />
                      <span className="font-mono text-[10px] uppercase text-muted-foreground">
                        {effectiveTemplatePalette.bg}
                      </span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-[11px] font-medium text-foreground">
                      <span>Acento</span>
                      <input
                        type="color"
                        aria-label="Color de acento personalizado de plantilla"
                        value={effectiveTemplatePalette.accent}
                        onChange={(e) => {
                          setUseAutoTemplate(false);
                          setCustomAccent(e.target.value.toLowerCase());
                        }}
                        className="h-6 w-7 cursor-pointer rounded border border-border bg-transparent p-0"
                      />
                      <span className="font-mono text-[10px] uppercase text-muted-foreground">
                        {effectiveTemplatePalette.accent}
                      </span>
                    </label>
                  </div>
                  {customBg !== null || customAccent !== null ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomBg(null);
                        setCustomAccent(null);
                      }}
                      className="text-[10.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                      Usar paleta
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          )}

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </div>

      <DialogFooter className="shrink-0 border-t border-border bg-secondary/20 px-6 py-3.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isSaving}
          onClick={onClose}
        >
          Cancelar
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!canSave}
          onClick={() => void handleSave()}
        >
          {isSaving ? (
            <>
              <Loader2 className="size-3.5 animate-spin" />
              Guardando...
            </>
          ) : (
            'Guardar portada'
          )}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

export const CoverEditorDialog = memo(function CoverEditorDialog({
  itemId,
  onClose,
}: CoverEditorDialogProps) {
  const detailQuery = useItemDetail(itemId);
  const item = itemId ? detailQuery.data : null;

  useEffect(() => {
    if (itemId && !detailQuery.isLoading && detailQuery.data === null) {
      onClose();
    }
  }, [detailQuery.data, detailQuery.isLoading, itemId, onClose]);

  return (
    <Dialog
      open={Boolean(itemId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {item ? (
        <CoverEditorBody key={item.id} item={item} onClose={onClose} />
      ) : itemId ? (
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">
              Cambiar portada
            </DialogTitle>
            <DialogDescription className="text-xs">
              Cargando recurso...
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-center py-8">
            <Loader2 className="size-5 animate-spin text-accent-brand" />
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  );
});
