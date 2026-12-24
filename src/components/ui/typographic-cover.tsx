import { memo, type CSSProperties } from 'react';
import {
  ArcBeamsArtwork,
  BauhausArtwork,
  CollageArtwork,
  CompassArtwork,
  HorizonArtwork,
  NetworkArtwork,
  OrbitArtwork,
} from '@/components/ui/cover-artwork';
import {
  buildEffectiveCoverPalette,
  getCoverPresetStyle,
  resolveCoverPreset,
  type CoverPresetAlign,
  type CoverPresetFont,
  type CoverPresetPalette,
  type CoverPresetPaletteSpec,
  type CoverPresetPattern,
  type CoverPresetStyle,
  type CoverPresetTitleSize,
  type ResolvedCoverPreset,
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

function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const COMPACT_TITLE_SIZE = 'clamp(8px, 16.5cqw, 11px)';

/**
 * Container-query title scale: `md` (default) is noticeably larger and bolder than
 * legacy thumbnails so preset titles read clearly on every shelf card size.
 */
const PRESET_TITLE_SIZES: Record<CoverPresetTitleSize, string> = {
  sm: 'clamp(10px, 9.6cqw, 22px)',
  md: 'clamp(11.5px, 12cqw, 28px)',
  lg: 'clamp(13px, 14.2cqw, 34px)',
  xl: 'clamp(14.5px, 16.4cqw, 40px)',
};

const ILLUSTRATED_TITLE_SIZES: Record<CoverPresetTitleSize, string> = {
  sm: 'clamp(9.5px, 9cqw, 20px)',
  md: 'clamp(11px, 11cqw, 25px)',
  lg: 'clamp(12px, 12.8cqw, 30px)',
  xl: 'clamp(13.5px, 14.6cqw, 35px)',
};

const PRESET_AUTHOR_SIZES: Record<CoverPresetTitleSize, string> = {
  sm: 'clamp(7.5px, 6cqw, 13px)',
  md: 'clamp(8.5px, 7cqw, 15px)',
  lg: 'clamp(9px, 7.6cqw, 16.5px)',
  xl: 'clamp(9.5px, 8.2cqw, 18px)',
};

const META_SIZE = 'clamp(6.8px, 4.8cqw, 10.5px)';
const STANDARD_PADDING = 'clamp(10px, 8.5cqw, 22px)';
const BOOK_PADDING = 'clamp(11px, 9cqw, 23px)';
const BOOK_PADDING_LEFT = 'clamp(15px, 12.5cqw, 30px)';

const FONT_CLASS: Record<CoverPresetFont, string> = {
  serif: 'font-serif',
  sans: 'font-sans',
  mono: 'font-mono',
};

const ALIGN_TEXT_CLASS: Record<CoverPresetAlign, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
};

const ALIGN_RULE_CLASS: Record<CoverPresetAlign, string> = {
  left: 'mr-auto',
  center: 'mx-auto',
  right: 'ml-auto',
};

function getPatternStyle(
  pattern: CoverPresetPattern,
  palette: CoverPresetPaletteSpec,
): CSSProperties {
  if (pattern === 'none') return {};
  const stroke = palette.isLight
    ? 'rgba(20, 20, 24, 0.08)'
    : 'rgba(255, 255, 255, 0.075)';
  if (pattern === 'dots') {
    return {
      backgroundImage: `radial-gradient(${palette.dotGrid} 1.1px, transparent 1.1px)`,
      backgroundSize: '11px 11px',
    };
  }
  if (pattern === 'lines') {
    return {
      backgroundImage: `repeating-linear-gradient(0deg, ${stroke} 0 1px, transparent 1px 12px)`,
    };
  }
  if (pattern === 'grid') {
    return {
      backgroundImage: `linear-gradient(${stroke} 1px, transparent 1px), linear-gradient(90deg, ${stroke} 1px, transparent 1px)`,
      backgroundSize: '14px 14px',
    };
  }
  // diagonal
  return {
    backgroundImage: `repeating-linear-gradient(-45deg, ${stroke} 0 1px, transparent 1px 9px)`,
  };
}

/**
 * Splits a multi-word title into leading words + accented final word for classic
 * editorial covers (e.g., "The Artist's Struggle for *Integrity*").
 */
function splitTrailingAccentWord(title: string): {
  lead: string;
  tail: string | null;
} {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) {
    return { lead: title, tail: null };
  }
  const tail = words[words.length - 1] ?? null;
  const lead = words.slice(0, -1).join(' ');
  return { lead, tail };
}

interface AutoDefaultEntry {
  style: CoverPresetStyle;
  palette: CoverPresetPalette;
  bg?: string;
  accent?: string;
}

const AUTO_DEFAULTS_BY_TYPE: Record<ItemType, readonly AutoDefaultEntry[]> = {
  book: [
    { style: 'collage', palette: 'sand', bg: '#f4efe3', accent: '#d97706' },
    { style: 'compass', palette: 'cobalt', bg: '#12203f', accent: '#eab308' },
    { style: 'horizon', palette: 'forest', bg: '#123526', accent: '#e7d9b0' },
    { style: 'orbit', palette: 'sand', bg: '#f3efe4', accent: '#c2410c' },
    { style: 'manifesto', palette: 'obsidian', bg: '#191b1f', accent: '#dc2626' },
    { style: 'editorial', palette: 'indigo' },
  ],
  paper: [
    { style: 'network', palette: 'ivory', bg: '#f8fafc', accent: '#2563eb' },
    { style: 'paper', palette: 'ivory' },
    { style: 'collage', palette: 'sand', bg: '#f4efe3', accent: '#c2410c' },
    { style: 'bauhaus', palette: 'ivory', bg: '#f6f3eb', accent: '#dc2626' },
  ],
  article: [
    { style: 'bauhaus', palette: 'ivory', bg: '#f6f3eb', accent: '#dc2626' },
    { style: 'network', palette: 'ivory', bg: '#f8fafc', accent: '#2563eb' },
    { style: 'orbit', palette: 'sand', bg: '#f3efe4', accent: '#c2410c' },
    { style: 'collage', palette: 'sand', bg: '#f4efe3', accent: '#d97706' },
  ],
  course: [
    { style: 'arc', palette: 'plum', bg: '#22143d', accent: '#f59e0b' },
    { style: 'bauhaus', palette: 'ivory', bg: '#f6f3eb', accent: '#dc2626' },
    { style: 'orbit', palette: 'sand', bg: '#f3efe4', accent: '#c2410c' },
    { style: 'grid', palette: 'indigo' },
  ],
  summary: [
    { style: 'manifesto', palette: 'obsidian', bg: '#191b1f', accent: '#dc2626' },
    { style: 'swiss', palette: 'slate' },
    { style: 'orbit', palette: 'sand', bg: '#f3efe4', accent: '#c2410c' },
    { style: 'compass', palette: 'cobalt', bg: '#12203f', accent: '#eab308' },
  ],
  unsorted: [
    { style: 'horizon', palette: 'forest', bg: '#123526', accent: '#e7d9b0' },
    { style: 'bauhaus', palette: 'ivory', bg: '#f6f3eb', accent: '#dc2626' },
    { style: 'manifesto', palette: 'obsidian', bg: '#191b1f', accent: '#dc2626' },
    { style: 'network', palette: 'sage' },
  ],
};

function resolveAutoDefaultPreset(
  id: string,
  title: string,
  type: ItemType,
): ResolvedCoverPreset {
  const pool = AUTO_DEFAULTS_BY_TYPE[type] ?? AUTO_DEFAULTS_BY_TYPE.book;
  const seed = hashSeed(`${id}:${title}`);
  const picked =
    pool[seed % pool.length] ??
    pool[0] ?? { style: 'editorial' as CoverPresetStyle, palette: 'indigo' as CoverPresetPalette };
  const styleSpec = getCoverPresetStyle(picked.style);
  return {
    style: picked.style,
    palette: picked.palette,
    font: styleSpec.defaultFont,
    size: 'md',
    align: styleSpec.defaultAlign,
    pattern: styleSpec.defaultPattern,
    ...(picked.bg ? { bg: picked.bg } : {}),
    ...(picked.accent ? { accent: picked.accent } : {}),
    showAuthor: true,
    showBadge: true,
  };
}

function renderResolvedCover({
  config,
  title,
  author,
  type,
  fileFormat,
  compact,
  className,
}: {
  config: ResolvedCoverPreset;
  title: string;
  author: string;
  type: ItemType;
  fileFormat: FileFormat;
  compact: boolean;
  className?: string;
}) {
  const palette = buildEffectiveCoverPalette(
    config.palette,
    config.bg,
    config.accent,
  );
  const ringClass = palette.isLight
    ? 'ring-1 ring-inset ring-black/10'
    : 'ring-1 ring-inset ring-white/10';
  const typeLabel = type.toUpperCase();
  const fontClass = FONT_CLASS[config.font];
  const alignClass = ALIGN_TEXT_CLASS[config.align];
  const ruleAlignClass = ALIGN_RULE_CLASS[config.align];
  const patternStyle = getPatternStyle(config.pattern, palette);
  const titleFontSize = compact
    ? COMPACT_TITLE_SIZE
    : PRESET_TITLE_SIZES[config.size];
  const illustratedTitleSize = compact
    ? COMPACT_TITLE_SIZE
    : ILLUSTRATED_TITLE_SIZES[config.size];
  const authorFontSize = PRESET_AUTHOR_SIZES[config.size];
  const lineClampClass =
    config.size === 'xl'
      ? 'line-clamp-3'
      : config.size === 'sm'
        ? 'line-clamp-5'
        : 'line-clamp-4';

  // 1. Orbit (Agile Strategy Guide)
  if (config.style === 'orbit') {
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
          ...patternStyle,
        }}
      >
        <div className={cn('z-[1] space-y-0.5', alignClass)}>
          <p
            className={cn(
              'line-clamp-3 font-bold leading-[1.06] tracking-[-0.025em]',
              fontClass,
            )}
            style={{ fontSize: illustratedTitleSize }}
          >
            {title}
          </p>
        </div>

        <div className="my-auto flex min-h-0 flex-1 items-center justify-center py-1">
          <div className="aspect-[4/3] w-[88%] max-h-full">
            <OrbitArtwork palette={palette} />
          </div>
        </div>

        {!compact && config.showAuthor ? (
          <div className={cn('z-[1] space-y-1', alignClass)}>
            <div
              className="h-px w-full opacity-40"
              style={{ backgroundColor: palette.border }}
            />
            <p
              className="truncate font-sans font-semibold tracking-tight"
              style={{ fontSize: authorFontSize, color: palette.muted }}
            >
              {author || fileFormat.toUpperCase()}
            </p>
          </div>
        ) : null}
      </div>
    );
  }

  // 2. Manifesto (Anduril Comms Strategy)
  if (config.style === 'manifesto') {
    const manifestoPattern =
      config.pattern === 'none'
        ? getPatternStyle('diagonal', palette)
        : patternStyle;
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
          ...manifestoPattern,
        }}
      >
        {!compact && config.showBadge ? (
          <div
            className={cn(
              'flex items-center justify-between font-mono uppercase tracking-[0.18em]',
              config.align === 'right' && 'flex-row-reverse',
            )}
            style={{ fontSize: META_SIZE, color: palette.muted }}
          >
            <span>{typeLabel}</span>
            <span>{fileFormat}</span>
          </div>
        ) : (
          <div />
        )}

        <div className={cn('my-auto py-2', alignClass)}>
          <p
            className={cn(
              lineClampClass,
              'font-extrabold uppercase leading-[1.04] tracking-[-0.02em]',
              fontClass,
            )}
            style={{ fontSize: titleFontSize }}
          >
            {title}
          </p>
        </div>

        {!compact ? (
          <div className={cn('space-y-1.5', alignClass)}>
            <div
              className={cn('h-[3px] w-7 rounded-xs', ruleAlignClass)}
              style={{ backgroundColor: palette.accent }}
            />
            {config.showAuthor ? (
              <p
                className="truncate font-mono uppercase tracking-[0.12em]"
                style={{ fontSize: META_SIZE, color: palette.muted }}
              >
                {author || fileFormat.toUpperCase()}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  // 3. Collage / Galería (The Artist's Struggle for Integrity)
  if (config.style === 'collage') {
    const { lead, tail } = splitTrailingAccentWord(title);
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
          ...patternStyle,
        }}
      >
        <div className={cn('space-y-1', alignClass)}>
          {!compact && config.showBadge ? (
            <div
              className="flex items-center justify-between border-b pb-1 font-mono uppercase tracking-[0.16em]"
              style={{
                fontSize: META_SIZE,
                color: palette.muted,
                borderColor: palette.border,
              }}
            >
              <span>{typeLabel}</span>
              <span>{fileFormat}</span>
            </div>
          ) : null}

          <p
            className={cn(
              'line-clamp-3 font-semibold leading-[1.08] tracking-tight',
              fontClass,
            )}
            style={{ fontSize: illustratedTitleSize }}
          >
            {tail ? (
              <>
                {lead}{' '}
                <span className="italic" style={{ color: palette.accent }}>
                  {tail}
                </span>
              </>
            ) : (
              title
            )}
          </p>

          {!compact && config.showAuthor && author ? (
            <p
              className="truncate font-mono uppercase tracking-[0.1em]"
              style={{ fontSize: META_SIZE, color: palette.muted }}
            >
              {author}
            </p>
          ) : null}
        </div>

        <div
          className="mt-2 min-h-0 flex-1 overflow-hidden rounded-[3px] border"
          style={{ borderColor: palette.border }}
        >
          <CollageArtwork palette={palette} />
        </div>
      </div>
    );
  }

  // 4. Compass / Brújula (Effectual Entrepreneurship)
  if (config.style === 'compass') {
    const { lead, tail } = splitTrailingAccentWord(title);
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
          ...patternStyle,
        }}
      >
        <div className={cn('space-y-1', alignClass)}>
          {!compact && config.showBadge ? (
            <p
              className="font-mono uppercase tracking-[0.18em]"
              style={{ fontSize: META_SIZE, color: palette.muted }}
            >
              {typeLabel} · {fileFormat}
            </p>
          ) : null}
          <p
            className={cn(
              'line-clamp-3 font-medium leading-[1.08] tracking-tight',
              fontClass,
            )}
            style={{ fontSize: illustratedTitleSize }}
          >
            {tail ? (
              <>
                {lead} <span className="italic">{tail}</span>
              </>
            ) : (
              title
            )}
          </p>
        </div>

        <div className="my-auto flex min-h-0 flex-1 items-center justify-center py-0.5">
          <div className="aspect-[5/4] w-[84%] max-h-full">
            <CompassArtwork palette={palette} />
          </div>
        </div>

        {!compact && config.showAuthor ? (
          <div className={cn('space-y-1', alignClass)}>
            <div
              className={cn('h-px w-10 opacity-60', ruleAlignClass)}
              style={{ backgroundColor: palette.accent }}
            />
            <p
              className="truncate font-mono uppercase tracking-[0.14em]"
              style={{ fontSize: META_SIZE, color: palette.muted }}
            >
              {author || fileFormat.toUpperCase()}
            </p>
          </div>
        ) : null}
      </div>
    );
  }

  // 5. Horizon / Horizonte (Strategic Independent)
  if (config.style === 'horizon') {
    const { lead, tail } = splitTrailingAccentWord(title);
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
          ...patternStyle,
        }}
      >
        <div
          className={cn('z-[1] space-y-1', alignClass)}
          style={{
            padding: compact ? 4 : STANDARD_PADDING,
            paddingBottom: compact ? 2 : 6,
          }}
        >
          {!compact && config.showBadge ? (
            <p
              className="font-mono uppercase tracking-[0.16em]"
              style={{ fontSize: META_SIZE, color: palette.muted }}
            >
              {typeLabel} · {fileFormat}
            </p>
          ) : null}
          <p
            className={cn(
              'line-clamp-3 font-semibold leading-[1.08] tracking-tight',
              fontClass,
            )}
            style={{ fontSize: illustratedTitleSize }}
          >
            {tail ? (
              <>
                {lead}{' '}
                <span className="italic font-normal" style={{ color: palette.accent }}>
                  {tail}
                </span>
              </>
            ) : (
              title
            )}
          </p>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col justify-end">
          <div className="h-full w-full">
            <HorizonArtwork palette={palette} />
          </div>
          {!compact && config.showAuthor ? (
            <div
              className={cn(
                'pointer-events-none absolute inset-x-0 bottom-0 px-3 py-2',
                alignClass,
              )}
            >
              <p
                className="truncate font-mono uppercase tracking-[0.14em]"
                style={{ fontSize: META_SIZE, color: palette.ink }}
              >
                {author || fileFormat.toUpperCase()}
              </p>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // 6. Arc / Escena (PIP Decks: Storyteller Tactics)
  if (config.style === 'arc') {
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
          ...patternStyle,
        }}
      >
        {/* Top theatrical spotlight + curve */}
        <div className="relative h-[54%] w-full overflow-hidden">
          <ArcBeamsArtwork palette={palette} />
          {!compact && config.showBadge ? (
            <span
              className="absolute top-2.5 left-2.5 rounded-xs px-1.5 py-0.5 font-mono font-semibold uppercase tracking-[0.12em]"
              style={{
                fontSize: META_SIZE,
                backgroundColor: palette.accent,
                color: '#141418',
              }}
            >
              {typeLabel}
            </span>
          ) : null}
        </div>

        {/* Bottom crisp card */}
        <div className="flex min-h-0 flex-1 p-2 pt-0">
          <div
            className={cn(
              'flex h-full w-full flex-col justify-between rounded-sm px-2.5 py-2 shadow-sm',
              alignClass,
            )}
            style={{ backgroundColor: palette.cardBg, color: palette.cardInk }}
          >
            <p
              className={cn(
                'line-clamp-3 font-bold leading-[1.1] tracking-tight',
                fontClass,
              )}
              style={{ fontSize: illustratedTitleSize }}
            >
              {title}
            </p>
            {!compact && config.showAuthor ? (
              <div className="flex items-center justify-between gap-2 border-t border-current/15 pt-1">
                <p
                  className="truncate font-sans font-medium opacity-70"
                  style={{ fontSize: authorFontSize }}
                >
                  {author || fileFormat.toUpperCase()}
                </p>
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: palette.accent }}
                />
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  // 7. Bauhaus (PIP Decks: Brand Tactics)
  if (config.style === 'bauhaus') {
    const { lead, tail } = splitTrailingAccentWord(title);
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
          ...patternStyle,
        }}
      >
        <div className={cn('space-y-1', alignClass)}>
          {!compact && config.showBadge ? (
            <div className="flex items-center justify-between">
              <span
                className="rounded-xs px-1.5 py-0.5 font-mono font-semibold uppercase tracking-[0.14em]"
                style={{
                  fontSize: META_SIZE,
                  backgroundColor: palette.ink,
                  color: palette.bg,
                }}
              >
                {typeLabel}
              </span>
              <span
                className="font-mono uppercase"
                style={{ fontSize: META_SIZE, color: palette.muted }}
              >
                {fileFormat}
              </span>
            </div>
          ) : null}

          <p
            className={cn(
              'line-clamp-3 font-extrabold leading-[1.06] tracking-[-0.025em]',
              fontClass,
            )}
            style={{ fontSize: illustratedTitleSize }}
          >
            {tail ? (
              <>
                {lead}{' '}
                <span style={{ color: palette.accent }}>{tail}</span>
              </>
            ) : (
              title
            )}
          </p>
        </div>

        <div className="my-1.5 flex min-h-0 flex-1 items-center">
          <BauhausArtwork palette={palette} />
        </div>

        {!compact && config.showAuthor ? (
          <p
            className={cn(
              'truncate font-mono uppercase tracking-[0.12em]',
              alignClass,
            )}
            style={{ fontSize: META_SIZE, color: palette.muted }}
          >
            {author || fileFormat.toUpperCase()}
          </p>
        ) : null}
      </div>
    );
  }

  // 8. Network / Grafo (Local-First Software)
  if (config.style === 'network') {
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
          ...patternStyle,
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[3px]"
          style={{ backgroundColor: palette.accent }}
        />

        <div className={cn('space-y-1 pt-0.5', alignClass)}>
          {!compact && config.showBadge ? (
            <p
              className="font-mono uppercase tracking-[0.14em]"
              style={{ fontSize: META_SIZE, color: palette.muted }}
            >
              {typeLabel} · {fileFormat}
            </p>
          ) : null}
          <p
            className={cn(
              'line-clamp-3 font-bold leading-[1.08] tracking-tight',
              fontClass,
            )}
            style={{ fontSize: illustratedTitleSize }}
          >
            {title}
          </p>
        </div>

        <div className="my-1 flex min-h-0 flex-1 items-center justify-center">
          <div className="aspect-[4/3] w-[90%] max-h-full">
            <NetworkArtwork palette={palette} />
          </div>
        </div>

        {!compact && config.showAuthor ? (
          <div
            className={cn('border-t pt-1', alignClass)}
            style={{ borderColor: palette.border }}
          >
            <p
              className="truncate font-sans font-semibold"
              style={{ fontSize: authorFontSize, color: palette.muted }}
            >
              {author || fileFormat.toUpperCase()}
            </p>
          </div>
        ) : null}
      </div>
    );
  }

  // 9. Minimal
  if (config.style === 'minimal') {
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
          ...patternStyle,
        }}
      >
        {!compact && config.showBadge ? (
          <div
            className="flex items-center justify-between font-mono uppercase tracking-[0.16em]"
            style={{ fontSize: META_SIZE, color: palette.muted }}
          >
            <span>{typeLabel}</span>
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: palette.accent }}
            />
          </div>
        ) : (
          <div />
        )}

        <div className={cn('my-auto space-y-2.5 py-1', alignClass)}>
          <p
            className={cn(
              lineClampClass,
              'font-semibold leading-[1.08] tracking-tight',
              fontClass,
            )}
            style={{ fontSize: titleFontSize }}
          >
            {title}
          </p>
          {!compact ? (
            <div
              aria-hidden="true"
              className={cn('h-[2.5px] w-8 rounded-full', ruleAlignClass)}
              style={{ backgroundColor: palette.rule }}
            />
          ) : null}
        </div>

        {!compact && config.showAuthor ? (
          <p
            className={cn('truncate font-sans font-medium', alignClass)}
            style={{ fontSize: authorFontSize, color: palette.muted }}
          >
            {author || fileFormat.toUpperCase()}
          </p>
        ) : (
          <div />
        )}
      </div>
    );
  }

  // 10. Framed
  if (config.style === 'framed') {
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
          padding: compact ? 3 : 'clamp(8px, 6cqw, 16px)',
          ...patternStyle,
        }}
      >
        <div
          className="flex h-full w-full flex-col justify-between rounded-[3px] border"
          style={{
            borderColor: palette.border,
            backgroundColor: palette.surface,
            padding: compact ? 4 : 'clamp(9px, 7cqw, 18px)',
          }}
        >
          {!compact && config.showBadge ? (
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
          ) : (
            <div />
          )}

          <div className={cn('my-auto py-1', alignClass)}>
            <p
              className={cn(
                lineClampClass,
                'font-semibold leading-[1.1] tracking-tight',
                fontClass,
              )}
              style={{ fontSize: titleFontSize }}
            >
              {title}
            </p>
          </div>

          {!compact && config.showAuthor ? (
            <div className={cn('space-y-1.5', alignClass)}>
              <div
                className={cn('h-px w-9', ruleAlignClass)}
                style={{ backgroundColor: palette.rule }}
              />
              <p
                className="truncate font-sans font-medium"
                style={{ fontSize: authorFontSize, color: palette.muted }}
              >
                {author || fileFormat.toUpperCase()}
              </p>
            </div>
          ) : (
            <div />
          )}
        </div>
      </div>
    );
  }

  // 11. Grid
  if (config.style === 'grid') {
    const gridPattern =
      config.pattern === 'none'
        ? getPatternStyle('dots', palette)
        : patternStyle;
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md',
          ringClass,
          className,
        )}
        style={{
          backgroundColor: palette.bg,
          padding: compact ? 4 : STANDARD_PADDING,
          ...gridPattern,
        }}
      >
        <div
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-[4px]"
          style={{ backgroundColor: palette.accent }}
        />

        {!compact && config.showBadge ? (
          <div
            className="flex items-center justify-between pl-1 font-mono uppercase tracking-[0.12em]"
            style={{ fontSize: META_SIZE, color: palette.muted }}
          >
            <span>{typeLabel}</span>
            <span>{fileFormat}</span>
          </div>
        ) : (
          <div />
        )}

        <div
          className={cn('mt-auto rounded-sm p-2.5 shadow-sm', alignClass)}
          style={{ backgroundColor: palette.cardBg, color: palette.cardInk }}
        >
          <p
            className={cn(
              lineClampClass,
              'font-bold leading-[1.1] tracking-tight',
              fontClass,
            )}
            style={{ fontSize: illustratedTitleSize }}
          >
            {title}
          </p>
          {!compact && config.showAuthor && author ? (
            <p
              className="mt-1.5 truncate font-serif italic opacity-75"
              style={{ fontSize: authorFontSize }}
            >
              {author}
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  // 12. Paper / Académica
  if (config.style === 'paper') {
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
          ...patternStyle,
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 border-l-[14px] border-t-[14px] border-t-background"
          style={{ borderLeftColor: palette.surface }}
        />

        <div className={cn('space-y-2 pr-2', alignClass)}>
          {!compact && config.showBadge ? (
            <div
              className={cn(
                'flex items-center gap-1.5 font-mono uppercase tracking-[0.14em]',
                config.align === 'center' && 'justify-center',
                config.align === 'right' && 'justify-end',
              )}
              style={{ fontSize: META_SIZE, color: palette.muted }}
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
            className={cn(
              lineClampClass,
              'font-semibold leading-[1.1] tracking-tight',
              fontClass,
            )}
            style={{ fontSize: titleFontSize }}
          >
            {title}
          </p>
        </div>

        {!compact ? (
          <div className={cn('space-y-2 pt-2', alignClass)}>
            {config.showAuthor && author ? (
              <p
                className="truncate font-sans font-medium"
                style={{ fontSize: authorFontSize, color: palette.muted }}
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
                className={cn('h-[2px] w-[62%] rounded-full', ruleAlignClass)}
                style={{ backgroundColor: palette.ink }}
              />
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // 13. Gradient
  if (config.style === 'gradient') {
    return (
      <div
        className={cn(
          '@container relative flex h-full w-full flex-col justify-between overflow-hidden rounded-md',
          ringClass,
          className,
        )}
        style={{
          backgroundColor: palette.bg,
          backgroundImage: `radial-gradient(circle at 86% 14%, ${palette.accent}55 0%, transparent 56%), linear-gradient(155deg, ${palette.surface} 0%, ${palette.bg} 78%)`,
          color: palette.ink,
          padding: compact ? 4 : STANDARD_PADDING,
        }}
      >
        {!compact && config.showBadge ? (
          <div
            className="flex items-center justify-between font-mono uppercase tracking-[0.16em]"
            style={{ fontSize: META_SIZE, color: palette.muted }}
          >
            <span>{typeLabel}</span>
            <span>{fileFormat}</span>
          </div>
        ) : (
          <div />
        )}

        <div className={cn('my-auto space-y-2.5 py-1', alignClass)}>
          <p
            className={cn(
              lineClampClass,
              'font-semibold leading-[1.08] tracking-tight',
              fontClass,
            )}
            style={{ fontSize: titleFontSize }}
          >
            {title}
          </p>
          {!compact ? (
            <div
              aria-hidden="true"
              className={cn('h-[3px] w-9 rounded-full', ruleAlignClass)}
              style={{ backgroundColor: palette.accent }}
            />
          ) : null}
        </div>

        {!compact && config.showAuthor ? (
          <p
            className={cn('truncate font-sans font-medium', alignClass)}
            style={{ fontSize: authorFontSize, color: palette.muted }}
          >
            {author || fileFormat.toUpperCase()}
          </p>
        ) : (
          <div />
        )}
      </div>
    );
  }

  // 14. Swiss
  if (config.style === 'swiss') {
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
          ...patternStyle,
        }}
      >
        <div
          className="flex h-[22%] w-full items-end justify-between px-3 pb-2"
          style={{ backgroundColor: palette.accent, color: '#111114' }}
        >
          {!compact && config.showBadge ? (
            <>
              <span
                className="font-mono font-bold uppercase tracking-[0.16em]"
                style={{ fontSize: META_SIZE }}
              >
                {typeLabel}
              </span>
              <span
                className="font-mono font-semibold uppercase"
                style={{ fontSize: META_SIZE }}
              >
                {fileFormat}
              </span>
            </>
          ) : null}
        </div>

        <div
          className="flex min-h-0 flex-1 flex-col justify-between"
          style={{ padding: compact ? 4 : STANDARD_PADDING }}
        >
          <div className={cn('my-auto py-1', alignClass)}>
            <p
              className={cn(
                lineClampClass,
                'font-extrabold leading-[1.06] tracking-[-0.025em]',
                fontClass,
              )}
              style={{ fontSize: titleFontSize }}
            >
              {title}
            </p>
          </div>

          {!compact && config.showAuthor ? (
            <p
              className={cn(
                'truncate border-t pt-1.5 font-sans font-medium',
                alignClass,
              )}
              style={{
                fontSize: authorFontSize,
                color: palette.muted,
                borderColor: palette.border,
              }}
            >
              {author || fileFormat.toUpperCase()}
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  // 15. Editorial (default)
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
        ...patternStyle,
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-[5.5%] border-r"
        style={{
          backgroundColor: palette.spine,
          borderRightColor: palette.border,
        }}
      />

      {!compact ? (
        <div
          className={cn(
            'flex items-center justify-between gap-2',
            config.align === 'right' && 'flex-row-reverse',
          )}
        >
          <div
            aria-hidden="true"
            className="h-[2.5px] w-7 rounded-full"
            style={{ backgroundColor: palette.rule }}
          />
          {config.showBadge ? (
            <span
              className="font-mono uppercase tracking-[0.14em]"
              style={{ fontSize: META_SIZE, color: palette.muted }}
            >
              {typeLabel}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className={cn('my-auto py-1', alignClass)}>
        <p
          className={cn(
            lineClampClass,
            'font-semibold leading-[1.1] tracking-tight',
            fontClass,
          )}
          style={{ fontSize: titleFontSize }}
        >
          {title}
        </p>
      </div>

      {!compact && config.showAuthor ? (
        <div className={cn('space-y-1', alignClass)}>
          <div
            className="h-px w-full"
            style={{ backgroundColor: palette.border }}
          />
          <p
            className="truncate font-sans font-medium"
            style={{ fontSize: authorFontSize, color: palette.muted }}
          >
            {author || fileFormat.toUpperCase()}
          </p>
        </div>
      ) : (
        <div />
      )}
    </div>
  );
}

/**
 * Editorial & geometric illustrated cover rendered dynamically from `coverPreset`
 * (legacy `<style>:<palette>` or v2 JSON config), or deterministically selected
 * from curated defaults when `coverPreset` is null.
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
  const resolved =
    resolveCoverPreset(coverPreset) ?? resolveAutoDefaultPreset(id, title, type);

  return renderResolvedCover({
    config: resolved,
    title,
    author,
    type,
    fileFormat,
    compact,
    className,
  });
});
