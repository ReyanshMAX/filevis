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
import { reviewed, showFile, startReview, useReview } from '../state/review';
import { useAtlasStore } from '../state/store';
import { LineCount } from './Diff';
import { countOf, sayLines } from './format';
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

/** The files edited last. Hidden until there are any. */
export function Activity() {
  const edits = useActivity((s) => s.edits);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    setNow(Date.now());
    if (edits.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [edits]);

  return (
    <>
      {edits.length > 0 && (
        <section className="activity" aria-label="Recent edits">
          {isReplay ? <Replay edits={edits} now={now} /> : <Recap edits={edits} now={now} />}
        </section>
      )}
      <Announcer edits={edits} />
      <ReviewAnnouncer />
    </>
  );
}

function Replay({ edits, now }: { edits: RecentEdit[]; now: number }) {
  return (
    <>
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
    </>
  );
}

/** Everything that changed, with the way into the review. */
function Recap({ edits, now }: { edits: RecentEdit[]; now: number }) {
  const counts = useActivity((s) => s.counts);
  const seen = useActivity((s) => s.seen);
  const underReview = useReview(reviewed);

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
      <h2>Recent edits</h2>
      <p className="total">
        {changed.length === 0
          ? 'No files changed'
          : `${countOf(changed.length, 'file')} changed${counted ? ', ' : ''}`}
        {counted && <LineCount {...total} />}
      </p>
      {seen > edits.length && (
        <p className="cut">
          Only the last {edits.length} of {seen.toLocaleString('en')} edited files are listed and
          counted.
        </p>
      )}
      {changed.length > 0 && (
        <p className="review">
          <button
            title="Go through every changed file, starting with the first"
            onClick={startReview}
          >
            Review changes
          </button>
        </p>
      )}
      <ul>
        {edits.map((edit) => {
          const count = counts.get(edit.id);
          const outcome = outcomeOf(edit, count);
          const hasChanged = isChanged(edit, count);
          return (
            <EditRow
              key={edit.id}
              id={edit.id}
              age={shortAge(edit.at, now)}
              says={SAYS[outcome]}
              added={hasChanged ? count?.added : undefined}
              removed={hasChanged ? count?.removed : undefined}
              unchanged={!hasChanged}
              current={edit.id === underReview}
            />
          );
        })}
      </ul>
    </>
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
        <span className="age">{age}</span>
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

/** Says which file a review has come to. The panel itself changes too much to be read out. */
function ReviewAnnouncer() {
  const file = useReview(reviewed);
  const index = useReview((s) => s.index);
  const atEnd = useReview((s) => s.atEnd);
  const [text, setText] = useState('');

  useEffect(() => {
    if (!file) {
      setText('');
      return;
    }
    // Only the file someone stops at, not every one that is passed on the way.
    const id = setTimeout(() => {
      const { files } = useReview.getState();
      const count = useActivity.getState().counts.get(file);
      const lines = count ? ` ${sayLines(count.added, count.removed)}.` : '';
      const place = `${baseName(file)} in ${baseName(parentPath(file))}`;
      setText(
        atEnd ? 'That was the last file.' : `${index + 1} of ${files.length}: ${place}.${lines}`
      );
    }, SETTLE_MS);
    return () => clearTimeout(id);
  }, [file, index, atEnd]);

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
