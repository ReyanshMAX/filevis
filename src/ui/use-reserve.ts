import { useLayoutEffect } from 'react';
import { reserve } from '../scene/viewport';
import type { Side } from '../scene/viewport';

/** Room between a panel on the left and the scene. Panels on the right have the leader line. */
const MARGIN_PX = { left: 16, right: 0 };

/** Keep the scene out from under a panel for as long as it is there. */
export function useReserve(
  panel: React.RefObject<HTMLElement | null>,
  name: string,
  side: Side
): void {
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    let free = () => {};
    const update = () => {
      const { left, right } = el.getBoundingClientRect();
      const taken = side === 'left' ? right : window.innerWidth - left;
      free = reserve(name, side, taken + MARGIN_PX[side]);
    };
    update();
    const resized = new ResizeObserver(update);
    resized.observe(el);
    window.addEventListener('resize', update);
    return () => {
      resized.disconnect();
      window.removeEventListener('resize', update);
      free();
    };
  }, [panel, name, side]);
}
