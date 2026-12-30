/**
 * The part of the window the panels leave free. Panels reserve space at a side; the camera,
 * the labels and picking all read the shift from here, so they agree on where a node is.
 */
export type Side = 'left' | 'right';

const reservations = new Map<string, { side: Side; px: number }>();

/** Keep `px` pixels at a side for a panel, measured from the window edge. Returns the undo. */
export function reserve(name: string, side: Side, px: number): () => void {
  reservations.set(name, { side, px });
  return () => {
    reservations.delete(name);
  };
}

/** Pixels taken at a side by its widest panel. */
export function reserved(side: Side): number {
  let widest = 0;
  for (const r of reservations.values()) if (r.side === side) widest = Math.max(widest, r.px);
  return widest;
}

/** How far the centre of the scene is from the centre of the window now, in pixels. */
export const sceneShift = { x: 0 };
