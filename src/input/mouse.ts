import { useEffect } from 'react';
import { commandBus } from './command-bus';
import { dragState } from './drag-state';
import { isTyping } from './is-typing';
import { labelAt } from '../scene/Labels';
import { useAtlasStore } from '../state/store';

const DRAG_THRESHOLD_PX = 6;
const KEY_ROTATE_PX = 60;
/** Where arrow keys belong to the panel instead of the scene. */
const OWN_ARROWS = '.detail, .outline, dialog, [role="dialog"]';

/**
 * Rotation (drag, arrow keys), zoom (wheel, +/-), back (right-click, Backspace).
 * Hover and select are handled in Nodes.tsx via r3f pointer events.
 *
 * dragState.isDragging resets on the next pointerdown, not on pointerup, so the
 * click event that trails a drag still sees it and is ignored.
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
    let hoveredLabel: string | null = null;

    function onPointerDown(e: PointerEvent) {
      if (e.button !== 0) return;
      held = true;
      startX = lastX = e.clientX;
      startY = lastY = e.clientY;
      dragState.isDragging = false;
    }

    function onPointerMove(e: PointerEvent) {
      if (!held) {
        const id = e.target instanceof HTMLCanvasElement ? labelAt(e.clientX, e.clientY) : null;
        if (id !== hoveredLabel) commandBus.emit({ type: 'hover', nodeId: id });
        hoveredLabel = id;
        return;
      }
      if (!dragState.isDragging) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD_PX) return;
        dragState.isDragging = true;
        commandBus.emit({ type: 'grab' });
      }
      commandBus.emit({ type: 'rotate', dx: e.clientX - lastX, dy: e.clientY - lastY });
      lastX = e.clientX;
      lastY = e.clientY;
    }

    function onPointerUp() {
      if (held && dragState.isDragging) commandBus.emit({ type: 'release' });
      held = false;
    }

    function onWheel(e: WheelEvent) {
      e.preventDefault();
      commandBus.emit({ type: 'zoom', delta: -e.deltaY * 0.008 });
    }

    function onContextMenu(e: MouseEvent) {
      e.preventDefault();
      commandBus.emit({ type: 'back' });
    }

    function nudge(dx: number, dy: number) {
      commandBus.emit({ type: 'grab' });
      commandBus.emit({ type: 'rotate', dx, dy });
      commandBus.emit({ type: 'release' });
    }

    function onKeyDown(e: KeyboardEvent) {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      // Arrow keys scroll a focused preview, and move through the outline.
      if (e.key.startsWith('Arrow') && e.target instanceof Element && e.target.closest(OWN_ARROWS))
        return;
      switch (e.key) {
        case 'Backspace':
          commandBus.emit({ type: 'back' });
          break;
        case 'ArrowLeft':
          nudge(KEY_ROTATE_PX, 0);
          break;
        case 'ArrowRight':
          nudge(-KEY_ROTATE_PX, 0);
          break;
        case 'ArrowUp':
          nudge(0, KEY_ROTATE_PX);
          break;
        case 'ArrowDown':
          nudge(0, -KEY_ROTATE_PX);
          break;
        case '+':
        case '=':
          commandBus.emit({ type: 'zoom', delta: 1 });
          break;
        case '-':
          commandBus.emit({ type: 'zoom', delta: -1 });
          break;
        case 'r':
        case 'R':
          commandBus.emit({ type: 'reset_view' });
          break;
        default:
          return;
      }
      e.preventDefault();
    }

    const unsubscribe = useAtlasStore.subscribe((s) => {
      el.style.cursor = s.hoveredId ? 'pointer' : '';
    });

    el.addEventListener('pointerdown', onPointerDown);
    // Move and up are on window so a drag survives leaving the canvas.
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    // passive: false so preventDefault() on wheel is honoured
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      unsubscribe();
      el.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [canvasRef]);
}
