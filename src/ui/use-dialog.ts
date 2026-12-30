import { useEffect, useRef } from 'react';

/**
 * Keeps a native dialog in step with `open`. While it is open the scene's single-key
 * shortcuts get no key presses. `onEscape` runs instead of the browser closing it.
 */
export function useDialog(
  open: boolean,
  onEscape: () => void
): React.RefObject<HTMLDialogElement | null> {
  const dialog = useRef<HTMLDialogElement>(null);
  const escape = useRef(onEscape);
  escape.current = onEscape;

  useEffect(() => {
    const el = dialog.current;
    if (!el || !open) return;
    if (!el.open) el.showModal();
    // What opened it gets the focus back from close().
    return () => el.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      e.stopPropagation();
      if (e.key !== 'Escape') return;
      e.preventDefault();
      escape.current();
    }
    // Capture on window comes before every other listener.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  return dialog;
}
