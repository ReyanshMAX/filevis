import { useEffect, useRef, useState } from 'react';
import { adapter } from '../adapters';
import type { FileDiff, NodePreview } from '../adapters/adapter';
import { useHands } from '../input/hands/tracker';
import { isTyping } from '../input/is-typing';
import { useActivity } from '../state/activity';
import { FILE_MANAGER, isOpenable, openInApp, reveal } from '../state/open-externally';
import { placeIn } from '../state/paths';
import {
  closeFile,
  lastEdit,
  reviewed,
  stepReview,
  unlistedFile,
  useReview,
  watchReview,
} from '../state/review';
import { nodeOf } from '../state/search-index';
import { useAtlasStore } from '../state/store';
import { isUnlisted, metaNumber } from '../state/types';
import type { Node } from '../state/types';
import { Baseline, Diff, LineCount } from './Diff';
import { formatAge, formatBytes } from './format';
import { Icon } from './Icon';
import { PathText } from './PathText';
import { useReserve } from './use-reserve';
import './review.css';

export function Detail() {
  const opened = useAtlasStore((s) => s.detailNode);
  const root = useAtlasStore((s) => s.currentRoot);
  const top = useAtlasStore((s) => s.breadcrumbs[0]?.root ?? s.currentRoot);
  const file = useReview(reviewed);
  useEffect(watchReview, []);

  // In a review the panel is ahead of the scene, which is still on its way to the file.
  const node = file && opened?.id !== file ? (nodeOf(file) ?? unlistedFile(file)) : opened;
  if (!node) return null;
  // A commit's id is not a path. What it comes after has a name.
  const isPath = top?.node_type !== 'commit';
  const place = isPath ? placeIn(top?.id, node.id) : (root?.label ?? '');
  return (
    <Panel node={node} folder={node.id === root?.id ? null : place} inReview={file !== null} />
  );
}

interface PanelProps {
  node: Node;
  folder: string | null;
  inReview: boolean;
}

/** The frame. It stays while a review goes from file to file, and with it the focus. */
function Panel({ node, folder, inReview }: PanelProps) {
  const panel = useRef<HTMLElement>(null);
  const edited = useActivity((s) => s.edits.some((e) => e.id === node.id));
  const wide = (edited || inReview) && adapter.kind === 'tauri';

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !isTyping(e)) closeFile();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useReserve(panel, 'detail', 'right');

  return (
    <aside
      ref={panel}
      className={wide ? 'detail wide' : 'detail'}
      aria-label={`Details for ${node.label}`}
    >
      {inReview && <ReviewBar />}
      <FileDetails
        // A review starts every file at its changes, also one that was open already.
        key={`${inReview} ${node.id}`}
        node={node}
        folder={folder}
        changesFirst={edited || inReview}
      />
    </aside>
  );
}

/** Previous, Next and where the review is. */
function ReviewBar() {
  const index = useReview((s) => s.index);
  const total = useReview((s) => s.files.length);
  const isLast = index === total - 1;
  const next = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // The review was started in another panel. Go on from here.
    next.current?.focus({ preventScroll: true });
    function onKeyDown(e: KeyboardEvent) {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === 'n') stepReview(1);
      if (key === 'p') stepReview(-1);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="review-bar" role="group" aria-label="Review">
      <span>
        {index + 1} of {total}
      </span>
      <div className="progress" aria-hidden="true">
        <div style={{ transform: `scaleX(${(index + 1) / total})` }} />
      </div>
      {/* aria-disabled, because a disabled button would lose the focus. */}
      <button
        title="Previous file. Key: P"
        aria-disabled={index === 0}
        onClick={() => stepReview(-1)}
      >
        Previous
      </button>
      <button
        ref={next}
        className="primary"
        title={isLast ? 'Finish the review. Key: N' : 'Next file. Key: N'}
        onClick={() => stepReview(1)}
      >
        {isLast ? 'Done' : 'Next'}
      </button>
    </div>
  );
}

/**
 * The newest answer of `load`, asked again when `version` changes. The last answer stays
 * until the next one is there, and only one question is open at a time.
 */
function useAnswer<T>(load: () => Promise<T>, version: string, enabled: boolean): T | null {
  const [answer, setAnswer] = useState<T | null>(null);
  const latest = useRef({ load, version });
  const asking = useRef<object | null>(null);

  useEffect(() => {
    latest.current = { load, version };
  });

  useEffect(() => {
    if (!enabled || asking.current) return;
    const me = {};
    asking.current = me;
    void (async () => {
      for (let asked = ''; asking.current === me && asked !== latest.current.version; ) {
        asked = latest.current.version;
        const result = await latest.current.load();
        if (asking.current === me) setAnswer(result);
      }
      if (asking.current === me) asking.current = null;
    })();
  }, [version, enabled]);

  // Answers that arrive after the file was closed belong to nothing.
  useEffect(
    () => () => {
      asking.current = null;
    },
    []
  );
  return answer;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function readPreview(id: string): Promise<NodePreview> {
  return adapter.preview(id).catch((err) => ({ kind: 'none', reason: messageOf(err) }));
}

async function readDiff(id: string): Promise<FileDiff> {
  const diff = await adapter
    .diff(id)
    .catch((err): FileDiff => ({ kind: 'none', reason: messageOf(err) }));
  return diff ?? { kind: 'none', reason: "The changes can't be shown." };
}

type View = 'changes' | 'file';
const VIEWS: { view: View; name: string }[] = [
  { view: 'changes', name: 'Changes' },
  { view: 'file', name: 'File' },
];

interface FileDetailsProps {
  node: Node;
  folder: string | null;
  changesFirst: boolean;
}

function FileDetails({ node, folder, changesFirst }: FileDetailsProps) {
  // The sample project has no changes to show.
  const hasViews = adapter.kind === 'tauri' && node.node_type === 'file';
  const [view, setView] = useState<View>(changesFirst && hasViews ? 'changes' : 'file');
  const byHand = useHands((s) => s.status === 'on') && node.node_type === 'file';
  const aimed = useAtlasStore((s) => s.hoveredId === node.id) && byHand;
  const editSeq = useActivity((s) => s.edits.find((e) => e.id === node.id)?.seq);
  const watch = useActivity((s) => s.watch);
  const edit = lastEdit(node.id);
  const size = metaNumber(node, 'size');
  const modified = metaNumber(node, 'modified') ?? metaNumber(node, 'timestamp');
  const deleted = hasViews && (edit ? edit.kind === 'removed' : isUnlisted(node));

  // Read again after an edit. The new size and time can arrive later than the edit itself.
  const version = `${watch} ${editSeq} ${size} ${modified}`;
  const preview = useAnswer(() => readPreview(node.id), version, view === 'file' && !deleted);
  const diff = useAnswer(
    () => readDiff(node.id),
    version,
    hasViews && (changesFirst || view === 'changes')
  );

  const file = deleted ? (
    <p>This file was deleted. Changes shows what was in it.</p>
  ) : (
    <Preview preview={preview} label={node.label} />
  );

  return (
    <>
      <header>
        <h2>{node.label}</h2>
        <button
          className="plain square"
          title="Key: Esc"
          aria-label="Close details"
          onClick={closeFile}
        >
          <Icon name="close" />
        </button>
      </header>
      <p className="facts">
        {folder && <span>In {folder}</span>}
        {deleted && <span>Deleted{edit && ` ${formatAge(edit.at / 1000)}`}</span>}
        {!deleted && node.node_type === 'file' && size !== null && <span>{formatBytes(size)}</span>}
        {!deleted && modified !== null && <span>Changed {formatAge(modified)}</span>}
      </p>
      {isOpenable(node) && !deleted && (
        <p className="actions">
          <button
            title="Key: O"
            className={aimed ? 'aimed' : undefined}
            onClick={() => void openInApp(node)}
          >
            Open
          </button>
          <button title="Key: E" onClick={() => void reveal(node)}>
            Show in {FILE_MANAGER}
          </button>
        </p>
      )}
      {isOpenable(node) && !deleted && byHand && (
        <p className="by-hand">
          Or close your hand here, then open it, to open the file in its app.
        </p>
      )}
      {hasViews ? (
        <>
          <div className="views">
            <Tabs view={view} onChange={setView} />
            {diff?.kind === 'diff' && <LineCount added={diff.added} removed={diff.removed} />}
          </div>
          <div
            className="changes"
            role="tabpanel"
            id="view-changes"
            aria-labelledby="tab-changes"
            tabIndex={0}
            hidden={view !== 'changes'}
          >
            {!diff && <p className="loading">Loading changes…</p>}
            {diff?.kind === 'none' && <p>{diff.reason}</p>}
            {diff?.kind === 'diff' && <Diff diff={diff} />}
          </div>
          {diff?.kind === 'diff' && view === 'changes' && <Baseline base={diff.base} />}
          <div
            className="preview"
            role="tabpanel"
            id="view-file"
            aria-labelledby="tab-file"
            hidden={view !== 'file'}
          >
            {file}
          </div>
        </>
      ) : (
        <div className="preview">{file}</div>
      )}
      <p className="id" title={node.id}>
        <PathText path={node.id} />
      </p>
    </>
  );
}

function Tabs({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  const list = useRef<HTMLDivElement>(null);

  function onKeyDown(e: React.KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    // There are two, so either arrow goes to the other one.
    const other = view === 'changes' ? 'file' : 'changes';
    const to = e.key === 'Home' ? 'changes' : e.key === 'End' ? 'file' : other;
    onChange(to);
    list.current?.querySelector<HTMLElement>(`#tab-${to}`)?.focus();
  }

  return (
    <div ref={list} role="tablist" aria-label="What to show" onKeyDown={onKeyDown}>
      {VIEWS.map((v) => (
        <button
          key={v.view}
          role="tab"
          id={`tab-${v.view}`}
          aria-controls={`view-${v.view}`}
          aria-selected={v.view === view}
          tabIndex={v.view === view ? 0 : -1}
          onClick={() => onChange(v.view)}
        >
          {v.name}
        </button>
      ))}
    </div>
  );
}

function Preview({ preview, label }: { preview: NodePreview | null; label: string }) {
  if (!preview) return <p>Loading preview…</p>;
  if (preview.kind === 'none') return <p>{preview.reason}</p>;
  if (preview.kind === 'image') return <img src={preview.dataUrl} alt={`Preview of ${label}`} />;
  return (
    <pre tabIndex={0}>
      {preview.text}
      {preview.truncated && <em>{'\n'}Preview ends here. The file continues.</em>}
    </pre>
  );
}
