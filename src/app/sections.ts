import type { NavigationCounts, NavigationSection } from '@/types/domain';

export type BuiltinSectionId = Extract<NavigationSection, string>;

export interface SectionDescriptor {
  id: BuiltinSectionId;
  label: string;
  shortcutKey: string;
  sidebarGroup: 'library' | 'workspace' | 'system';
  isSecondary: boolean;
  navCountKey?: keyof NavigationCounts;
  paletteKeywords: string;
}

export const SECTION_REGISTRY: readonly SectionDescriptor[] = [
  {
    id: 'inbox',
    label: 'Inbox',
    shortcutKey: '1',
    sidebarGroup: 'library',
    isSecondary: false,
    navCountKey: 'inbox',
    paletteKeywords: 'ir a navegar inbox bandeja entrada',
  },
  {
    id: 'all',
    label: 'All Books',
    shortcutKey: '2',
    sidebarGroup: 'library',
    isSecondary: false,
    navCountKey: 'all',
    paletteKeywords: 'ir a navegar all books todos biblioteca',
  },
  {
    id: 'recent',
    label: 'Recent',
    shortcutKey: '3',
    sidebarGroup: 'library',
    isSecondary: false,
    navCountKey: 'recent',
    paletteKeywords: 'ir a navegar recent recientes ultimos',
  },
  {
    id: 'highlights',
    label: 'Highlights',
    shortcutKey: '4',
    sidebarGroup: 'library',
    isSecondary: true,
    navCountKey: 'highlights',
    paletteKeywords: 'ir a navegar highlights subrayados citas notas',
  },
  {
    id: 'favorites',
    label: 'Favoritos',
    shortcutKey: '5',
    sidebarGroup: 'library',
    isSecondary: false,
    navCountKey: 'favorites',
    paletteKeywords: 'ir a navegar favoritos destacados estrellas',
  },
  {
    id: 'stats',
    label: 'Estadísticas',
    shortcutKey: '6',
    sidebarGroup: 'workspace',
    isSecondary: true,
    paletteKeywords: 'ir a navegar estadisticas stats progreso lectura metricas',
  },
  {
    id: 'notes',
    label: 'Notas',
    shortcutKey: '7',
    sidebarGroup: 'workspace',
    isSecondary: true,
    navCountKey: 'notes',
    paletteKeywords: 'ir a navegar notas markdown obsidian apuntes wikilinks',
  },
  {
    id: 'review',
    label: 'Repaso',
    shortcutKey: '8',
    sidebarGroup: 'workspace',
    isSecondary: true,
    navCountKey: 'due_flashcards',
    paletteKeywords:
      'ir a navegar repaso flashcards tarjetas estudio srs repeticion digest diario',
  },
  {
    id: 'search',
    label: 'Buscar en libros',
    shortcutKey: '9',
    sidebarGroup: 'workspace',
    isSecondary: true,
    paletteKeywords:
      'ir a navegar buscar contenido texto completo pdf epub fts5 pasajes',
  },
  {
    id: 'settings',
    label: 'Ajustes',
    shortcutKey: '0',
    sidebarGroup: 'system',
    isSecondary: true,
    paletteKeywords:
      'ir a navegar ajustes configuracion settings backup respaldo restaurar zip preferencias diagnostico almacenamiento atajos',
  },
] as const;

export const SECTION_BY_ID: Record<BuiltinSectionId, SectionDescriptor> = {
  inbox: SECTION_REGISTRY[0]!,
  all: SECTION_REGISTRY[1]!,
  recent: SECTION_REGISTRY[2]!,
  highlights: SECTION_REGISTRY[3]!,
  favorites: SECTION_REGISTRY[4]!,
  stats: SECTION_REGISTRY[5]!,
  notes: SECTION_REGISTRY[6]!,
  review: SECTION_REGISTRY[7]!,
  search: SECTION_REGISTRY[8]!,
  settings: SECTION_REGISTRY[9]!,
};

export const ALT_SHORTCUT_TO_SECTION: Record<string, BuiltinSectionId> =
  Object.fromEntries(
    SECTION_REGISTRY.map((entry) => [entry.shortcutKey, entry.id]),
  );

export function isSecondarySection(section: NavigationSection): boolean {
  return typeof section === 'string' && SECTION_BY_ID[section].isSecondary;
}

export function getBuiltinSectionLabel(section: BuiltinSectionId): string {
  return SECTION_BY_ID[section].label;
}
