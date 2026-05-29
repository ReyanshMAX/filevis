import { useEffect } from 'react';
import { commandBus } from './command-bus';
import { dragState } from './drag-state';

/**
 * Handles rotation (drag), zoom (wheel), back (right-click, Backspace).
 * Hover and select are handled in Nodes.tsx via r3f pointer events.
 *
 * dragState.isDragging is set here and consumed by Nodes.tsx onClick.
 * Reset happens on next pointerdown (not on pointerup) so the trailing
 * DOM `click` event still sees isDragging = true after a drag ends.
 */
export function useMouseInput(canvasRef: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;

    let held = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;

    function onPointerDown(e: PointerEvent) {
      held = true;
      startX = e.clientX;
      startY = e.clientY;
      lastX = e.clientX;
      lastY = e.clientY;
      // Reset drag flag at the start of each interaction (not on pointerup),
      // so the trailing click event from the previous drag still sees true.
      dragState.isDragging = false;
    }

    function onPointerMove(e: PointerEvent) {
      if (!held) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;

      // Manhattan distance from start to determine drag vs click
      const manhattanFromStart =
        Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY);
      if (manhattanFromStart > 10) {
        dragState.isDragging = true;
      }

      if (dx !== 0 || dy !== 0) {
        commandBus.emit({ type: 'rotate', dx, dy });
      }
    }

    function onPointerUp() {
      held = false;
      // Do NOT reset dragState.isDragging here — the trailing DOM click fires after
      // pointerup and needs to see isDragging = true to suppress node selection.
      // It gets reset on the next pointerdown.
    }

    function onWheel(e: WheelEvent) {
      e.preventDefault();
      commandBus.emit({ type: 'zoom', delta: -e.deltaY * 0.03 });
    }

    function onContextMenu(e: MouseEvent) {
      e.preventDefault();
      commandBus.emit({ type: 'back' });
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Backspace') {
        e.preventDefault();
        commandBus.emit({ type: 'back' });
      }
    }

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    // { passive: false } is required so preventDefault() on wheel is honored
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [canvasRef]);
}
