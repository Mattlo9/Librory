import { AlertCircle, BookOpenCheck, Loader2, Pause, Play, X } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useIndexingStore } from '@/store/indexingStore';

const COMPLETED_TOAST_TTL_MS = 4500;

export const IndexingStatusBanner = memo(function IndexingStatusBanner() {
  const isRunning = useIndexingStore((s) => s.isRunning);
  const isPaused = useIndexingStore((s) => s.isPaused);
  const pausedForReader = useIndexingStore((s) => s.pausedForReader);
  const currentItemTitle = useIndexingStore((s) => s.currentItemTitle);
  const currentUnit = useIndexingStore((s) => s.currentUnit);
  const totalUnits = useIndexingStore((s) => s.totalUnits);
  const completedInBatch = useIndexingStore((s) => s.completedInBatch);
  const totalInBatch = useIndexingStore((s) => s.totalInBatch);
  const queuedCount = useIndexingStore((s) => s.queuedCount);
  const failedInBatch = useIndexingStore((s) => s.failedInBatch);
  const lastCompletedAt = useIndexingStore((s) => s.lastCompletedAt);
  const lastError = useIndexingStore((s) => s.lastError);
  const noticeDismissed = useIndexingStore((s) => s.noticeDismissed);
  const dismissNotice = useIndexingStore((s) => s.dismissNotice);

  const [showCompleted, setShowCompleted] = useState(false);
  const prevCompletedAtRef = useRef<number | null>(null);

  useEffect(() => {
    if (
      lastCompletedAt &&
      lastCompletedAt !== prevCompletedAtRef.current &&
      !noticeDismissed
    ) {
      prevCompletedAtRef.current = lastCompletedAt;
      setShowCompleted(true);
      const timer = window.setTimeout(() => {
        setShowCompleted(false);
      }, COMPLETED_TOAST_TTL_MS);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [lastCompletedAt, noticeDismissed]);

  if (noticeDismissed) return null;

  const hasActiveQueue = isRunning || queuedCount > 0;
  if (!hasActiveQueue && !showCompleted && !lastError) {
    return null;
  }

  if (hasActiveQueue) {
    const unitPct =
      totalUnits > 0
        ? Math.min(100, Math.round((currentUnit / totalUnits) * 100))
        : 0;
    const batchPosition = Math.min(totalInBatch, completedInBatch + (isRunning ? 1 : 0));

    return (
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto w-[min(92vw,360px)] rounded-xl border border-border bg-card p-3.5 shadow-xl"
      >
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-flex shrink-0 text-accent-brand"
          >
            {isPaused || pausedForReader ? (
              <Pause className="size-4" />
            ) : (
              <Loader2 className="size-4 animate-spin" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-sans text-xs font-medium text-foreground">
              {pausedForReader
                ? 'Indexación en espera (lector abierto)'
                : isPaused
                  ? `Indexación en pausa (${batchPosition}/${Math.max(1, totalInBatch)})`
                  : `Indexando texto (${batchPosition}/${Math.max(1, totalInBatch)})`}
            </p>
            {currentItemTitle ? (
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {currentItemTitle}
                {totalUnits > 0 ? ` · ${currentUnit}/${totalUnits}` : ''}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {!pausedForReader ? (
              isPaused ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Reanudar indexación"
                  onClick={() => {
                    void import('@/services/bookIndexingService').then((m) =>
                      m.resumeIndexing(),
                    );
                  }}
                >
                  <Play className="size-3.5" />
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Pausar indexación"
                  onClick={() => {
                    void import('@/services/bookIndexingService').then((m) =>
                      m.pauseIndexing(),
                    );
                  }}
                >
                  <Pause className="size-3.5" />
                </Button>
              )
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Detener indexación"
              onClick={() => {
                void import('@/services/bookIndexingService').then((m) =>
                  m.cancelIndexing(),
                );
              }}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </div>

        <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full rounded-full bg-accent-brand transition-[width] duration-200"
            style={{
              width: `${
                totalUnits > 0
                  ? unitPct
                  : totalInBatch > 0
                    ? Math.round((completedInBatch / totalInBatch) * 100)
                    : 8
              }%`,
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-auto w-[min(92vw,360px)] rounded-xl border border-border bg-card p-3.5 shadow-xl"
    >
      <div className="flex items-start gap-2.5">
        {lastError && failedInBatch > 0 ? (
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
        ) : (
          <BookOpenCheck className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        )}
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="font-sans text-xs font-medium text-foreground">
            {lastError
              ? 'Indexación completada con avisos'
              : 'Índice full-text actualizado'}
          </p>
          <p className="line-clamp-2 text-[11px] text-muted-foreground">
            {lastError
              ? lastError
              : 'Ya puedes buscar cualquier frase o término dentro de tus libros.'}
          </p>
        </div>
        <button
          type="button"
          aria-label="Cerrar aviso de indexación"
          onClick={() => {
            setShowCompleted(false);
            dismissNotice();
          }}
          className="rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
});
