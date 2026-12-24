import {
  ArrowUpDown,
  BookMarked,
  BookOpen,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Globe,
  LayoutGrid,
  List,
  Search,
  Upload,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { Slider } from '@/components/ui/slider';
import { ThemeMenu } from '@/components/ui/theme-menu';
import { PomodoroWidget } from '@/features/pomodoro/components/PomodoroWidget';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { SORT_OPTION_LABELS } from '@/lib/text';
import { cn } from '@/lib/utils';
import { useNavigationStore } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useReaderWorkspaceStore } from '@/store/readerWorkspaceStore';
import { useSelectionStore } from '@/store/selectionStore';
import type { SortOption, ViewMode } from '@/types/domain';

interface LibraryHeaderProps {
  segments: string[];
  showViewControls: boolean;
  isImporting?: boolean;
  onImportFiles?: () => void;
  onSaveWebArticle?: () => void;
  onPreloadCommandPalette?: () => void;
}

const SORT_OPTIONS: SortOption[] = [
  'created_desc',
  'title_asc',
  'author_asc',
  'rating_desc',
  'year_desc',
];

function clearLiveCoverVars(): void {
  if (typeof document === 'undefined') return;
  const rootStyle = document.documentElement.style;
  rootStyle.removeProperty('--cover-w-live');
  rootStyle.removeProperty('--list-cover-w-live');
  rootStyle.removeProperty('--list-row-h-live');
}

function applyLiveCoverVar(isListMode: boolean, size: number): void {
  if (typeof document === 'undefined') return;
  const rootStyle = document.documentElement.style;
  if (isListMode) {
    rootStyle.setProperty('--list-cover-w-live', `${size}px`);
    rootStyle.setProperty('--list-row-h-live', `${Math.round(size * 1.5 + 22)}px`);
  } else {
    rootStyle.setProperty('--cover-w-live', `${size}px`);
  }
}

const CoverSizeControl = memo(function CoverSizeControl() {
  const viewMode = usePreferencesStore((s) => s.viewMode);
  const coverSize = usePreferencesStore((s) => s.coverSize);
  const setCoverSize = usePreferencesStore((s) => s.setCoverSize);
  const listCoverSize = usePreferencesStore((s) => s.listCoverSize);
  const setListCoverSize = usePreferencesStore((s) => s.setListCoverSize);
  const setLiveCoverSize = useNavigationStore((s) => s.setLiveCoverSize);
  const setLiveListCoverSize = useNavigationStore((s) => s.setLiveListCoverSize);

  const isListMode = viewMode === 'list';
  const committedSize = isListMode ? listCoverSize : coverSize;
  const [dragSize, setDragSize] = useState<number | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset transient slider drag state when view mode switches.
  useEffect(() => {
    setDragSize(null);
    setLiveCoverSize(null);
    setLiveListCoverSize(null);
    clearLiveCoverVars();
    return () => {
      setLiveCoverSize(null);
      setLiveListCoverSize(null);
      clearLiveCoverVars();
    };
  }, [isListMode, setLiveCoverSize, setLiveListCoverSize]);

  const activeSize = dragSize ?? committedSize;
  const sliderValue = useMemo(() => [activeSize], [activeSize]);

  const handleValueChange = useCallback(
    (values: number[]) => {
      const next = values[0];
      if (typeof next !== 'number') return;
      setDragSize(next);
      applyLiveCoverVar(isListMode, next);
      if (isListMode) {
        setLiveListCoverSize(next);
      } else {
        setLiveCoverSize(next);
      }
    },
    [isListMode, setLiveCoverSize, setLiveListCoverSize],
  );

  const handleValueCommit = useCallback(
    (values: number[]) => {
      const next = values[0];
      setDragSize(null);
      clearLiveCoverVars();
      if (isListMode) {
        setLiveListCoverSize(null);
      } else {
        setLiveCoverSize(null);
      }
      if (typeof next !== 'number') return;
      if (isListMode) {
        setListCoverSize(next);
      } else {
        setCoverSize(next);
      }
    },
    [
      isListMode,
      setCoverSize,
      setListCoverSize,
      setLiveCoverSize,
      setLiveListCoverSize,
    ],
  );

  const label = isListMode
    ? 'Tamaño de portadas en lista'
    : 'Tamaño de portadas en galería';

  return (
    <div
      title={label}
      className="hidden items-center gap-2 rounded-md border border-border/70 bg-secondary/40 px-2.5 py-1 sm:flex"
    >
      <BookMarked className="size-3 text-muted-foreground" />
      <Slider
        aria-label={label}
        value={sliderValue}
        min={isListMode ? 36 : 110}
        max={isListMode ? 104 : 240}
        step={4}
        onValueChange={handleValueChange}
        onValueCommit={handleValueCommit}
        className="w-24 [&_[data-slot=slider-range]]:bg-accent-brand [&_[data-slot=slider-thumb]]:size-3 [&_[data-slot=slider-thumb]]:border-accent-brand"
      />
      <span
        aria-hidden="true"
        className="w-8 text-right font-mono text-[10.5px] tabular-nums text-muted-foreground"
      >
        {activeSize}
      </span>
    </div>
  );
});

const SelectionModeButton = memo(function SelectionModeButton() {
  const selectionMode = useSelectionStore((s) => s.selectionMode);
  const selectedCount = useSelectionStore((s) => s.selectedItemIds.length);
  const setSelectionMode = useSelectionStore((s) => s.setSelectionMode);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant={selectionMode ? 'secondary' : 'outline'}
          size={selectedCount > 0 ? 'sm' : 'icon-sm'}
          aria-pressed={selectionMode}
          aria-label="Selección múltiple"
          onClick={() => setSelectionMode(!selectionMode)}
          className={cn(
            selectedCount > 0 && 'h-8 gap-1.5 px-2 text-xs',
            selectionMode &&
              'border-accent-brand/50 bg-accent-brand/15 text-foreground hover:bg-accent-brand/20',
          )}
        >
          <CheckSquare className="size-3.5" />
          {selectedCount > 0 ? (
            <span className="font-mono text-[11px] tabular-nums">
              {selectedCount}
            </span>
          ) : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {selectionMode ? 'Salir de selección múltiple' : 'Selección múltiple'}
      </TooltipContent>
    </Tooltip>
  );
});

export const LibraryHeader = memo(function LibraryHeader({
  segments,
  showViewControls,
  isImporting = false,
  onImportFiles,
  onSaveWebArticle,
  onPreloadCommandPalette,
}: LibraryHeaderProps) {
  const historyIndex = useNavigationStore((s) => s.historyIndex);
  const historyLength = useNavigationStore((s) => s.history.length);
  const goBack = useNavigationStore((s) => s.goBack);
  const goForward = useNavigationStore((s) => s.goForward);
  const viewMode = usePreferencesStore((s) => s.viewMode);
  const setViewMode = usePreferencesStore((s) => s.setViewMode);
  const sortBy = usePreferencesStore((s) => s.sortBy);
  const setSortBy = usePreferencesStore((s) => s.setSortBy);
  const groupByShelf = usePreferencesStore((s) => s.groupByShelf);
  const setGroupByShelf = usePreferencesStore((s) => s.setGroupByShelf);
  const setCommandPaletteOpen = useNavigationStore(
    (s) => s.setCommandPaletteOpen,
  );
  const resumeReader = useNavigationStore((s) => s.resumeReader);
  const openTabCount = useReaderWorkspaceStore((s) => s.tabs.length);
  const readerSplitOpen = useReaderWorkspaceStore((s) => s.splitOpen);

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < historyLength - 1;

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border bg-background px-5">
      <div className="flex min-w-0 items-center gap-2">
        <SidebarTrigger className="size-8 text-muted-foreground hover:text-foreground" />
        <Separator orientation="vertical" className="h-4" />

        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Atrás"
            disabled={!canGoBack}
            onClick={goBack}
            className="size-7 text-muted-foreground"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Adelante"
            disabled={!canGoForward}
            onClick={goForward}
            className="size-7 text-muted-foreground"
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>

        <h1 className="ml-1 flex min-w-0 items-center gap-1.5 font-sans text-[15px] font-semibold tracking-[-0.02em] text-foreground">
          {segments.map((segment, index) => (
            <span
              key={`${segment}-${index}`}
              className="flex min-w-0 items-center gap-1.5"
            >
              {index > 0 ? (
                <span aria-hidden="true" className="text-muted-foreground/60">
                  /
                </span>
              ) : null}
              <span
                className={cn(
                  'truncate',
                  index < segments.length - 1 && 'font-normal text-muted-foreground',
                )}
              >
                {segment}
              </span>
            </span>
          ))}
        </h1>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        {showViewControls ? (
          <>
            <CoverSizeControl />

            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={0}
              value={viewMode}
              onValueChange={(value) => {
                if (value) setViewMode(value as ViewMode);
              }}
              aria-label="Modo de vista"
            >
              <ToggleGroupItem
                value="grid"
                aria-label="Vista cuadrícula"
                className="px-2.5"
              >
                <LayoutGrid className="size-3.5" />
              </ToggleGroupItem>
              <ToggleGroupItem
                value="list"
                aria-label="Vista lista"
                className="px-2.5"
              >
                <List className="size-3.5" />
              </ToggleGroupItem>
            </ToggleGroup>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label="Ordenar y agrupar"
                >
                  <ArrowUpDown className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                  Visualización
                </DropdownMenuLabel>
                <DropdownMenuCheckboxItem
                  checked={groupByShelf}
                  onCheckedChange={(checked) => setGroupByShelf(checked === true)}
                  className="text-xs"
                >
                  Agrupar por estanterías
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">
                  Ordenar por
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={sortBy}
                  onValueChange={(value) => setSortBy(value as SortOption)}
                >
                  {SORT_OPTIONS.map((option) => (
                    <DropdownMenuRadioItem
                      key={option}
                      value={option}
                      className="text-xs"
                    >
                      {SORT_OPTION_LABELS[option]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>

            <SelectionModeButton />
          </>
        ) : null}

        <PomodoroWidget variant="header" />

        {openTabCount > 0 ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={resumeReader}
                className="h-8 gap-1.5 border border-accent-brand/35 bg-accent-brand/10 px-2.5 text-xs text-foreground hover:bg-accent-brand/20"
              >
                {readerSplitOpen ? (
                  <Columns2 className="size-3.5 text-accent-brand" />
                ) : (
                  <BookOpen className="size-3.5 text-accent-brand" />
                )}
                <span className="hidden lg:inline">Lector</span>
                <span className="rounded bg-background/80 px-1 font-mono text-[10px] tabular-nums text-muted-foreground">
                  {openTabCount}
                </span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              Volver al lector ({openTabCount}{' '}
              {openTabCount === 1 ? 'pestaña' : 'pestañas'}
              {readerSplitOpen ? ' · vista dividida' : ''})
            </TooltipContent>
          </Tooltip>
        ) : null}

        <ThemeMenu />

        {onImportFiles || onSaveWebArticle ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isImporting}
                aria-label="Importar archivo o guardar artículo web"
                className="h-8 gap-1.5 px-2.5 text-xs"
              >
                <Upload className="size-3.5" />
                <span className="hidden sm:inline">Importar</span>
                <ChevronDown className="size-3 opacity-65" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {onImportFiles ? (
                <DropdownMenuItem
                  disabled={isImporting}
                  onSelect={() => onImportFiles()}
                  className="text-xs"
                >
                  <Upload className="size-3.5" />
                  <span>Importar PDF / EPUB</span>
                  <DropdownMenuShortcut>Ctrl+I</DropdownMenuShortcut>
                </DropdownMenuItem>
              ) : null}
              {onSaveWebArticle ? (
                <DropdownMenuItem
                  onSelect={() => onSaveWebArticle()}
                  className="text-xs"
                >
                  <Globe className="size-3.5" />
                  <span>Guardar artículo web</span>
                  <DropdownMenuShortcut>Ctrl+Shift+U</DropdownMenuShortcut>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-keyshortcuts="Control+K Meta+K"
          onMouseEnter={onPreloadCommandPalette}
          onFocus={onPreloadCommandPalette}
          onClick={() => setCommandPaletteOpen(true)}
          className="h-8 gap-2 px-2.5 text-xs text-muted-foreground hover:text-foreground"
        >
          <Search className="size-3.5" />
          <span className="hidden md:inline">Buscar</span>
          <KbdGroup aria-hidden="true">
            <Kbd className="h-4 min-w-4 border border-border bg-secondary px-1 font-mono text-[10px]">
              Ctrl
            </Kbd>
            <Kbd className="h-4 min-w-4 border border-border bg-secondary px-1 font-mono text-[10px]">
              K
            </Kbd>
          </KbdGroup>
        </Button>
      </div>
    </header>
  );
});
