import {
  COVER_PRESET_PALETTE_SPECS,
  COVER_PRESET_STYLE_SPECS,
  formatCoverPreset,
  type CoverPresetAlign,
  type CoverPresetFont,
  type CoverPresetOptions,
  type CoverPresetPalette,
  type CoverPresetPaletteSpec,
  type CoverPresetPattern,
  type CoverPresetStyle,
  type CoverPresetTitleSize,
} from '@/lib/coverPresets';

export interface CoverPresetStyleSpec {
  id: CoverPresetStyle;
  label: string;
  description: string;
  defaultAlign: CoverPresetAlign;
  defaultFont: CoverPresetFont;
  defaultPattern: CoverPresetPattern;
}

export interface CoverPresetPaletteCatalogSpec extends CoverPresetPaletteSpec {
  label: string;
}

export interface FeaturedCoverPreset {
  id: string;
  label: string;
  style: CoverPresetStyle;
  palette: CoverPresetPalette;
  options?: CoverPresetOptions;
  presetKey: string;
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

const STYLE_LABELS: Record<
  CoverPresetStyle,
  { label: string; description: string }
> = {
  orbit: {
    label: 'Órbita',
    description: 'Anillos geométricos entrelazados en dos tonos con titular audaz.',
  },
  manifesto: {
    label: 'Manifiesto',
    description:
      'Póster tipográfico de alto impacto con líneas diagonales y barra de acento.',
  },
  collage: {
    label: 'Galería',
    description:
      'Lámina artística geométrica mid-century enmarcada con acento editorial.',
  },
  compass: {
    label: 'Brújula',
    description:
      'Astrolabio dorado centrado sobre constelación geométrica punteada.',
  },
  horizon: {
    label: 'Horizonte',
    description: 'Escalera arquitectónica ascendente y sol naciente minimalista.',
  },
  arc: {
    label: 'Escena',
    description:
      'Haces luminosos con curva narrativa y tarjeta inferior de título.',
  },
  bauhaus: {
    label: 'Bauhaus',
    description:
      'Mosaico geométrico modernista de formas primarias y pastilla superior.',
  },
  network: {
    label: 'Grafo',
    description:
      'Diagrama limpio de red distribuida y nodos conectados para papers y guías.',
  },
  editorial: {
    label: 'Editorial',
    description: 'Lomo lateral y tipografía clásica con filete de acento.',
  },
  minimal: {
    label: 'Minimalista',
    description: 'Composición limpia y amplia jerarquía centrada en el título.',
  },
  framed: {
    label: 'Enmarcado',
    description:
      'Doble marco interior de colección clásica con blasón tipográfico.',
  },
  grid: {
    label: 'Cuadrícula',
    description: 'Trama técnica con banda de color y tarjeta de título.',
  },
  paper: {
    label: 'Académica',
    description:
      'Esquina doblada y líneas simuladas de artículo o monografía.',
  },
  gradient: {
    label: 'Gradiente',
    description:
      'Degradado atmosférico con halo de acento y gran protagonismo tipográfico.',
  },
  swiss: {
    label: 'Suizo',
    description:
      'Diseño tipográfico suizo asimétrico con cabecera de color bold.',
  },
};

const PALETTE_LABELS: Record<CoverPresetPalette, string> = {
  indigo: 'Índigo',
  emerald: 'Esmeralda',
  plum: 'Ciruela',
  terracotta: 'Terracota',
  crimson: 'Carmesí',
  ocean: 'Océano',
  slate: 'Pizarra',
  ivory: 'Marfil',
  sage: 'Salvia',
  amber: 'Ámbar',
  obsidian: 'Obsidiana',
  cobalt: 'Cobalto',
  forest: 'Bosque',
  sand: 'Arena',
  blush: 'Rosa',
};

export const COVER_PRESET_STYLES: readonly CoverPresetStyleSpec[] =
  COVER_PRESET_STYLE_SPECS.map((spec) => ({
    ...spec,
    ...STYLE_LABELS[spec.id],
  }));

export const COVER_PRESET_PALETTES: readonly CoverPresetPaletteCatalogSpec[] =
  COVER_PRESET_PALETTE_SPECS.map((spec) => ({
    ...spec,
    label: PALETTE_LABELS[spec.id],
  }));

function defineFeatured(
  entry: Omit<FeaturedCoverPreset, 'presetKey'>,
): FeaturedCoverPreset {
  return {
    ...entry,
    presetKey: formatCoverPreset(entry.style, entry.palette, entry.options),
  };
}

/**
 * Curated signature cover designs showcased as one-click miniature previews in the cover editor.
 */
export const FEATURED_COVER_PRESETS: readonly FeaturedCoverPreset[] = [
  defineFeatured({
    id: 'feat-orbit',
    label: 'Órbita',
    style: 'orbit',
    palette: 'sand',
    options: { bg: '#f3efe4', accent: '#c2410c' },
  }),
  defineFeatured({
    id: 'feat-manifesto',
    label: 'Manifiesto',
    style: 'manifesto',
    palette: 'obsidian',
    options: { bg: '#191b1f', accent: '#dc2626' },
  }),
  defineFeatured({
    id: 'feat-collage',
    label: 'Galería',
    style: 'collage',
    palette: 'sand',
    options: { bg: '#f4efe3', accent: '#d97706' },
  }),
  defineFeatured({
    id: 'feat-compass',
    label: 'Brújula',
    style: 'compass',
    palette: 'cobalt',
    options: { bg: '#12203f', accent: '#eab308' },
  }),
  defineFeatured({
    id: 'feat-horizon',
    label: 'Horizonte',
    style: 'horizon',
    palette: 'forest',
    options: { bg: '#123526', accent: '#e7d9b0' },
  }),
  defineFeatured({
    id: 'feat-arc',
    label: 'Escena',
    style: 'arc',
    palette: 'plum',
    options: { bg: '#22143d', accent: '#f59e0b' },
  }),
  defineFeatured({
    id: 'feat-bauhaus',
    label: 'Bauhaus',
    style: 'bauhaus',
    palette: 'ivory',
    options: { bg: '#f6f3eb', accent: '#dc2626' },
  }),
  defineFeatured({
    id: 'feat-network',
    label: 'Grafo',
    style: 'network',
    palette: 'ivory',
    options: { bg: '#f8fafc', accent: '#2563eb' },
  }),
] as const;
