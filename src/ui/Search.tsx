import { useEffect, useMemo, useRef, useState } from 'react';
import { isTyping } from '../input/is-typing';
import { stopFollowing } from '../state/activity';
import { activate, focusNode } from '../state/navigation';
import { indexedNodes, labelOf, useIndexStatus } from '../state/search-index';
import { useAtlasStore } from '../state/store';
import type { Node } from '../state/types';
import { isContainer } from '../state/types';
import { fuzzyScore } from './fuzzy';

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

  const { version, size, complete } = useIndexStatus();

  const hits = useMemo(() => {
    const found: Hit[] = [];
    for (const { node, parentId } of indexedNodes()) {
      const score = parentId === null ? null : fuzzyScore(query, node.label);
      // Matches in the open folder win ties.
      if (score !== null) {
        found.push({
          node,
          where: labelOf(parentId),
          score: score + (parentId === root?.id ? 100 : 0),
        });
      }
    }
    return found.sort((a, b) => b.score - a.score).slice(0, MAX_RESULTS);
    // version: the index grows in place while folders are being read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, root, version]);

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

  async function choose(hit: Hit) {
    stopFollowing();
    setQuery('');
    setOpen(false);
    input.current?.blur();
    await focusNode(hit.node);
    if (isContainer(hit.node)) {
      await new Promise((r) => setTimeout(r, 750));
      if (useAtlasStore.getState().selectedId === hit.node.id) activate(hit.node.id);
    }
  }

  const showList = open && query.trim() !== '';
  return (
    <div className="search">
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
            void choose(hits[active]);
          } else if (e.key === 'Escape') {
            setQuery('');
            input.current?.blur();
          }
        }}
      />
      {!open && <kbd aria-hidden="true">/</kbd>}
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
                void choose(h);
              }}
            >
              <span>{h.node.label}</span>
              <small>in {h.where}</small>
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
