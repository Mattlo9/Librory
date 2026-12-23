import { memo } from 'react';
import {
  getCoverPresetPalette,
  parseCoverPreset,
  type CoverPresetPaletteSpec,
} from '@/lib/coverPresets';
import { cn } from '@/lib/utils';
import type { FileFormat, ItemType } from '@/types/domain';

interface TypographicCoverProps {
  id: string;
  title: string;
  author: string;
  type: ItemType;
  fileFormat: FileFormat;
  coverPreset?: string | null;
  compact?: boolean;
  className?: string;
}

const BOOK_PALETTES = [
  { bg: '#18202c', ink: '#f4f4f5', muted: '#9aa7b8', rule: '#818cf8' },
  { bg: '#162620', ink: '#f2f5f3', muted: '#9ab3a8', rule: '#6ee7b7' },
  { bg: '#261a27', ink: '#f6f2f6', muted: '#bda7bf', rule: '#c084fc' },
  { bg: '#201e1c', ink: '#f4f2ee', muted: '#b3aba0', rule: '#d4a373' },
  { bg: '#1b1f33', ink: '#f2f4f9', muted: '#a5b0d6', rule: '#818cf8' },
  { bg: '#242429', ink: '#f4f4f5', muted: '#a1a1aa', rule: '#94a3b8' },
] as const;

const COURSE_PALETTES = [
  { bg: '#131d24', grid: 'rgba(129, 140, 248, 0.16)', card: '#f4f4f5', ink: '#09090b', accent: '#818cf8' },
  { bg: '#16211d', grid: 'rgba(110, 231, 183, 0.14)', card: '#f4f4f5', ink: '#09090b', accent: '#6ee7b7' },
  { bg: '#1e1926', grid: 'rgba(192, 132, 252, 0.15)', card: '#f4f4f5', ink: '#09090b', accent: '#c084fc' },
  { bg: '#201c19', grid: 'rgba(212, 163, 115, 0.16)', card: '#f4f4f5', ink: '#09090b', accent: '#d4a373' },
] as const;

function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const COMPACT_TITLE_SIZE = 'clamp(7.5px, 16cqw, 10px)';
const TITLE_SIZE = 'clamp(9px, 8.2cqw, 20px)';
const LARGE_TITLE_SIZE = 'clamp(9.5px, 9.2cqw, 22px)';
const COURSE_TITLE_SIZE = 'clamp(8.5px, 7.2cqw, 18px)';
const UNSORTED_TITLE_SIZE = 'clamp(8.5px, 7.6cqw, 19px)';
const AUTHOR_SIZE = 'clamp(7.5px, 5.8cqw, 14px)';
const COURSE_AUTHOR_SIZE = 'clamp(7.5px, 5.4cqw, 13px)';
const STANDARD_PADDING = 'clamp(10px, 9cqw, 22px)';
const COURSE_PADDING = 'clamp(10px, 8.8cqw, 21px)';
const BOOK_PADDING = 'clamp(11px, 9.5cqw, 23px)';
const BOOK_PADDING_LEFT = 'clamp(15px, 13cqw, 31px)';

function renderPresetCover({
  style,
  palette,
  title,
  author,
  type,
  fileFormat,
  compact,
  className,
}: {
  style: 'editorial' | 'minimal' | 'framed' | 'grid' | 'paper';
  palette: CoverPresetPaletteSpec;
  title: string;
  author: string;
  type: ItemType;
  fileFormat: FileFormat;
  compact: boolean;
  className?: string;
}) {
  const ringClass = palette.isLight
    ? 'ring-1 ring-inset ring-black/10'
    : 'ring-1 ring-inset ring-white/10';
  const typeLabel = type.toUpperCase();

  if (style === 'minimal') {
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md',
          ringClass,
          className,
        )}
        style={{
          backgroundColor: palette.bg,
          color: palette.ink,
          padding: compact ? 5 : STANDARD_PADDING,
        }}
      >
        {!compact ? (
          <div className="flex items-center justify-between font-mono text-[7.5px] uppercase tracking-[0.16em]" style={{ color: palette.muted }}>
            <span>{typeLabel}</span>
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: palette.accent }}
            />
          </div>
        ) : null}

        <div className="my-auto space-y-2 py-1 text-center">
          <p
            className="line-clamp-4 font-serif font-medium leading-[1.12] tracking-tight"
            style={{ fontSize: compact ? COMPACT_TITLE_SIZE : LARGE_TITLE_SIZE }}
          >
            {title}
          </p>
          {!compact ? (
            <div
              aria-hidden="true"
              className="mx-auto h-[2px] w-7 rounded-full"
              style={{ backgroundColor: palette.rule }}
            />
          ) : null}
        </div>

        {!compact ? (
          <p
            className="truncate text-center font-sans font-medium"
            style={{ fontSize: AUTHOR_SIZE, color: palette.muted }}
          >
            {author || fileFormat.toUpperCase()}
          </p>
        ) : null}
      </div>
    );
  }

  if (style === 'framed') {
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col overflow-hidden rounded-md',
          ringClass,
          className,
        )}
        style={{
          backgroundColor: palette.bg,
          color: palette.ink,
          padding: compact ? 3 : 'clamp(8px, 6.5cqw, 16px)',
        }}
      >
        <div
          className="flex h-full w-full flex-col justify-between rounded-[3px] border"
          style={{
            borderColor: palette.border,
            backgroundColor: palette.surface,
            padding: compact ? 4 : 'clamp(8px, 7cqw, 16px)',
          }}
        >
          {!compact ? (
            <div className="flex items-center justify-center gap-1.5">
              <span
                className="h-px flex-1"
                style={{ backgroundColor: palette.border }}
              />
              <span
                className="h-1.5 w-1.5 rotate-45"
                style={{ backgroundColor: palette.accent }}
              />
              <span
                className="h-px flex-1"
                style={{ backgroundColor: palette.border }}
              />
            </div>
          ) : null}

          <div className="my-auto py-1 text-center">
            <p
              className="line-clamp-4 font-serif font-medium leading-[1.16] tracking-tight"
              style={{ fontSize: compact ? COMPACT_TITLE_SIZE : TITLE_SIZE }}
            >
              {title}
            </p>
          </div>

          {!compact ? (
            <div className="space-y-1.5 text-center">
              <div
                className="mx-auto h-px w-8"
                style={{ backgroundColor: palette.rule }}
              />
              <p
                className="truncate font-sans font-medium"
                style={{ fontSize: AUTHOR_SIZE, color: palette.muted }}
              >
                {author || fileFormat.toUpperCase()}
              </p>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  if (style === 'grid') {
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md',
          ringClass,
          className,
        )}
        style={{
          backgroundColor: palette.bg,
          backgroundImage: `radial-gradient(${palette.dotGrid} 1px, transparent 1px)`,
          backgroundSize: '10px 10px',
          padding: compact ? 4 : COURSE_PADDING,
        }}
      >
        <div
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-[4px]"
          style={{ backgroundColor: palette.accent }}
        />

        {!compact ? (
          <div
            className="flex items-center justify-between pl-1 font-mono text-[8px] uppercase tracking-[0.12em]"
            style={{ color: palette.muted }}
          >
            <span>{typeLabel}</span>
            <span>{fileFormat}</span>
          </div>
        ) : null}

        <div
          className="mt-auto rounded-sm p-2.5 shadow-sm"
          style={{ backgroundColor: palette.cardBg, color: palette.cardInk }}
        >
          <p
            className="line-clamp-3 font-sans font-semibold leading-tight tracking-tight"
            style={{ fontSize: compact ? COMPACT_TITLE_SIZE : COURSE_TITLE_SIZE }}
          >
            {title}
          </p>
          {!compact && author ? (
            <p
              className="mt-1 truncate font-serif italic opacity-70"
              style={{ fontSize: COURSE_AUTHOR_SIZE }}
            >
              {author}
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  if (style === 'paper') {
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md',
          ringClass,
          className,
        )}
        style={{
          backgroundColor: palette.bg,
          color: palette.ink,
          padding: compact ? 4 : STANDARD_PADDING,
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 border-l-[12px] border-t-[12px] border-t-background"
          style={{ borderLeftColor: palette.surface }}
        />

        <div className="space-y-2 pr-2">
          {!compact ? (
            <div
              className="flex items-center gap-1.5 font-mono text-[8px] uppercase tracking-[0.14em]"
              style={{ color: palette.muted }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: palette.accent }}
              />
              <span>
                {typeLabel} · {fileFormat}
              </span>
            </div>
          ) : null}
          <p
            className="line-clamp-3 font-serif font-medium leading-[1.15] tracking-tight"
            style={{ fontSize: compact ? COMPACT_TITLE_SIZE : TITLE_SIZE }}
          >
            {title}
          </p>
        </div>

        {!compact ? (
          <div className="space-y-1.5 pt-2">
            {author ? (
              <p
                className="truncate font-sans font-medium"
                style={{ fontSize: AUTHOR_SIZE, color: palette.muted }}
              >
                {author}
              </p>
            ) : null}
            <div className="space-y-1 opacity-30">
              <div
                className="h-[2px] w-full rounded-full"
                style={{ backgroundColor: palette.ink }}
              />
              <div
                className="h-[2px] w-full rounded-full"
                style={{ backgroundColor: palette.ink }}
              />
              <div
                className="h-[2px] w-[62%] rounded-full"
                style={{ backgroundColor: palette.ink }}
              />
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // style === 'editorial'
  return (
    <div
      className={cn(
        '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md',
        ringClass,
        className,
      )}
      style={{
        backgroundColor: palette.bg,
        color: palette.ink,
        padding: compact ? 4 : BOOK_PADDING,
        paddingLeft: compact ? 7 : BOOK_PADDING_LEFT,
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-[5%] border-r"
        style={{
          backgroundColor: palette.spine,
          borderRightColor: palette.border,
        }}
      />

      {!compact ? (
        <div
          aria-hidden="true"
          className="h-[2px] w-6 rounded-full"
          style={{ backgroundColor: palette.rule }}
        />
      ) : null}

      <div className="my-auto py-1">
        <p
          className="line-clamp-3 font-serif font-medium leading-[1.15] tracking-tight"
          style={{ fontSize: compact ? COMPACT_TITLE_SIZE : TITLE_SIZE }}
        >
          {title}
        </p>
      </div>

      {!compact ? (
        <div className="space-y-1">
          <div className="h-px w-full" style={{ backgroundColor: palette.border }} />
          <p
            className="truncate font-sans font-medium"
            style={{ fontSize: AUTHOR_SIZE, color: palette.muted }}
          >
            {author || fileFormat.toUpperCase()}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Swiss editorial typographic cover rendered deterministically when cover_path is null,
 * or customized via a dynamic `coverPreset` (`<style>:<palette>`).
 * Uses CSS container-query units (cqw) so cover slider resizing requires zero React re-renders.
 */
export const TypographicCover = memo(function TypographicCover({
  id,
  title,
  author,
  type,
  fileFormat,
  coverPreset = null,
  compact = false,
  className,
}: TypographicCoverProps) {
  const parsedPreset = parseCoverPreset(coverPreset);
  if (parsedPreset) {
    return renderPresetCover({
      style: parsedPreset.style,
      palette: getCoverPresetPalette(parsedPreset.palette),
      title,
      author,
      type,
      fileFormat,
      compact,
      className,
    });
  }

  const seed = hashSeed(`${id}:${title}`);

  if (type === 'article' || type === 'paper') {
    const lineCount = type === 'paper' ? 4 : 3;
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md bg-[#ebebf0] text-[#111114] ring-1 ring-inset ring-black/10',
          className,
        )}
        style={{ padding: compact ? 4 : STANDARD_PADDING }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 border-l-[12px] border-t-[12px] border-l-[#cfcfd8] border-t-background"
        />

        <div className="space-y-2 pr-2">
          {!compact ? (
            <div className="flex items-center gap-1.5 font-mono text-[8px] uppercase tracking-[0.14em] text-[#5c5c66]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#818cf8]" />
              <span>
                {type === 'paper' ? 'PAPER' : 'ARTICLE'} · {fileFormat}
              </span>
            </div>
          ) : null}
          <p
            className="line-clamp-3 font-serif font-medium leading-[1.15] tracking-tight text-[#111114]"
            style={{ fontSize: compact ? COMPACT_TITLE_SIZE : TITLE_SIZE }}
          >
            {title}
          </p>
        </div>

        {!compact ? (
          <div className="space-y-1.5 pt-2">
            {author ? (
              <p
                className="truncate font-sans font-medium text-[#52525b]"
                style={{ fontSize: AUTHOR_SIZE }}
              >
                {author}
              </p>
            ) : null}
            <div className="space-y-1 opacity-25">
              {Array.from({ length: lineCount }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-[2px] rounded-full bg-[#27272a]"
                  style={{ width: idx === lineCount - 1 ? '58%' : '100%' }}
                />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  if (type === 'course') {
    const palette = COURSE_PALETTES[seed % COURSE_PALETTES.length] ?? COURSE_PALETTES[0];
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md ring-1 ring-inset ring-white/10',
          className,
        )}
        style={{
          backgroundColor: palette.bg,
          backgroundImage: `radial-gradient(${palette.grid} 1px, transparent 1px)`,
          backgroundSize: '10px 10px',
          padding: compact ? 4 : COURSE_PADDING,
        }}
      >
        <div
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-[4px]"
          style={{ backgroundColor: palette.accent }}
        />

        {!compact ? (
          <div className="flex items-center justify-between pl-1 font-mono text-[8px] uppercase tracking-[0.12em] text-zinc-400">
            <span>COURSE</span>
            <span>{fileFormat}</span>
          </div>
        ) : null}

        <div
          className="mt-auto rounded-sm p-2.5 shadow-sm"
          style={{ backgroundColor: palette.card, color: palette.ink }}
        >
          <p
            className="line-clamp-3 font-sans font-semibold leading-tight tracking-tight"
            style={{ fontSize: compact ? COMPACT_TITLE_SIZE : COURSE_TITLE_SIZE }}
          >
            {title}
          </p>
          {!compact && author ? (
            <p
              className="mt-1 truncate font-serif italic text-zinc-600"
              style={{ fontSize: COURSE_AUTHOR_SIZE }}
            >
              {author}
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  if (type === 'summary') {
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md bg-[#16161b] text-zinc-100 ring-1 ring-inset ring-white/10',
          className,
        )}
        style={{ padding: compact ? 4 : STANDARD_PADDING }}
      >
        <div className="space-y-2">
          <div className="h-[2px] w-7 rounded-full bg-accent-brand" />
          {!compact ? (
            <span className="block font-mono text-[8px] uppercase tracking-[0.14em] text-zinc-400">
              SUMMARY · {fileFormat}
            </span>
          ) : null}
        </div>

        <p
          className="my-auto line-clamp-3 font-serif font-medium leading-[1.16] tracking-tight text-zinc-100"
          style={{ fontSize: compact ? COMPACT_TITLE_SIZE : TITLE_SIZE }}
        >
          {title}
        </p>

        {!compact ? (
          <p
            className="truncate border-t border-white/10 pt-1.5 font-sans text-zinc-400"
            style={{ fontSize: AUTHOR_SIZE }}
          >
            {author || fileFormat.toUpperCase()}
          </p>
        ) : null}
      </div>
    );
  }

  if (type === 'unsorted') {
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md bg-[#131318] text-zinc-100 ring-1 ring-inset ring-white/10',
          className,
        )}
        style={{ padding: compact ? 4 : STANDARD_PADDING }}
      >
        {!compact ? (
          <span className="w-fit rounded border border-white/15 bg-black/30 px-1.5 py-0.5 font-mono text-[8px] uppercase tracking-wider text-zinc-300">
            {fileFormat}
          </span>
        ) : null}

        <p
          className="line-clamp-3 font-sans font-medium leading-snug tracking-tight text-zinc-100"
          style={{ fontSize: compact ? COMPACT_TITLE_SIZE : UNSORTED_TITLE_SIZE }}
        >
          {title}
        </p>

        {!compact ? (
          <p
            className="truncate font-serif italic text-zinc-400"
            style={{ fontSize: AUTHOR_SIZE }}
          >
            {author || 'Sin autor'}
          </p>
        ) : null}
      </div>
    );
  }

  // Default: 'book' — sobrecubierta editorial moderna
  const palette = BOOK_PALETTES[seed % BOOK_PALETTES.length] ?? BOOK_PALETTES[0];

  return (
    <div
      className={cn(
        '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md ring-1 ring-inset ring-white/10',
        className,
      )}
      style={{
        backgroundColor: palette.bg,
        color: palette.ink,
        padding: compact ? 4 : BOOK_PADDING,
        paddingLeft: compact ? 7 : BOOK_PADDING_LEFT,
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-[5%] border-r border-white/10 bg-black/30"
      />

      {!compact ? (
        <div
          aria-hidden="true"
          className="h-[2px] w-6 rounded-full"
          style={{ backgroundColor: palette.rule }}
        />
      ) : null}

      <div className="my-auto py-1">
        <p
          className="line-clamp-3 font-serif font-medium leading-[1.15] tracking-tight"
          style={{ fontSize: compact ? COMPACT_TITLE_SIZE : TITLE_SIZE }}
        >
          {title}
        </p>
      </div>

      {!compact ? (
        <div className="space-y-1">
          <div className="h-px w-full bg-white/10" />
          <p
            className="truncate font-sans font-medium"
            style={{ fontSize: AUTHOR_SIZE, color: palette.muted }}
          >
            {author || fileFormat.toUpperCase()}
          </p>
        </div>
      ) : null}
    </div>
  );
});
