import { useEffect, useState } from 'react';
import { loadInitial } from '../state/navigation';
import { useAtlasStore } from '../state/store';

/** Loading, failure, empty folder and short notices, all in the centre of attention. */
export function Status() {
  const status = useAtlasStore((s) => s.status);
  const error = useAtlasStore((s) => s.error);
  const notice = useAtlasStore((s) => s.notice);
  const empty = useAtlasStore((s) => s.currentRoot !== null && s.levelNodes.length === 0);
  const isCommit = useAtlasStore((s) => s.currentRoot?.node_type === 'commit');
  const canGoBack = useAtlasStore((s) => s.breadcrumbs.length > 0);
  const [dismissedAt, setDismissedAt] = useState(0);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setDismissedAt(notice.at), 5000);
    return () => clearTimeout(id);
  }, [notice]);

  return (
    <div className="status" role="status">
      {status === 'loading' && <p>Reading files…</p>}
      {status === 'error' && (
        <div>
          <p>{error}</p>
          <button onClick={() => void loadInitial()}>Try again</button>
        </div>
      )}
      {status === 'ready' && empty && (
        <p>
          {isCommit ? 'This is the first commit.' : 'This folder is empty.'}
          {canGoBack && ' Right-click or press Backspace to go back.'}
        </p>
      )}
      {notice && notice.at !== dismissedAt && <p>{notice.text}</p>}
    </div>
  );
}
