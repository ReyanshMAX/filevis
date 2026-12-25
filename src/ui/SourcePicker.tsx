import { useEffect, useState } from 'react';
import { lastSource, loadSource } from '../state/navigation';
import type { Source } from '../state/navigation';
import { useAtlasStore } from '../state/store';

/** Desktop only: choose which folder or repository to open. */
export function SourcePicker() {
  const [source, setSource] = useState<Source>(lastSource);
  const topId = useAtlasStore((s) => s.breadcrumbs[0]?.root.id ?? s.currentRoot?.id);
  const busy = useAtlasStore((s) => s.status === 'loading');

  // Show the folder that actually opened, e.g. home when the path was left empty.
  useEffect(() => {
    setSource((s) => (s.type === 'filesystem' && topId ? { ...s, path: topId } : s));
  }, [topId]);

  return (
    <form
      className="source"
      onSubmit={(e) => {
        e.preventDefault();
        void loadSource(source);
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
        type="text"
        aria-label="Path"
        placeholder="Path, or empty for home"
        spellCheck={false}
        value={source.path}
        onChange={(e) => setSource({ ...source, path: e.target.value })}
      />
      <button disabled={busy}>Open</button>
    </form>
  );
}
