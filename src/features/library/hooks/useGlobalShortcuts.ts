import { useEffect, useRef } from 'react';
import { ALT_SHORTCUT_TO_SECTION, isSecondarySection } from '@/app/sections';
import { hasOpenModalDialog, isEditableTarget } from '@/lib/dom';
import { useNavigationStore } from '@/store/navigationStore';
import { useSelectionStore } from '@/store/selectionStore';

/**
 * Registers global desktop keyboard shortcuts once without subscribing to store state.
 * - Ctrl/Cmd+K: toggle command palette
 * - Ctrl/Cmd+Shift+F: open full-text book content search
 * - Ctrl/Cmd+I: open native file import picker
 * - Ctrl/Cmd+,: open Settings view
 * - Ctrl/Cmd+A: select all visible library items
 * - Alt+1..9 / Alt+0: jump to built-in sections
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
        const navState = useNavigationStore.getState();
        const selState = useSelectionStore.getState();
        if (
          navState.readerTarget === null &&
          navState.selectedItemId === null &&
          !navState.commandPaletteOpen &&
          (selState.selectedItemIds.length > 0 || selState.selectionMode)
        ) {
          event.preventDefault();
          selState.clearSelection();
        }
        return;
      }

      if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey) && !event.altKey) {
        const { commandPaletteOpen, setCommandPaletteOpen } = useNavigationStore.getState();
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
        !isEditableTarget(event.target)
      ) {
        const navState = useNavigationStore.getState();
        if (
          navState.readerTarget === null &&
          navState.selectedItemId === null &&
          !navState.commandPaletteOpen &&
          !isSecondarySection(navState.activeSection) &&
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
        if (useNavigationStore.getState().readerTarget !== null) {
          return;
        }
        event.preventDefault();
        useNavigationStore.getState().openContentSearch();
        return;
      }

      if (
        event.key.toLowerCase() === 'i' &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        !isEditableTarget(event.target)
      ) {
        if (useNavigationStore.getState().readerTarget !== null) {
          return;
        }
        event.preventDefault();
        importHandlerRef.current?.();
        return;
      }

      if (
        event.key.toLowerCase() === 'u' &&
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey &&
        !isEditableTarget(event.target)
      ) {
        if (useNavigationStore.getState().readerTarget !== null) {
          return;
        }
        event.preventDefault();
        useNavigationStore.getState().setSaveArticleDialogOpen(true);
        return;
      }

      if (
        event.key === ',' &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        !isEditableTarget(event.target)
      ) {
        if (useNavigationStore.getState().readerTarget !== null) {
          return;
        }
        event.preventDefault();
        useNavigationStore.getState().navigate('settings');
        return;
      }

      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !isEditableTarget(event.target)
      ) {
        const targetSection = ALT_SHORTCUT_TO_SECTION[event.key];
        if (targetSection) {
          if (useNavigationStore.getState().readerTarget !== null) {
            return;
          }
          event.preventDefault();
          useNavigationStore.getState().navigate(targetSection);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled]);
}
