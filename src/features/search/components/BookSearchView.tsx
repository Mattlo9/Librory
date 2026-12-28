import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Database,
  Filter,
  Info,
  Layers,
  List,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  TextSearch,
  X,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CoverImage } from '@/components/ui/cover-image';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Skeleton } from '@/components/ui/skeleton';
import { useAssetUrl } from '@/features/library/hooks/useAssetUrl';
import { HighlightedSnippet } from '@/features/search/components/HighlightedSnippet';
import {
  useBookIndexSummary,
  useInfiniteBookContentSearch,
  useSearchBookOptions,
} from '@/features/search/hooks/useBookContentSearch';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { ITEM_TYPE_SINGULAR, sanitizeFtsQuery } from '@/lib/text';
import { cn } from '@/lib/utils';
import {
  pauseIndexing,
  reindexAllLocalBooks,
  resumeIndexing,
  startAutoIndexing,
} from '@/services/bookIndexingService';
import { useIndexingStore } from '@/store/indexingStore';
import { useNavigationStore } from '@/store/navigationStore';
import {
  ITEM_TYPES,
  type BookContentSearchHit,
  type FileFormat,
  type ItemType,
  type LibraryItem,
} from '@/types/domain';

interface BookSearchViewProps {
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number, searchQuery?: string) => void;
}

const SEARCH_LOADING_SKELETON = (
  <div role="status" aria-label="Buscando en libros" className="space-y-3">
    <Skeleton className="h-28 w-full rounded-xl" />
    <Skeleton className="h-28 w-full rounded-xl" />
    <Skeleton className="h-24 w-full rounded-xl" />
  </div>
);

interface GroupedBookHits {
  itemId: string;
  itemTitle: string;
  itemAuthor: string;
  itemType: ItemType;
  itemFileFormat: FileFormat;
  itemFilePath: string;
  itemCoverPath: string | null;
  itemCoverPreset: string | null;
  hits: BookContentSearchHit[];
}

function getUnitLabel(format: FileFormat, pageNumber: number): string {
  return format === 'epub' ? `Cap. ${pageNumber}` : `Pág. ${pageNumber}`;
}

interface BookHitRowProps {
  hit: BookContentSearchHit;
  readable: boolean;
  query: string;
  showBookMeta?: boolean;
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number, searchQuery?: string) => void;
}

const BookHitRow = memo(function BookHitRow({
  hit,
  readable,
  query,
  showBookMeta = false,
  onOpenItem,
  onOpenInReader,
}: BookHitRowProps) {
  const unitLabel = getUnitLabel(hit.item_file_format, hit.page_number);
  const handleActivate = () => {
    if (readable) {
      onOpenInReader(hit.item_id, hit.page_number, query);
    } else {
      onOpenItem(hit.item_id);
    }
  };

  return (
    <button
      type="button"
      onClick={handleActivate}
      className="group flex w-full flex-col gap-1.5 rounded-lg border border-border/70 bg-background/60 px-3.5 py-2.5 text-left transition-colors hover:border-accent-brand/45 hover:bg-secondary/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge
            variant="secondary"
            className="shrink-0 rounded-md font-mono text-[10.5px] font-medium tabular-nums text-accent-brand"
          >
            {unitLabel}
          </Badge>
          {hit.section_title && hit.section_title !== `Página ${hit.page_number}` ? (
            <span className="truncate font-sans text-xs font-medium text-foreground/85">
              {hit.section_title}
            </span>
          ) : null}
          {showBookMeta ? (
            <span className="truncate text-xs text-muted-foreground">· {hit.item_title}</span>
          ) : null}
        </div>
        <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
          {readable ? 'Abrir pasaje →' : 'Ver ficha →'}
        </span>
      </div>

      <p className="font-serif text-[14.5px] leading-relaxed text-foreground/90">
        <HighlightedSnippet snippet={hit.snippet} />
      </p>
    </button>
  );
});

interface BookGroupCardProps {
  group: GroupedBookHits;
  query: string;
  isScoped: boolean;
  onScopeBook: (itemId: string) => void;
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number, searchQuery?: string) => void;
}

const BookGroupCard = memo(function BookGroupCard({
  group,
  query,
  isScoped,
  onScopeBook,
  onOpenItem,
  onOpenInReader,
}: BookGroupCardProps) {
  const coverUrl = useAssetUrl(group.itemCoverPath);
  const readable = isItemReadableLocally(group.itemFilePath, group.itemFileFormat);
  const isSample = group.itemFilePath.startsWith('sample/');

  return (
    <section
      aria-label={group.itemTitle}
      className="rounded-xl border border-border bg-card p-4 shadow-xs"
    >
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="w-9 shrink-0">
            <CoverImage
              id={group.itemId}
              title={group.itemTitle}
              author={group.itemAuthor}
              type={group.itemType}
              fileFormat={group.itemFileFormat}
              assetUrl={coverUrl}
              coverPreset={group.itemCoverPreset}
              compact
            />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate font-sans text-sm font-semibold tracking-tight text-foreground">
                {group.itemTitle}
              </h3>
              <Badge
                variant="outline"
                className="rounded-md font-mono text-[10px] uppercase text-muted-foreground"
              >
                {group.itemFileFormat}
              </Badge>
              {isSample ? (
                <Badge
                  variant="secondary"
                  className="rounded-md font-mono text-[10px] text-muted-foreground"
                >
                  Ejemplo
                </Badge>
              ) : null}
            </div>
            {group.itemAuthor ? (
              <p className="truncate font-serif text-xs italic text-muted-foreground">
                {group.itemAuthor}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Badge variant="secondary" className="rounded-md font-mono text-[10.5px] tabular-nums">
            {group.hits.length} {group.hits.length === 1 ? 'pasaje' : 'pasajes'}
          </Badge>
          {!isScoped ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              title="Filtrar solo este libro"
              onClick={() => onScopeBook(group.itemId)}
              className="text-muted-foreground hover:text-foreground"
            >
              <Filter className="size-3" />
              Solo aquí
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Abrir ficha del recurso"
            aria-label={`Abrir ficha de ${group.itemTitle}`}
            onClick={() => onOpenItem(group.itemId)}
          >
            <Info className="size-3.5" />
          </Button>
        </div>
      </header>

      <div className="space-y-2">
        {group.hits.map((hit) => (
          <BookHitRow
            key={hit.section_id}
            hit={hit}
            readable={readable}
            query={query}
            onOpenItem={onOpenItem}
            onOpenInReader={onOpenInReader}
          />
        ))}
      </div>
    </section>
  );
});

const BOOK_SEARCH_ROW_GAP_PX = 16;
const BOOK_SEARCH_FLAT_GAP_PX = 10;
const EMPTY_BOOK_HITS: BookContentSearchHit[] = [];
const EMPTY_BOOK_OPTIONS: LibraryItem[] = [];

function VirtualizedBookSearchResults({
  viewMode,
  groupedHits,
  hits,
  query,
  scopedItemId,
  onScopeBook,
  onOpenItem,
  onOpenInReader,
}: {
  viewMode: 'grouped' | 'flat';
  groupedHits: GroupedBookHits[];
  hits: BookContentSearchHit[];
  query: string;
  scopedItemId: string | null;
  onScopeBook: (itemId: string) => void;
  onOpenItem: (itemId: string) => void;
  onOpenInReader: (itemId: string, page?: number, searchQuery?: string) => void;
}) {
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const count = viewMode === 'grouped' ? groupedHits.length : hits.length;
  const gapPx = viewMode === 'grouped' ? BOOK_SEARCH_ROW_GAP_PX : BOOK_SEARCH_FLAT_GAP_PX;

  useEffect(() => {
    const el = listContainerRef.current;
    const scroller = el?.closest('.overflow-y-auto') as HTMLElement | null;
    if (!el || !scroller) return;

    const updateMargin = () => {
      const next = Math.max(
        0,
        Math.round(
          el.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top +
            scroller.scrollTop,
        ),
      );
      setScrollMargin((prev) => (prev === next ? prev : next));
    };

    updateMargin();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateMargin);
    observer.observe(scroller);
    if (el.parentElement) observer.observe(el.parentElement);
    return () => observer.disconnect();
  }, [count, viewMode]);

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () =>
      (listContainerRef.current?.closest('.overflow-y-auto') as HTMLElement | null) ?? null,
    getItemKey: (index) =>
      viewMode === 'grouped'
        ? (groupedHits[index]?.itemId ?? index)
        : (hits[index]?.section_id ?? index),
    estimateSize: () => (viewMode === 'grouped' ? 240 : 108),
    overscan: 4,
    scrollMargin,
  });

  const virtualRows = virtualizer.getVirtualItems();

  return (
    <div
      ref={listContainerRef}
      style={{
        height: `${virtualizer.getTotalSize()}px`,
        width: '100%',
        position: 'relative',
      }}
    >
      {virtualRows.map((virtualRow) => {
        const isLast = virtualRow.index >= count - 1;
        const rowOffset = virtualRow.start - virtualizer.options.scrollMargin;
        if (viewMode === 'grouped') {
          const group = groupedHits[virtualRow.index];
          if (!group) return null;
          return (
            <div
              key={group.itemId}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${rowOffset}px)`,
                paddingBottom: isLast ? undefined : `${gapPx}px`,
              }}
            >
              <BookGroupCard
                group={group}
                query={query}
                isScoped={scopedItemId === group.itemId}
                onScopeBook={onScopeBook}
                onOpenItem={onOpenItem}
                onOpenInReader={onOpenInReader}
              />
            </div>
          );
        }

        const hit = hits[virtualRow.index];
        if (!hit) return null;
        const readable = isItemReadableLocally(hit.item_file_path, hit.item_file_format);
        return (
          <div
            key={hit.section_id}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${rowOffset}px)`,
              paddingBottom: isLast ? undefined : `${gapPx}px`,
            }}
          >
            <BookHitRow
              hit={hit}
              readable={readable}
              query={query}
              showBookMeta
              onOpenItem={onOpenItem}
              onOpenInReader={onOpenInReader}
            />
          </div>
        );
      })}
    </div>
  );
}

export function BookSearchView({ onOpenItem, onOpenInReader }: BookSearchViewProps) {
  const query = useNavigationStore((s) => s.contentSearchQuery);
  const setQuery = useNavigationStore((s) => s.setContentSearchQuery);
  const scopedItemId = useNavigationStore((s) => s.contentSearchItemId);
  const setScopedItemId = useNavigationStore((s) => s.setContentSearchItemId);

  const [formatFilter, setFormatFilter] = useState<FileFormat | 'all'>('all');
  const [typeFilter, setTypeFilter] = useState<ItemType | 'all'>('all');
  const [viewMode, setViewMode] = useState<'grouped' | 'flat'>('grouped');
  const [reindexConfirmOpen, setReindexConfirmOpen] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const debouncedQuery = useDebouncedValue(query, 180);
  const trimmedQuery = query.trim();
  const trimmedDebounced = debouncedQuery.trim();
  const isDebouncing = trimmedQuery !== trimmedDebounced;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const summaryQuery = useBookIndexSummary(true);
  const bookOptionsQuery = useSearchBookOptions(true);
  const searchQuery = useInfiniteBookContentSearch(
    {
      query: debouncedQuery,
      itemId: scopedItemId,
      fileFormat: formatFilter,
      itemType: typeFilter,
    },
    trimmedDebounced.length > 0,
  );

  const indexingRunning = useIndexingStore((s) => s.isRunning);
  const indexingPaused = useIndexingStore((s) => s.isPaused);
  const pausedForReader = useIndexingStore((s) => s.pausedForReader);
  const currentItemTitle = useIndexingStore((s) => s.currentItemTitle);
  const currentUnit = useIndexingStore((s) => s.currentUnit);
  const totalUnits = useIndexingStore((s) => s.totalUnits);
  const completedInBatch = useIndexingStore((s) => s.completedInBatch);
  const totalInBatch = useIndexingStore((s) => s.totalInBatch);

  const summary = summaryQuery.data ?? null;
  const bookOptions = bookOptionsQuery.data ?? EMPTY_BOOK_OPTIONS;
  const scopedBook = useMemo(
    () => (scopedItemId ? (bookOptions.find((b) => b.id === scopedItemId) ?? null) : null),
    [bookOptions, scopedItemId],
  );

  const pages = searchQuery.data?.pages;
  const hasValidFtsQuery = sanitizeFtsQuery(trimmedQuery).length > 0;
  const hits = useMemo<BookContentSearchHit[]>(() => {
    if (!hasValidFtsQuery || !pages || pages.length === 0) {
      return EMPTY_BOOK_HITS;
    }
    const seenIds = new Set<number>();
    const combined: BookContentSearchHit[] = [];
    for (const page of pages) {
      for (const hit of page.hits) {
        if (!seenIds.has(hit.section_id)) {
          seenIds.add(hit.section_id);
          combined.push(hit);
        }
      }
    }
    return combined;
  }, [hasValidFtsQuery, pages]);

  const latestPage =
    hasValidFtsQuery && pages && pages.length > 0 ? pages[pages.length - 1] : undefined;
  const totalHits = latestPage?.totalHits ?? 0;
  const matchedBooks = latestPage?.matchedBooks ?? 0;

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = searchQuery;
  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (
      !sentinel ||
      !hasNextPage ||
      isFetchingNextPage ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage();
        }
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // Preserve stable GroupedBookHits object references across infinite-scroll appends
  // so unchanged BookGroupCard instances keep passing memo() equality.
  const prevGroupsRef = useRef<Map<string, GroupedBookHits>>(new Map());
  const groupedHits = useMemo<GroupedBookHits[]>(() => {
    if (viewMode !== 'grouped' || hits.length === 0) {
      prevGroupsRef.current.clear();
      return [];
    }
    const buckets = new Map<string, BookContentSearchHit[]>();
    const firstHitByItem = new Map<string, BookContentSearchHit>();
    for (const hit of hits) {
      let bucket = buckets.get(hit.item_id);
      if (!bucket) {
        bucket = [];
        buckets.set(hit.item_id, bucket);
        firstHitByItem.set(hit.item_id, hit);
      }
      bucket.push(hit);
    }

    const nextCache = new Map<string, GroupedBookHits>();
    const out: GroupedBookHits[] = [];
    for (const [itemId, bucket] of buckets) {
      const prev = prevGroupsRef.current.get(itemId);
      const unchanged =
        prev !== undefined &&
        prev.hits.length === bucket.length &&
        prev.hits.every((h, idx) => h.section_id === bucket[idx]?.section_id);
      if (unchanged && prev) {
        nextCache.set(itemId, prev);
        out.push(prev);
      } else {
        const first = firstHitByItem.get(itemId)!;
        const created: GroupedBookHits = {
          itemId,
          itemTitle: first.item_title,
          itemAuthor: first.item_author,
          itemType: first.item_type,
          itemFileFormat: first.item_file_format,
          itemFilePath: first.item_file_path,
          itemCoverPath: first.item_cover_path,
          itemCoverPreset: first.item_cover_preset,
          hits: bucket,
        };
        nextCache.set(itemId, created);
        out.push(created);
      }
    }
    prevGroupsRef.current = nextCache;
    return out;
  }, [hits, viewMode]);

  const hasActiveFilters = scopedItemId !== null || formatFilter !== 'all' || typeFilter !== 'all';

  const pendingOrErrorCount = summary ? summary.pendingBooks + summary.errorBooks : 0;

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-6 py-7">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-sans text-lg font-semibold tracking-tight text-foreground">
            Buscar dentro de los libros
          </h1>
          <p className="text-xs text-muted-foreground">
            Índice FTS5 local sobre páginas PDF y capítulos EPUB con salto directo al pasaje.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {indexingRunning ? (
            indexingPaused ? (
              <Button type="button" variant="outline" size="xs" onClick={() => resumeIndexing()}>
                <Play className="size-3" />
                Reanudar
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={pausedForReader}
                onClick={() => pauseIndexing()}
              >
                <Pause className="size-3" />
                Pausar
              </Button>
            )
          ) : pendingOrErrorCount > 0 ? (
            <Button
              type="button"
              variant="default"
              size="xs"
              onClick={() => void startAutoIndexing(true)}
            >
              <Database className="size-3" />
              Indexar pendientes ({pendingOrErrorCount})
            </Button>
          ) : null}

          {summary && summary.totalLocalBooks > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={indexingRunning}
              onClick={() => setReindexConfirmOpen(true)}
            >
              <RefreshCw className="size-3" />
              Reindexar todo
            </Button>
          ) : null}
        </div>
      </div>

      {summary ? (
        <div className="rounded-xl border border-border bg-card/80 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
              {indexingRunning ? (
                <Loader2 className="size-3.5 animate-spin text-accent-brand" />
              ) : summary.errorBooks > 0 ? (
                <AlertCircle className="size-3.5 text-amber-600 dark:text-amber-400" />
              ) : (
                <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              )}

              <span className="font-mono text-[11.5px] tabular-nums text-foreground">
                {summary.indexedBooks} / {summary.totalLocalBooks} libros locales indexados
              </span>
              <span>·</span>
              <span className="font-mono text-[11.5px] tabular-nums">
                {summary.totalSections.toLocaleString('es-ES')} secciones
              </span>
              <span>·</span>
              <span className="font-mono text-[11.5px] tabular-nums">
                {summary.totalWords.toLocaleString('es-ES')} palabras
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {summary.emptyBooks > 0 ? (
                <Badge
                  variant="outline"
                  className="rounded-md font-mono text-[10px] text-muted-foreground"
                >
                  {summary.emptyBooks} sin texto (escaneados)
                </Badge>
              ) : null}
              {summary.errorBooks > 0 ? (
                <Badge
                  variant="outline"
                  className="rounded-md border-amber-500/40 font-mono text-[10px] text-amber-700 dark:text-amber-300"
                >
                  {summary.errorBooks} con aviso
                </Badge>
              ) : null}
              {summary.indexedSampleBooks > 0 && summary.totalLocalBooks === 0 ? (
                <Badge
                  variant="secondary"
                  className="rounded-md font-mono text-[10px] text-muted-foreground"
                >
                  {summary.indexedSampleBooks} pasajes de ejemplo activos
                </Badge>
              ) : null}
            </div>
          </div>

          {indexingRunning ? (
            <div className="mt-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-muted-foreground">
                <span className="truncate">
                  {indexingPaused ? 'En pausa:' : 'Indexando:'}{' '}
                  {currentItemTitle || 'Preparando...'}
                </span>
                <span className="shrink-0 tabular-nums">
                  Libro {Math.min(totalInBatch, completedInBatch + 1)}/{Math.max(1, totalInBatch)}
                  {totalUnits > 0 ? ` · ${currentUnit}/${totalUnits}` : ''}
                </span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-accent-brand transition-[width] duration-200"
                  style={{
                    width: `${
                      totalUnits > 0
                        ? Math.min(100, Math.round((currentUnit / totalUnits) * 100))
                        : 15
                    }%`,
                  }}
                />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-3">
        <div className="relative flex items-center">
          <TextSearch
            aria-hidden="true"
            className="pointer-events-none absolute left-3.5 size-4 text-muted-foreground"
          />
          <Input
            ref={inputRef}
            type="search"
            maxLength={256}
            aria-label="Buscar dentro del contenido de los libros"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar conceptos, definiciones, nombres o fragmentos en tus PDF y EPUB..."
            className="h-11 rounded-xl border-border bg-card pr-28 pl-10 text-sm shadow-xs"
          />
          <div className="absolute right-2.5 flex items-center gap-1.5">
            {query ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Limpiar búsqueda"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
              >
                <X className="size-3.5" />
              </Button>
            ) : null}
            <Kbd
              aria-hidden="true"
              className="hidden border border-border bg-secondary px-1.5 font-mono text-[10px] sm:inline-flex"
            >
              Ctrl+Shift+F
            </Kbd>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Filtrar por formato"
              className="inline-flex rounded-lg border border-border bg-secondary/50 p-0.5"
            >
              {(['all', 'pdf', 'epub'] as const).map((fmt) => {
                const active = formatFilter === fmt;
                const label = fmt === 'all' ? 'Todos' : fmt.toUpperCase();
                return (
                  <button
                    key={fmt}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFormatFilter(fmt)}
                    className={cn(
                      'rounded-md px-2.5 py-1 font-mono text-[11px] transition-colors',
                      active
                        ? 'bg-card font-medium text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <select
              aria-label="Filtrar por libro"
              value={scopedItemId ?? ''}
              onChange={(e) => setScopedItemId(e.target.value ? e.target.value : null)}
              className="h-8 max-w-[230px] rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <option value="">Todos los libros ({bookOptions.length})</option>
              {bookOptions.map((book) => (
                <option key={book.id} value={book.id}>
                  {book.title}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por tipo de recurso"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as ItemType | 'all')}
              className="h-8 rounded-lg border border-input bg-card px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <option value="all">Todos los tipos</option>
              {ITEM_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ITEM_TYPE_SINGULAR[t]}
                </option>
              ))}
            </select>

            {hasActiveFilters ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => {
                  setScopedItemId(null);
                  setFormatFilter('all');
                  setTypeFilter('all');
                }}
              >
                <X className="size-3" />
                Limpiar filtros
              </Button>
            ) : null}
          </div>

          <div
            role="group"
            aria-label="Modo de visualización de resultados"
            className="inline-flex rounded-lg border border-border bg-secondary/50 p-0.5"
          >
            <button
              type="button"
              aria-pressed={viewMode === 'grouped'}
              onClick={() => setViewMode('grouped')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors',
                viewMode === 'grouped'
                  ? 'bg-card font-medium text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Layers className="size-3" />
              Por libro
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'flat'}
              onClick={() => setViewMode('flat')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors',
                viewMode === 'flat'
                  ? 'bg-card font-medium text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <List className="size-3" />
              Relevancia
            </button>
          </div>
        </div>

        {scopedBook ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-accent-brand/35 bg-accent-brand/10 px-3 py-1.5 text-xs">
            <span className="truncate text-foreground">
              Buscando solo en: <strong>{scopedBook.title}</strong>
            </span>
            <button
              type="button"
              onClick={() => setScopedItemId(null)}
              className="shrink-0 font-mono text-[11px] text-accent-brand hover:underline"
            >
              Ampliar a toda la biblioteca
            </button>
          </div>
        ) : null}
      </div>

      {trimmedQuery.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card/40 px-6 py-12 text-center">
          <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full border border-border bg-background text-accent-brand">
            <BookOpen className="size-5" />
          </div>
          <h2 className="font-sans text-sm font-semibold text-foreground">
            Explora el interior de tu biblioteca
          </h2>
          <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-muted-foreground">
            Escribe una o varias palabras clave. Las búsquedas son insensibles a acentos, clasifican
            los fragmentos por relevancia BM25 y abren el PDF o EPUB justo en la página o capítulo
            encontrado.
          </p>

          {summary && summary.indexedSampleBooks > 0 ? (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">
                Prueba en la colección de ejemplo:
              </span>
              {['local-first', 'feedback loop', 'BM25', 'entrepreneurs'].map((sampleTerm) => (
                <button
                  key={sampleTerm}
                  type="button"
                  onClick={() => {
                    setQuery(sampleTerm);
                    inputRef.current?.focus();
                  }}
                  className="rounded-full border border-border bg-card px-2.5 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:border-accent-brand/50 hover:bg-secondary"
                >
                  {sampleTerm}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : searchQuery.isLoading && hits.length === 0 && !isDebouncing ? (
        SEARCH_LOADING_SKELETON
      ) : searchQuery.isError ? (
        <EmptyState
          icon={<AlertCircle className="size-5 text-destructive" />}
          title="Error al buscar en el índice"
          description={
            searchQuery.error instanceof Error
              ? searchQuery.error.message
              : 'No se pudo completar la consulta full-text.'
          }
        />
      ) : hits.length === 0 ? (
        isDebouncing || searchQuery.isFetching ? (
          <div
            role="status"
            aria-label="Buscando en libros"
            className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card/60 px-6 py-10 text-xs text-muted-foreground"
          >
            <Loader2 className="size-3.5 animate-spin text-accent-brand" />
            <span>Buscando «{trimmedQuery}»...</span>
          </div>
        ) : (
          <EmptyState
            icon={<TextSearch className="size-5" />}
            title={`Sin coincidencias para «${trimmedQuery}»`}
            description={
              hasActiveFilters
                ? 'No hay pasajes que coincidan con los filtros seleccionados.'
                : summary && summary.pendingBooks > 0
                  ? `Aún quedan ${summary.pendingBooks} libros locales por indexar. Puedes indexarlos ahora o probar con otro término.`
                  : 'Prueba con otros términos, prefijos más cortos o revisa si los libros contienen texto seleccionable.'
            }
            actions={
              hasActiveFilters ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setScopedItemId(null);
                    setFormatFilter('all');
                    setTypeFilter('all');
                  }}
                >
                  Limpiar filtros
                </Button>
              ) : undefined
            }
          />
        )
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="font-mono tabular-nums">
              {totalHits} {totalHits === 1 ? 'coincidencia' : 'coincidencias'} en {matchedBooks}{' '}
              {matchedBooks === 1 ? 'libro' : 'libros'}
              {hits.length < totalHits ? ` (mostrando ${hits.length})` : ''}
            </span>
            {isDebouncing || searchQuery.isFetching ? (
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                <Loader2 className="size-3 animate-spin" />
                Actualizando...
              </span>
            ) : null}
          </div>

          <VirtualizedBookSearchResults
            viewMode={viewMode}
            groupedHits={groupedHits}
            hits={hits}
            query={trimmedDebounced}
            scopedItemId={scopedItemId}
            onScopeBook={setScopedItemId}
            onOpenItem={onOpenItem}
            onOpenInReader={onOpenInReader}
          />

          {searchQuery.hasNextPage ? (
            <div ref={loadMoreRef} className="flex justify-center pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={searchQuery.isFetchingNextPage}
                onClick={() => void searchQuery.fetchNextPage()}
              >
                {searchQuery.isFetchingNextPage
                  ? 'Cargando...'
                  : `Cargar más resultados (${Math.max(0, totalHits - hits.length)} disponibles)`}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <ConfirmDialog
        open={reindexConfirmOpen}
        onOpenChange={setReindexConfirmOpen}
        title="Reindexar biblioteca local"
        description="Se volverá a extraer el texto completo de todos tus PDF y EPUB locales en segundo plano para reconstruir el índice FTS5."
        confirmLabel="Reindexar todo"
        destructive={false}
        onConfirm={async () => {
          await reindexAllLocalBooks();
          setReindexConfirmOpen(false);
        }}
      />
    </div>
  );
}
