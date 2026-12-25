import { useEffect, useState } from 'react';
import { adapter } from '../adapters';
import type { NodePreview } from '../adapters/adapter';
import { isTyping } from '../input/is-typing';
import { useAtlasStore } from '../state/store';
import { metaNumber } from '../state/types';
import type { Node } from '../state/types';
import { formatAge, formatBytes } from './format';

type Loaded = { id: string; preview: NodePreview };

export function Detail() {
  const node = useAtlasStore((s) => s.detailNode);
  const root = useAtlasStore((s) => s.currentRoot);
  if (!node) return null;
  return (
    <Panel key={node.id} node={node} folder={node.id === root?.id ? null : (root?.label ?? null)} />
  );
}

function Panel({ node, folder }: { node: Node; folder: string | null }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    let live = true;
    adapter.preview(node.id).then(
      (preview) => live && setLoaded({ id: node.id, preview }),
      (err: unknown) =>
        live &&
        setLoaded({
          id: node.id,
          preview: { kind: 'none', reason: err instanceof Error ? err.message : String(err) },
        })
    );
    return () => {
      live = false;
    };
  }, [node.id]);

  function close() {
    const s = useAtlasStore.getState();
    s.setDetail(null);
    s.setSelected(null);
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !isTyping(e)) close();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const size = metaNumber(node, 'size');
  const modified = metaNumber(node, 'modified') ?? metaNumber(node, 'timestamp');
  const preview = loaded?.preview;

  return (
    <aside className="detail" aria-label={`Details for ${node.label}`}>
      <header>
        <h2>{node.label}</h2>
        <button onClick={close} aria-label="Close details">
          ×
        </button>
      </header>
      <p className="facts">
        {node.node_type === 'file' && size !== null && <span>{formatBytes(size)}</span>}
        {modified !== null && <span>Changed {formatAge(modified)}</span>}
        {folder && <span>In {folder}</span>}
      </p>
      <div className="preview">
        {!preview && <p>Loading preview…</p>}
        {preview?.kind === 'image' && (
          <img src={preview.dataUrl} alt={`Preview of ${node.label}`} />
        )}
        {preview?.kind === 'text' && (
          <pre tabIndex={0}>
            {preview.text}
            {preview.truncated && <em>{'\n'}Preview ends here. The file continues.</em>}
          </pre>
        )}
        {preview?.kind === 'none' && <p>{preview.reason}</p>}
      </div>
      <p className="id" title={node.id}>
        {node.id}
      </p>
    </aside>
  );
}
