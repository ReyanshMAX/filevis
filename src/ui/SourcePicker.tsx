import { useEffect, useRef, useState } from 'react';
import { loadFromStart } from '../state/navigation';
import { savedSource } from '../state/sources';
import type { Source } from '../state/sources';
import { useAtlasStore } from '../state/store';

/** Open a folder or a repository's history by its path. Part of the start screen. */
export function SourcePicker() {
  const [source, setSource] = useState<Source>(() => {
    const { breadcrumbs, currentRoot } = useAtlasStore.getState();
    const saved = savedSource() ?? { type: 'filesystem', path: '' };
    // Show the folder that actually opened, e.g. home when the path was left empty.
    const topId = breadcrumbs[0]?.root.id ?? currentRoot?.id;
    return saved.type === 'filesystem' && topId ? { ...saved, path: topId } : saved;
  });
  const input = useRef<HTMLInputElement>(null);

  // It appears because someone wants to type.
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  return (
    <form
      className="source"
      onSubmit={(e) => {
        e.preventDefault();
        void loadFromStart(source);
      }}
    >
      <select
        aria-label="What to open"
        value={source.type}
        onChange={(e) => setSource({ ...source, type: e.target.value as Source['type'] })}
      >
        <option value="filesystem">Folder</option>
        <option value="git">Git history</option>
      </select>
      <input
        ref={input}
        type="text"
        aria-label="Path"
        placeholder="Path, or empty for home"
        spellCheck={false}
        value={source.path}
        onChange={(e) => setSource({ ...source, path: e.target.value })}
      />
      <button>Open</button>
    </form>
  );
}
