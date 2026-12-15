import {
  BarChart3,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  DatabaseBackup,
  Download,
  Folder,
  Hash,
  Highlighter,
  Inbox,
  Library,
  Loader2,
  MoreHorizontal,
  NotebookPen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Star,
  TextSearch,
  Trash2,
} from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { SECTION_REGISTRY, type BuiltinSectionId } from '@/app/sections';
import appIcon from '@/assets/app-icon.png';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Sidebar as ShadcnSidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import {
  useDeleteShelf,
  useDeleteTag,
} from '@/features/shelves/hooks/useShelvesAndTags';
import { isTauriRuntime } from '@/ipc/client';
import { buildShelfTree, collectDescendantShelfIds } from '@/lib/shelfTree';
import { cn } from '@/lib/utils';
import { backupDatabase } from '@/services/fileService';
import { isSameNavigationSection, useNavigationStore } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import { useUpdaterStore } from '@/store/updaterStore';
import type {
  NavigationCounts,
  ShelfTreeNode,
  ShelfWithCount,
  TagWithCount,
} from '@/types/domain';

interface SidebarProps {
  navCounts: NavigationCounts;
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
  onCreateShelf: (parentId?: string | null) => void;
  onEditShelf: (shelf: ShelfWithCount) => void;
  onCreateTag: () => void;
  onEditTag: (tag: TagWithCount) => void;
  onPreloadCommandPalette?: () => void;
}

interface MenuAnchorRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type SidebarMenuTarget =
  | { kind: 'shelf'; shelf: ShelfWithCount; rect: MenuAnchorRect }
  | { kind: 'tag'; tag: TagWithCount; rect: MenuAnchorRect };

const SECTION_ICONS: Record<BuiltinSectionId, ReactNode> = {
  inbox: <Inbox className="size-4" />,
  all: <Library className="size-4" />,
  favorites: <Star className="size-4" />,
  recent: <Clock className="size-4" />,
  highlights: <Highlighter className="size-4" />,
  review: <Brain className="size-4" />,
  search: <TextSearch className="size-4" />,
  notes: <NotebookPen className="size-4" />,
  stats: <BarChart3 className="size-4" />,
};

interface PrimaryNavItemProps {
  icon: ReactNode;
  label: string;
  count?: number;
  active: boolean;
  onSelect: () => void;
}

const PrimaryNavItem = memo(function PrimaryNavItem({
  icon,
  label,
  count,
  active,
  onSelect,
}: PrimaryNavItemProps) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={active}
        aria-current={active ? 'page' : undefined}
        tooltip={label}
        onClick={onSelect}
        className={cn(
          'h-8 rounded-md px-2.5 text-[13px] transition-colors',
          active
            ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
            : 'text-sidebar-foreground/80 hover:text-sidebar-accent-foreground',
        )}
      >
        <span className={active ? 'text-accent-brand' : 'text-muted-foreground'}>
          {icon}
        </span>
        <span>{label}</span>
      </SidebarMenuButton>
      {count !== undefined ? (
        <SidebarMenuBadge className="font-mono text-[11px] font-normal text-muted-foreground">
          {count}
        </SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  );
});

interface ShelfTreeItemProps {
  node: ShelfTreeNode;
  depth: number;
  activeMenuShelfId: string | null;
  onSelect: (shelfId: string) => void;
  onOpenMenu: (shelf: ShelfWithCount, rect: MenuAnchorRect) => void;
}

const MAX_SHELF_RENDER_DEPTH = 32;
const MAX_SHELF_INDENT_DEPTH = 8;

const ShelfTreeItem = memo(function ShelfTreeItem({
  node,
  depth,
  activeMenuShelfId,
  onSelect,
  onOpenMenu,
}: ShelfTreeItemProps) {
  const hasChildren = node.children.length > 0 && depth < MAX_SHELF_RENDER_DEPTH;
  const isExpanded = usePreferencesStore((s) => s.expandedShelfIds[node.id] ?? true);
  const toggleShelfExpanded = usePreferencesStore((s) => s.toggleShelfExpanded);
  const isActive = useNavigationStore((s) =>
    isSameNavigationSection(s.activeSection, {
      kind: 'shelf',
      shelfId: node.id,
    }),
  );
  const isMenuOpen = activeMenuShelfId === node.id;

  if (depth > MAX_SHELF_RENDER_DEPTH) {
    return null;
  }

  function handleMenuButtonClick(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    onOpenMenu(node, {
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
    });
  }

  return (
    <SidebarMenuItem className="group/shelf-row">
      <div
        className={cn(
          'flex h-7 items-center rounded-md pr-1 transition-colors',
          isActive
            ? 'bg-sidebar-accent text-sidebar-accent-foreground'
            : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground',
        )}
        style={{ paddingLeft: `${6 + Math.min(depth, MAX_SHELF_INDENT_DEPTH) * 12}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-expanded={isExpanded}
            aria-label={isExpanded ? `Contraer ${node.name}` : `Expandir ${node.name}`}
            onClick={() => toggleShelfExpanded(node.id)}
            className="mr-1 flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          >
            {isExpanded ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )}
          </button>
        ) : (
          <Folder className="mr-1.5 size-3 shrink-0 text-muted-foreground/70" />
        )}

        <button
          type="button"
          aria-current={isActive ? 'page' : undefined}
          onClick={() => onSelect(node.id)}
          className={cn(
            'min-w-0 flex-1 truncate rounded-sm py-1 text-left text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring',
            isActive && 'font-medium',
          )}
        >
          {node.name}
        </button>

        <div className="relative ml-1 flex w-7 shrink-0 items-center justify-end">
          <span
            className={cn(
              'pr-1 font-mono text-[11px] tabular-nums text-muted-foreground transition-opacity group-hover/shelf-row:opacity-0 group-focus-within/shelf-row:opacity-0',
              isMenuOpen && 'opacity-0',
            )}
          >
            {node.item_count}
          </span>

          <button
            type="button"
            aria-label={`Opciones de ${node.name}`}
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            data-state={isMenuOpen ? 'open' : 'closed'}
            onClick={handleMenuButtonClick}
            className="absolute right-0 rounded p-0.5 text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-background/60 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sidebar-ring group-hover/shelf-row:opacity-100 group-focus-within/shelf-row:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontal className="size-3.5" />
          </button>
        </div>
      </div>

      {hasChildren && isExpanded ? (
        <ul className="mt-0.5 space-y-0.5">
          {node.children.map((child) => (
            <ShelfTreeItem
              key={child.id}
              node={child}
              depth={depth + 1}
              activeMenuShelfId={activeMenuShelfId}
              onSelect={onSelect}
              onOpenMenu={onOpenMenu}
            />
          ))}
        </ul>
      ) : null}
    </SidebarMenuItem>
  );
});

interface TagNavItemProps {
  tag: TagWithCount;
  isMenuOpen: boolean;
  onSelect: (tagId: string) => void;
  onOpenMenu: (tag: TagWithCount, rect: MenuAnchorRect) => void;
}

const TagNavItem = memo(function TagNavItem({
  tag,
  isMenuOpen,
  onSelect,
  onOpenMenu,
}: TagNavItemProps) {
  const isActive = useNavigationStore((s) =>
    isSameNavigationSection(s.activeSection, {
      kind: 'tag',
      tagId: tag.id,
    }),
  );

  function handleMenuButtonClick(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    onOpenMenu(tag, {
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
    });
  }

  return (
    <SidebarMenuItem className="group/menu-item">
      <SidebarMenuButton
        size="sm"
        isActive={isActive}
        aria-current={isActive ? 'page' : undefined}
        onClick={() => onSelect(tag.id)}
        className={cn(
          'h-7 px-2 text-[12.5px]',
          isActive
            ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
            : 'text-sidebar-foreground/80',
        )}
      >
        <Hash className="size-3.5 text-muted-foreground" />
        {tag.color ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: tag.color }}
          />
        ) : null}
        <span className="truncate">{tag.name}</span>
      </SidebarMenuButton>

      <SidebarMenuBadge
        className={cn(
          'font-mono text-[11px] font-normal text-muted-foreground transition-opacity group-hover/menu-item:opacity-0 group-focus-within/menu-item:opacity-0',
          isMenuOpen && 'opacity-0',
        )}
      >
        {tag.item_count}
      </SidebarMenuBadge>

      <SidebarMenuAction
        showOnHover
        aria-label={`Opciones de etiqueta ${tag.name}`}
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        data-state={isMenuOpen ? 'open' : 'closed'}
        onClick={handleMenuButtonClick}
      >
        <MoreHorizontal className="size-3.5" />
      </SidebarMenuAction>
    </SidebarMenuItem>
  );
});

export const Sidebar = memo(function Sidebar({
  navCounts,
  shelves,
  tags,
  onCreateShelf,
  onEditShelf,
  onCreateTag,
  onEditTag,
  onPreloadCommandPalette,
}: SidebarProps) {
  const activeSection = useNavigationStore((s) => s.activeSection);
  const navigate = useNavigationStore((s) => s.navigate);
  const setCommandPaletteOpen = useNavigationStore((s) => s.setCommandPaletteOpen);

  const tagsExpanded = usePreferencesStore((s) => s.tagsExpanded);
  const toggleTagsExpanded = usePreferencesStore((s) => s.toggleTagsExpanded);

  const deleteShelf = useDeleteShelf();
  const deleteTag = useDeleteTag();

  const [menuTarget, setMenuTarget] = useState<SidebarMenuTarget | null>(null);
  const [shelfToDelete, setShelfToDelete] = useState<ShelfWithCount | null>(null);
  const [shelfDeleteError, setShelfDeleteError] = useState<string | null>(null);
  const [tagToDelete, setTagToDelete] = useState<TagWithCount | null>(null);
  const [tagDeleteError, setTagDeleteError] = useState<string | null>(null);

  const shelfTree = useMemo(() => buildShelfTree(shelves), [shelves]);

  const navActions = useMemo(
    () =>
      Object.fromEntries(
        SECTION_REGISTRY.map((entry) => [entry.id, () => navigate(entry.id)]),
      ) as Record<BuiltinSectionId, () => void>,
    [navigate],
  );

  const handleSelectAll = useCallback(() => navigate('all'), [navigate]);
  const handleSelectShelf = useCallback(
    (shelfId: string) => navigate({ kind: 'shelf', shelfId }),
    [navigate],
  );
  const handleSelectTag = useCallback(
    (tagId: string) => navigate({ kind: 'tag', tagId }),
    [navigate],
  );
  const handleOpenShelfMenu = useCallback(
    (shelf: ShelfWithCount, rect: MenuAnchorRect) => {
      setMenuTarget({ kind: 'shelf', shelf, rect });
    },
    [],
  );
  const handleOpenTagMenu = useCallback(
    (tag: TagWithCount, rect: MenuAnchorRect) => {
      setMenuTarget({ kind: 'tag', tag, rect });
    },
    [],
  );

  const activeMenuShelfId =
    menuTarget?.kind === 'shelf' ? menuTarget.shelf.id : null;
  const activeMenuTagId = menuTarget?.kind === 'tag' ? menuTarget.tag.id : null;

  return (
    <>
      <ShadcnSidebar collapsible="icon" className="border-r border-sidebar-border">
        <SidebarHeader className="gap-2.5 px-3 pt-3.5 pb-2">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                size="lg"
                tooltip="Librory"
                onClick={handleSelectAll}
                className="h-9 gap-2.5 px-2 hover:bg-sidebar-accent/60"
              >
                <img
                  src={appIcon}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="size-6 shrink-0 select-none object-contain"
                />
                <span className="font-sans text-[15px] font-semibold tracking-tight text-foreground">
                  Librory
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>

          <button
            type="button"
            aria-keyshortcuts="Control+K Meta+K"
            onMouseEnter={onPreloadCommandPalette}
            onFocus={onPreloadCommandPalette}
            onClick={() => setCommandPaletteOpen(true)}
            className="flex h-8 w-full items-center justify-between rounded-md border border-border bg-background/70 px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:border-border/80 hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:hidden"
          >
            <span className="flex items-center gap-2">
              <Search className="size-3.5" />
              <span>Buscar...</span>
            </span>
            <KbdGroup aria-hidden="true">
              <Kbd className="h-4 min-w-4 border border-border bg-secondary px-1 font-mono text-[10px]">
                Ctrl
              </Kbd>
              <Kbd className="h-4 min-w-4 border border-border bg-secondary px-1 font-mono text-[10px]">
                K
              </Kbd>
            </KbdGroup>
          </button>
        </SidebarHeader>

        <SidebarContent className="overflow-hidden">
          <ScrollArea className="h-full px-1">
            <nav aria-label="Navegación principal">
              <SidebarGroup className="py-1.5">
                <SidebarMenu className="gap-0.5">
                  {SECTION_REGISTRY.map((entry) => (
                    <PrimaryNavItem
                      key={entry.id}
                      icon={SECTION_ICONS[entry.id]}
                      label={entry.id === 'search' ? 'Buscar texto' : entry.label}
                      count={
                        entry.navCountKey
                          ? navCounts[entry.navCountKey]
                          : undefined
                      }
                      active={activeSection === entry.id}
                      onSelect={navActions[entry.id]}
                    />
                  ))}
                </SidebarMenu>
              </SidebarGroup>

              <Collapsible
                open={tagsExpanded}
                onOpenChange={toggleTagsExpanded}
                className="group-data-[collapsible=icon]:hidden"
              >
                <SidebarGroup className="py-2">
                  <SidebarGroupLabel asChild>
                    <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1 pr-6 text-[11px] font-medium tracking-wider text-muted-foreground uppercase hover:text-foreground">
                      <span>Tags</span>
                      {tagsExpanded ? (
                        <ChevronDown className="size-3" />
                      ) : (
                        <ChevronRight className="size-3" />
                      )}
                    </CollapsibleTrigger>
                  </SidebarGroupLabel>
                  <SidebarGroupAction
                    title="Nueva etiqueta"
                    aria-label="Nueva etiqueta"
                    onClick={onCreateTag}
                  >
                    <Plus className="size-3.5" />
                  </SidebarGroupAction>

                  <CollapsibleContent>
                    <SidebarGroupContent>
                      {tags.length === 0 ? (
                        <p className="px-2 py-1 text-xs text-muted-foreground">
                          Sin etiquetas
                        </p>
                      ) : (
                        <SidebarMenu className="gap-0.5">
                          {tags.map((tag) => (
                            <TagNavItem
                              key={tag.id}
                              tag={tag}
                              isMenuOpen={activeMenuTagId === tag.id}
                              onSelect={handleSelectTag}
                              onOpenMenu={handleOpenTagMenu}
                            />
                          ))}
                        </SidebarMenu>
                      )}
                    </SidebarGroupContent>
                  </CollapsibleContent>
                </SidebarGroup>
              </Collapsible>

              <SidebarGroup className="py-2 group-data-[collapsible=icon]:hidden">
                <SidebarGroupLabel className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
                  Shelves
                </SidebarGroupLabel>
                <SidebarGroupAction
                  title="Nueva estantería"
                  aria-label="Nueva estantería"
                  onClick={() => onCreateShelf(null)}
                >
                  <Plus className="size-3.5" />
                </SidebarGroupAction>

                <SidebarGroupContent>
                  {shelfTree.length === 0 ? (
                    <p className="px-2 py-1 text-xs text-muted-foreground">
                      Sin estanterías
                    </p>
                  ) : (
                    <SidebarMenu className="gap-0.5">
                      {shelfTree.map((node) => (
                        <ShelfTreeItem
                          key={node.id}
                          node={node}
                          depth={0}
                          activeMenuShelfId={activeMenuShelfId}
                          onSelect={handleSelectShelf}
                          onOpenMenu={handleOpenShelfMenu}
                        />
                      ))}
                    </SidebarMenu>
                  )}
                </SidebarGroupContent>
              </SidebarGroup>
            </nav>
          </ScrollArea>
        </SidebarContent>

        <SidebarFooter className="space-y-1.5 border-t border-sidebar-border px-3 py-2.5 group-data-[collapsible=icon]:hidden">
          <SidebarBackupButton />
          <SidebarUpdateStatus />
        </SidebarFooter>
      </ShadcnSidebar>

      {menuTarget ? (
        <DropdownMenu
          open
          onOpenChange={(open) => {
            if (!open) setMenuTarget(null);
          }}
        >
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              className="pointer-events-none fixed opacity-0"
              style={{
                left: menuTarget.rect.left,
                top: menuTarget.rect.top,
                width: menuTarget.rect.width,
                height: menuTarget.rect.height,
              }}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {menuTarget.kind === 'shelf' ? (
              <>
                <DropdownMenuItem
                  onSelect={() => {
                    const targetShelf = menuTarget.shelf;
                    setMenuTarget(null);
                    onCreateShelf(targetShelf.id);
                  }}
                >
                  <Plus className="size-3.5" />
                  Nueva sub-estantería
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    const targetShelf = menuTarget.shelf;
                    setMenuTarget(null);
                    onEditShelf(targetShelf);
                  }}
                >
                  <Pencil className="size-3.5" />
                  Editar
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => {
                    const targetShelf = menuTarget.shelf;
                    setMenuTarget(null);
                    setShelfDeleteError(null);
                    setShelfToDelete(targetShelf);
                  }}
                >
                  <Trash2 className="size-3.5" />
                  Eliminar
                </DropdownMenuItem>
              </>
            ) : (
              <>
                <DropdownMenuItem
                  onSelect={() => {
                    const targetTag = menuTarget.tag;
                    setMenuTarget(null);
                    onEditTag(targetTag);
                  }}
                >
                  <Pencil className="size-3.5" />
                  Editar
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => {
                    const targetTag = menuTarget.tag;
                    setMenuTarget(null);
                    setTagDeleteError(null);
                    setTagToDelete(targetTag);
                  }}
                >
                  <Trash2 className="size-3.5" />
                  Eliminar
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      <ConfirmDialog
        open={Boolean(shelfToDelete)}
        onOpenChange={(open) => {
          if (!open && !deleteShelf.isPending) {
            setShelfToDelete(null);
            setShelfDeleteError(null);
          }
        }}
        title="Eliminar estantería"
        description={
          shelfToDelete
            ? `Se eliminará "${shelfToDelete.name}" y sus sub-estanterías. Los libros asociados permanecerán en tu biblioteca.`
            : ''
        }
        isPending={deleteShelf.isPending}
        errorMessage={shelfDeleteError}
        onConfirm={async () => {
          if (!shelfToDelete) return;
          const deletedId = shelfToDelete.id;
          const deletedIds = new Set(collectDescendantShelfIds(shelves, deletedId));
          setShelfDeleteError(null);
          try {
            await deleteShelf.mutateAsync(deletedId);
            setShelfToDelete(null);
            const currentSection = useNavigationStore.getState().activeSection;
            if (
              typeof currentSection === 'object' &&
              currentSection.kind === 'shelf' &&
              deletedIds.has(currentSection.shelfId)
            ) {
              navigate('all');
            }
          } catch (err) {
            setShelfDeleteError(err instanceof Error ? err.message : String(err));
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(tagToDelete)}
        onOpenChange={(open) => {
          if (!open && !deleteTag.isPending) {
            setTagToDelete(null);
            setTagDeleteError(null);
          }
        }}
        title="Eliminar etiqueta"
        description={
          tagToDelete
            ? `Se quitará la etiqueta "#${tagToDelete.name}" de todos los recursos.`
            : ''
        }
        isPending={deleteTag.isPending}
        errorMessage={tagDeleteError}
        onConfirm={async () => {
          if (!tagToDelete) return;
          const deletedId = tagToDelete.id;
          setTagDeleteError(null);
          try {
            await deleteTag.mutateAsync(deletedId);
            setTagToDelete(null);
            const currentSection = useNavigationStore.getState().activeSection;
            if (
              typeof currentSection === 'object' &&
              currentSection.kind === 'tag' &&
              currentSection.tagId === deletedId
            ) {
              navigate('all');
            }
          } catch (err) {
            setTagDeleteError(err instanceof Error ? err.message : String(err));
          }
        }}
      />
    </>
  );
});

const SidebarBackupButton = memo(function SidebarBackupButton() {
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleBackup = useCallback(async () => {
    if (state === 'saving') return;
    setState('saving');
    try {
      const report = await backupDatabase();
      setState(report ? 'saved' : 'idle');
      if (report) {
        if (resetTimerRef.current !== null) {
          window.clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = window.setTimeout(() => {
          setState('idle');
        }, 3000);
      }
    } catch {
      setState('error');
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setState('idle');
      }, 3000);
    }
  }, [state]);

  if (!isTauriRuntime()) {
    return null;
  }

  return (
    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
      <span className="truncate">Copia SQLite</span>
      <button
        type="button"
        disabled={state === 'saving'}
        onClick={() => void handleBackup()}
        title="Guardar copia de seguridad de la base de datos SQLite"
        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground disabled:opacity-60"
      >
        {state === 'saving' ? (
          <span aria-hidden="true" className="inline-flex animate-spin">
            <Loader2 className="size-2.5" />
          </span>
        ) : state === 'saved' ? (
          <Check className="size-2.5 text-emerald-500" />
        ) : (
          <DatabaseBackup className="size-2.5" />
        )}
        <span>
          {state === 'saving'
            ? 'Guardando...'
            : state === 'saved'
              ? 'Respaldada'
              : state === 'error'
                ? 'Error'
                : 'Respaldar'}
        </span>
      </button>
    </div>
  );
});

const SidebarUpdateStatus = memo(function SidebarUpdateStatus() {
  const status = useUpdaterStore((s) => s.status);
  const currentVersion = useUpdaterStore((s) => s.currentVersion);
  const availableVersion = useUpdaterStore((s) => s.availableVersion);
  const downloadProgress = useUpdaterStore((s) => s.downloadProgress);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const showBanner = useUpdaterStore((s) => s.showBanner);

  const isChecking = status === 'checking';
  const isDownloading = status === 'downloading' || status === 'ready';
  const hasUpdate = status === 'available';

  return (
    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
      <span className="flex items-center gap-1.5 truncate">
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-emerald-400/80"
        />
        <span>{currentVersion ? `v${currentVersion}` : 'Local-first'}</span>
      </span>

      {hasUpdate ? (
        <button
          type="button"
          onClick={showBanner}
          className="inline-flex items-center gap-1 rounded-md border border-accent-brand/30 bg-accent-brand/15 px-1.5 py-0.5 text-[10px] font-medium text-accent-brand transition-colors hover:bg-accent-brand/25"
        >
          <Download className="size-2.5" />
          <span>v{availableVersion}</span>
        </button>
      ) : isDownloading ? (
        <button
          type="button"
          onClick={showBanner}
          className="inline-flex items-center gap-1 text-accent-brand"
        >
          <span aria-hidden="true" className="inline-flex animate-spin">
            <Loader2 className="size-2.5" />
          </span>
          <span>
            {downloadProgress !== null ? `${downloadProgress}%` : 'Bajando'}
          </span>
        </button>
      ) : status === 'up-to-date' ? (
        <span className="inline-flex items-center gap-1 text-emerald-500">
          <Check className="size-2.5" />
          <span>Al día</span>
        </span>
      ) : (
        <button
          type="button"
          disabled={isChecking}
          onClick={() => void checkForUpdates({ silent: false })}
          title="Buscar actualizaciones"
          className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground disabled:opacity-60"
        >
          {isChecking ? (
            <span aria-hidden="true" className="inline-flex animate-spin">
              <Loader2 className="size-2.5" />
            </span>
          ) : (
            <RefreshCw className="size-2.5" />
          )}
          <span>{isChecking ? 'Buscando...' : 'Actualizar'}</span>
        </button>
      )}
    </div>
  );
});
