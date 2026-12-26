import { useEffect, useRef, useState } from 'react';
import { adapter } from '../adapters';
import { canWatch, setFollowing, setWatching, stopFollowing, useActivity } from '../state/activity';
import type { RecentEdit } from '../state/activity';
import { focusNode, untilIdle } from '../state/navigation';
import { baseName, parentPath } from '../state/paths';
import { nodeOf, reachFolder } from '../state/search-index';
import { useAtlasStore } from '../state/store';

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

async function show(edit: RecentEdit): Promise<void> {
  stopFollowing();
  await reachFolder(parentPath(edit.id));
  // Follow may be in the middle of a move.
  await untilIdle();
  const store = useAtlasStore.getState();
  // A deleted file has nothing to show, but the folder it was in may.
  const node = nodeOf(edit.id) ?? nodeOf(parentPath(edit.id));
  if (!node) store.notify(`Can't find the folder of ${baseName(edit.id)} any more.`);
  else if (node.id !== store.currentRoot?.id) await focusNode(node);
  if (node && edit.kind === 'removed') store.notify(`${baseName(edit.id)} was deleted.`);
}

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
          <h2>{isReplay ? 'Replay of sample edits' : 'Recent edits'}</h2>
          <ul>
            {edits.slice(0, SHOWN).map((edit) => (
              <li key={edit.id}>
                <button onClick={() => void show(edit)} title={edit.id}>
                  <span>{baseName(edit.id)}</span>
                  <span className="age">{shortAge(edit.at, now)}</span>
                  <span className="what">
                    {VERB[edit.kind]} in {baseName(parentPath(edit.id))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Announcer edits={edits} />
    </>
  );
}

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
      const count = fresh.length === 1 ? '1 file' : `${fresh.length} files`;
      setText(
        `${isReplay ? 'Sample replay: ' : ''}${count} changed, last ${baseName(fresh[0].id)}.`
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
