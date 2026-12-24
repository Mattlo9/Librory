import { ArrowLeft, BookOpen } from 'lucide-react';
import { lazy, Suspense, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useItemDetail } from '@/features/library/hooks/useLibraryQueries';
import type { ReaderSelectionPromptState } from '@/features/reader/components/ReaderShell';
import { usePomodoroSessionStore } from '@/store/pomodoroSessionStore';

const LazyPdfReaderView = lazy(() =>
  import('@/features/reader/components/PdfReaderView').then((m) => ({
    default: m.PdfReaderView,
  })),
);

const LazyEpubReaderView = lazy(() =>
  import('@/features/reader/components/EpubReaderView').then((m) => ({
    default: m.EpubReaderView,
  })),
);

interface BookReaderViewProps {
  itemId: string;
  initialPage?: number;
  initialSearchQuery?: string;
  jumpNonce?: number;
  paneRole?: 'primary' | 'secondary';
  isFocused?: boolean;
  embedded?: boolean;
  compact?: boolean;
  syncReadingProgress?: boolean;
  onSendSelectionToSplitNote?: (
    prompt: ReaderSelectionPromptState,
    unitLabel: 'pág.' | 'cap.',
    itemTitle: string,
  ) => boolean;
  onClose: () => void;
}

const READER_FALLBACK = (
  <div className="flex h-full w-full flex-col bg-background">
    <div className="flex h-11 items-center justify-between border-b border-border bg-sidebar px-4">
      <Skeleton className="h-6 w-36" />
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-6 w-28" />
    </div>
    <div className="flex flex-1 items-center justify-center p-8">
      <Skeleton className="h-[78%] w-[540px] max-w-full rounded-md" />
    </div>
  </div>
);

/**
 * Dispatches to the integrated PDF or EPUB reader based on the item's format.
 */
export function BookReaderView({
  itemId,
  initialPage,
  initialSearchQuery,
  jumpNonce,
  paneRole = 'primary',
  isFocused = true,
  embedded = false,
  compact = false,
  syncReadingProgress = true,
  onSendSelectionToSplitNote,
  onClose,
}: BookReaderViewProps) {
  const detailQuery = useItemDetail(itemId);
  const item = detailQuery.data ?? null;

  useEffect(() => {
    if (embedded) return;
    if (item) {
      usePomodoroSessionStore
        .getState()
        .setReaderBook({ id: item.id, title: item.title });
    } else {
      usePomodoroSessionStore.getState().setReaderBook(null);
    }
  }, [embedded, item]);

  useEffect(() => {
    if (embedded) return;
    return () => {
      usePomodoroSessionStore.getState().setReaderBook(null);
    };
  }, [embedded]);

  if (detailQuery.isLoading) {
    return READER_FALLBACK;
  }

  if (!item) {
    return (
      <div className="flex h-full w-full flex-col bg-background">
        {!embedded ? (
          <header className="flex h-11 items-center border-b border-border bg-sidebar px-4">
            <Button type="button" variant="ghost" size="xs" onClick={onClose}>
              <ArrowLeft className="size-3.5" />
              Volver a la biblioteca
            </Button>
          </header>
        ) : null}
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<BookOpen className="size-5" />}
            title="No se encontró el recurso"
            description="Es posible que el elemento haya sido eliminado de tu biblioteca."
            actions={
              !embedded ? (
                <Button type="button" size="sm" onClick={onClose}>
                  <ArrowLeft className="size-4" />
                  Volver a la biblioteca
                </Button>
              ) : undefined
            }
          />
        </div>
      </div>
    );
  }

  return (
    <Suspense fallback={READER_FALLBACK}>
      {item.file_format === 'epub' ? (
        <LazyEpubReaderView
          key={`${paneRole}:${item.id}`}
          itemId={item.id}
          initialPage={initialPage}
          initialSearchQuery={initialSearchQuery}
          jumpNonce={jumpNonce}
          paneRole={paneRole}
          isFocused={isFocused}
          embedded={embedded}
          compact={compact}
          syncReadingProgress={syncReadingProgress}
          onSendSelectionToSplitNote={onSendSelectionToSplitNote}
          onClose={onClose}
        />
      ) : (
        <LazyPdfReaderView
          key={`${paneRole}:${item.id}`}
          itemId={item.id}
          initialPage={initialPage}
          initialSearchQuery={initialSearchQuery}
          jumpNonce={jumpNonce}
          paneRole={paneRole}
          isFocused={isFocused}
          embedded={embedded}
          compact={compact}
          syncReadingProgress={syncReadingProgress}
          onSendSelectionToSplitNote={onSendSelectionToSplitNote}
          onClose={onClose}
        />
      )}
    </Suspense>
  );
}
