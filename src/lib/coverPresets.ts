export type CoverPresetStyle =
  | 'editorial'
  | 'minimal'
  | 'framed'
  | 'grid'
  | 'paper'
  | 'gradient'
  | 'swiss'
  | 'orbit'
  | 'manifesto'
  | 'collage'
  | 'compass'
  | 'horizon'
  | 'arc'
  | 'bauhaus'
  | 'network';

export type CoverPresetPalette =
  | 'indigo'
  | 'emerald'
  | 'plum'
  | 'terracotta'
  | 'crimson'
  | 'ocean'
  | 'slate'
  | 'ivory'
  | 'sage'
  | 'amber'
  | 'obsidian'
  | 'cobalt'
  | 'forest'
  | 'sand'
  | 'blush';

export type CoverPresetFont = 'serif' | 'sans' | 'mono';
export type CoverPresetTitleSize = 'sm' | 'md' | 'lg' | 'xl';
export type CoverPresetAlign = 'left' | 'center' | 'right';
export type CoverPresetPattern = 'none' | 'dots' | 'lines' | 'grid' | 'diagonal';

export interface CoverPresetStyleSpec {
  id: CoverPresetStyle;
  label: string;
  description: string;
  defaultAlign: CoverPresetAlign;
  defaultFont: CoverPresetFont;
  defaultPattern: CoverPresetPattern;
}

export interface CoverPresetPaletteSpec {
  id: CoverPresetPalette;
  label: string;
  isLight: boolean;
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  accent: string;
  rule: string;
  border: string;
  spine: string;
  cardBg: string;
  cardInk: string;
  dotGrid: string;
}

export interface CoverPresetOptions {
  font?: CoverPresetFont;
  size?: CoverPresetTitleSize;
  align?: CoverPresetAlign;
  pattern?: CoverPresetPattern;
  bg?: string;
  accent?: string;
  showAuthor?: boolean;
  showBadge?: boolean;
}

export interface ParsedCoverPreset extends CoverPresetOptions {
  style: CoverPresetStyle;
  palette: CoverPresetPalette;
}

export interface ResolvedCoverPreset {
  style: CoverPresetStyle;
  palette: CoverPresetPalette;
  font: CoverPresetFont;
  size: CoverPresetTitleSize;
  align: CoverPresetAlign;
  pattern: CoverPresetPattern;
  bg?: string;
  accent?: string;
  showAuthor: boolean;
  showBadge: boolean;
}

export const COVER_PRESET_FONTS: ReadonlyArray<{
  id: CoverPresetFont;
  label: string;
}> = [
  { id: 'serif', label: 'Serif' },
  { id: 'sans', label: 'Sans' },
  { id: 'mono', label: 'Mono' },
] as const;

export const COVER_PRESET_SIZES: ReadonlyArray<{
  id: CoverPresetTitleSize;
  label: string;
  shortLabel: string;
}> = [
  { id: 'sm', label: 'Compacto', shortLabel: 'S' },
  { id: 'md', label: 'Normal', shortLabel: 'M' },
  { id: 'lg', label: 'Grande', shortLabel: 'L' },
  { id: 'xl', label: 'Muy grande', shortLabel: 'XL' },
] as const;

export const COVER_PRESET_ALIGNS: ReadonlyArray<{
  id: CoverPresetAlign;
  label: string;
}> = [
  { id: 'left', label: 'Izquierda' },
  { id: 'center', label: 'Centrado' },
  { id: 'right', label: 'Derecha' },
] as const;

export const COVER_PRESET_PATTERNS: ReadonlyArray<{
  id: CoverPresetPattern;
  label: string;
}> = [
  { id: 'none', label: 'Lisa' },
  { id: 'dots', label: 'Puntos' },
  { id: 'lines', label: 'Líneas' },
  { id: 'grid', label: 'Malla' },
  { id: 'diagonal', label: 'Diagonal' },
] as const;

export const COVER_PRESET_STYLES: readonly CoverPresetStyleSpec[] = [
  {
    id: 'orbit',
    label: 'Órbita',
    description: 'Anillos geométricos entrelazados en dos tonos con titular audaz.',
    defaultAlign: 'left',
    defaultFont: 'sans',
    defaultPattern: 'none',
  },
  {
    id: 'manifesto',
    label: 'Manifiesto',
    description: 'Póster tipográfico de alto impacto con líneas diagonales y barra de acento.',
    defaultAlign: 'left',
    defaultFont: 'sans',
    defaultPattern: 'diagonal',
  },
  {
    id: 'collage',
    label: 'Galería',
    description: 'Lámina artística geométrica mid-century enmarcada con acento editorial.',
    defaultAlign: 'left',
    defaultFont: 'serif',
    defaultPattern: 'none',
  },
  {
    id: 'compass',
    label: 'Brújula',
    description: 'Astrolabio dorado centrado sobre constelación geométrica punteada.',
    defaultAlign: 'center',
    defaultFont: 'serif',
    defaultPattern: 'none',
  },
  {
    id: 'horizon',
    label: 'Horizonte',
    description: 'Escalera arquitectónica ascendente y sol naciente minimalista.',
    defaultAlign: 'left',
    defaultFont: 'serif',
    defaultPattern: 'none',
  },
  {
    id: 'arc',
    label: 'Escena',
    description: 'Haces luminosos con curva narrativa y tarjeta inferior de título.',
    defaultAlign: 'left',
    defaultFont: 'sans',
    defaultPattern: 'none',
  },
  {
    id: 'bauhaus',
    label: 'Bauhaus',
    description: 'Mosaico geométrico modernista de formas primarias y pastilla superior.',
    defaultAlign: 'left',
    defaultFont: 'sans',
    defaultPattern: 'none',
  },
  {
    id: 'network',
    label: 'Grafo',
    description: 'Diagrama limpio de red distribuida y nodos conectados para papers y guías.',
    defaultAlign: 'left',
    defaultFont: 'sans',
    defaultPattern: 'none',
  },
  {
    id: 'editorial',
    label: 'Editorial',
    description: 'Lomo lateral y tipografía clásica con filete de acento.',
    defaultAlign: 'left',
    defaultFont: 'serif',
    defaultPattern: 'none',
  },
  {
    id: 'minimal',
    label: 'Minimalista',
    description: 'Composición limpia y amplia jerarquía centrada en el título.',
    defaultAlign: 'center',
    defaultFont: 'serif',
    defaultPattern: 'none',
  },
  {
    id: 'framed',
    label: 'Enmarcado',
    description: 'Doble marco interior de colección clásica con blasón tipográfico.',
    defaultAlign: 'center',
    defaultFont: 'serif',
    defaultPattern: 'none',
  },
  {
    id: 'grid',
    label: 'Cuadrícula',
    description: 'Trama técnica con banda de color y tarjeta de título.',
    defaultAlign: 'left',
    defaultFont: 'sans',
    defaultPattern: 'dots',
  },
  {
    id: 'paper',
    label: 'Académica',
    description: 'Esquina doblada y líneas simuladas de artículo o monografía.',
    defaultAlign: 'left',
    defaultFont: 'serif',
    defaultPattern: 'none',
  },
  {
    id: 'gradient',
    label: 'Gradiente',
    description: 'Degradado atmosférico con halo de acento y gran protagonismo tipográfico.',
    defaultAlign: 'left',
    defaultFont: 'serif',
    defaultPattern: 'none',
  },
  {
    id: 'swiss',
    label: 'Suizo',
    description: 'Diseño tipográfico suizo asimétrico con cabecera de color bold.',
    defaultAlign: 'left',
    defaultFont: 'sans',
    defaultPattern: 'none',
  },
] as const;

export interface FeaturedCoverPreset {
  id: string;
  label: string;
  style: CoverPresetStyle;
  palette: CoverPresetPalette;
  options?: CoverPresetOptions;
}

/**
 * Curated signature cover designs showcased as one-click miniature previews in the cover editor.
 */
export const FEATURED_COVER_PRESETS: readonly FeaturedCoverPreset[] = [
  {
    id: 'feat-orbit',
    label: 'Órbita',
    style: 'orbit',
    palette: 'sand',
    options: { bg: '#f3efe4', accent: '#c2410c' },
  },
  {
    id: 'feat-manifesto',
    label: 'Manifiesto',
    style: 'manifesto',
    palette: 'obsidian',
    options: { bg: '#191b1f', accent: '#dc2626' },
  },
  {
    id: 'feat-collage',
    label: 'Galería',
    style: 'collage',
    palette: 'sand',
    options: { bg: '#f4efe3', accent: '#d97706' },
  },
  {
    id: 'feat-compass',
    label: 'Brújula',
    style: 'compass',
    palette: 'cobalt',
    options: { bg: '#12203f', accent: '#eab308' },
  },
  {
    id: 'feat-horizon',
    label: 'Horizonte',
    style: 'horizon',
    palette: 'forest',
    options: { bg: '#123526', accent: '#e7d9b0' },
  },
  {
    id: 'feat-arc',
    label: 'Escena',
    style: 'arc',
    palette: 'plum',
    options: { bg: '#22143d', accent: '#f59e0b' },
  },
  {
    id: 'feat-bauhaus',
    label: 'Bauhaus',
    style: 'bauhaus',
    palette: 'ivory',
    options: { bg: '#f6f3eb', accent: '#dc2626' },
  },
  {
    id: 'feat-network',
    label: 'Grafo',
    style: 'network',
    palette: 'ivory',
    options: { bg: '#f8fafc', accent: '#2563eb' },
  },
] as const;

export const COVER_PRESET_PALETTES: readonly CoverPresetPaletteSpec[] = [
  {
    id: 'indigo',
    label: 'Índigo',
    isLight: false,
    bg: '#182032',
    surface: '#212b42',
    ink: '#f4f6fb',
    muted: '#9eabc8',
    accent: '#818cf8',
    rule: '#818cf8',
    border: 'rgba(165, 180, 252, 0.24)',
    spine: 'rgba(0, 0, 0, 0.34)',
    cardBg: '#f4f6fb',
    cardInk: '#111827',
    dotGrid: 'rgba(129, 140, 248, 0.22)',
  },
  {
    id: 'emerald',
    label: 'Esmeralda',
    isLight: false,
    bg: '#142620',
    surface: '#1b332b',
    ink: '#f1f7f4',
    muted: '#99b8ab',
    accent: '#6ee7b7',
    rule: '#34d399',
    border: 'rgba(110, 231, 183, 0.24)',
    spine: 'rgba(0, 0, 0, 0.34)',
    cardBg: '#f2f7f5',
    cardInk: '#0f201a',
    dotGrid: 'rgba(110, 231, 183, 0.2)',
  },
  {
    id: 'plum',
    label: 'Ciruela',
    isLight: false,
    bg: '#261a2b',
    surface: '#322238',
    ink: '#f7f2f8',
    muted: '#c2a8c9',
    accent: '#c084fc',
    rule: '#c084fc',
    border: 'rgba(192, 132, 252, 0.24)',
    spine: 'rgba(0, 0, 0, 0.34)',
    cardBg: '#f7f3f8',
    cardInk: '#1f1324',
    dotGrid: 'rgba(192, 132, 252, 0.2)',
  },
  {
    id: 'terracotta',
    label: 'Terracota',
    isLight: false,
    bg: '#2e1d19',
    surface: '#3b2621',
    ink: '#f8f2ef',
    muted: '#cbb0a6',
    accent: '#f59e72',
    rule: '#e07a5f',
    border: 'rgba(245, 158, 114, 0.26)',
    spine: 'rgba(0, 0, 0, 0.34)',
    cardBg: '#faf4f1',
    cardInk: '#271612',
    dotGrid: 'rgba(245, 158, 114, 0.2)',
  },
  {
    id: 'crimson',
    label: 'Carmesí',
    isLight: false,
    bg: '#2d151b',
    surface: '#3b1c24',
    ink: '#f9f2f4',
    muted: '#cca5b0',
    accent: '#fb7185',
    rule: '#f43f5e',
    border: 'rgba(251, 113, 133, 0.25)',
    spine: 'rgba(0, 0, 0, 0.35)',
    cardBg: '#faf3f5',
    cardInk: '#241015',
    dotGrid: 'rgba(251, 113, 133, 0.2)',
  },
  {
    id: 'ocean',
    label: 'Océano',
    isLight: false,
    bg: '#10242f',
    surface: '#163140',
    ink: '#f0f7fa',
    muted: '#94b5c4',
    accent: '#38bdf8',
    rule: '#38bdf8',
    border: 'rgba(56, 189, 248, 0.24)',
    spine: 'rgba(0, 0, 0, 0.34)',
    cardBg: '#f2f8fb',
    cardInk: '#0d2029',
    dotGrid: 'rgba(56, 189, 248, 0.2)',
  },
  {
    id: 'slate',
    label: 'Pizarra',
    isLight: false,
    bg: '#1f2229',
    surface: '#2a2e38',
    ink: '#f4f4f6',
    muted: '#a3a8b5',
    accent: '#cbd5e1',
    rule: '#94a3b8',
    border: 'rgba(203, 213, 225, 0.22)',
    spine: 'rgba(0, 0, 0, 0.34)',
    cardBg: '#f4f5f7',
    cardInk: '#181a20',
    dotGrid: 'rgba(148, 163, 184, 0.22)',
  },
  {
    id: 'ivory',
    label: 'Marfil',
    isLight: true,
    bg: '#f2eee6',
    surface: '#e4ddd0',
    ink: '#1c1917',
    muted: '#57534e',
    accent: '#4f46e5',
    rule: '#292524',
    border: 'rgba(28, 25, 23, 0.16)',
    spine: 'rgba(28, 25, 23, 0.08)',
    cardBg: '#1c1917',
    cardInk: '#f5f2eb',
    dotGrid: 'rgba(28, 25, 23, 0.14)',
  },
  {
    id: 'sage',
    label: 'Salvia',
    isLight: true,
    bg: '#e5ece7',
    surface: '#d3dfd7',
    ink: '#16241c',
    muted: '#4a6054',
    accent: '#0f766e',
    rule: '#2f5d4b',
    border: 'rgba(22, 36, 28, 0.16)',
    spine: 'rgba(22, 36, 28, 0.09)',
    cardBg: '#16241c',
    cardInk: '#edf3ef',
    dotGrid: 'rgba(47, 93, 75, 0.18)',
  },
  {
    id: 'amber',
    label: 'Ámbar',
    isLight: false,
    bg: '#241e14',
    surface: '#30281a',
    ink: '#f8f5ee',
    muted: '#c4b69b',
    accent: '#f59e0b',
    rule: '#d99b38',
    border: 'rgba(245, 158, 11, 0.26)',
    spine: 'rgba(0, 0, 0, 0.34)',
    cardBg: '#faf6ee',
    cardInk: '#211b11',
    dotGrid: 'rgba(245, 158, 11, 0.22)',
  },
  {
    id: 'obsidian',
    label: 'Obsidiana',
    isLight: false,
    bg: '#111114',
    surface: '#1c1c22',
    ink: '#f5f5f7',
    muted: '#a1a1aa',
    accent: '#eab308',
    rule: '#eab308',
    border: 'rgba(234, 179, 8, 0.25)',
    spine: 'rgba(255, 255, 255, 0.07)',
    cardBg: '#f5f5f7',
    cardInk: '#111114',
    dotGrid: 'rgba(234, 179, 8, 0.2)',
  },
  {
    id: 'cobalt',
    label: 'Cobalto',
    isLight: false,
    bg: '#132247',
    surface: '#1b3063',
    ink: '#f1f5ff',
    muted: '#9bb2e6',
    accent: '#60a5fa',
    rule: '#60a5fa',
    border: 'rgba(96, 165, 250, 0.28)',
    spine: 'rgba(0, 0, 0, 0.34)',
    cardBg: '#f1f5ff',
    cardInk: '#0f1b38',
    dotGrid: 'rgba(96, 165, 250, 0.22)',
  },
  {
    id: 'forest',
    label: 'Bosque',
    isLight: false,
    bg: '#112218',
    surface: '#193123',
    ink: '#f0f7f2',
    muted: '#95b6a0',
    accent: '#a3e635',
    rule: '#84cc16',
    border: 'rgba(163, 230, 53, 0.24)',
    spine: 'rgba(0, 0, 0, 0.35)',
    cardBg: '#f2f7f3',
    cardInk: '#0e1d14',
    dotGrid: 'rgba(163, 230, 53, 0.18)',
  },
  {
    id: 'sand',
    label: 'Arena',
    isLight: true,
    bg: '#ede6d6',
    surface: '#dfd5bf',
    ink: '#2c241b',
    muted: '#6b5c49',
    accent: '#b45309',
    rule: '#92400e',
    border: 'rgba(44, 36, 27, 0.17)',
    spine: 'rgba(44, 36, 27, 0.09)',
    cardBg: '#2c241b',
    cardInk: '#f5efe2',
    dotGrid: 'rgba(146, 64, 14, 0.16)',
  },
  {
    id: 'blush',
    label: 'Rosa',
    isLight: true,
    bg: '#f3e8ec',
    surface: '#e5d4db',
    ink: '#2e1420',
    muted: '#6e4557',
    accent: '#be123c',
    rule: '#9f1239',
    border: 'rgba(46, 20, 32, 0.16)',
    spine: 'rgba(46, 20, 32, 0.08)',
    cardBg: '#2e1420',
    cardInk: '#faf1f4',
    dotGrid: 'rgba(190, 18, 60, 0.16)',
  },
] as const;

const STYLE_MAP = new Map<string, CoverPresetStyleSpec>(
  COVER_PRESET_STYLES.map((style) => [style.id, style]),
);

const PALETTE_MAP = new Map<string, CoverPresetPaletteSpec>(
  COVER_PRESET_PALETTES.map((palette) => [palette.id, palette]),
);

const FONT_SET = new Set<string>(['serif', 'sans', 'mono']);
const SIZE_SET = new Set<string>(['sm', 'md', 'lg', 'xl']);
const ALIGN_SET = new Set<string>(['left', 'center', 'right']);
const PATTERN_SET = new Set<string>(['none', 'dots', 'lines', 'grid', 'diagonal']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const V2_ALLOWED_KEYS = new Set<string>([
  'v',
  'style',
  'palette',
  'font',
  'size',
  'align',
  'pattern',
  'bg',
  'accent',
  'showAuthor',
  'showBadge',
]);

export function isValidHexColor(raw: unknown): raw is string {
  return typeof raw === 'string' && HEX_COLOR_RE.test(raw);
}

function normalizeHex(hex: string): string {
  return hex.toLowerCase();
}

function parseHexRgb(hex: string): [number, number, number] {
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return [r, g, b];
}

function mixHex(
  hexA: string,
  hexB: string,
  weightB: number,
): string {
  const [r1, g1, b1] = parseHexRgb(hexA);
  const [r2, g2, b2] = parseHexRgb(hexB);
  const w = Math.min(1, Math.max(0, weightB));
  const r = Math.round(r1 * (1 - w) + r2 * w);
  const g = Math.round(g1 * (1 - w) + g2 * w);
  const b = Math.round(b1 * (1 - w) + b2 * w);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHexRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function isLightHexColor(hex: string): boolean {
  const [r, g, b] = parseHexRgb(hex);
  const toLinear = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum =
    0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return lum > 0.38;
}

/**
 * Computes a cohesive palette from a curated base palette with optional custom hex overrides
 * for background and accent colors, automatically picking high-contrast text and borders.
 */
export function buildEffectiveCoverPalette(
  paletteId: CoverPresetPalette,
  customBg?: string,
  customAccent?: string,
): CoverPresetPaletteSpec {
  const base = getCoverPresetPalette(paletteId);
  const hasBg = isValidHexColor(customBg);
  const hasAccent = isValidHexColor(customAccent);
  if (!hasBg && !hasAccent) {
    return base;
  }

  const bg = hasBg ? normalizeHex(customBg) : base.bg;
  const accent = hasAccent ? normalizeHex(customAccent) : base.accent;
  const isLight = hasBg ? isLightHexColor(bg) : base.isLight;

  const surface = hasBg
    ? isLight
      ? mixHex(bg, '#000000', 0.07)
      : mixHex(bg, '#ffffff', 0.08)
    : base.surface;
  const ink = hasBg ? (isLight ? '#17171b' : '#f6f7fa') : base.ink;
  const muted = hasBg
    ? isLight
      ? mixHex('#17171b', bg, 0.35)
      : mixHex('#f6f7fa', bg, 0.35)
    : base.muted;
  const border = hasBg || hasAccent
    ? isLight
      ? hexToRgba('#17171b', 0.17)
      : hexToRgba(accent, 0.28)
    : base.border;
  const spine = hasBg
    ? isLight
      ? 'rgba(0, 0, 0, 0.09)'
      : 'rgba(0, 0, 0, 0.34)'
    : base.spine;
  const cardBg = hasBg
    ? isLight
      ? '#17171b'
      : '#f5f6fa'
    : base.cardBg;
  const cardInk = hasBg
    ? isLight
      ? '#f5f6fa'
      : '#14151a'
    : base.cardInk;
  const dotGrid = hasAccent
    ? hexToRgba(accent, isLight ? 0.22 : 0.24)
    : isLight
      ? 'rgba(23, 23, 27, 0.15)'
      : base.dotGrid;

  return {
    ...base,
    isLight,
    bg,
    surface,
    ink,
    muted,
    accent,
    rule: accent,
    border,
    spine,
    cardBg,
    cardInk,
    dotGrid,
  };
}

export function formatCoverPreset(
  style: CoverPresetStyle,
  palette: CoverPresetPalette,
  options?: CoverPresetOptions,
): string {
  const styleSpec = getCoverPresetStyle(style);
  const payload: Record<string, unknown> = {
    v: 2,
    style,
    palette,
  };
  let hasExtended = false;

  if (options?.font && options.font !== styleSpec.defaultFont) {
    payload.font = options.font;
    hasExtended = true;
  }
  if (options?.size && options.size !== 'md') {
    payload.size = options.size;
    hasExtended = true;
  }
  if (options?.align && options.align !== styleSpec.defaultAlign) {
    payload.align = options.align;
    hasExtended = true;
  }
  if (options?.pattern && options.pattern !== styleSpec.defaultPattern) {
    payload.pattern = options.pattern;
    hasExtended = true;
  }
  if (options?.bg && isValidHexColor(options.bg)) {
    payload.bg = normalizeHex(options.bg);
    hasExtended = true;
  }
  if (options?.accent && isValidHexColor(options.accent)) {
    payload.accent = normalizeHex(options.accent);
    hasExtended = true;
  }
  if (options?.showAuthor === false) {
    payload.showAuthor = false;
    hasExtended = true;
  }
  if (options?.showBadge === false) {
    payload.showBadge = false;
    hasExtended = true;
  }

  if (!hasExtended) {
    return `${style}:${palette}`;
  }
  return JSON.stringify(payload);
}

export function parseCoverPreset(
  raw: string | null | undefined,
): ParsedCoverPreset | null {
  if (!raw || typeof raw !== 'string' || raw.length > 512) {
    return null;
  }

  if (raw.startsWith('{')) {
    if (!raw.startsWith('{"v":2,') || !raw.endsWith('}')) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
      }
      for (const key of Object.keys(parsed)) {
        if (!V2_ALLOWED_KEYS.has(key)) return null;
      }
      if (parsed.v !== 2) return null;
      if (
        typeof parsed.style !== 'string' ||
        !STYLE_MAP.has(parsed.style) ||
        typeof parsed.palette !== 'string' ||
        !PALETTE_MAP.has(parsed.palette)
      ) {
        return null;
      }

      const out: ParsedCoverPreset = {
        style: parsed.style as CoverPresetStyle,
        palette: parsed.palette as CoverPresetPalette,
      };

      if (parsed.font !== undefined) {
        if (typeof parsed.font !== 'string' || !FONT_SET.has(parsed.font)) {
          return null;
        }
        out.font = parsed.font as CoverPresetFont;
      }
      if (parsed.size !== undefined) {
        if (typeof parsed.size !== 'string' || !SIZE_SET.has(parsed.size)) {
          return null;
        }
        out.size = parsed.size as CoverPresetTitleSize;
      }
      if (parsed.align !== undefined) {
        if (typeof parsed.align !== 'string' || !ALIGN_SET.has(parsed.align)) {
          return null;
        }
        out.align = parsed.align as CoverPresetAlign;
      }
      if (parsed.pattern !== undefined) {
        if (
          typeof parsed.pattern !== 'string' ||
          !PATTERN_SET.has(parsed.pattern)
        ) {
          return null;
        }
        out.pattern = parsed.pattern as CoverPresetPattern;
      }
      if (parsed.bg !== undefined) {
        if (!isValidHexColor(parsed.bg)) return null;
        out.bg = normalizeHex(parsed.bg);
      }
      if (parsed.accent !== undefined) {
        if (!isValidHexColor(parsed.accent)) return null;
        out.accent = normalizeHex(parsed.accent);
      }
      if (parsed.showAuthor !== undefined) {
        if (typeof parsed.showAuthor !== 'boolean') return null;
        out.showAuthor = parsed.showAuthor;
      }
      if (parsed.showBadge !== undefined) {
        if (typeof parsed.showBadge !== 'boolean') return null;
        out.showBadge = parsed.showBadge;
      }

      return out;
    } catch {
      return null;
    }
  }

  if (raw.length > 64) {
    return null;
  }
  const colonIdx = raw.indexOf(':');
  if (colonIdx <= 0 || raw.indexOf(':', colonIdx + 1) !== -1) {
    return null;
  }
  const style = raw.slice(0, colonIdx);
  const palette = raw.slice(colonIdx + 1);
  if (!STYLE_MAP.has(style) || !PALETTE_MAP.has(palette)) {
    return null;
  }
  return {
    style: style as CoverPresetStyle,
    palette: palette as CoverPresetPalette,
  };
}

export function resolveCoverPreset(
  raw: string | null | undefined,
): ResolvedCoverPreset | null {
  const parsed = parseCoverPreset(raw);
  if (!parsed) return null;
  const styleSpec = getCoverPresetStyle(parsed.style);
  return {
    style: parsed.style,
    palette: parsed.palette,
    font: parsed.font ?? styleSpec.defaultFont,
    size: parsed.size ?? 'md',
    align: parsed.align ?? styleSpec.defaultAlign,
    pattern: parsed.pattern ?? styleSpec.defaultPattern,
    ...(parsed.bg ? { bg: parsed.bg } : {}),
    ...(parsed.accent ? { accent: parsed.accent } : {}),
    showAuthor: parsed.showAuthor ?? true,
    showBadge: parsed.showBadge ?? true,
  };
}

export function isValidCoverPreset(raw: string | null | undefined): boolean {
  return parseCoverPreset(raw) !== null;
}

export function getCoverPresetStyle(
  id: CoverPresetStyle,
): CoverPresetStyleSpec {
  const found = STYLE_MAP.get(id);
  if (found) return found;
  return (
    COVER_PRESET_STYLES[0] ?? {
      id: 'editorial',
      label: 'Editorial',
      description: 'Lomo lateral y tipografía clásica con filete de acento.',
      defaultAlign: 'left',
      defaultFont: 'serif',
      defaultPattern: 'none',
    }
  );
}

export function getCoverPresetPalette(
  id: CoverPresetPalette,
): CoverPresetPaletteSpec {
  const found = PALETTE_MAP.get(id);
  if (found) return found;
  return COVER_PRESET_PALETTES[0] ?? FALLBACK_PALETTE;
}

const FALLBACK_PALETTE: CoverPresetPaletteSpec = {
  id: 'indigo',
  label: 'Índigo',
  isLight: false,
  bg: '#182032',
  surface: '#212b42',
  ink: '#f4f6fb',
  muted: '#9eabc8',
  accent: '#818cf8',
  rule: '#818cf8',
  border: 'rgba(165, 180, 252, 0.24)',
  spine: 'rgba(0, 0, 0, 0.34)',
  cardBg: '#f4f6fb',
  cardInk: '#111827',
  dotGrid: 'rgba(129, 140, 248, 0.22)',
};
