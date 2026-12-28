import { memo, useState, type ReactNode } from 'react';
import { TypographicCover } from '@/components/ui/typographic-cover';
import { isSafeAssetUrl } from '@/lib/validation';
import { cn } from '@/lib/utils';
import type { FileFormat, ItemType } from '@/types/domain';

interface CoverImageProps {
  id: string;
  title: string;
  author: string;
  type: ItemType;
  fileFormat: FileFormat;
  assetUrl: string | null;
  coverPreset?: string | null;
  compact?: boolean;
  readingPercent?: number;
  className?: string;
  children?: ReactNode;
}

export const NORMALIZED_COVER_RATIO = 2 / 3;
export const SMART_FILL_MIN_RATIO = 0.56;
export const SMART_FILL_MAX_RATIO = 0.82;

export type SmartCoverFitMode = 'fill' | 'contain-blur';

const MAX_FIT_CACHE = 2000;
const smartFitCache = new Map<string, SmartCoverFitMode>();

export function clearSmartCoverFitCache(): void {
  smartFitCache.clear();
}

/**
 * Picks 'fill' for images close to the standard 2:3 ratio so they sit edge-to-edge cleanly,
 * and 'contain-blur' for wide/square/very tall covers so text is never destructively clipped.
 */
export function resolveSmartCoverFit(
  naturalWidth: number,
  naturalHeight: number,
): SmartCoverFitMode {
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return 'fill';
  }
  const ratio = naturalWidth / naturalHeight;
  if (ratio >= SMART_FILL_MIN_RATIO && ratio <= SMART_FILL_MAX_RATIO) {
    return 'fill';
  }
  return 'contain-blur';
}

/**
 * Normalized 2:3 cover presenter used across every view in Librory.
 * Renders local asset:// images with smart non-destructive fitting, or falls back
 * to TypographicCover (optionally customized by `coverPreset`).
 */
export const CoverImage = memo(function CoverImage({
  id,
  title,
  author,
  type,
  fileFormat,
  assetUrl,
  coverPreset = null,
  compact = false,
  readingPercent,
  className,
  children,
}: CoverImageProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [loadedFit, setLoadedFit] = useState<{
    url: string;
    mode: SmartCoverFitMode;
  } | null>(null);

  const safeAssetUrl = isSafeAssetUrl(assetUrl) ? assetUrl : null;
  const showImage = Boolean(safeAssetUrl && failedUrl !== safeAssetUrl);
  const cachedFit = safeAssetUrl ? smartFitCache.get(safeAssetUrl) : undefined;
  const smartFit: SmartCoverFitMode =
    (loadedFit?.url === safeAssetUrl ? loadedFit.mode : undefined) ?? cachedFit ?? 'fill';

  return (
    <div
      className={cn(
        'relative aspect-[2/3] w-full overflow-hidden rounded-md bg-secondary/40 shadow-[0_10px_24px_-12px_rgba(0,0,0,0.22)] ring-1 ring-black/[0.08] dark:shadow-[0_14px_30px_-12px_rgba(0,0,0,0.8)] dark:ring-white/[0.08]',
        className,
      )}
    >
      {showImage && safeAssetUrl ? (
        <>
          {smartFit === 'contain-blur' ? (
            <>
              <img
                src={safeAssetUrl}
                alt=""
                aria-hidden="true"
                loading="lazy"
                decoding="async"
                draggable={false}
                className="pointer-events-none absolute inset-0 h-full w-full scale-115 select-none object-cover opacity-80 blur-md brightness-[0.65] saturate-110"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-black/20"
              />
            </>
          ) : null}
          <img
            src={safeAssetUrl}
            alt={title}
            loading="lazy"
            decoding="async"
            draggable={false}
            onLoad={(event) => {
              const mode = resolveSmartCoverFit(
                event.currentTarget.naturalWidth,
                event.currentTarget.naturalHeight,
              );
              if (smartFitCache.size >= MAX_FIT_CACHE && !smartFitCache.has(safeAssetUrl)) {
                const oldestKey = smartFitCache.keys().next().value;
                if (oldestKey !== undefined) {
                  smartFitCache.delete(oldestKey);
                }
              }
              smartFitCache.set(safeAssetUrl, mode);
              setLoadedFit((prev) =>
                prev?.url === safeAssetUrl && prev.mode === mode
                  ? prev
                  : { url: safeAssetUrl, mode },
              );
            }}
            onError={() => setFailedUrl(safeAssetUrl)}
            className={cn(
              'relative z-[1] block h-full w-full select-none',
              smartFit === 'contain-blur'
                ? 'object-contain drop-shadow-[0_4px_12px_rgba(0,0,0,0.45)]'
                : 'object-cover object-center',
            )}
          />
        </>
      ) : (
        <TypographicCover
          id={id}
          title={title}
          author={author}
          type={type}
          fileFormat={fileFormat}
          coverPreset={coverPreset}
          compact={compact}
        />
      )}
      {readingPercent !== undefined && readingPercent > 0 ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-[3px] overflow-hidden bg-black/55"
        >
          <div
            className="h-full bg-accent-brand"
            style={{ width: `${Math.min(100, Math.max(0, readingPercent))}%` }}
          />
        </div>
      ) : null}
      {children}
    </div>
  );
});
