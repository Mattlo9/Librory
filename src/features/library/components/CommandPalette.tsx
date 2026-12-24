import {
  BarChart3,
  BookOpen,
  Brain,
  CheckSquare,
  Clock,
  Columns2,
  DatabaseBackup,
  FileText,
  FolderPlus,
  Globe,
  Highlighter,
  Inbox,
  LayoutGrid,
  Library,
  ListFilter,
  Monitor,
  Moon,
  NotebookPen,
  RotateCcw,
  Settings,
  Sparkles,
  Star,
  Sun,
  Tag,
  TextSearch,
  Upload,
  X,
} from 'lucide-react';
import { memo, useCallback, useDeferredValue, useMemo, useState, type ReactNode } from 'react';
import {
  isSecondarySection,
  SECTION_REGISTRY,
  type BuiltinSectionId,
} from '@/app/sections';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandList,
} from '@/components/ui/command';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { useSearchBookmarksFts } from '@/features/bookmarks/hooks/useBookmarks';
import { useSearchHighlightsFts } from '@/features/highlights/hooks/useHighlights';
import {
  CommandPaletteGroups,
  type IndexedShelfEntry,
  type IndexedTagEntry,
  type PaletteQuickAction,
} from '@/features/library/components/CommandPaletteGroups';
import { useSearchItemsFts } from '@/features/library/hooks/useLibraryQueries';
import {
  useClearSampleLibrary,
  useSeedSampleLibrary,
} from '@/features/library/hooks/useSampleLibrary';
import { useCreateNote } from '@/features/notes/hooks/useNotes';
import {
  buildCreateNoteInputFromTemplate,
  NOTE_TEMPLATES,
} from '@/features/notes/lib/noteTemplates';
import { useBookContentSearch } from '@/features/search/hooks/useBookContentSearch';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { getShelfBreadcrumb } from '@/lib/shelfTree';
import { normalizeForSearch } from '@/lib/text';
import { backupDatabase, backupFullLibrary } from '@/services/fileService';
import { useNavigationStore } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useReaderWorkspaceStore } from '@/store/readerWorkspaceStore';
import { useSelectionStore } from '@/store/selectionStore';
import type { ItemStatus, ShelfWithCount, TagWithCount } from '@/types/domain';

interface CommandPaletteProps {
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
  hasSample: boolean;
  onCreateShelf: () => void;
  onCreateTag: () => void;
  onImportFiles?: () => void;
  onSaveWebArticle?: () => void;
}

const MAX_MATCHED_RESULTS = 20;
const FTS_DEBOUNCE_MS = 150;
const MIN_CONTENT_FTS_CHARS = 2;

const SECTION_ICONS: Record<BuiltinSectionId, ReactNode> = {
  inbox: <Inbox className="size-4" />,
  all: <Library className="size-4" />,
  favorites: <Star className="size-4" />,
  recent: <Clock className="size-4" />,
  highlights: <Highlighter className="size-4" />,
  review: <Brain className="size-4" />,
  search: <TextSearch className="size-4" />,
  notes: <NotebookPen className="size-4" />,
  stats: <BarChart3 className="size-4" />,
  settings: <Settings className="size-4" />,
};

const ACTION_ICONS = {
  newShelf: <FolderPlus className="size-4" />,
  newTag: <Tag className="size-4" />,
  noteTemplate: <FileText className="size-4" />,
  toggleView: <LayoutGrid className="size-4" />,
  selectionMode: <CheckSquare className="size-4" />,
  themeLight: <Sun className="size-4" />,
  themeDark: <Moon className="size-4" />,
  themeSystem: <Monitor className="size-4" />,
  statusFilter: <ListFilter className="size-4" />,
  clearFilter: <X className="size-4" />,
  sample: <Sparkles className="size-4" />,
  backupDb: <DatabaseBackup className="size-4" />,
  restoreBackup: <RotateCcw className="size-4" />,
  importFiles: <Upload className="size-4" />,
  saveArticle: <Globe className="size-4" />,
} as const;

function CommandPaletteContent({
  shelves,
  tags,
  hasSample,
  onCreateShelf,
  onCreateTag,
  onImportFiles,
  onSaveWebArticle,
  onClose,
}: CommandPaletteProps & { onClose: () => void }) {
  const activeSection = useNavigationStore((s) => s.activeSection);
  const navigate = useNavigationStore((s) => s.navigate);
  const activeStatusFilter = useNavigationStore((s) => s.activeStatusFilter);
  const setActiveStatusFilter = useNavigationStore((s) => s.setActiveStatusFilter);
  const setSelectedItemId = useNavigationStore((s) => s.setSelectedItemId);
  const readerTarget = useNavigationStore((s) => s.readerTarget);
  const openReader = useNavigationStore((s) => s.openReader);
  const resumeReader = useNavigationStore((s) => s.resumeReader);
  const openNote = useNavigationStore((s) => s.openNote);
  const openContentSearch = useNavigationStore((s) => s.openContentSearch);
  const readerTabsCount = useReaderWorkspaceStore((s) => s.tabs.length);
  const toggleReaderSplit = useReaderWorkspaceStore((s) => s.toggleSplit);

  const viewMode = usePreferencesStore((s) => s.viewMode);
  const setViewMode = usePreferencesStore((s) => s.setViewMode);
  const setTheme = usePreferencesStore((s) => s.setTheme);

  const selectionMode = useSelectionStore((s) => s.selectionMode);
  const setSelectionMode = useSelectionStore((s) => s.setSelectionMode);

  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const debouncedQuery = useDebouncedValue(query, FTS_DEBOUNCE_MS);
  const trimmedQuery = query.trim();
  const trimmedDebounced = debouncedQuery.trim();

  const searchQuery = useSearchItemsFts(debouncedQuery, true);
  const highlightsSearchQuery = useSearchHighlightsFts(debouncedQuery, true, {
    limit: 8,
  });
  const bookmarksSearchQuery = useSearchBookmarksFts(debouncedQuery, true, {
    limit: 8,
  });
  const contentSearchQuery = useBookContentSearch(
    { query: debouncedQuery, limit: 6 },
    trimmedDebounced.length >= MIN_CONTENT_FTS_CHARS,
  );
  const { mutateAsync: seedSampleAsync } = useSeedSampleLibrary();
  const { mutateAsync: clearSampleAsync } = useClearSampleLibrary();
  const { mutateAsync: createNoteAsync } = useCreateNote();

  const normalizedQuery = normalizeForSearch(deferredQuery);

  const indexedShelves = useMemo<IndexedShelfEntry[]>(() => {
    const shelfById = new Map(shelves.map((shelf) => [shelf.id, shelf]));
    return shelves.map((shelf) => {
      const breadcrumb = getShelfBreadcrumb(shelf.id, shelfById).join(' / ');
      return {
        shelf,
        breadcrumb,
        normalizedBreadcrumb: normalizeForSearch(breadcrumb),
      };
    });
  }, [shelves]);

  const indexedTags = useMemo<IndexedTagEntry[]>(
    () =>
      tags.map((tag) => ({
        tag,
        normalizedName: normalizeForSearch(tag.name),
      })),
    [tags],
  );

  const matchingShelves = useMemo(() => {
    if (!normalizedQuery) return indexedShelves.slice(0, 6);
    const matches: IndexedShelfEntry[] = [];
    for (const entry of indexedShelves) {
      if (entry.normalizedBreadcrumb.includes(normalizedQuery)) {
        matches.push(entry);
        if (matches.length >= MAX_MATCHED_RESULTS) break;
      }
    }
    return matches;
  }, [indexedShelves, normalizedQuery]);

  const matchingTags = useMemo(() => {
    if (!normalizedQuery) return indexedTags.slice(0, 6);
    const matches: IndexedTagEntry[] = [];
    for (const entry of indexedTags) {
      if (entry.normalizedName.includes(normalizedQuery)) {
        matches.push(entry);
        if (matches.length >= MAX_MATCHED_RESULTS) break;
      }
    }
    return matches;
  }, [indexedTags, normalizedQuery]);

  const allQuickActions = useMemo<PaletteQuickAction[]>(() => {
    const applyStatusFilter = (status: ItemStatus) => {
      if (isSecondarySection(activeSection) || activeSection === 'inbox') {
        navigate('all');
      }
      setActiveStatusFilter(status);
    };

    const navActions = SECTION_REGISTRY.map((entry) => ({
      id: `nav-${entry.id}`,
      label: `Ir a ${entry.label}`,
      keywords: entry.paletteKeywords,
      shortcut:
        entry.id === 'search'
          ? 'Ctrl+Shift+F'
          : entry.id === 'settings'
            ? 'Ctrl+,'
            : `Alt+${entry.shortcutKey}`,
      icon: SECTION_ICONS[entry.id],
      run:
        entry.id === 'search'
          ? () => openContentSearch()
          : () => navigate(entry.id),
    }));

    const items: Array<{
      id: string;
      label: string;
      keywords: string;
      shortcut?: string;
      icon: ReactNode;
      run: () => void;
    }> = [
      ...(readerTabsCount > 0 && !readerTarget
        ? [
            {
              id: 'resume-reader',
              label: `Volver al lector (${readerTabsCount} ${readerTabsCount === 1 ? 'pestaña' : 'pestañas'})`,
              keywords: 'lector pdf epub pestañas volver continuar lectura',
              icon: <BookOpen className="size-4" />,
              run: resumeReader,
            },
          ]
        : []),
      ...(readerTarget !== null
        ? [
            {
              id: 'toggle-reader-split',
              label: 'Alternar vista dividida en el lector',
              keywords: 'vista dividida split paralela lector dos paneles nota',
              shortcut: 'Ctrl+\\',
              icon: <Columns2 className="size-4" />,
              run: toggleReaderSplit,
            },
          ]
        : []),
      ...navActions,
      ...(onImportFiles
        ? [
            {
              id: 'import-files',
              label: 'Importar archivos (PDF / EPUB)',
              keywords: 'importar agregar subir pdf epub libros archivo',
              shortcut: 'Ctrl+I',
              icon: ACTION_ICONS.importFiles,
              run: onImportFiles,
            },
          ]
        : []),
      ...(onSaveWebArticle
        ? [
            {
              id: 'save-web-article',
              label: 'Guardar artículo web (URL)',
              keywords:
                'guardar articulo web url read it later offline enlace pagina blog leer despues',
              shortcut: 'Ctrl+Shift+U',
              icon: ACTION_ICONS.saveArticle,
              run: onSaveWebArticle,
            },
          ]
        : []),
      {
        id: 'new-shelf',
        label: 'Crear nueva estantería',
        keywords: 'nueva estanteria shelf carpeta proyecto',
        icon: ACTION_ICONS.newShelf,
        run: onCreateShelf,
      },
      {
        id: 'new-tag',
        label: 'Crear nueva etiqueta',
        keywords: 'nueva etiqueta tag',
        icon: ACTION_ICONS.newTag,
        run: onCreateTag,
      },
      ...NOTE_TEMPLATES.map((template) => ({
        id: `new-note-template-${template.id}`,
        label:
          template.id === 'blank'
            ? 'Nueva nota en blanco'
            : `Nueva nota: ${template.name}`,
        keywords: `nota plantilla template pkm markdown ${template.name} ${template.description}`,
        icon: ACTION_ICONS.noteTemplate,
        run: () => {
          void createNoteAsync(buildCreateNoteInputFromTemplate(template.id))
            .then((created) => {
              openNote(created.id);
            })
            .catch((err) => {
              if (import.meta.env.DEV) {
                console.error('Error creando nota desde plantilla:', err);
              }
            });
        },
      })),
      {
        id: 'toggle-view',
        label:
          viewMode === 'grid'
            ? 'Cambiar a vista de lista'
            : 'Cambiar a vista de cuadrícula',
        keywords: 'vista grid lista cuadricula',
        icon: ACTION_ICONS.toggleView,
        run: () => setViewMode(viewMode === 'grid' ? 'list' : 'grid'),
      },
      {
        id: 'toggle-selection-mode',
        label: selectionMode
          ? 'Salir de selección múltiple'
          : 'Activar selección múltiple',
        keywords: 'seleccion multiple lote varios checkboxes',
        icon: ACTION_ICONS.selectionMode,
        run: () => setSelectionMode(!selectionMode),
      },
      {
        id: 'theme-light',
        label: 'Tema: Modo claro',
        keywords: 'tema claro light apariencia color',
        icon: ACTION_ICONS.themeLight,
        run: () => setTheme('light'),
      },
      {
        id: 'theme-dark',
        label: 'Tema: Modo oscuro',
        keywords: 'tema oscuro dark apariencia color',
        icon: ACTION_ICONS.themeDark,
        run: () => setTheme('dark'),
      },
      {
        id: 'theme-system',
        label: 'Tema: Seguir sistema',
        keywords: 'tema sistema system auto apariencia color',
        icon: ACTION_ICONS.themeSystem,
        run: () => setTheme('system'),
      },
      {
        id: 'status-filter-reading',
        label: 'Filtrar estado: Leyendo',
        keywords: 'filtrar estado leyendo reading progreso',
        icon: ACTION_ICONS.statusFilter,
        run: () => applyStatusFilter('reading'),
      },
      {
        id: 'status-filter-to-read',
        label: 'Filtrar estado: Por leer',
        keywords: 'filtrar estado por leer to read pendiente',
        icon: ACTION_ICONS.statusFilter,
        run: () => applyStatusFilter('to_read'),
      },
      {
        id: 'status-filter-finished',
        label: 'Filtrar estado: Terminado',
        keywords: 'filtrar estado terminado finished completado',
        icon: ACTION_ICONS.statusFilter,
        run: () => applyStatusFilter('finished'),
      },
      {
        id: 'status-filter-reference',
        label: 'Filtrar estado: Referencia',
        keywords: 'filtrar estado referencia reference consulta',
        icon: ACTION_ICONS.statusFilter,
        run: () => applyStatusFilter('reference'),
      },
      ...(activeStatusFilter !== 'all'
        ? [
            {
              id: 'status-filter-clear',
              label: 'Limpiar filtro de estado',
              keywords: 'limpiar quitar reset filtro estado todos',
              icon: ACTION_ICONS.clearFilter,
              run: () => setActiveStatusFilter('all'),
            },
          ]
        : []),
      {
        id: 'backup-full-zip',
        label: 'Respaldo completo (.zip)',
        keywords: 'respaldar backup completo zip biblioteca libros portadas',
        icon: ACTION_ICONS.backupDb,
        run: () => {
          void backupFullLibrary().catch((err) => {
            if (import.meta.env.DEV) {
              console.error('Error creando respaldo completo:', err);
            }
          });
        },
      },
      {
        id: 'restore-backup-open',
        label: 'Restaurar respaldo...',
        keywords: 'restaurar importar backup respaldo zip sqlite recuperar',
        icon: ACTION_ICONS.restoreBackup,
        run: () => navigate('settings'),
      },
      {
        id: 'backup-sqlite-db',
        label: 'Respaldar base de datos (SQLite)',
        keywords: 'respaldar backup sqlite copia seguridad db',
        icon: ACTION_ICONS.backupDb,
        run: () => {
          void backupDatabase().catch((err) => {
            if (import.meta.env.DEV) {
              console.error('Error respaldando base de datos:', err);
            }
          });
        },
      },
      hasSample
        ? {
            id: 'clear-sample',
            label: 'Limpiar colección de ejemplo',
            keywords: 'limpiar ejemplo sample demo borrar',
            icon: ACTION_ICONS.sample,
            run: () => {
              void clearSampleAsync().catch((err) => {
                if (import.meta.env.DEV) {
                  console.error('Error limpiando colección de ejemplo:', err);
                }
              });
            },
          }
        : {
            id: 'seed-sample',
            label: 'Cargar colección de ejemplo',
            keywords: 'cargar ejemplo sample demo libros',
            icon: ACTION_ICONS.sample,
            run: () => {
              void seedSampleAsync().catch((err) => {
                if (import.meta.env.DEV) {
                  console.error('Error cargando colección de ejemplo:', err);
                }
              });
            },
          },
    ];

    return items.map((item) => ({
      id: item.id,
      label: item.label,
      searchable: normalizeForSearch(`${item.label} ${item.keywords}`),
      shortcut: item.shortcut,
      icon: item.icon,
      run: item.run,
    }));
  }, [
    activeSection,
    activeStatusFilter,
    clearSampleAsync,
    createNoteAsync,
    hasSample,
    navigate,
    onCreateShelf,
    onCreateTag,
    onImportFiles,
    onSaveWebArticle,
    openContentSearch,
    openNote,
    readerTabsCount,
    readerTarget,
    resumeReader,
    seedSampleAsync,
    selectionMode,
    setActiveStatusFilter,
    setSelectionMode,
    setTheme,
    setViewMode,
    toggleReaderSplit,
    viewMode,
  ]);

  const quickActions = useMemo(() => {
    if (!normalizedQuery) return allQuickActions;
    return allQuickActions.filter((action) =>
      action.searchable.includes(normalizedQuery),
    );
  }, [allQuickActions, normalizedQuery]);

  const runAndClose = useCallback(
    (action: () => void) => {
      onClose();
      action();
    },
    [onClose],
  );

  const selectShelf = useCallback(
    (shelfId: string) => navigate({ kind: 'shelf', shelfId }),
    [navigate],
  );
  const selectTag = useCallback(
    (tagId: string) => navigate({ kind: 'tag', tagId }),
    [navigate],
  );

  const isDebouncingFts = trimmedQuery !== trimmedDebounced;
  const ftsResults = trimmedDebounced.length > 0 ? (searchQuery.data ?? []) : [];
  const highlightsFtsResults =
    trimmedDebounced.length > 0 ? (highlightsSearchQuery.data ?? []) : [];
  const bookmarksFtsResults =
    trimmedDebounced.length > 0 ? (bookmarksSearchQuery.data ?? []) : [];
  const contentHits =
    trimmedDebounced.length >= MIN_CONTENT_FTS_CHARS
      ? (contentSearchQuery.data?.hits ?? [])
      : [];
  const totalContentHits =
    trimmedDebounced.length >= MIN_CONTENT_FTS_CHARS
      ? (contentSearchQuery.data?.totalHits ?? 0)
      : 0;
  const hasAnyResults =
    ftsResults.length > 0 ||
    contentHits.length > 0 ||
    highlightsFtsResults.length > 0 ||
    bookmarksFtsResults.length > 0 ||
    matchingShelves.length > 0 ||
    matchingTags.length > 0 ||
    quickActions.length > 0;

  return (
    <DialogContent
      showCloseButton={false}
      className="overflow-hidden border-border bg-popover p-0 sm:max-w-[600px]"
    >
      <DialogHeader className="sr-only">
        <DialogTitle>Paleta de comandos</DialogTitle>
        <DialogDescription>
          Busca libros y subrayados por texto completo FTS5, estanterías, etiquetas o acciones.
        </DialogDescription>
      </DialogHeader>

      <Command
        shouldFilter={false}
        className="**:data-[slot=command-input-wrapper]:h-12 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]]:px-2 [&_[cmdk-item]]:px-2.5 [&_[cmdk-item]]:py-2"
      >
        <div className="relative flex items-center">
          <div className="w-full">
            <CommandInput
              autoFocus
              maxLength={256}
              value={query}
              onValueChange={setQuery}
              placeholder="Buscar títulos, autores, marcadores, subrayados (FTS5) o comandos..."
            />
          </div>
          <Kbd
            aria-hidden="true"
            className="pointer-events-none absolute right-3 border border-border bg-secondary px-1.5 font-mono text-[10px]"
          >
            ESC
          </Kbd>
        </div>

        <CommandList className="scrollbar-subtle max-h-[380px] p-1">
          {!hasAnyResults &&
          !isDebouncingFts &&
          !searchQuery.isFetching &&
          !contentSearchQuery.isFetching &&
          !highlightsSearchQuery.isFetching &&
          !bookmarksSearchQuery.isFetching ? (
            <CommandEmpty className="py-8 text-center text-xs text-muted-foreground">
              Sin coincidencias para &ldquo;{query}&rdquo;.
            </CommandEmpty>
          ) : null}

          <CommandPaletteGroups
            trimmedQuery={trimmedQuery}
            trimmedDebounced={trimmedDebounced}
            isDebouncingFts={isDebouncingFts}
            isSearchingItems={searchQuery.isFetching}
            ftsResults={ftsResults}
            contentHits={contentHits}
            totalContentHits={totalContentHits}
            highlightsFtsResults={highlightsFtsResults}
            bookmarksFtsResults={bookmarksFtsResults}
            matchingShelves={matchingShelves}
            matchingTags={matchingTags}
            quickActions={quickActions}
            onRunAndClose={runAndClose}
            onSelectItem={setSelectedItemId}
            onOpenReader={openReader}
            onOpenContentSearch={openContentSearch}
            onSelectShelf={selectShelf}
            onSelectTag={selectTag}
          />
        </CommandList>
      </Command>
    </DialogContent>
  );
}

export const CommandPalette = memo(function CommandPalette(
  props: CommandPaletteProps,
) {
  const open = useNavigationStore((s) => s.commandPaletteOpen);
  const setOpen = useNavigationStore((s) => s.setCommandPaletteOpen);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, [setOpen]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {open ? <CommandPaletteContent {...props} onClose={handleClose} /> : null}
    </Dialog>
  );
});
