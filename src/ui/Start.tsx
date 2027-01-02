import { useState } from 'react';
import { tauriAdapter } from '../adapters';
import { loadFromStart } from '../state/navigation';
import { baseName } from '../state/paths';
import { hideStart, showStart, useShell } from '../state/shell';
import type { Problem } from '../state/shell';
import { forgetSource, isSameSource, useRecent } from '../state/sources';
import type { Source } from '../state/sources';
import { useAtlasStore } from '../state/store';
import { Icon } from './Icon';
import { PathText } from './PathText';
import { SourcePicker } from './SourcePicker';
import { StartPicture } from './StartPicture';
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
      aria-describedby={hasScene ? undefined : 'start-purpose'}
    >
      {open && (hasScene ? <Change close={close} /> : <Welcome />)}
    </dialog>
  );
}

/** Nothing is open yet: what Atlas is for, and what its colours mean. */
function Welcome() {
  return (
    <div className="welcome">
      <div>
        <h2 id="start-title">Atlas</h2>
        <p id="start-purpose" className="purpose">
          See where a coding agent is working in your project, then review what it changed
        </p>
        {/* The first control gets the focus. */}
        <ChooseButton primary />
        <Recent />
        <Others />
      </div>
      <StartPicture />
    </div>
  );
}

/** Something is open. Most often the next folder is one from before, so those come first. */
function Change({ close }: { close: () => void }) {
  return (
    <>
      <header>
        <h2 id="start-title">Change folder</h2>
        <button
          className="plain square"
          title="Key: Esc"
          aria-label="Back to the open folder"
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </header>
      <Recent />
      <Others>
        <ChooseButton />
      </Others>
    </>
  );
}

/** The system's own folder picker. */
function ChooseButton({ primary = false }: { primary?: boolean }) {
  const [picking, setPicking] = useState(false);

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
    <button className={primary ? 'primary' : undefined} onClick={() => void pick()}>
      Choose a project folder
    </button>
  );
}

function Recent() {
  const problem = useShell((s) => s.problem);
  const recent = useRecent((s) => s.sources);
  const openId = useAtlasStore((s) => (s.breadcrumbs[0]?.root ?? s.currentRoot)?.id);
  const failed = problem?.source ?? null;
  if (recent.length === 0) return null;

  return (
    <section aria-labelledby="start-recent">
      <h3 id="start-recent">Recent folders</h3>
      <ul>
        {recent.map((source) => (
          <li key={`${source.type} ${source.path}`}>
            <button title={source.path} onClick={() => void loadFromStart(source)}>
              <span className="name">{nameOf(source)}</span>
              {source.type === 'git' && <small>Git history</small>}
              {source.type === 'filesystem' && source.path === openId && <small>Open now</small>}
              <span className="where">
                <PathText path={source.path} />
              </span>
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
  );
}

/** The other ways in, and what came of the last try. */
function Others({ children }: { children?: React.ReactNode }) {
  const problem = useShell((s) => s.problem);
  const loading = useAtlasStore((s) => s.status === 'loading');
  const recent = useRecent((s) => s.sources);
  const [typing, setTyping] = useState(false);
  const failed = problem?.source ?? null;
  const inList = failed !== null && recent.some((s) => isSameSource(s, failed));

  return (
    <>
      <div className="others">
        {children}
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
