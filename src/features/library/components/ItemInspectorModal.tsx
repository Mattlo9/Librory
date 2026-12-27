import { memo, useEffect, useState } from 'react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { InspectorBookmarksSection } from '@/features/library/components/InspectorBookmarksSection';
import { InspectorCoverPanel } from '@/features/library/components/InspectorCoverPanel';
import { InspectorMetadataForm } from '@/features/library/components/InspectorMetadataForm';
import { InspectorNotesSection } from '@/features/library/components/InspectorNotesSection';
import { InspectorRelationsSection } from '@/features/library/components/InspectorRelationsSection';
import { useItemDetail } from '@/features/library/hooks/useLibraryQueries';
import type {
  LibraryItemWithRelations,
  ShelfWithCount,
  TagWithCount,
} from '@/types/domain';

interface ItemInspectorModalProps {
  itemId: string | null;
  shelves: ShelfWithCount[];
  tags: TagWithCount[];
  onClose: () => void;
  onOpenReader: (itemId: string, page?: number) => void;
}

const INSPECTOR_SKELETON = (
  <div role="status" aria-label="Cargando ficha" className="space-y-4 px-5 pb-6">
    <div className="flex gap-4 rounded-xl border border-border bg-secondary/40 p-3.5">
      <Skeleton className="h-28 w-20 shrink-0 rounded-md" />
      <div className="flex-1 space-y-2 py-1">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-5 w-4/5" />
        <Skeleton className="h-3 w-2/3" />
      </div>
    </div>
    <Skeleton className="h-9 w-full" />
    <Skeleton className="h-9 w-full" />
    <Skeleton className="h-24 w-full" />
  </div>
);

/**
 * Right-side slide-over inspector built on ShadcnSpace sheet-02 primitives.
 */
export const ItemInspectorModal = memo(function ItemInspectorModal({
  itemId,
  shelves,
  tags,
  onClose,
  onOpenReader,
}: ItemInspectorModalProps) {
  const detailQuery = useItemDetail(itemId);
  const [lastLoadedItem, setLastLoadedItem] =
    useState<LibraryItemWithRelations | null>(null);
  const [isPending, setIsPending] = useState(false);

  useEffect(() => {
    if (!itemId) {
      const timer = window.setTimeout(() => {
        setLastLoadedItem(null);
      }, 250);
      return () => {
        window.clearTimeout(timer);
      };
    }
    if (detailQuery.data) {
      if (!detailQuery.isPlaceholderData) {
        setLastLoadedItem(detailQuery.data);
      }
    } else if (!detailQuery.isLoading && detailQuery.data === null) {
      setLastLoadedItem(null);
      onClose();
    }
  }, [
    detailQuery.data,
    detailQuery.isLoading,
    detailQuery.isPlaceholderData,
    itemId,
    onClose,
  ]);

  const activeItem = itemId ? detailQuery.data : lastLoadedItem;
  const isHydratingDetail = Boolean(itemId) && detailQuery.isPlaceholderData;

  return (
    <Sheet
      open={Boolean(itemId)}
      onOpenChange={(open) => {
        if (!open && !isPending) onClose();
      }}
    >
      <SheetContent
        side="right"
        showCloseButton={!isPending}
        className="w-full gap-0 border-l border-border bg-card p-0 sm:max-w-[460px]"
      >
        <ScrollArea className="h-full">
          <SheetHeader className="px-5 pt-5 pb-4">
            <SheetTitle className="text-base font-semibold tracking-tight">
              Ficha del recurso
            </SheetTitle>
            <SheetDescription className="text-xs">
              Edita metadatos y asigna estanterías o etiquetas sin mover el archivo.
            </SheetDescription>
          </SheetHeader>

          {itemId && detailQuery.isLoading ? (
            INSPECTOR_SKELETON
          ) : activeItem ? (
            <div key={activeItem.id} className="space-y-6 px-5 pb-6">
              <InspectorCoverPanel item={activeItem} onOpenReader={onOpenReader} />
              <InspectorMetadataForm
                item={activeItem}
                isHydratingNotes={isHydratingDetail}
                onClose={onClose}
                onPendingChange={setIsPending}
              />
              <Separator />
              <InspectorRelationsSection
                itemId={activeItem.id}
                shelfIds={activeItem.shelf_ids}
                tagIds={activeItem.tag_ids}
                shelves={shelves}
                tags={tags}
              />
              <Separator />
              <InspectorBookmarksSection
                item={activeItem}
                onOpenReader={onOpenReader}
              />
              <Separator />
              <InspectorNotesSection item={activeItem} />
            </div>
          ) : itemId ? (
            <p className="px-5 py-10 text-center text-xs text-muted-foreground">
              No se encontró el recurso seleccionado.
            </p>
          ) : null}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
});
