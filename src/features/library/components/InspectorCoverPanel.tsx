import {
  BookOpen,
  Columns2,
  Database,
  ExternalLink,
  FolderOpen,
  Globe,
  ImageDown,
  ImagePlus,
  Loader2,
  RefreshCw,
  Star,
  TextSearch,
} from 'lucide-react';
import { memo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CoverImage } from '@/components/ui/cover-image';
import { CitationCopyPopover } from '@/features/library/components/CitationCopyPopover';
import { StarRatingInput } from '@/features/library/components/StarRatingInput';
import { useAssetUrl } from '@/features/library/hooks/useAssetUrl';
import {
  useOpenBookExternally,
  useRegenerateItemCover,
  useRevealBookInExplorer,
  useToggleItemFavorite,
  useUpdateItem,
} from '@/features/library/hooks/useLibraryMutations';
import { useItemIndexStatus } from '@/features/search/hooks/useBookContentSearch';
import { isItemReadableLocally } from '@/lib/itemGuards';
import { cn } from '@/lib/utils';
import { getDisplayDomain, isSafeHttpUrl } from '@/lib/validation';
import { useIndexingStore } from '@/store/indexingStore';
import { useNavigationStore } from '@/store/navigationStore';
import type { LibraryItemWithRelations } from '@/types/domain';

interface InspectorCoverPanelProps {
  item: LibraryItemWithRelations;
  onOpenReader: (itemId: string, page?: number) => void;
}

export const InspectorCoverPanel = memo(function InspectorCoverPanel({
  item,
  onOpenReader,
}: InspectorCoverPanelProps) {
  const assetUrl = useAssetUrl(item.cover_path);
  const toggleFavorite = useToggleItemFavorite();
  const updateItem = useUpdateItem();
  const regenerateCover = useRegenerateItemCover();
  const openBook = useOpenBookExternally();
  const revealBook = useRevealBookInExplorer();
  const openContentSearch = useNavigationStore((s) => s.openContentSearch);
  const openReaderInSplit = useNavigationStore((s) => s.openReaderInSplit);
  const setCoverEditorItemId = useNavigationStore(
    (s) => s.setCoverEditorItemId,
  );
  const indexStatusQuery = useItemIndexStatus(item.id);
  const activeIndexingId = useIndexingStore((s) => s.currentItemId);
  const isIndexingThis = activeIndexingId === item.id;
  const [actionError, setActionError] = useState<string | null>(null);

  const hasLocalBookFile = isItemReadableLocally(item.file_path, item.file_format);
  const hasSourceUrl = Boolean(item.source_url && isSafeHttpUrl(item.source_url));
  const sourceDomain = hasSourceUrl ? getDisplayDomain(item.source_url) : '';
  const isEpub = item.file_format === 'epub';
  const readingPercent =
    item.page_count > 0 && item.current_page > 0
      ? Math.min(100, Math.round((item.current_page / item.page_count) * 100))
      : 0;

  return (
    <div className="space-y-4">
      <div className="flex gap-4 rounded-xl border border-border bg-secondary/40 p-3.5">
        <button
          type="button"
          onClick={() => setCoverEditorItemId(item.id)}
          title="Cambiar o ajustar portada"
          aria-label={`Cambiar portada de ${item.title}`}
          className="group/cover relative w-20 shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <CoverImage
            id={item.id}
            title={item.title}
            author={item.author}
            type={item.type}
            fileFormat={item.file_format}
            assetUrl={assetUrl}
            coverPreset={item.cover_preset}
          />
          <span className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md bg-black/50 text-white opacity-0 transition-opacity group-hover/cover:opacity-100 group-focus-visible/cover:opacity-100">
            <ImagePlus className="size-4" />
          </span>
        </button>

        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              variant="secondary"
              className="rounded-md font-mono text-[10px] uppercase"
            >
              {item.file_format}
            </Badge>
            {item.page_count > 0 ? (
              <Badge
                variant="outline"
                className="rounded-md font-mono text-[10px] tabular-nums text-muted-foreground"
              >
                {item.current_page} / {item.page_count}{' '}
                {isEpub ? 'caps' : 'págs'}
              </Badge>
            ) : null}
          </div>
          <p className="line-clamp-2 font-sans text-sm font-semibold tracking-tight text-foreground">
            {item.title}
          </p>
          <p className="break-all font-mono text-[10.5px] text-muted-foreground">
            {item.file_path}
          </p>
          {hasSourceUrl && item.source_url ? (
            <button
              type="button"
              onClick={() =>
                useNavigationStore
                  .getState()
                  .requestOpenExternalUrl(item.source_url ?? '')
              }
              title={item.source_url}
              className="inline-flex max-w-full items-center gap-1 rounded text-[11px] font-medium text-accent-brand hover:underline outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Globe className="size-3 shrink-0" />
              <span className="truncate">
                {sourceDomain || 'Artículo original'}
              </span>
              <ExternalLink className="size-2.5 shrink-0 opacity-75" />
            </button>
          ) : null}
          {item.page_count > 0 && item.current_page > 0 ? (
            <div className="flex items-center gap-2 pt-0.5">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-accent-brand"
                  style={{ width: `${readingPercent}%` }}
                />
              </div>
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                {readingPercent}%
              </span>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant={item.is_favorite === 1 ? 'secondary' : 'outline'}
          size="xs"
          disabled={toggleFavorite.isPending}
          aria-pressed={item.is_favorite === 1}
          onClick={() =>
            toggleFavorite.mutate({
              id: item.id,
              isFavorite: item.is_favorite !== 1,
            })
          }
          className={cn(
            item.is_favorite === 1 &&
              'border-amber-500/40 bg-amber-500/12 text-amber-700 hover:bg-amber-500/20 dark:border-amber-400/40 dark:bg-amber-400/15 dark:text-amber-300',
          )}
        >
          <Star
            className={cn(
              'size-3',
              item.is_favorite === 1 && 'fill-current',
            )}
          />
          {item.is_favorite === 1 ? 'Favorito' : 'Destacar'}
        </Button>

        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => setCoverEditorItemId(item.id)}
        >
          <ImagePlus className="size-3" />
          Cambiar portada
        </Button>

        <CitationCopyPopover item={item} />
      </div>

      <div className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-secondary/35 px-3 py-2">
        <span className="text-[11px] font-medium text-muted-foreground">
          Calificación
        </span>
        <StarRatingInput
          size="sm"
          value={item.rating}
          disabled={updateItem.isPending}
          onChange={(rating) =>
            updateItem.mutate({ id: item.id, patch: { rating } })
          }
        />
      </div>

      {hasLocalBookFile ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="default"
              size="xs"
              onClick={() => onOpenReader(item.id)}
            >
              <BookOpen className="size-3" />
              {item.current_page > 1
                ? `Continuar (${isEpub ? 'cap.' : 'pág.'} ${item.current_page})`
                : isEpub
                  ? 'Leer EPUB'
                  : 'Leer PDF'}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() =>
                openReaderInSplit({ kind: 'book', itemId: item.id })
              }
            >
              <Columns2 className="size-3" />
              Vista dividida
            </Button>

            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={openBook.isPending}
              onClick={() => {
                setActionError(null);
                void openBook.mutateAsync(item).catch((err: unknown) => {
                  setActionError(err instanceof Error ? err.message : String(err));
                });
              }}
            >
              <ExternalLink className="size-3" />
              Abrir externo
            </Button>

            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={revealBook.isPending}
              onClick={() => {
                setActionError(null);
                void revealBook.mutateAsync(item).catch((err: unknown) => {
                  setActionError(err instanceof Error ? err.message : String(err));
                });
              }}
            >
              <FolderOpen className="size-3" />
              En carpeta
            </Button>

            {!item.cover_path ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={regenerateCover.isPending}
                onClick={() => {
                  setActionError(null);
                  void regenerateCover.mutateAsync(item).catch((err: unknown) => {
                    setActionError(
                      err instanceof Error ? err.message : String(err),
                    );
                  });
                }}
                className="text-muted-foreground hover:text-foreground"
              >
                <ImageDown className="size-3" />
                {regenerateCover.isPending ? 'Extrayendo...' : 'Extraer portada'}
              </Button>
            ) : null}
          </div>

          {actionError ? (
            <p role="alert" className="text-xs text-destructive">
              {actionError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-secondary/35 px-3 py-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                {isIndexingThis ? (
                  <Loader2 className="size-3 animate-spin text-accent-brand" />
                ) : (
                  <Database className="size-3 text-accent-brand" />
                )}
                <span>Índice full-text</span>
              </div>
              <p className="truncate font-mono text-[10.5px] text-muted-foreground">
                {isIndexingThis
                  ? 'Extrayendo e indexando contenido...'
                  : indexStatusQuery.data?.status === 'indexed'
                    ? `${indexStatusQuery.data.section_count} secciones · ${indexStatusQuery.data.word_count.toLocaleString('es-ES')} palabras`
                    : indexStatusQuery.data?.status === 'empty'
                      ? 'Sin texto seleccionable (PDF escaneado)'
                      : indexStatusQuery.data?.status === 'error'
                        ? indexStatusQuery.data.error_message || 'Error al indexar'
                        : 'Pendiente de indexación'}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={isIndexingThis}
                onClick={() => {
                  setActionError(null);
                  void import('@/services/bookIndexingService')
                    .then((mod) => mod.reindexSingleItem(item))
                    .catch((err: unknown) => {
                      setActionError(
                        err instanceof Error ? err.message : String(err),
                      );
                    });
                }}
              >
                <RefreshCw className="size-3" />
                {indexStatusQuery.data?.status === 'indexed'
                  ? 'Reindexar'
                  : 'Indexar'}
              </Button>
              {indexStatusQuery.data?.status === 'indexed' ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => openContentSearch('', item.id)}
                >
                  <TextSearch className="size-3" />
                  Buscar dentro
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});
