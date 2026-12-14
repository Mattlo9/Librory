import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight } from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';
import { Badge } from '@/components/ui/badge';
import { BookCard } from '@/features/library/components/BookCard';
import {
  SharedBookContextMenu,
  type BookContextMenuState,
  type BookItemActions,
} from '@/features/library/components/BookItemMenu';
import {
  groupItemsByShelf,
  shouldGroupByShelf,
  type ShelfGroup,
} from '@/features/library/lib/libraryGrouping';
import { useNavigationStore } from '@/store/navigationStore';
import { usePreferencesStore } from '@/store/preferencesStore';
import type {
  LibraryItemWithRelations,
  NavigationSection,
  ShelfWithCount,
} from '@/types/domain';

interface BookShelfGridProps {
  items: LibraryItemWithRelations[];
  shelves: ShelfWithCount[];
  section: NavigationSection;
  groupByShelf: boolean;
  precomputedGroups?: ShelfGroup[] | null;
  bookActions: BookItemActions;
  selectedIdsSet: ReadonlySet<string>;
  selectionActive: boolean;
  onSelectShelf: (shelfId: string) => void;
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
}

const GRID_GAP_X = 24;
const ROW_TEXT_CHROME_PX = 84;
const INTRA_GROUP_ROW_GAP = 28;
const INTER_GROUP_GAP = 36;

type VirtualGridEntry =
  | {
      kind: 'header';
      key: string;
      group: ShelfGroup;
      topPadding: number;
    }
  | {
      kind: 'row';
      key: string;
      groupKey: string;
      items: LibraryItemWithRelations[];
      bottomPadding: number;
    };

export const BookShelfGrid = memo(function BookShelfGrid({
  items,
  shelves,
  section,
  groupByShelf,
  precomputedGroups = null,
  bookActions,
  selectedIdsSet,
  selectionActive,
  onSelectShelf,
  scrollContainerRef,
}: BookShelfGridProps) {
  const coverSize = usePreferencesStore((s) => s.coverSize);
  const liveCoverSize = useNavigationStore((s) => s.liveCoverSize);
  const coverFit = usePreferencesStore((s) => s.coverFit);
  const effectiveCoverSize = liveCoverSize ?? coverSize;

  const isGrouped = shouldGroupByShelf(section, groupByShelf, shelves);
  const [contextMenu, setContextMenu] = useState<BookContextMenuState | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;

    const updateWidth = () => {
      const next = el.clientWidth;
      setContainerWidth((prev) => (prev === next ? prev : next));
    };

    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const handleOpenContextMenu = useCallback(
    (item: LibraryItemWithRelations, x: number, y: number) => {
      setContextMenu({ item, x, y });
    },
    [],
  );

  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const groups = useMemo(() => {
    if (!isGrouped) {
      return [
        {
          key: '__flat__',
          shelfId: null,
          segments: [],
          items,
        },
      ];
    }
    if (precomputedGroups) {
      return precomputedGroups;
    }
    return groupItemsByShelf(items, shelves, section);
  }, [isGrouped, precomputedGroups, items, shelves, section]);

  const columns = useMemo(() => {
    if (containerWidth <= 0) return 4;
    return Math.max(
      1,
      Math.floor(
        (containerWidth + GRID_GAP_X) / (effectiveCoverSize + GRID_GAP_X),
      ),
    );
  }, [containerWidth, effectiveCoverSize]);

  const virtualEntries = useMemo<VirtualGridEntry[]>(() => {
    const rows: VirtualGridEntry[] = [];
    groups.forEach((group, groupIdx) => {
      if (group.segments.length > 0) {
        rows.push({
          kind: 'header',
          key: `h:${group.key}`,
          group,
          topPadding: groupIdx === 0 ? 0 : INTER_GROUP_GAP,
        });
      }

      for (let i = 0; i < group.items.length; i += columns) {
        const chunk = group.items.slice(i, i + columns);
        const isLast = i + columns >= group.items.length;
        rows.push({
          kind: 'row',
          key: `r:${group.key}:${i}`,
          groupKey: group.key,
          items: chunk,
          bottomPadding: isLast ? 0 : INTRA_GROUP_ROW_GAP,
        });
      }
    });
    return rows;
  }, [groups, columns]);

  const gridStyle = useMemo(
    () =>
      ({
        '--cover-w': `var(--cover-w-live, ${effectiveCoverSize}px)`,
        gridTemplateColumns:
          'repeat(auto-fill, minmax(var(--cover-w), var(--cover-w)))',
      }) as CSSProperties,
    [effectiveCoverSize],
  );

  const estimatedCardRowHeight =
    Math.round(effectiveCoverSize * 1.5 + 16) + ROW_TEXT_CHROME_PX;

  const virtualizer = useVirtualizer({
    count: virtualEntries.length,
    getScrollElement: () =>
      scrollContainerRef?.current ??
      (wrapperRef.current?.closest('.overflow-y-auto') as HTMLElement | null) ??
      null,
    getItemKey: (index) => virtualEntries[index]!.key,
    estimateSize: (index) => {
      const entry = virtualEntries[index]!;
      if (entry.kind === 'header') {
        return 42 + entry.topPadding;
      }
      return estimatedCardRowHeight + entry.bottomPadding;
    },
    overscan: 4,
  });

  const virtualItems = virtualizer.getVirtualItems();

  return (
    <div className="px-6 py-6">
      <div ref={wrapperRef} className="relative w-full">
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {virtualItems.map((virtualRow) => {
            const entry = virtualEntries[virtualRow.index];
            if (!entry) return null;

            return (
              <div
                key={entry.key}
                data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${virtualRow.start}px)`,
                }}
              >
                {entry.kind === 'header' ? (
                  <header
                    className="flex items-center gap-3 pb-4"
                    style={{ paddingTop: `${entry.topPadding}px` }}
                  >
                    <h2 className="font-sans text-sm font-medium tracking-tight">
                      {entry.group.shelfId ? (
                        <button
                          type="button"
                          onClick={() => onSelectShelf(entry.group.shelfId!)}
                          className="flex flex-wrap items-center gap-1.5 rounded-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {entry.group.segments.map((segment, index) => (
                            <span
                              key={`${segment}-${index}`}
                              className="flex items-center gap-1.5"
                            >
                              {index > 0 ? (
                                <ChevronRight className="size-3.5 text-muted-foreground/60" />
                              ) : null}
                              <span
                                className={
                                  index === entry.group.segments.length - 1
                                    ? 'text-foreground'
                                    : 'text-muted-foreground'
                                }
                              >
                                {segment}
                              </span>
                            </span>
                          ))}
                        </button>
                      ) : (
                        <span className="text-muted-foreground">
                          {entry.group.segments[0]}
                        </span>
                      )}
                    </h2>

                    <Badge
                      variant="secondary"
                      className="h-5 rounded-md px-1.5 font-mono text-[10.5px] font-normal tabular-nums text-muted-foreground"
                    >
                      {entry.group.items.length}
                    </Badge>
                    <div className="h-px flex-1 bg-border/60" />
                  </header>
                ) : (
                  <div
                    className="grid gap-x-6"
                    style={{
                      ...gridStyle,
                      paddingBottom: `${entry.bottomPadding}px`,
                    }}
                  >
                    {entry.items.map((item) => (
                      <BookCard
                        key={`${entry.groupKey}:${item.id}`}
                        item={item}
                        actions={bookActions}
                        coverFit={coverFit}
                        selected={selectedIdsSet.has(item.id)}
                        selectionActive={selectionActive}
                        onOpenContextMenu={handleOpenContextMenu}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <SharedBookContextMenu
        state={contextMenu}
        actions={bookActions}
        onClose={handleCloseContextMenu}
      />
    </div>
  );
});
