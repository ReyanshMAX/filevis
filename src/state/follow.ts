/** Follow: the view goes to wherever edits happen, until the user takes over. */
import { delay } from '../animation/tween-manager';
import { reducedMotion } from '../animation/reduced-motion';
import { useActivity } from './activity';
import type { RecentEdit } from './activity';
import { travelTo } from './navigation';
import { parentPath } from './paths';
import { nodeOf, reachFolder } from './search-index';
import { useAtlasStore } from './store';

const TICK_MS = 200;
/** Between the starts of two moves, and after the end of one. Leaves time to read. */
const MOVE_EVERY_MS = 2500;
const REST_MS = 1200;
/** A new file needs a moment to show up in its folder. */
const APPEAR_MS = 2500;

let running = false;

async function follow(): Promise<void> {
  if (running) return;
  running = true;
  let handled = 0;
  let nextMoveAt = 0;
  const isFollowing = () => useActivity.getState().following;

  while (isFollowing()) {
    await delay(TICK_MS);
    const newest: RecentEdit | undefined = useActivity.getState().edits[0];
    if (!newest || newest.seq === handled || performance.now() < nextMoveAt) continue;
    if (!isFollowing() || useAtlasStore.getState().phase !== 'idle') continue;

    const reached = await reachFolder(parentPath(newest.id));
    if (!isFollowing()) break;
    const node = nodeOf(newest.id);
    const mayAppear = newest.kind !== 'removed' && Date.now() - newest.at < APPEAR_MS;
    if (!(reached && node) && mayAppear) continue;
    handled = newest.seq;
    if (!reached) continue;
    nextMoveAt = performance.now() + MOVE_EVERY_MS;
    await travelTo(newest.id, { still: isFollowing, cut: reducedMotion() });
    nextMoveAt = Math.max(nextMoveAt, performance.now() + REST_MS);
  }
  running = false;
}

let started = false;

export function startFollow(): void {
  if (started) return;
  started = true;
  useActivity.subscribe((s) => {
    if (s.following) void follow();
  });
}
