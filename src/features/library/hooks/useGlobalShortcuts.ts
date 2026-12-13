import { useEffect, useRef } from 'react';
import { useUiStore } from '@/store/uiStore';
import type { NavigationSection } from '@/types/domain';

const ALT_NAV_SHORTCUTS: Record<string, NavigationSection> = {
  '1': 'inbox',
  '2': 'all',
  '3': 'recent',
  '4': 'highlights',
  '5': 'favorites',
  '6': 'stats',
  '7': 'notes',
  '8': 'review',
  '9': 'search',
};

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function hasOpenModalDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('[role="dialog"], [role="alertdialog"]'));
}

/**
 * Registers global desktop keyboard shortcuts once without subscribing to UI store state.
 * - Ctrl/Cmd+K: toggle command palette
 * - Ctrl/Cmd+I: open native file import picker
 * - Alt+1..4: jump to Inbox, All Books, Recent, Highlights
 */
export function useGlobalShortcuts(
  enabled: boolean,
  onImportFiles?: () => void,
  onSelectAllVisible?: () => void,
): void {
  const importHandlerRef = useRef(onImportFiles);
  const selectAllHandlerRef = useRef(onSelectAllVisible);

  useEffect(() => {
    importHandlerRef.current = onImportFiles;
  }, [onImportFiles]);

  useEffect(() => {
    selectAllHandlerRef.current = onSelectAllVisible;
  }, [onSelectAllVisible]);

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      const modalOpen = hasOpenModalDialog();

      if (event.key === 'Escape') {
        if (modalOpen) {
          return;
        }
        const state = useUiStore.getState();
        if (
          state.readerTarget === null &&
          state.selectedItemId === null &&
          !state.commandPaletteOpen &&
          (state.selectedItemIds.length > 0 || state.selectionMode)
        ) {
          event.preventDefault();
          state.clearSelection();
        }
        return;
      }

      if (
        event.key.toLowerCase() === 'k' &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey
      ) {
        const { commandPaletteOpen, setCommandPaletteOpen } = useUiStore.getState();
        if (!commandPaletteOpen && modalOpen) {
          return;
        }
        event.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
        return;
      }

      if (modalOpen) {
        return;
      }

      if (
        event.key.toLowerCase() === 'a' &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        !isEditableElement(event.target)
      ) {
        const state = useUiStore.getState();
        if (
          state.readerTarget === null &&
          state.selectedItemId === null &&
          !state.commandPaletteOpen &&
          state.activeSection !== 'highlights' &&
          state.activeSection !== 'review' &&
          state.activeSection !== 'search' &&
          state.activeSection !== 'notes' &&
          state.activeSection !== 'stats' &&
          selectAllHandlerRef.current
        ) {
          event.preventDefault();
          selectAllHandlerRef.current();
        }
        return;
      }

      if (
        event.key.toLowerCase() === 'f' &&
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey
      ) {
        if (useUiStore.getState().readerTarget !== null) {
          return;
        }
        event.preventDefault();
        useUiStore.getState().openContentSearch();
        return;
      }

      if (
        event.key.toLowerCase() === 'i' &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        !isEditableElement(event.target)
      ) {
        if (useUiStore.getState().readerTarget !== null) {
          return;
        }
        event.preventDefault();
        importHandlerRef.current?.();
        return;
      }

      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !isEditableElement(event.target)
      ) {
        const targetSection = ALT_NAV_SHORTCUTS[event.key];
        if (targetSection) {
          event.preventDefault();
          useUiStore.getState().navigate(targetSection);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled]);
}
