import {
  CheckCircle2,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { useBookIndexSummary } from '@/features/search/hooks/useBookContentSearch';
import {
  useSettingsBackupActions,
  useStorageUsage,
} from '@/features/settings/hooks/useSettingsData';
import { formatBytes } from '@/features/settings/lib/formatBytes';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { GcReport } from '@/types/domain';

const NUMBER_FMT = new Intl.NumberFormat('es');

export function StorageDiagnosticsSection() {
  const usageQuery = useStorageUsage();
  const indexSummaryQuery = useBookIndexSummary(true);
  const { gcOrphansMutation, openDataDirMutation } = useSettingsBackupActions();

  const [lastGcReport, setLastGcReport] = useState<GcReport | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);

  const usage = usageQuery.data;
  const indexSummary = indexSummaryQuery.data;

  const handleOpenFolder = async () => {
    setDiagError(null);
    try {
      await openDataDirMutation.mutateAsync();
    } catch (error) {
      setDiagError(
        error instanceof Error
          ? error.message
          : 'No se pudo abrir la carpeta local de datos.',
      );
    }
  };

  const handleCleanOrphans = async () => {
    setDiagError(null);
    try {
      const report = await gcOrphansMutation.mutateAsync();
      setLastGcReport(report);
    } catch (error) {
      setDiagError(
        error instanceof Error
          ? error.message
          : 'No se pudo ejecutar la limpieza de archivos huérfanos.',
      );
    }
  };

  const total = usage?.totalBytes ?? 0;
  const segmentPct = (bytes: number) =>
    total > 0 ? `${Math.max(bytes > 0 ? 1.5 : 0, (bytes / total) * 100)}%` : '0%';

  return (
    <section
      aria-labelledby="settings-storage-heading"
      className="rounded-xl border border-border bg-card p-5"
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2
            id="settings-storage-heading"
            className="text-sm font-semibold tracking-tight text-foreground"
          >
            Almacenamiento y diagnóstico
          </h2>
          <p className="text-xs text-muted-foreground">
            Espacio en disco local, integridad de SQLite y estado del índice de
            texto completo.
          </p>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={usageQuery.isFetching}
          onClick={() => {
            void usageQuery.refetch();
            void indexSummaryQuery.refetch();
          }}
          className="gap-1.5 text-muted-foreground"
        >
          <span
            aria-hidden="true"
            className={usageQuery.isFetching ? 'inline-flex animate-spin' : 'inline-flex'}
          >
            <RefreshCw className="size-3" />
          </span>
          <span>Actualizar</span>
        </Button>
      </div>

      {usage ? (
        <div className="space-y-4">
          <div className="space-y-2 rounded-lg border border-border/70 bg-secondary/30 p-3.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <HardDrive className="size-3.5 text-muted-foreground" />
                <span>Uso total local</span>
              </span>
              <span className="font-mono text-sm font-semibold tabular-nums text-foreground">
                {formatBytes(usage.totalBytes)}
              </span>
            </div>

            <div className="flex h-2 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full bg-accent-brand transition-[width]"
                style={{ width: segmentPct(usage.booksBytes) }}
                title={`Libros: ${formatBytes(usage.booksBytes)}`}
              />
              <div
                className="h-full bg-sky-500 transition-[width]"
                style={{ width: segmentPct(usage.coversBytes) }}
                title={`Portadas: ${formatBytes(usage.coversBytes)}`}
              />
              <div
                className="h-full bg-emerald-500 transition-[width]"
                style={{ width: segmentPct(usage.dbBytes) }}
                title={`SQLite DB: ${formatBytes(usage.dbBytes)}`}
              />
              <div
                className="h-full bg-amber-500 transition-[width]"
                style={{ width: segmentPct(usage.safetyBackupsBytes) }}
                title={`Copias previas: ${formatBytes(usage.safetyBackupsBytes)}`}
              />
            </div>

            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 pt-1 text-[11.5px] sm:grid-cols-4">
              <div className="flex items-center gap-1.5">
                <span className="size-2 shrink-0 rounded-full bg-accent-brand" />
                <span className="truncate text-muted-foreground">
                  Libros ({usage.booksFileCount}):
                </span>
                <span className="ml-auto font-mono font-medium tabular-nums text-foreground">
                  {formatBytes(usage.booksBytes)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="size-2 shrink-0 rounded-full bg-sky-500" />
                <span className="truncate text-muted-foreground">
                  Portadas ({usage.coversFileCount}):
                </span>
                <span className="ml-auto font-mono font-medium tabular-nums text-foreground">
                  {formatBytes(usage.coversBytes)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
                <span className="truncate text-muted-foreground">SQLite:</span>
                <span className="ml-auto font-mono font-medium tabular-nums text-foreground">
                  {formatBytes(usage.dbBytes)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="size-2 shrink-0 rounded-full bg-amber-500" />
                <span className="truncate text-muted-foreground">
                  Seguridad ({usage.safetyBackupsCount}):
                </span>
                <span className="ml-auto font-mono font-medium tabular-nums text-foreground">
                  {formatBytes(usage.safetyBackupsBytes)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="gap-1.5 font-mono text-[10.5px]">
              {usage.quickCheckOk ? (
                <CheckCircle2 className="size-3 text-emerald-500" />
              ) : (
                <XCircle className="size-3 text-destructive" />
              )}
              <span>
                Integridad SQLite: {usage.quickCheckOk ? 'OK' : 'Error'}
              </span>
            </Badge>
            <Badge variant="outline" className="font-mono text-[10.5px]">
              Modo {usage.journalMode.toUpperCase()}
            </Badge>
            <Badge variant="outline" className="font-mono text-[10.5px]">
              Esquema v{usage.schemaVersion}
            </Badge>
            {indexSummary ? (
              <Badge variant="outline" className="font-mono text-[10.5px]">
                FTS5: {indexSummary.indexedBooks}/{indexSummary.totalLocalBooks}{' '}
                libros ({NUMBER_FMT.format(indexSummary.totalWords)} palabras)
              </Badge>
            ) : null}
          </div>

          <div className="space-y-1.5 rounded-lg border border-border/60 bg-background px-3.5 py-2.5 text-[11px]">
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-muted-foreground">
                Carpeta datos
              </span>
              <span
                title={usage.appDataPath}
                className="min-w-0 flex-1 truncate font-mono text-foreground"
              >
                {usage.appDataPath}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-muted-foreground">
                Base SQLite
              </span>
              <span
                title={usage.dbPath}
                className="min-w-0 flex-1 truncate font-mono text-foreground"
              >
                {usage.dbPath}
              </span>
            </div>
          </div>
        </div>
      ) : usageQuery.isError ? (
        <p className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
          No se pudieron cargar las métricas de almacenamiento.
        </p>
      ) : (
        <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
          <span aria-hidden="true" className="inline-flex animate-spin">
            <Loader2 className="size-3.5" />
          </span>
          <span>Calculando uso de almacenamiento...</span>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={openDataDirMutation.isPending}
          onClick={() => void handleOpenFolder()}
          className="gap-1.5"
        >
          <FolderOpen className="size-3.5" />
          <span>Abrir carpeta de datos</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={gcOrphansMutation.isPending}
          onClick={() => void handleCleanOrphans()}
          className="gap-1.5"
        >
          {gcOrphansMutation.isPending ? (
            <span aria-hidden="true" className="inline-flex animate-spin">
              <Loader2 className="size-3.5" />
            </span>
          ) : (
            <Trash2 className="size-3.5" />
          )}
          <span>Limpiar archivos huérfanos</span>
        </Button>
      </div>

      {lastGcReport ? (
        <p className="mt-3 text-xs text-muted-foreground">
          Limpieza completada: {lastGcReport.removedFiles} archivo(s)
          eliminado(s) ({formatBytes(lastGcReport.freedBytes)} liberados) de{' '}
          {lastGcReport.scannedFiles} revisado(s).
          {lastGcReport.failedFiles > 0
            ? ` ${lastGcReport.failedFiles} no pudieron eliminarse por estar en uso.`
            : ''}
        </p>
      ) : null}

      {diagError ? (
        <p role="alert" className="mt-3 text-xs text-destructive">
          {diagError}
        </p>
      ) : null}
    </section>
  );
}
