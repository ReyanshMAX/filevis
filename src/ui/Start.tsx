import { useState } from 'react';
import { tauriAdapter } from '../adapters';
import { loadFromStart } from '../state/navigation';
import { baseName } from '../state/paths';
import { hideStart, showStart, useShell } from '../state/shell';
import type { Problem } from '../state/shell';
import { forgetSource, isSameSource, useRecent } from '../state/sources';
import type { Source } from '../state/sources';
import { useAtlasStore } from '../state/store';
import { SourcePicker } from './SourcePicker';
import './start.css';
import { useDialog } from './use-dialog';

const nameOf = (source: Source) => baseName(source.path) || source.path;

/** What Atlas is for, and which folder to open. Desktop only. */
export function Start() {
  const open = useShell((s) => s.start);
  const hasScene = useAtlasStore((s) => s.currentRoot !== null);
  // With nothing open there is nothing to go back to.
  const close = () => {
    if (hasScene) hideStart();
  };
  const dialog = useDialog(open, close);

  return (
    <dialog
      ref={dialog}
      className={hasScene ? 'start' : 'start first'}
      aria-labelledby="start-title"
      aria-describedby="start-purpose"
    >
      {open && <Choices close={hasScene ? close : null} />}
    </dialog>
  );
}

function Choices({ close }: { close: (() => void) | null }) {
  const problem = useShell((s) => s.problem);
  const loading = useAtlasStore((s) => s.status === 'loading');
  const recent = useRecent((s) => s.sources);
  const [picking, setPicking] = useState(false);
  const [typing, setTyping] = useState(false);
  const failed = problem?.source ?? null;
  const inList = failed !== null && recent.some((s) => isSameSource(s, failed));

  async function pick() {
    if (!tauriAdapter || picking) return;
    setPicking(true);
    try {
      const path = await tauriAdapter.pickFolder();
      if (path !== null) await loadFromStart({ type: 'filesystem', path });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      showStart({ source: null, reason });
    } finally {
      setPicking(false);
    }
  }

  return (
    <>
      <h2 id="start-title">Atlas</h2>
      <p id="start-purpose" className="purpose">
        Leave Atlas open while a coding agent works, see where it is working, then review what it
        changed.
      </p>
      {/* The first control gets the focus. */}
      <button className="choose" onClick={() => void pick()}>
        Choose a project folder
      </button>

      {recent.length > 0 && (
        <section aria-labelledby="start-recent">
          <h3 id="start-recent">Recent folders</h3>
          <ul>
            {recent.map((source) => (
              <li key={`${source.type} ${source.path}`}>
                <button title={source.path} onClick={() => void loadFromStart(source)}>
                  <span>
                    {nameOf(source)}
                    {source.type === 'git' && <small> Git history</small>}
                  </span>
                  <span className="where">{source.path}</span>
                </button>
                {problem && failed && isSameSource(failed, source) && (
                  <Failure problem={problem}>
                    <button onClick={() => forget(source)}>Remove from this list</button>
                  </Failure>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="others">
        <button onClick={() => void loadFromStart({ type: 'filesystem', path: '' })}>
          Look around my home folder
        </button>
        <button aria-expanded={typing} onClick={() => setTyping((t) => !t)}>
          Type a path
        </button>
      </div>
      {typing && <SourcePicker />}
      {problem && !inList && <Failure problem={problem} />}
      <p className="busy" role="status">
        {loading && 'Reading files…'}
      </p>

      {close && (
        <button className="close" onClick={close} aria-label="Back to the open folder">
          ×
        </button>
      )}
    </>
  );
}

function forget(source: Source) {
  forgetSource(source);
  useShell.setState({ problem: null });
}

function Failure({ problem, children }: { problem: Problem; children?: React.ReactNode }) {
  const { source, reason } = problem;
  const what = source ? nameOf(source) || 'your home folder' : 'the folder picker';
  return (
    <div className="failure" role="alert">
      <p>
        Couldn’t open {what}. {reason}
      </p>
      {children}
    </div>
  );
}
