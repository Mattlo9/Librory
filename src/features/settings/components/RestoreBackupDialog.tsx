import {
  AlertTriangle,
  Archive,
  Database,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatBytes } from '@/features/settings/lib/formatBytes';
import type { BackupInspectReport } from '@/types/domain';

interface RestoreBackupDialogProps {
  open: boolean;
  report: BackupInspectReport | null;
  isPending: boolean;
  errorMessage: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

const NUMBER_FMT = new Intl.NumberFormat('es');

function formatBackupDate(iso: string | null): string {
  if (!iso) return 'No disponible';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('es', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function RestoreBackupDialog({
  open,
  report,
  isPending,
  errorMessage,
  onOpenChange,
  onConfirm,
}: RestoreBackupDialogProps) {
  if (!report) return null;

  const isFullZip = report.kind === 'full_zip';
  const stats = [
    { label: 'Recursos', value: report.counts.items },
    { label: 'Archivos PDF/EPUB', value: report.counts.bookFiles },
    { label: 'Portadas', value: report.counts.coverFiles },
    { label: 'Subrayados', value: report.counts.highlights },
    { label: 'Notas', value: report.counts.notes },
    { label: 'Flashcards', value: report.counts.flashcards },
    { label: 'Estanterías', value: report.counts.shelves },
    { label: 'Sesiones', value: report.counts.studySessions },
  ];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!isPending) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-[540px]" showCloseButton={!isPending}>
        <DialogHeader>
          <div className="mb-1 flex items-center gap-2">
            <Badge
              variant="secondary"
              className="gap-1.5 font-mono text-[10.5px]"
            >
              {isFullZip ? (
                <Archive className="size-3 text-accent-brand" />
              ) : (
                <Database className="size-3 text-sky-500" />
              )}
              <span>
                {isFullZip ? 'Paquete completo (.zip)' : 'Solo SQLite (.db)'}
              </span>
            </Badge>
            <Badge variant="outline" className="font-mono text-[10.5px]">
              esquema v{report.schemaVersion}
            </Badge>
          </div>
          <DialogTitle className="text-base">
            Confirmar restauración de biblioteca
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            Se verificó la integridad de{' '}
            <span className="font-mono font-medium text-foreground">
              {report.sourceFilename}
            </span>{' '}
            ({formatBytes(report.sizeBytes)}). Al continuar,{' '}
            {isFullZip
              ? 'se reemplazarán la base de datos, los libros y las portadas actuales.'
              : 'se reemplazará la base de datos SQLite actual manteniendo tus archivos en disco.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5 py-1">
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg border border-border bg-secondary/35 px-3.5 py-2.5 text-[11.5px] sm:grid-cols-3">
            <div>
              <span className="block text-[10.5px] text-muted-foreground">
                Creado
              </span>
              <span className="font-medium text-foreground">
                {formatBackupDate(report.createdAt)}
              </span>
            </div>
            <div>
              <span className="block text-[10.5px] text-muted-foreground">
                Versión origen
              </span>
              <span className="font-mono font-medium text-foreground">
                {report.appVersion ? `v${report.appVersion}` : 'No registrada'}
              </span>
            </div>
            <div>
              <span className="block text-[10.5px] text-muted-foreground">
                Tamaño archivo
              </span>
              <span className="font-mono font-medium text-foreground">
                {formatBytes(report.sizeBytes)}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {stats.map((stat) => (
              <div
                key={stat.label}
                className="rounded-md border border-border/70 bg-background px-2.5 py-2"
              >
                <p className="font-mono text-sm font-semibold tabular-nums text-foreground">
                  {NUMBER_FMT.format(stat.value)}
                </p>
                <p className="truncate text-[10.5px] text-muted-foreground">
                  {stat.label}
                </p>
              </div>
            ))}
          </div>

          {report.warnings.length > 0 ? (
            <div className="space-y-1 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-[11.5px] text-amber-800 dark:text-amber-200">
              {report.warnings.map((warning) => (
                <p key={warning} className="flex items-start gap-2 leading-snug">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                  <span>{warning}</span>
                </p>
              ))}
            </div>
          ) : null}

          <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-[11.5px] text-emerald-800 dark:text-emerald-200">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
            <p className="leading-snug">
              Antes de aplicar cambios, Librory guardará automáticamente una
              copia de seguridad de tu base de datos actual en{' '}
              <span className="font-mono">backups/</span> (se conservan las 5
              más recientes).
            </p>
          </div>

          {errorMessage ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
            >
              {errorMessage}
            </div>
          ) : null}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending}
            onClick={() => onOpenChange(false)}
          >
            Cancelar
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={isPending}
            onClick={onConfirm}
            className="gap-1.5"
          >
            {isPending ? (
              <span aria-hidden="true" className="inline-flex animate-spin">
                <Loader2 className="size-3.5" />
              </span>
            ) : null}
            <span>
              {isPending ? 'Restaurando...' : 'Restaurar biblioteca'}
            </span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
