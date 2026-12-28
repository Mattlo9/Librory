import { AlertCircle, Download, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { memo, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useUpdaterStore } from '@/store/updaterStore';

interface UpdateNoticeBannerProps {
  tauriActive: boolean;
}

let hasScheduledStartupCheck = false;

/**
 * Checks for app updates shortly after startup and shows a floating banner
 * when a new version is available, downloading, or encounters an error.
 */
export const UpdateNoticeBanner = memo(function UpdateNoticeBanner({
  tauriActive,
}: UpdateNoticeBannerProps) {
  const status = useUpdaterStore((s) => s.status);
  const availableVersion = useUpdaterStore((s) => s.availableVersion);
  const releaseNotes = useUpdaterStore((s) => s.releaseNotes);
  const downloadProgress = useUpdaterStore((s) => s.downloadProgress);
  const errorMessage = useUpdaterStore((s) => s.errorMessage);
  const dismissed = useUpdaterStore((s) => s.dismissed);
  const loadCurrentVersion = useUpdaterStore((s) => s.loadCurrentVersion);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const installUpdate = useUpdaterStore((s) => s.installUpdate);
  const dismissBanner = useUpdaterStore((s) => s.dismissBanner);

  useEffect(() => {
    if (!tauriActive) return;
    void loadCurrentVersion();

    if (hasScheduledStartupCheck) return;
    hasScheduledStartupCheck = true;

    const timerId = window.setTimeout(() => {
      if (useUpdaterStore.getState().status === 'idle') {
        void checkForUpdates({ silent: true });
      }
    }, 4000);

    return () => window.clearTimeout(timerId);
  }, [tauriActive, loadCurrentVersion, checkForUpdates]);

  const shouldShow =
    !dismissed &&
    (status === 'available' ||
      status === 'downloading' ||
      status === 'ready' ||
      status === 'error');

  if (!shouldShow) return null;

  const isError = status === 'error';
  const isDownloading = status === 'downloading' || status === 'ready';

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-auto w-84 max-w-[calc(100vw-2.5rem)] rounded-xl border border-border bg-popover/98 p-3.5 text-popover-foreground shadow-lg animate-in fade-in-0 slide-in-from-bottom-2"
    >
      <div className="flex items-start gap-2.5">
        <div
          className={cn(
            'mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border',
            isError
              ? 'border-destructive/30 bg-destructive/15 text-destructive'
              : 'border-accent-brand/30 bg-accent-brand/15 text-accent-brand',
          )}
        >
          {isError ? (
            <AlertCircle className="size-3.5" />
          ) : isDownloading ? (
            <span aria-hidden="true" className="inline-flex animate-spin">
              <Loader2 className="size-3.5" />
            </span>
          ) : (
            <Sparkles className="size-3.5" />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-semibold leading-tight text-foreground">
              {isError
                ? 'Error de actualización'
                : status === 'ready'
                  ? 'Instalando actualización...'
                  : status === 'downloading'
                    ? `Descargando v${availableVersion ?? ''}...`
                    : `Librory v${availableVersion ?? ''} disponible`}
            </p>
            {!isDownloading ? (
              <button
                type="button"
                onClick={dismissBanner}
                aria-label="Cerrar aviso de actualización"
                className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>

          {isError ? (
            <p className="line-clamp-3 text-[11.5px] leading-snug text-muted-foreground">
              {errorMessage ?? 'No se pudo completar la actualización.'}
            </p>
          ) : status === 'downloading' ? (
            <div className="space-y-1">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className={cn(
                    'h-full rounded-full bg-accent-brand',
                    downloadProgress === null
                      ? 'w-1/2 animate-pulse'
                      : 'w-full origin-left transition-transform duration-200',
                  )}
                  style={
                    downloadProgress !== null
                      ? {
                          transform: `scaleX(${Math.max(0, Math.min(100, downloadProgress)) / 100})`,
                        }
                      : undefined
                  }
                />
              </div>
              <p className="font-mono text-[10.5px] text-muted-foreground">
                {downloadProgress !== null
                  ? `${downloadProgress}% descargado`
                  : 'Descargando paquete...'}
              </p>
            </div>
          ) : status === 'ready' ? (
            <p className="text-[11.5px] leading-snug text-muted-foreground">
              Librory se reiniciará automáticamente al finalizar.
            </p>
          ) : (
            <p className="line-clamp-3 text-[11.5px] leading-snug text-muted-foreground">
              {releaseNotes ??
                'Hay una nueva versión lista para instalar sin salir de la aplicación.'}
            </p>
          )}

          {status === 'available' ? (
            <div className="flex items-center gap-2 pt-0.5">
              <Button
                type="button"
                size="xs"
                onClick={() => void installUpdate()}
                className="h-7 gap-1.5 px-2.5 text-[11px]"
              >
                <Download className="size-3" />
                <span>Actualizar y reiniciar</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={dismissBanner}
                className="h-7 px-2 text-[11px] text-muted-foreground"
              >
                Más tarde
              </Button>
            </div>
          ) : isError ? (
            <div className="pt-0.5">
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void checkForUpdates({ silent: false })}
                className="h-7 gap-1.5 px-2.5 text-[11px]"
              >
                <RefreshCw className="size-3" />
                <span>Reintentar</span>
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
});
