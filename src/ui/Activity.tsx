import { memo, useEffect, useRef, useState } from 'react';
import { adapter } from '../adapters';
import {
  canWatch,
  isChanged,
  outcomeOf,
  setFollowing,
  setWatching,
  useActivity,
} from '../state/activity';
import type { Outcome, RecentEdit } from '../state/activity';
import { baseName, parentPath } from '../state/paths';
import { forgetEdits, isSeen, reviewed, showFile, startReview, useReview } from '../state/review';
import { useAtlasStore } from '../state/store';
import { LineCount } from './Diff';
import { countOf, sayLines } from './format';
import { useReserve } from './use-reserve';
import './review.css';

/** Files listed in the replay. */
const SHOWN = 6;
const ANNOUNCE_EVERY_MS = 15_000;
const VERB = { created: 'Created', modified: 'Edited', removed: 'Deleted' };
const isReplay = adapter.kind === 'sample';

function shortAge(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 3) return 'now';
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h`;
}

const SAYS: Record<Outcome, string> = {
  created: 'Created in',
  edited: 'Edited in',
  deleted: 'Deleted in',
  same: 'Back as it was, in',
  gone: 'Created and deleted in',
};

/** The files edited last. */
export function Activity() {
  const edits = useActivity((s) => s.edits);
  const watching = useActivity((s) => s.watching);
  return (
    <>
      {isReplay && edits.length > 0 && <Replay edits={edits} />}
      {!isReplay && (watching || edits.length > 0) && <Recap edits={edits} />}
      <Announcer edits={edits} />
      <ReviewAnnouncer />
    </>
  );
}

/** The time, once a second while there is something to show the age of. */
function useNow(edits: RecentEdit[]): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (edits.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [edits]);
  return now;
}

function Replay({ edits }: { edits: RecentEdit[] }) {
  const now = useNow(edits);
  return (
    <section className="activity" aria-label="Recent edits">
      <h2>Replay of sample edits</h2>
      <ul>
        {edits.slice(0, SHOWN).map((edit) => (
          <EditRow
            key={edit.id}
            id={edit.id}
            age={shortAge(edit.at, now)}
            says={`${VERB[edit.kind]} in`}
          />
        ))}
      </ul>
    </section>
  );
}

/** Everything that changed, with the way into the review. */
function Recap({ edits }: { edits: RecentEdit[] }) {
  const watching = useActivity((s) => s.watching);
  const folder = useAtlasStore((s) => (s.breadcrumbs[0]?.root ?? s.currentRoot)?.label);
  const panel = useRef<HTMLElement>(null);
  const again = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const inReview = useReview((s) => s.open);
  const canClear = watching && !inReview && edits.length > 0;
  useReserve(panel, 'activity', 'left');

  function cancel() {
    setAsking(false);
    again.current?.focus();
  }

  // Something else has begun, so the question is out of date.
  if (asking && !canClear) setAsking(false);

  return (
    <section
      ref={panel}
      className="activity"
      aria-label="Recent edits"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (!asking || e.key !== 'Escape') return;
        // It would close the file panel as well.
        e.stopPropagation();
        cancel();
      }}
    >
      {edits.length === 0 ? (
        <p className="waiting">Watching {folder}. Files that change will appear here.</p>
      ) : (
        <>
          <header>
            <Total edits={edits} />
            {canClear && (
              <button
                ref={again}
                className="quiet"
                title="Clear this list, for example before the next task"
                aria-expanded={asking}
                onClick={() => setAsking(!asking)}
              >
                Start over
              </button>
            )}
          </header>
          {!watching && (
            <p className="note">Paused. Turn Live edits on to list new changes here.</p>
          )}
          {asking ? (
            <ClearQuestion
              count={edits.length}
              onClear={() => {
                setAsking(false);
                forgetEdits();
                panel.current?.focus();
              }}
              onCancel={cancel}
            />
          ) : (
            !inReview && <ReviewButton edits={edits} />
          )}
          <EditList edits={edits} />
        </>
      )}
    </section>
  );
}

function Total({ edits }: { edits: RecentEdit[] }) {
  const counts = useActivity((s) => s.counts);
  const seen = useActivity((s) => s.seen);
  const changed = edits.filter((e) => isChanged(e, counts.get(e.id)));
  const total = { added: 0, removed: 0 };
  let counted = false;
  for (const { id } of changed) {
    const count = counts.get(id);
    if (!count) continue;
    counted = true;
    total.added += count.added;
    total.removed += count.removed;
  }
  return (
    <>
      <h2 className="total">
        {changed.length === 0
          ? 'No files changed'
          : `${countOf(changed.length, 'file')} changed${counted ? ', ' : ''}`}
        {counted && <LineCount {...total} />}
      </h2>
      {seen > edits.length && (
        <p className="cut">
          Only the last {edits.length} of {seen.toLocaleString('en')} edited files are listed and
          counted.
        </p>
      )}
    </>
  );
}

/** One more step, in place, so that a stray click can't clear what was not looked at yet. */
function ClearQuestion({
  count,
  onClear,
  onCancel,
}: {
  count: number;
  onClear: () => void;
  onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);

  return (
    <div className="question" role="group" aria-labelledby="clear-question">
      <p id="clear-question">
        Clear {count === 1 ? 'this file' : `these ${count} files`} from the list? New edits are then
        compared with the latest commit.
      </p>
      <button ref={cancel} onClick={onCancel}>
        Keep
      </button>
      <button onClick={onClear}>Clear</button>
    </div>
  );
}

/** Starts a review, goes on with one, or says that nothing is left to review. */
function ReviewButton({ edits }: { edits: RecentEdit[] }) {
  const counts = useActivity((s) => s.counts);
  const files = useReview((s) => s.files);
  const index = useReview((s) => s.index);
  const seen = useReview((s) => s.seen);
  const changed = edits.filter((e) => isChanged(e, counts.get(e.id)));
  const left = changed.filter((e) => !isSeen(seen, e)).length;

  if (files.length === 0 && changed.length === 0) return null;
  if (files.length === 0 && left === 0) return <p className="note">Everything is reviewed.</p>;
  return (
    <p className="review">
      <button
        title={
          files.length > 0
            ? 'Go on from the file you were at'
            : 'Go through the changed files, one by one'
        }
        onClick={startReview}
      >
        {files.length > 0
          ? `Continue review, ${index + 1} of ${files.length}`
          : left < changed.length
            ? `Review ${left} more`
            : 'Review changes'}
      </button>
    </p>
  );
}

function EditList({ edits }: { edits: RecentEdit[] }) {
  const now = useNow(edits);
  const counts = useActivity((s) => s.counts);
  const underReview = useReview(reviewed);
  const inReview = useReview((s) => s.open);
  const files = useReview((s) => s.files);
  const seen = useReview((s) => s.seen);

  let shown = edits;
  if (inReview) {
    // In the order of the review, so the marked row moves down one by one.
    const place = new Map(files.map((id, i) => [id, i]));
    const at = (e: RecentEdit) => place.get(e.id) ?? files.length;
    shown = [...edits].sort((a, b) => at(a) - at(b));
  }

  return (
    <ul>
      {shown.map((edit) => {
        const count = counts.get(edit.id);
        const hasChanged = isChanged(edit, count);
        return (
          <EditRow
            key={edit.id}
            id={edit.id}
            age={shortAge(edit.at, now)}
            says={SAYS[outcomeOf(edit, count)]}
            added={hasChanged ? count?.added : undefined}
            removed={hasChanged ? count?.removed : undefined}
            unchanged={!hasChanged}
            seen={isSeen(seen, edit)}
            current={edit.id === underReview}
          />
        );
      })}
    </ul>
  );
}

interface EditRowProps {
  id: string;
  age: string;
  /** What happened to it, up to the name of its folder. */
  says: string;
  added?: number;
  removed?: number;
  unchanged?: boolean;
  /** It was looked at in a review. */
  seen?: boolean;
  /** It is the file under review. */
  current?: boolean;
}

/** Plain props only, so the clock redraws just the rows whose age reads differently. */
const EditRow = memo(function EditRow({
  id,
  age,
  says,
  added,
  removed,
  unchanged = false,
  seen = false,
  current = false,
}: EditRowProps) {
  const row = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  return (
    <li ref={row} className={unchanged ? 'unchanged' : undefined}>
      <button onClick={() => showFile(id)} title={id} aria-current={current || undefined}>
        <span>{baseName(id)}</span>
        <span className="age">
          {seen && (
            <>
              <span aria-hidden="true">✓ </span>
              <span className="unseen">Reviewed. </span>
            </>
          )}
          {age}
        </span>
        <span className="what">
          {says} {baseName(parentPath(id))}
        </span>
        {added !== undefined && removed !== undefined && (
          <LineCount added={added} removed={removed} />
        )}
      </button>
    </li>
  );
});

/** Reads out a summary now and then. Every single edit would never stop talking. */
function Announcer({ edits }: { edits: RecentEdit[] }) {
  const [text, setText] = useState('');
  const latest = useRef(edits);
  const saidSeq = useRef(0);

  useEffect(() => {
    latest.current = edits;
  }, [edits]);

  const active = edits.length > 0;
  useEffect(() => {
    if (!active) {
      setText('');
      return;
    }
    function say() {
      const fresh = latest.current.filter((e) => e.seq > saidSeq.current);
      if (fresh.length === 0) return;
      saidSeq.current = fresh[0].seq;
      const files = countOf(fresh.length, 'file');
      setText(
        `${isReplay ? 'Sample replay: ' : ''}${files} changed, last ${baseName(fresh[0].id)}.`
      );
    }
    say();
    const id = setInterval(say, ANNOUNCE_EVERY_MS);
    return () => clearInterval(id);
  }, [active]);

  return (
    <p className="unseen" role="status">
      {text}
    </p>
  );
}

const SETTLE_MS = 400;

function isAllSeen(): boolean {
  const { edits, counts } = useActivity.getState();
  const { files, seen } = useReview.getState();
  const left = edits.some((e) => isChanged(e, counts.get(e.id)) && !isSeen(seen, e));
  return edits.length > 0 && files.length === 0 && !left;
}

/** Says which file a review has come to. The panel itself changes too much to be read out. */
function ReviewAnnouncer() {
  const file = useReview(reviewed);
  const index = useReview((s) => s.index);
  const [text, setText] = useState('');

  useEffect(() => {
    if (!file) {
      // Silent when it was only closed halfway.
      setText((said) => (said && isAllSeen() ? 'The review is done. Everything is reviewed.' : ''));
      return;
    }
    // Only the file someone stops at, not every one that is passed on the way.
    const id = setTimeout(() => {
      const { files } = useReview.getState();
      const count = useActivity.getState().counts.get(file);
      const lines = count ? ` ${sayLines(count.added, count.removed)}.` : '';
      const place = `${baseName(file)} in ${baseName(parentPath(file))}`;
      const last = index === files.length - 1 ? ' This is the last file.' : '';
      setText(`${index + 1} of ${files.length}: ${place}.${lines}${last}`);
    }, SETTLE_MS);
    return () => clearTimeout(id);
  }, [file, index]);

  return (
    <p className="unseen" role="status">
      {text}
    </p>
  );
}

/** Footer switches: live edits, and Follow while they are on. */
export function LiveToggles() {
  const watching = useActivity((s) => s.watching);
  const following = useActivity((s) => s.following);
  const available = useAtlasStore((s) => canWatch(s.breadcrumbs[0]?.root ?? s.currentRoot));
  if (!available) return null;

  return (
    <>
      {watching && (
        <button aria-pressed={following} onClick={() => setFollowing(!following)}>
          Follow {following ? 'on' : 'off'}
        </button>
      )}
      {isReplay ? (
        <button className="replay" onClick={() => setWatching(!watching)}>
          {watching ? 'Stop the replay' : 'Replay sample edits'}
        </button>
      ) : (
        <button aria-pressed={watching} onClick={() => setWatching(!watching)}>
          Live edits {watching ? 'on' : 'off'}
        </button>
      )}
    </>
  );
}
