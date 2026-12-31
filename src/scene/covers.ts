/**
 * Where the panels, the footer and its buttons are, so that no name is drawn under them.
 *
 * Reading the layout every frame is slow. The boxes are read again only after something in
 * the panels changed.
 */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const PANELS = [
  '.path > *',
  '.tools > *',
  '.search ul',
  '.outline',
  '.activity',
  '.detail',
  '.hands',
  '.hands-message',
  '.status > *',
  'footer > *',
  'dialog[open]',
].join();

let boxes: Box[] = [];
let detail: Box | null = null;
let stale = true;
let watched: Element[] = [];
let sizes: ResizeObserver | null = null;

function refresh(): void {
  stale = false;
  const stage = document.querySelector('.stage');
  const panels = [...document.querySelectorAll(PANELS)];
  // Buttons that belong to no panel, such as those that float over the scene.
  const loose = [...document.querySelectorAll('button')].filter(
    (b) => !b.closest(PANELS) && !stage?.contains(b)
  );
  const found = [...panels, ...loose];
  if (found.length !== watched.length || found.some((el, i) => el !== watched[i])) {
    watched = found;
    sizes?.disconnect();
    for (const el of found) sizes?.observe(el);
  }
  boxes = found.map((el) => el.getBoundingClientRect()).filter((b) => b.width > 0 && b.height > 0);
  detail = panels.find((el) => el.matches('.detail'))?.getBoundingClientRect() ?? null;
}

/** Keep the boxes up to date. Returns the undo. */
export function watchCovers(): () => void {
  const change = () => {
    stale = true;
  };
  sizes = new ResizeObserver(change);
  const changes = new MutationObserver((records) => {
    change();
    if (records.some((r) => r.target === app)) observe();
  });
  const app = document.querySelector('.stage')?.parentElement;
  // The scene itself is left out: its names move every frame. A new class can only matter
  // through a new size, which `sizes` sees.
  const observe = () => {
    changes.disconnect();
    if (!app) return;
    changes.observe(app, { childList: true });
    for (const el of app.children) {
      if (el.matches('.stage, .cursors')) continue;
      changes.observe(el, {
        subtree: true,
        childList: true,
        characterData: true,
        attributeFilter: ['open', 'hidden'],
      });
    }
  };
  observe();
  change();
  window.addEventListener('resize', change);
  document.addEventListener('transitionend', change);
  document.addEventListener('animationend', change);
  return () => {
    changes.disconnect();
    sizes?.disconnect();
    sizes = null;
    watched = [];
    window.removeEventListener('resize', change);
    document.removeEventListener('transitionend', change);
    document.removeEventListener('animationend', change);
  };
}

/** Whether something covers any of this part of the window. */
export function isCovered(left: number, top: number, right: number, bottom: number): boolean {
  if (stale) refresh();
  return boxes.some((b) => left < b.right && right > b.left && top < b.bottom && bottom > b.top);
}

/** The file panel, if it is open. */
export function detailBox(): Box | null {
  if (stale) refresh();
  return detail;
}
