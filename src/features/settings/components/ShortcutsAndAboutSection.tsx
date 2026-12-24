import { Check, Download, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { useUpdaterStore } from '@/store/updaterStore';

const SHORTCUTS = [
  { keys: ['Ctrl', 'K'], label: 'Paleta de comandos' },
  { keys: ['Ctrl', 'Shift', 'F'], label: 'Buscar texto en libros' },
  { keys: ['Ctrl', 'I'], label: 'Importar PDF o EPUB' },
  { keys: ['Ctrl', 'Shift', 'U'], label: 'Guardar artículo web (URL)' },
  { keys: ['Ctrl', ','], label: 'Abrir Ajustes' },
  { keys: ['Ctrl', 'A'], label: 'Seleccionar visibles' },
  { keys: ['Esc'], label: 'Limpiar selección o cerrar' },
  { keys: ['Alt', '1–9'], label: 'Cambiar sección principal' },
  { keys: ['Alt', '0'], label: 'Ir a Ajustes' },
  { keys: ['B'], label: 'Lector: guardar/quitar marcador' },
  { keys: ['Shift', 'B'], label: 'Lector: abrir lista de marcadores' },
  { keys: ['Ctrl', '\\'], label: 'Lector: alternar vista dividida' },
  { keys: ['Ctrl', 'W'], label: 'Lector: cerrar pestaña activa' },
  { keys: ['Ctrl', 'Tab'], label: 'Lector: cambiar de pestaña' },
] as const;

export function ShortcutsAndAboutSection() {
  const status = useUpdaterStore((s) => s.status);
  const currentVersion = useUpdaterStore((s) => s.currentVersion);
  const availableVersion = useUpdaterStore((s) => s.availableVersion);
  const downloadProgress = useUpdaterStore((s) => s.downloadProgress);
  const errorMessage = useUpdaterStore((s) => s.errorMessage);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const installUpdate = useUpdaterStore((s) => s.installUpdate);

  const isChecking = status === 'checking';
  const isDownloading = status === 'downloading' || status === 'ready';

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section
        aria-labelledby="settings-shortcuts-heading"
        className="rounded-xl border border-border bg-card p-5"
      >
        <div className="mb-3.5 space-y-1">
          <h2
            id="settings-shortcuts-heading"
            className="text-sm font-semibold tracking-tight text-foreground"
          >
            Atajos de teclado
          </h2>
          <p className="text-xs text-muted-foreground">
            Navegación rápida en el escritorio.
          </p>
        </div>

        <ul className="space-y-2 text-xs">
          {SHORTCUTS.map((entry) => (
            <li
              key={entry.label}
              className="flex items-center justify-between gap-3 rounded-md bg-secondary/35 px-2.5 py-1.5"
            >
              <span className="text-foreground">{entry.label}</span>
              <KbdGroup aria-hidden="true">
                {entry.keys.map((key) => (
                  <Kbd
                    key={key}
                    className="h-5 min-w-5 border border-border bg-background px-1.5 font-mono text-[10px]"
                  >
                    {key}
                  </Kbd>
                ))}
              </KbdGroup>
            </li>
          ))}
        </ul>
      </section>

      <section
        aria-labelledby="settings-about-heading"
        className="flex flex-col justify-between rounded-xl border border-border bg-card p-5"
      >
        <div className="space-y-3">
          <div className="space-y-1">
            <h2
              id="settings-about-heading"
              className="text-sm font-semibold tracking-tight text-foreground"
            >
              Acerca de Librory
            </h2>
            <p className="text-xs text-muted-foreground">
              Biblioteca personal local-first sin nube ni telemetría.
            </p>
          </div>

          <div className="space-y-2 rounded-lg border border-border/70 bg-secondary/30 p-3.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Versión instalada</span>
              <span className="font-mono font-semibold text-foreground">
                {currentVersion ? `v${currentVersion}` : 'Desconocida'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Actualizaciones</span>
              <span className="font-mono text-[11px] text-foreground">
                {status === 'available'
                  ? `v${availableVersion} disponible`
                  : status === 'downloading'
                    ? `Descargando ${downloadProgress ?? 0}%`
                    : status === 'ready'
                      ? 'Reiniciando...'
                      : status === 'up-to-date'
                        ? 'Al día'
                        : status === 'checking'
                          ? 'Comprobando...'
                          : status === 'error'
                            ? 'Error'
                            : 'Manual o al iniciar'}
              </span>
            </div>
          </div>

          {status === 'error' && errorMessage ? (
            <p className="rounded-md border border-destructive/35 bg-destructive/10 p-2.5 text-[11.5px] text-destructive">
              {errorMessage}
            </p>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {status === 'available' ? (
            <Button
              type="button"
              size="sm"
              onClick={() => void installUpdate()}
              className="gap-1.5"
            >
              <Download className="size-3.5" />
              <span>Actualizar a v{availableVersion} y reiniciar</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isChecking || isDownloading}
              onClick={() => void checkForUpdates({ silent: false })}
              className="gap-1.5"
            >
              {isChecking || isDownloading ? (
                <span aria-hidden="true" className="inline-flex animate-spin">
                  <Loader2 className="size-3.5" />
                </span>
              ) : status === 'up-to-date' ? (
                <Check className="size-3.5 text-emerald-500" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              <span>
                {isChecking
                  ? 'Buscando...'
                  : status === 'up-to-date'
                    ? 'Todo al día'
                    : 'Buscar actualizaciones'}
              </span>
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}
