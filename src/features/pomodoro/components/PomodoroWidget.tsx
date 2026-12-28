import { Pause, Timer } from 'lucide-react';
import { lazy, memo, Suspense, useCallback, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';
import { formatClock } from '@/features/pomodoro/lib/formatTime';
import { cn } from '@/lib/utils';
import { usePomodoroSessionStore } from '@/store/pomodoroSessionStore';

const LazyPomodoroPopoverBody = lazy(() =>
  import('@/features/pomodoro/components/PomodoroPopoverBody').then((m) => ({
    default: m.PomodoroPopoverBody,
  })),
);

const POPOVER_FALLBACK = (
  <div className="space-y-3">
    <Skeleton className="h-7 w-full rounded-lg" />
    <Skeleton className="h-28 w-full rounded-lg" />
    <Skeleton className="h-9 w-full rounded-md" />
    <Skeleton className="h-12 w-full rounded-md" />
  </div>
);

interface PomodoroWidgetProps {
  variant?: 'header' | 'reader';
}

/**
 * Global Pomodoro timer trigger pill + lazy-loaded popover panel.
 * Subscribes only to `status`, `phase`, and `remainingSeconds` while closed.
 */
export const PomodoroWidget = memo(function PomodoroWidget({
  variant = 'header',
}: PomodoroWidgetProps) {
  const [open, setOpen] = useState(false);
  const [cancelEditSignal, setCancelEditSignal] = useState(0);
  const isEditingTimeRef = useRef(false);

  const status = usePomodoroSessionStore((s) => s.status);
  const phase = usePomodoroSessionStore((s) => s.phase);
  const remainingSeconds = usePomodoroSessionStore((s) => s.remainingSeconds);
  const sessionItemTitle = usePomodoroSessionStore((s) => s.sessionItemTitle);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, []);

  const handleEditingTimeChange = useCallback((editing: boolean) => {
    isEditingTimeRef.current = editing;
  }, []);

  const isFocus = phase === 'focus';
  const phaseLabel =
    phase === 'focus' ? 'Enfoque' : phase === 'short_break' ? 'Descanso corto' : 'Descanso largo';

  const effectiveBook =
    status === 'idle'
      ? null
      : isFocus
        ? sessionItemTitle
          ? { title: sessionItemTitle }
          : null
        : usePomodoroSessionStore.getState().getEffectiveBook();
  const triggerTitle =
    status === 'idle'
      ? 'Abrir temporizador Pomodoro'
      : `${phaseLabel} · ${formatClock(remainingSeconds)}${effectiveBook ? ` · ${effectiveBook.title}` : ''}`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size={variant === 'reader' ? 'xs' : 'sm'}
          aria-label={triggerTitle}
          title={triggerTitle}
          className={cn(
            variant === 'header' ? 'h-8 gap-1.5 px-2.5 text-xs' : 'gap-1.5',
            status === 'running' &&
              isFocus &&
              'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300',
            status === 'running' &&
              !isFocus &&
              'border-sky-500/40 bg-sky-500/10 text-sky-700 hover:bg-sky-500/15 dark:text-sky-300',
            status === 'paused' &&
              'border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300',
          )}
        >
          {status === 'running' ? (
            <span
              aria-hidden="true"
              className={cn('size-2 rounded-full', isFocus ? 'bg-emerald-500' : 'bg-sky-500')}
            />
          ) : status === 'paused' ? (
            <Pause className="size-3" />
          ) : (
            <Timer className="size-3.5 text-muted-foreground" />
          )}

          {status === 'idle' ? (
            <span className="hidden sm:inline">Pomodoro</span>
          ) : (
            <span className="font-mono text-[11.5px] font-medium tabular-nums">
              {formatClock(remainingSeconds)}
            </span>
          )}
        </Button>
      </PopoverTrigger>

      {open ? (
        <PopoverContent
          align="end"
          onEscapeKeyDown={(e) => {
            if (isEditingTimeRef.current) {
              e.preventDefault();
              isEditingTimeRef.current = false;
              setCancelEditSignal((n) => n + 1);
            }
          }}
          className="w-80 space-y-3.5 p-4"
        >
          <Suspense fallback={POPOVER_FALLBACK}>
            <LazyPomodoroPopoverBody
              onClose={handleClose}
              onEditingTimeChange={handleEditingTimeChange}
              cancelEditSignal={cancelEditSignal}
            />
          </Suspense>
        </PopoverContent>
      ) : null}
    </Popover>
  );
});
