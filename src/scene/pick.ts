/** Finds nodes by where they are on screen, for input that has no DOM events of its own. */
import { useAtlasStore } from '../state/store';
import type { Node } from '../state/types';
import { labelAt } from './Labels';
import { spotOf } from './spot';

export { spotOf };

/** The centre has to be hit, not just approached: hands rest there, and it goes up a level. */
const CENTRE_SLACK = 4;
/** Lead another node needs to take over from the one already aimed at, in pixels. */
const KEEP = 26;

/**
 * The node nearest to a point in viewport pixels, within `slack` pixels of its edge. Names
 * count as part of their node, and nodes in front win ties. The node `keep` holds on a
 * little longer, so the choice does not flicker between neighbours.
 */
export function pickNode(
  x: number,
  y: number,
  slack: number,
  { accept = () => true, keep }: { accept?: (node: Node) => boolean; keep?: string | null } = {}
): Node | null {
  const { currentRoot, currentNodes } = useAtlasStore.getState();
  const named = labelAt(x, y);
  let best: Node | null = null;
  let bestScore = Infinity;

  for (const node of currentRoot ? [currentRoot, ...currentNodes] : currentNodes) {
    const spot = accept(node) ? spotOf(node) : null;
    if (!spot) continue;
    const isCentre = node === currentRoot;
    const away = Math.hypot(spot.x - x, spot.y - y);
    const outside = named === node.id && !isCentre ? 0 : Math.max(0, away - spot.radius);
    const kept = node.id === keep && !isCentre ? KEEP : 0;
    if (outside > (isCentre ? CENTRE_SLACK : slack + kept)) continue;
    const score = outside + 0.2 * away - 2 * spot.depth - kept;
    if (score < bestScore) {
      bestScore = score;
      best = node;
    }
  }
  return best;
}
