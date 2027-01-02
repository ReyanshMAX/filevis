import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { commandBus } from '../input/command-bus';
import { isTyping } from '../input/is-typing';
import { reserve } from '../scene/viewport';
import { stopFollowing, useActivity } from '../state/activity';
import type { RecentEdit } from '../state/activity';
import { goToNode } from '../state/navigation';
import { parentPath } from '../state/paths';
import { levelOf, useIndexStatus } from '../state/search-index';
import { useAtlasStore } from '../state/store';
import type { Level } from '../state/store';
import { isContainer } from '../state/types';
import type { Node } from '../state/types';
import { Icon } from './Icon';
import './outline.css';

const SAVED_KEY = 'atlas:outline';
/** Narrower than this, it starts hidden and leaves the room to the scene. */
const WIDE_PX = 1200;
/** Same as --row in outline.css. */
const ROW_PX = 28;
/** Rows kept ready above and below the ones in sight. */
const SPARE = 6;
/** Room between the panel and the scene. */
const MARGIN_PX = 16;
/** Items of a folder that should be in sight after opening it. */
const PEEK = 5;

interface Row {
  node: Node;
  depth: number;
  /** Position among its siblings, from 1. */
  at: number;
  of: number;
  /** On the way down to the open folder, or the open folder itself. */
  expanded: boolean;
}

function startsShown(): boolean {
  const saved = localStorage.getItem(SAVED_KEY);
  return saved === null ? window.innerWidth >= WIDE_PX : saved === 'shown';
}

/** The tree along one path: only folders beside those on the way, everything in the open one. */
function rowsOf(levels: Level[]): Row[] {
  const rows: Row[] = [];
  function add(node: Node, depth: number, at: number, of: number): void {
    const expanded = levels[depth]?.root.id === node.id;
    rows.push({ node, depth, at, of, expanded });
    if (!expanded) return;
    const isOpen = depth === levels.length - 1;
    const inside = isOpen ? levels[depth].nodes : levels[depth].nodes.filter(isContainer);
    inside.forEach((n, i) => add(n, depth + 1, i + 1, inside.length));
  }
  if (levels.length > 0) add(levels[0].root, 0, 1, 1);
  return rows;
}

/** Every edited file, and every folder above one. */
function editedIds(edits: RecentEdit[]): Set<string> {
  const ids = new Set<string>();
  for (const { id } of edits) {
    for (let at = id; !ids.has(at); at = parentPath(at)) ids.add(at);
  }
  return ids;
}

/** Where you are: the folders on the way down, those beside them, and the open one. */
export function Outline() {
  const [shown, setShown] = useState(startsShown);
  // Commits form a chain, so there is nothing beside the open one.
  const useful = useAtlasStore(
    (s) => s.currentRoot !== null && s.currentRoot.node_type !== 'commit'
  );
  const panel = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const isOpen = useful && shown;

  function show(next: boolean) {
    // The tree is about to go. Its focus should not go with it.
    if (!next && panel.current?.contains(document.activeElement)) toggle.current?.focus();
    localStorage.setItem(SAVED_KEY, next ? 'shown' : 'hidden');
    setShown(next);
  }

  const latest = useRef(show);
  latest.current = show;
  useEffect(() => {
    if (!useful) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== 'l' || e.repeat || isTyping(e)) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey) latest.current(!shown);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [useful, shown]);

  useEffect(() => {
    if (!isOpen || !panel.current) return;
    return reserve(
      'outline',
      'left',
      Math.ceil(panel.current.getBoundingClientRect().right) + MARGIN_PX
    );
  }, [isOpen]);

  if (!useful) return null;
  return (
    <div ref={panel} className={isOpen ? 'outline' : 'outline-hidden'}>
      <button
        ref={toggle}
        title={shown ? 'Hide the outline. Key: L' : 'Key: L'}
        aria-label={shown ? 'Hide outline' : undefined}
        aria-expanded={shown}
        onClick={() => show(!shown)}
      >
        {shown ? 'Outline' : 'Show outline'}
        <Icon name={shown ? 'hide' : 'show'} />
      </button>
      {isOpen && <Tree />}
    </div>
  );
}

function hover(id: string | null) {
  if (useAtlasStore.getState().hoveredId !== id) commandBus.emit({ type: 'hover', nodeId: id });
}

/** Only what is in the open folder, and the folder itself, has a shape in the scene. */
function hoverRow(row: Row | undefined) {
  const { currentRoot, levelNodes } = useAtlasStore.getState();
  const inScene =
    row && (row.node.id === currentRoot?.id || levelNodes.some((n) => n.id === row.node.id));
  hover(inScene ? row.node.id : null);
}

function go(row: Row) {
  stopFollowing();
  void goToNode(row.node);
}

/**
 * One list with levels, as the tree pattern allows. Only the rows in sight exist, so the
 * focus stays on the list and points at a row.
 */
function Tree() {
  const root = useAtlasStore((s) => s.currentRoot);
  const crumbs = useAtlasStore((s) => s.breadcrumbs);
  const nodes = useAtlasStore((s) => s.levelNodes);
  const total = useAtlasStore((s) => s.levelTotal);
  const hoveredId = useAtlasStore((s) => s.hoveredId);
  const selectedId = useAtlasStore((s) => s.selectedId);
  const edits = useActivity((s) => s.edits);
  const version = useIndexStatus((s) => s.version);

  const list = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const [activeId, setActiveId] = useState<string | null>(null);
  /** The active row is only drawn as such for someone using the keyboard. */
  const [byKey, setByKey] = useState(false);
  const pointerInside = useRef(false);

  const rows = useMemo(() => {
    if (!root) return [];
    const here: Level = { root, nodes, total };
    return rowsOf([...crumbs, here].map((level) => levelOf(level.root.id) ?? level));
    // version: the index is updated in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, crumbs, nodes, total, version]);
  const edited = useMemo(() => editedIds(edits), [edits]);

  const openIndex = rows.findIndex((r) => r.node.id === root?.id);
  const activeIndex = Math.max(
    0,
    rows.findIndex((r) => r.node.id === (activeId ?? root?.id))
  );

  function reveal(index: number) {
    const el = list.current;
    if (!el || index < 0) return;
    const top = index * ROW_PX;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_PX > el.scrollTop + el.clientHeight) {
      el.scrollTop = top + ROW_PX - el.clientHeight;
    }
  }

  /** The open folder, with the first of its contents where they fit. */
  function revealOpen() {
    reveal(openIndex + Math.min(PEEK, rows.length - 1 - openIndex));
    reveal(openIndex);
  }

  const latestReveal = useRef(revealOpen);
  latestReveal.current = revealOpen;
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    let known = el.clientHeight;
    const measure = () => {
      // Another panel took some of the room.
      if (el.clientHeight < known) latestReveal.current();
      known = el.clientHeight;
      setView({ top: el.scrollTop, height: known });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);

  // A folder opened from here stays under the pointer while the rows around it change.
  const before = useRef(rows);
  useLayoutEffect(() => {
    const el = list.current;
    const old = before.current;
    before.current = rows;
    if (!el || openIndex < 0) return;
    if (old !== rows) {
      const was = old.findIndex((r) => r.node.id === root?.id);
      const y = was * ROW_PX - el.scrollTop;
      if (was >= 0 && y >= 0 && y < el.clientHeight) el.scrollTop = openIndex * ROW_PX - y;
    }
    // rows and openIndex follow from the open folder.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  useLayoutEffect(() => {
    setActiveId(null);
    revealOpen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root?.id]);

  // A node hovered in the scene brings its row into sight.
  useEffect(() => {
    if (hoveredId === null || pointerInside.current) return;
    reveal(rows.findIndex((r) => r.node.id === hoveredId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoveredId]);

  function moveTo(index: number) {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (!row) return;
    setActiveId(row.node.id);
    reveal(rows.indexOf(row));
    hoverRow(row);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const row = rows[activeIndex];
    const page = Math.max(1, Math.floor(view.height / ROW_PX) - 1);
    if (!row) return;
    setByKey(true);
    if (e.key === 'ArrowDown') moveTo(activeIndex + 1);
    else if (e.key === 'ArrowUp') moveTo(activeIndex - 1);
    else if (e.key === 'PageDown') moveTo(activeIndex + page);
    else if (e.key === 'PageUp') moveTo(activeIndex - page);
    else if (e.key === 'Home') moveTo(0);
    else if (e.key === 'End') moveTo(rows.length - 1);
    else if (e.key === 'ArrowLeft') {
      for (let i = activeIndex - 1; i >= 0; i--) {
        if (rows[i].depth >= row.depth) continue;
        moveTo(i);
        break;
      }
    } else if (e.key === 'ArrowRight') {
      // Into the folder. One that is not open yet has to be gone to first.
      if (row.expanded) moveTo(activeIndex + Number(rows[activeIndex + 1]?.depth > row.depth));
      else if (isContainer(row.node)) go(row);
    } else if (e.key === 'Enter' || e.key === ' ') go(row);
    else return;
    e.preventDefault();
    // The arrow keys turn the scene otherwise.
    e.stopPropagation();
  }

  function rowAt(target: EventTarget): Row | undefined {
    const el = target instanceof Element ? target.closest('[data-row]') : null;
    return el ? rows[Number(el.getAttribute('data-row'))] : undefined;
  }

  const first = Math.max(0, Math.floor(view.top / ROW_PX) - SPARE);
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / ROW_PX) + SPARE);
  const unlisted = total - nodes.length;

  return (
    <>
      <div
        ref={list}
        className="tree"
        role="tree"
        aria-label="Folders around the open one"
        aria-activedescendant={rows.length > 0 ? `row-${activeIndex}` : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onFocus={(e) => setByKey(e.currentTarget.matches(':focus-visible'))}
        onBlur={() => {
          setByKey(false);
          hover(null);
        }}
        onScroll={(e) => {
          const { scrollTop: top, clientHeight: height } = e.currentTarget;
          setView({ top, height });
        }}
        onPointerMove={(e) => {
          pointerInside.current = true;
          hoverRow(rowAt(e.target));
        }}
        onPointerLeave={() => {
          pointerInside.current = false;
          hover(null);
        }}
        onPointerDown={() => setByKey(false)}
        onClick={(e) => {
          const row = rowAt(e.target);
          if (!row) return;
          setActiveId(row.node.id);
          go(row);
        }}
        // As everywhere else over the scene.
        onContextMenu={(e) => {
          e.preventDefault();
          commandBus.emit({ type: 'back' });
        }}
      >
        <div role="presentation" style={{ height: rows.length * ROW_PX }}>
          {rows.slice(first, last).map((row, i) => (
            <TreeRow
              key={row.node.id}
              row={row}
              index={first + i}
              open={row.node.id === root?.id}
              lit={row.node.id === hoveredId}
              selected={row.node.id === selectedId}
              active={byKey && first + i === activeIndex}
              edited={edited.has(row.node.id)}
            />
          ))}
          {/* Named by aria-activedescendant, so it exists even when scrolled away. */}
          {(activeIndex < first || activeIndex >= last) && rows[activeIndex] && (
            <TreeRow row={rows[activeIndex]} index={activeIndex} />
          )}
        </div>
      </div>
      {unlisted > 0 && <p>{unlisted.toLocaleString('en')} more are not listed</p>}
    </>
  );
}

interface TreeRowProps {
  row: Row;
  index: number;
  open?: boolean;
  lit?: boolean;
  selected?: boolean;
  active?: boolean;
  edited?: boolean;
}

function TreeRow({ row, index, open, lit, selected, active, edited }: TreeRowProps) {
  const { node, depth, at, of, expanded } = row;
  const folder = isContainer(node);
  const classes = [folder ? 'folder' : 'file'];
  if (open) classes.push('open');
  if (lit) classes.push('lit');
  if (active) classes.push('active');
  return (
    <div
      id={`row-${index}`}
      data-row={index}
      className={classes.join(' ')}
      role="treeitem"
      aria-level={depth + 1}
      aria-posinset={at}
      aria-setsize={of}
      aria-expanded={folder ? expanded : undefined}
      aria-selected={selected ?? false}
      aria-current={open ? 'location' : undefined}
      title={node.label}
      style={{ top: index * ROW_PX, paddingLeft: 12 + Math.min(depth, 9) * 12 }}
    >
      <span className={folder ? 'mark folder' : 'mark'} />
      <span className="name">{node.label}</span>
      {edited && (
        <span className="edited">
          <span className="unseen">, edited</span>
        </span>
      )}
    </div>
  );
}
