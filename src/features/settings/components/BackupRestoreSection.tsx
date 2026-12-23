import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  DatabaseBackup,
  Loader2,
  RotateCcw,
  Upload,
} from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { RestoreBackupDialog } from '@/features/settings/components/RestoreBackupDialog';
import { useSettingsBackupActions } from '@/features/settings/hooks/useSettingsData';
import { formatBytes } from '@/features/settings/lib/formatBytes';
import { relaunchAppProcess } from '@/services/updaterService';
import type {
  BackupInspectReport,
  BackupReport,
  FullBackupReport,
  RestoreReport,
} from '@/types/domain';

function extractError(error: unknown, fallback: string): string {
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
}

export function BackupRestoreSection() {
  const {
    fullBackupMutation,
    sqliteBackupMutation,
    inspectBackupMutation,
    restoreBackupMutation,
  } = useSettingsBackupActions();

  const [lastFullBackup, setLastFullBackup] = useState<FullBackupReport | null>(
    null,
  );
  const [lastSqliteBackup, setLastSqliteBackup] =
    useState<BackupReport | null>(null);
  const [lastRestore, setLastRestore] = useState<RestoreReport | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  const [inspectReport, setInspectReport] =
    useState<BackupInspectReport | null>(null);
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [relaunching, setRelaunching] = useState(false);

  const handleFullBackup = async () => {
    setBackupError(null);
    setLastRestore(null);
    try {
      const report = await fullBackupMutation.mutateAsync();
      if (report) {
        setLastFullBackup(report);
      }
    } catch (error) {
      setBackupError(
        extractError(error, 'No se pudo crear el respaldo completo .zip.'),
      );
    }
  };

  const handleSqliteBackup = async () => {
    setBackupError(null);
    setLastRestore(null);
    try {
      const report = await sqliteBackupMutation.mutateAsync();
      if (report) {
        setLastSqliteBackup(report);
      }
    } catch (error) {
      setBackupError(
        extractError(error, 'No se pudo crear la copia SQLite.'),
      );
    }
  };

  const handlePickRestore = async () => {
    setBackupError(null);
    setRestoreError(null);
    try {
      const inspected = await inspectBackupMutation.mutateAsync();
      if (inspected) {
        setInspectReport(inspected);
        setRestoreDialogOpen(true);
      }
    } catch (error) {
      setBackupError(
        extractError(
          error,
          'El archivo seleccionado no es un respaldo válido de Librory.',
        ),
      );
    }
  };

  const handleConfirmRestore = async () => {
    if (!inspectReport) return;
    setRestoreError(null);
    try {
      const result = await restoreBackupMutation.mutateAsync(
        inspectReport.restoreToken,
      );
      setRestoreDialogOpen(false);
      setInspectReport(null);
      setLastRestore(result);
    } catch (error) {
      setRestoreError(
        extractError(error, 'No se pudo restaurar el respaldo.'),
      );
    }
  };

  const handleRelaunch = async () => {
    if (relaunching) return;
    setRelaunching(true);
    try {
      await relaunchAppProcess();
    } catch {
      setRelaunching(false);
    }
  };

  const anyBusy =
    fullBackupMutation.isPending ||
    sqliteBackupMutation.isPending ||
    inspectBackupMutation.isPending ||
    restoreBackupMutation.isPending;

  return (
    <section
      aria-labelledby="settings-backup-heading"
      className="rounded-xl border border-border bg-card p-5"
    >
      <div className="mb-4 space-y-1">
        <h2
          id="settings-backup-heading"
          className="text-sm font-semibold tracking-tight text-foreground"
        >
          Respaldo y restauración
        </h2>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Exporta toda tu biblioteca en un único archivo portátil{' '}
          <span className="font-mono text-foreground">.zip</span> (base de datos
          SQLite, libros PDF/EPUB y portadas) o restaura una copia anterior de
          forma segura.
        </p>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <div className="flex flex-col justify-between gap-3 rounded-lg border border-border/80 bg-secondary/30 p-3.5">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <Archive className="size-3.5 text-accent-brand" />
              <span>Respaldo completo (.zip)</span>
            </div>
            <p className="text-[11.5px] leading-snug text-muted-foreground">
              Incluye SQLite, manifiesto SHA-256, libros y portadas. Ideal para
              migrar de equipo.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={anyBusy}
            onClick={() => void handleFullBackup()}
            className="w-full gap-1.5"
          >
            {fullBackupMutation.isPending ? (
              <span aria-hidden="true" className="inline-flex animate-spin">
                <Loader2 className="size-3.5" />
              </span>
            ) : (
              <Archive className="size-3.5" />
            )}
            <span>
              {fullBackupMutation.isPending
                ? 'Empaquetando...'
                : 'Crear respaldo .zip'}
            </span>
          </Button>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-lg border border-border/80 bg-secondary/30 p-3.5">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <DatabaseBackup className="size-3.5 text-sky-500" />
              <span>Copia rápida SQLite (.db)</span>
            </div>
            <p className="text-[11.5px] leading-snug text-muted-foreground">
              Solo metadatos, subrayados, notas, flashcards, sesiones e índice
              FTS5.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={anyBusy}
            onClick={() => void handleSqliteBackup()}
            className="w-full gap-1.5"
          >
            {sqliteBackupMutation.isPending ? (
              <span aria-hidden="true" className="inline-flex animate-spin">
                <Loader2 className="size-3.5" />
              </span>
            ) : (
              <DatabaseBackup className="size-3.5" />
            )}
            <span>
              {sqliteBackupMutation.isPending
                ? 'Guardando...'
                : 'Exportar .db'}
            </span>
          </Button>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-lg border border-border/80 bg-secondary/30 p-3.5">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <Upload className="size-3.5 text-emerald-500" />
              <span>Restaurar respaldo</span>
            </div>
            <p className="text-[11.5px] leading-snug text-muted-foreground">
              Valida un archivo <span className="font-mono">.zip</span> o{' '}
              <span className="font-mono">.db</span> y crea una copia previa
              automática.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={anyBusy}
            onClick={() => void handlePickRestore()}
            className="w-full gap-1.5"
          >
            {inspectBackupMutation.isPending ? (
              <span aria-hidden="true" className="inline-flex animate-spin">
                <Loader2 className="size-3.5" />
              </span>
            ) : (
              <RotateCcw className="size-3.5" />
            )}
            <span>
              {inspectBackupMutation.isPending
                ? 'Validando...'
                : 'Seleccionar archivo...'}
            </span>
          </Button>
        </div>
      </div>

      {backupError ? (
        <div
          role="alert"
          className="mt-3.5 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>{backupError}</span>
        </div>
      ) : null}

      {lastFullBackup ? (
        <div className="mt-3.5 space-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-800 dark:text-emerald-200">
          <p className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="size-3.5 shrink-0" />
            <span>
              Respaldo completo creado ({formatBytes(lastFullBackup.sizeBytes)})
              · {lastFullBackup.counts.items} recursos,{' '}
              {lastFullBackup.counts.bookFiles} libros y{' '}
              {lastFullBackup.counts.coverFiles} portadas.
            </span>
          </p>
          <p
            title={lastFullBackup.path}
            className="truncate font-mono text-[11px] opacity-85"
          >
            {lastFullBackup.path}
          </p>
          {lastFullBackup.missingFiles.length > 0 ? (
            <p className="flex items-start gap-1.5 pt-0.5 text-[11px] text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 size-3 shrink-0" />
              <span>
                {lastFullBackup.missingFiles.length} archivo(s) referenciados en
                la base de datos no estaban en disco y se omitieron.
              </span>
            </p>
          ) : null}
        </div>
      ) : null}

      {lastSqliteBackup ? (
        <div className="mt-3.5 space-y-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-800 dark:text-emerald-200">
          <p className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="size-3.5 shrink-0" />
            <span>
              Copia SQLite guardada ({formatBytes(lastSqliteBackup.sizeBytes)}).
            </span>
          </p>
          <p
            title={lastSqliteBackup.path}
            className="truncate font-mono text-[11px] opacity-85"
          >
            {lastSqliteBackup.path}
          </p>
        </div>
      ) : null}

      {lastRestore ? (
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-xs text-emerald-800 dark:text-emerald-200">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="size-3.5 shrink-0" />
              <span>
                Biblioteca restaurada correctamente ({lastRestore.counts.items}{' '}
                recursos, {lastRestore.counts.highlights} subrayados,{' '}
                {lastRestore.counts.notes} notas).
              </span>
            </p>
            {lastRestore.safetyBackupPath ? (
              <p
                title={lastRestore.safetyBackupPath}
                className="truncate font-mono text-[10.5px] opacity-85"
              >
                Copia previa de seguridad: {lastRestore.safetyBackupPath}
              </p>
            ) : null}
          </div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={relaunching}
            onClick={() => void handleRelaunch()}
            className="shrink-0 gap-1.5 border-emerald-500/40 bg-background/80 text-foreground"
          >
            <RotateCcw className="size-3" />
            <span>{relaunching ? 'Reiniciando...' : 'Reiniciar Librory'}</span>
          </Button>
        </div>
      ) : null}

      <RestoreBackupDialog
        open={restoreDialogOpen}
        report={inspectReport}
        isPending={restoreBackupMutation.isPending}
        errorMessage={restoreError}
        onOpenChange={(open) => {
          setRestoreDialogOpen(open);
          if (!open) {
            setRestoreError(null);
          }
        }}
        onConfirm={() => void handleConfirmRestore()}
      />
    </section>
  );
}
