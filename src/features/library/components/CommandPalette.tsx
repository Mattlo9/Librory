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
import {
  memo,
  useCallback,
  useDeferredValue,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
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
import {
  CommandPaletteGroups,
  type IndexedShelfEntry,
  type IndexedTagEntry,
  type PaletteQuickAction,
} from '@/features/library/components/CommandPaletteGroups';
import { useCommandPaletteSearch } from '@/features/library/hooks/useLibraryQueries';
import {
  useClearSampleLibrary,
  useSeedSampleLibrary,
} from '@/features/library/hooks/useSampleLibrary';
import { useCreateNote } from '@/features/notes/hooks/useNotes';
import {
  buildCreateNoteInputFromTemplate,
  NOTE_TEMPLATES,
} from '@/features/notes/lib/noteTemplates';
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

interface StaticActionMeta {
  id: string;
  label: string;
  searchable: string;
  shortcut?: string;
}

function makeActionMeta(
  id: string,
  label: string,
  keywords: string,
  shortcut?: string,
): StaticActionMeta {
  return {
    id,
    label,
    searchable: normalizeForSearch(`${label} ${keywords}`),
    shortcut,
  };
}

// Pre-normalized static quick-action metadata hoisted to module scope (zero NFD work per keystroke).
const NAV_ACTION_METAS = SECTION_REGISTRY.map((entry) => ({
  entry,
  meta: makeActionMeta(
    `nav-${entry.id}`,
    `Ir a ${entry.label}`,
    entry.paletteKeywords,
    entry.id === 'search'
      ? 'Ctrl+Shift+F'
      : entry.id === 'settings'
        ? 'Ctrl+,'
        : `Alt+${entry.shortcutKey}`,
  ),
}));

const NOTE_TEMPLATE_METAS = NOTE_TEMPLATES.map((template) => ({
  template,
  meta: makeActionMeta(
    `new-note-template-${template.id}`,
    template.id === 'blank'
      ? 'Nueva nota en blanco'
      : `Nueva nota: ${template.name}`,
    `nota plantilla template pkm markdown ${template.name} ${template.description}`,
  ),
}));

const STATIC_METAS = {
  toggleReaderSplit: makeActionMeta(
    'toggle-reader-split',
    'Alternar vista dividida en el lector',
    'vista dividida split paralela lector dos paneles nota',
    'Ctrl+\\',
  ),
  importFiles: makeActionMeta(
    'import-files',
    'Importar archivos (PDF / EPUB)',
    'importar agregar subir pdf epub libros archivo',
    'Ctrl+I',
  ),
  saveWebArticle: makeActionMeta(
    'save-web-article',
    'Guardar artículo web (URL)',
    'guardar articulo web url read it later offline enlace pagina blog leer despues',
    'Ctrl+Shift+U',
  ),
  newShelf: makeActionMeta(
    'new-shelf',
    'Crear nueva estantería',
    'nueva estanteria shelf carpeta proyecto',
  ),
  newTag: makeActionMeta('new-tag', 'Crear nueva etiqueta', 'nueva etiqueta tag'),
  toggleViewToList: makeActionMeta(
    'toggle-view',
    'Cambiar a vista de lista',
    'vista grid lista cuadricula',
  ),
  toggleViewToGrid: makeActionMeta(
    'toggle-view',
    'Cambiar a vista de cuadrícula',
    'vista grid lista cuadricula',
  ),
  selectionExit: makeActionMeta(
    'toggle-selection-mode',
    'Salir de selección múltiple',
    'seleccion multiple lote varios checkboxes',
  ),
  selectionEnter: makeActionMeta(
    'toggle-selection-mode',
    'Activar selección múltiple',
    'seleccion multiple lote varios checkboxes',
  ),
  themeLight: makeActionMeta(
    'theme-light',
    'Tema: Modo claro',
    'tema claro light apariencia color',
  ),
  themeDark: makeActionMeta(
    'theme-dark',
    'Tema: Modo oscuro',
    'tema oscuro dark apariencia color',
  ),
  themeSystem: makeActionMeta(
    'theme-system',
    'Tema: Seguir sistema',
    'tema sistema system auto apariencia color',
  ),
  statusReading: makeActionMeta(
    'status-filter-reading',
    'Filtrar estado: Leyendo',
    'filtrar estado leyendo reading progreso',
  ),
  statusToRead: makeActionMeta(
    'status-filter-to-read',
    'Filtrar estado: Por leer',
    'filtrar estado por leer to read pendiente',
  ),
  statusFinished: makeActionMeta(
    'status-filter-finished',
    'Filtrar estado: Terminado',
    'filtrar estado terminado finished completado',
  ),
  statusReference: makeActionMeta(
    'status-filter-reference',
    'Filtrar estado: Referencia',
    'filtrar estado referencia reference consulta',
  ),
  statusClear: makeActionMeta(
    'status-filter-clear',
    'Limpiar filtro de estado',
    'limpiar quitar reset filtro estado todos',
  ),
  backupFullZip: makeActionMeta(
    'backup-full-zip',
    'Respaldo completo (.zip)',
    'respaldar backup completo zip biblioteca libros portadas',
  ),
  restoreBackup: makeActionMeta(
    'restore-backup-open',
    'Restaurar respaldo...',
    'restaurar importar backup respaldo zip sqlite recuperar',
  ),
  backupSqlite: makeActionMeta(
    'backup-sqlite-db',
    'Respaldar base de datos (SQLite)',
    'respaldar backup sqlite copia seguridad db',
  ),
  clearSample: makeActionMeta(
    'clear-sample',
    'Limpiar colección de ejemplo',
    'limpiar ejemplo sample demo borrar',
  ),
  seedSample: makeActionMeta(
    'seed-sample',
    'Cargar colección de ejemplo',
    'cargar ejemplo sample demo libros',
  ),
} as const;

const RESUME_READER_KEYWORDS = normalizeForSearch(
  'lector pdf epub pestañas volver continuar lectura',
);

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

  // Single consolidated IPC roundtrip instead of 4 parallel FTS commands.
  const searchQuery = useCommandPaletteSearch(
    debouncedQuery,
    trimmedDebounced.length > 0,
    {
      itemsLimit: 25,
      highlightsLimit: 8,
      bookmarksLimit: 8,
      contentLimit: trimmedDebounced.length >= MIN_CONTENT_FTS_CHARS ? 6 : 0,
    },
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

    const navActions: PaletteQuickAction[] = NAV_ACTION_METAS.map(
      ({ entry, meta }) => ({
        ...meta,
        icon: SECTION_ICONS[entry.id],
        run:
          entry.id === 'search'
            ? () => openContentSearch()
            : () => navigate(entry.id),
      }),
    );

    const actions: PaletteQuickAction[] = [];

    if (readerTabsCount > 0 && !readerTarget) {
      const label = `Volver al lector (${readerTabsCount} ${readerTabsCount === 1 ? 'pestaña' : 'pestañas'})`;
      actions.push({
        id: 'resume-reader',
        label,
        searchable: `${normalizeForSearch(label)} ${RESUME_READER_KEYWORDS}`,
        icon: <BookOpen className="size-4" />,
        run: resumeReader,
      });
    }

    if (readerTarget !== null) {
      actions.push({
        ...STATIC_METAS.toggleReaderSplit,
        icon: <Columns2 className="size-4" />,
        run: toggleReaderSplit,
      });
    }

    actions.push(...navActions);

    if (onImportFiles) {
      actions.push({
        ...STATIC_METAS.importFiles,
        icon: ACTION_ICONS.importFiles,
        run: onImportFiles,
      });
    }

    if (onSaveWebArticle) {
      actions.push({
        ...STATIC_METAS.saveWebArticle,
        icon: ACTION_ICONS.saveArticle,
        run: onSaveWebArticle,
      });
    }

    actions.push(
      {
        ...STATIC_METAS.newShelf,
        icon: ACTION_ICONS.newShelf,
        run: onCreateShelf,
      },
      {
        ...STATIC_METAS.newTag,
        icon: ACTION_ICONS.newTag,
        run: onCreateTag,
      },
      ...NOTE_TEMPLATE_METAS.map(({ template, meta }) => ({
        ...meta,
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
        ...(viewMode === 'grid'
          ? STATIC_METAS.toggleViewToList
          : STATIC_METAS.toggleViewToGrid),
        icon: ACTION_ICONS.toggleView,
        run: () => setViewMode(viewMode === 'grid' ? 'list' : 'grid'),
      },
      {
        ...(selectionMode
          ? STATIC_METAS.selectionExit
          : STATIC_METAS.selectionEnter),
        icon: ACTION_ICONS.selectionMode,
        run: () => setSelectionMode(!selectionMode),
      },
      {
        ...STATIC_METAS.themeLight,
        icon: ACTION_ICONS.themeLight,
        run: () => setTheme('light'),
      },
      {
        ...STATIC_METAS.themeDark,
        icon: ACTION_ICONS.themeDark,
        run: () => setTheme('dark'),
      },
      {
        ...STATIC_METAS.themeSystem,
        icon: ACTION_ICONS.themeSystem,
        run: () => setTheme('system'),
      },
      {
        ...STATIC_METAS.statusReading,
        icon: ACTION_ICONS.statusFilter,
        run: () => applyStatusFilter('reading'),
      },
      {
        ...STATIC_METAS.statusToRead,
        icon: ACTION_ICONS.statusFilter,
        run: () => applyStatusFilter('to_read'),
      },
      {
        ...STATIC_METAS.statusFinished,
        icon: ACTION_ICONS.statusFilter,
        run: () => applyStatusFilter('finished'),
      },
      {
        ...STATIC_METAS.statusReference,
        icon: ACTION_ICONS.statusFilter,
        run: () => applyStatusFilter('reference'),
      },
    );

    if (activeStatusFilter !== 'all') {
      actions.push({
        ...STATIC_METAS.statusClear,
        icon: ACTION_ICONS.clearFilter,
        run: () => setActiveStatusFilter('all'),
      });
    }

    actions.push(
      {
        ...STATIC_METAS.backupFullZip,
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
        ...STATIC_METAS.restoreBackup,
        icon: ACTION_ICONS.restoreBackup,
        run: () => navigate('settings'),
      },
      {
        ...STATIC_METAS.backupSqlite,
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
            ...STATIC_METAS.clearSample,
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
            ...STATIC_METAS.seedSample,
            icon: ACTION_ICONS.sample,
            run: () => {
              void seedSampleAsync().catch((err) => {
                if (import.meta.env.DEV) {
                  console.error('Error cargando colección de ejemplo:', err);
                }
              });
            },
          },
    );

    return actions;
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
  const searchPayload = trimmedDebounced.length > 0 ? searchQuery.data : undefined;
  const ftsResults = searchPayload?.items ?? [];
  const highlightsFtsResults = searchPayload?.highlights ?? [];
  const bookmarksFtsResults = searchPayload?.bookmarks ?? [];
  const contentHits =
    trimmedDebounced.length >= MIN_CONTENT_FTS_CHARS
      ? (searchPayload?.book_content.hits ?? [])
      : [];
  const totalContentHits =
    trimmedDebounced.length >= MIN_CONTENT_FTS_CHARS
      ? (searchPayload?.book_content.totalHits ?? 0)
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
          {!hasAnyResults && !isDebouncingFts && !searchQuery.isFetching ? (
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
