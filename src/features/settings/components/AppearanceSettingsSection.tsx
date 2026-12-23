import { LayoutGrid, List, Monitor, Moon, Sun } from 'lucide-react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { SORT_OPTION_LABELS } from '@/lib/text';
import { usePreferencesStore } from '@/store/preferencesStore';
import type {
  CoverFitMode,
  SortOption,
  ThemePreference,
  ViewMode,
} from '@/types/domain';

const SORT_OPTIONS: SortOption[] = ['created_desc', 'title_asc', 'author_asc'];

export function AppearanceSettingsSection() {
  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const viewMode = usePreferencesStore((s) => s.viewMode);
  const setViewMode = usePreferencesStore((s) => s.setViewMode);
  const coverFit = usePreferencesStore((s) => s.coverFit);
  const setCoverFit = usePreferencesStore((s) => s.setCoverFit);
  const groupByShelf = usePreferencesStore((s) => s.groupByShelf);
  const setGroupByShelf = usePreferencesStore((s) => s.setGroupByShelf);
  const sortBy = usePreferencesStore((s) => s.sortBy);
  const setSortBy = usePreferencesStore((s) => s.setSortBy);

  return (
    <section
      aria-labelledby="settings-appearance-heading"
      className="rounded-xl border border-border bg-card p-5"
    >
      <div className="mb-4 space-y-1">
        <h2
          id="settings-appearance-heading"
          className="text-sm font-semibold tracking-tight text-foreground"
        >
          Apariencia y biblioteca
        </h2>
        <p className="text-xs text-muted-foreground">
          Preferencias visuales y orden predeterminado de tu colección.
        </p>
      </div>

      <div className="divide-y divide-border/60">
        <div className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
          <div>
            <p className="text-xs font-medium text-foreground">Tema</p>
            <p className="text-[11px] text-muted-foreground">
              Claro, oscuro o sincronizado con el sistema.
            </p>
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={theme}
            onValueChange={(value) => {
              if (value) setTheme(value as ThemePreference);
            }}
            aria-label="Tema de la interfaz"
          >
            <ToggleGroupItem value="light" className="gap-1.5 px-2.5 text-xs">
              <Sun className="size-3.5" />
              <span>Claro</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="dark" className="gap-1.5 px-2.5 text-xs">
              <Moon className="size-3.5" />
              <span>Oscuro</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="system" className="gap-1.5 px-2.5 text-xs">
              <Monitor className="size-3.5" />
              <span>Sistema</span>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div>
            <p className="text-xs font-medium text-foreground">
              Vista predeterminada
            </p>
            <p className="text-[11px] text-muted-foreground">
              Muestra la biblioteca como cuadrícula de portadas o tabla.
            </p>
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={viewMode}
            onValueChange={(value) => {
              if (value) setViewMode(value as ViewMode);
            }}
            aria-label="Vista predeterminada"
          >
            <ToggleGroupItem value="grid" className="gap-1.5 px-2.5 text-xs">
              <LayoutGrid className="size-3.5" />
              <span>Cuadrícula</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="list" className="gap-1.5 px-2.5 text-xs">
              <List className="size-3.5" />
              <span>Lista</span>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div>
            <p className="text-xs font-medium text-foreground">
              Ajuste de portadas
            </p>
            <p className="text-[11px] text-muted-foreground">
              Conserva la proporción original o rellena uniformemente cada
              tarjeta.
            </p>
          </div>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={0}
            value={coverFit}
            onValueChange={(value) => {
              if (value) setCoverFit(value as CoverFitMode);
            }}
            aria-label="Ajuste de portadas"
          >
            <ToggleGroupItem value="contain" className="px-2.5 text-xs">
              Completas
            </ToggleGroupItem>
            <ToggleGroupItem value="cover" className="px-2.5 text-xs">
              Uniformes
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div>
            <label
              htmlFor="settings-sort-select"
              className="block text-xs font-medium text-foreground"
            >
              Orden predeterminado
            </label>
            <p className="text-[11px] text-muted-foreground">
              Criterio aplicado al listar libros y recursos.
            </p>
          </div>
          <select
            id="settings-sort-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {SORT_OPTION_LABELS[option]}
              </option>
            ))}
          </select>
        </div>

        <label className="flex cursor-pointer items-center justify-between gap-3 py-3 last:pb-0">
          <div>
            <span className="block text-xs font-medium text-foreground">
              Agrupar por estanterías en cuadrícula
            </span>
            <span className="text-[11px] text-muted-foreground">
              Organiza All Books y estanterías padre en secciones jerárquicas.
            </span>
          </div>
          <input
            type="checkbox"
            checked={groupByShelf}
            onChange={(e) => setGroupByShelf(e.target.checked)}
            className="size-4 accent-accent-brand"
          />
        </label>
      </div>
    </section>
  );
}
