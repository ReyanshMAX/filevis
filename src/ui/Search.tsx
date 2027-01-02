import { useEffect, useMemo, useRef, useState } from 'react';
import { isTyping } from '../input/is-typing';
import { stopFollowing } from '../state/activity';
import { goToNode } from '../state/navigation';
import { placeIn } from '../state/paths';
import { indexedNodes, labelOf, useIndexStatus } from '../state/search-index';
import { useAtlasStore } from '../state/store';
import { isContainer } from '../state/types';
import type { Node } from '../state/types';
import { fuzzyScore } from './fuzzy';
import { Icon } from './Icon';
import { PathText } from './PathText';

const MAX_RESULTS = 8;

interface Hit {
  node: Node;
  where: string;
  score: number;
}

/** Finds nodes anywhere in the opened tree, then flies to the choice. */
export function Search() {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const root = useAtlasStore((s) => s.currentRoot);
  const top = useAtlasStore((s) => s.breadcrumbs[0]?.root ?? s.currentRoot);

  const { version, size, complete } = useIndexStatus();

  const hits = useMemo(() => {
    const found: Hit[] = [];
    for (const { node, parentId } of indexedNodes()) {
      const score = parentId === null ? null : fuzzyScore(query, node.label);
      // Matches in the open folder win ties.
      if (score !== null) {
        found.push({
          node,
          // A commit's id is not a path. The one it comes after has a name.
          where: node.node_type === 'commit' ? labelOf(parentId) : placeIn(top?.id, node.id),
          score: score + (parentId === root?.id ? 100 : 0),
        });
      }
    }
    return found.sort((a, b) => b.score - a.score).slice(0, MAX_RESULTS);
    // version: the index grows in place while folders are being read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, root, top, version]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const combo = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k';
      if (combo || (e.key === '/' && !isTyping(e))) {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function choose(hit: Hit) {
    stopFollowing();
    setQuery('');
    setOpen(false);
    input.current?.blur();
    void goToNode(hit.node);
  }

  const showList = open && query.trim() !== '';
  return (
    <div className="search">
      <div className="field">
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Find a file or folder"
          aria-expanded={showList}
          aria-controls="search-results"
          aria-activedescendant={showList && hits[active] ? `hit-${active}` : undefined}
          placeholder="Find a file or folder"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            stopFollowing();
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              if (hits.length) setActive((a) => (a + step + hits.length) % hits.length);
            } else if (e.key === 'Enter' && hits[active]) {
              choose(hits[active]);
            } else if (e.key === 'Escape') {
              setQuery('');
              input.current?.blur();
            }
          }}
        />
        {!open && <kbd aria-hidden="true">/</kbd>}
      </div>
      {showList && (
        <ul id="search-results" role="listbox">
          {hits.map((h, i) => (
            <li
              key={h.node.id}
              id={`hit-${i}`}
              role="option"
              aria-selected={i === active}
              onPointerEnter={() => setActive(i)}
              // pointerdown, not click: blur would close the list first
              onPointerDown={(e) => {
                e.preventDefault();
                choose(h);
              }}
            >
              <span className={isContainer(h.node) ? 'mark folder' : 'mark'} />
              <span className="name">{h.node.label}</span>
              <span className="unseen"> in </span>
              <PathText path={h.where} />
            </li>
          ))}
          {hits.length === 0 && (
            <li className="none">
              {complete
                ? `Nothing here matches “${query.trim()}”`
                : `Not in the first ${size.toLocaleString('en')} items. Open a folder to look deeper.`}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
