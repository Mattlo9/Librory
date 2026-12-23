export type CoverPresetStyle =
  | 'editorial'
  | 'minimal'
  | 'framed'
  | 'grid'
  | 'paper';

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
  | 'amber';

export interface CoverPresetStyleSpec {
  id: CoverPresetStyle;
  label: string;
  description: string;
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

export interface ParsedCoverPreset {
  style: CoverPresetStyle;
  palette: CoverPresetPalette;
}

export const COVER_PRESET_STYLES: readonly CoverPresetStyleSpec[] = [
  {
    id: 'editorial',
    label: 'Editorial',
    description: 'Lomo lateral y tipografía clásica con filete de acento.',
  },
  {
    id: 'minimal',
    label: 'Minimalista',
    description: 'Composición limpia y amplia jerarquía centrada en el título.',
  },
  {
    id: 'framed',
    label: 'Enmarcado',
    description: 'Doble marco interior de colección clásica con blasón tipográfico.',
  },
  {
    id: 'grid',
    label: 'Cuadrícula',
    description: 'Trama técnica con banda de color y tarjeta de título.',
  },
  {
    id: 'paper',
    label: 'Académica',
    description: 'Esquina doblada y líneas simuladas de artículo o monografía.',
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
] as const;

const STYLE_MAP = new Map<string, CoverPresetStyleSpec>(
  COVER_PRESET_STYLES.map((style) => [style.id, style]),
);

const PALETTE_MAP = new Map<string, CoverPresetPaletteSpec>(
  COVER_PRESET_PALETTES.map((palette) => [palette.id, palette]),
);

export function formatCoverPreset(
  style: CoverPresetStyle,
  palette: CoverPresetPalette,
): string {
  return `${style}:${palette}`;
}

export function parseCoverPreset(
  raw: string | null | undefined,
): ParsedCoverPreset | null {
  if (!raw || typeof raw !== 'string' || raw.length > 64) {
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
