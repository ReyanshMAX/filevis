import { useEffect } from 'react';
import { tauriAdapter } from '../adapters';
import { isTyping } from '../input/is-typing';
import { FILE_MANAGER } from '../state/open-externally';
import { showHelp, useShell } from '../state/shell';
import './help.css';
import { Icon } from './Icon';
import { useDialog } from './use-dialog';

type Control = [input: string | string[], does: string];

const MOUSE: Control[] = [
  ['Drag', 'Turn the scene'],
  ['Scroll', 'Zoom'],
  ['Click a folder', 'Open it'],
  ['Click a file', 'Show its details'],
  ['Click the centre, or right-click', 'Go up a level. Right-click closes an open file first'],
];

const KEYS: Control[] = [
  [['←', '→', '↑', '↓'], 'Turn the scene, or move in a list'],
  [['+', '-'], 'Zoom'],
  ['Backspace', 'Close the file, or go up a level'],
  ['Esc', 'Close the file'],
  [['/', 'Ctrl K'], 'Find a file or folder'],
  ['R', 'Reset the view'],
  ['L', 'Show or hide the outline'],
  ['H', 'Hands on or off'],
  ['M', 'Sound on or off'],
  ['?', 'Show this help'],
];

const DESKTOP_KEYS: Control[] = [
  [['N', 'P'], 'Next or previous file, while you review changes'],
  ['O', `Open the selected file in its app, or the folder in ${FILE_MANAGER}`],
  ['E', `Show it in ${FILE_MANAGER}`],
];

const HANDS: Control[] = [
  ['Close your hand and move it', 'Turn the scene'],
  ['Close it on an item, then open it', 'Open a folder, or show a file. Move away to cancel'],
  ['Close both hands, then spread', 'Open the folder between them. Zoom in where there is none'],
  ['Close both, then bring them together', 'Close the file, or go up a level'],
];

const DESKTOP_HANDS: Control[] = [['Do it again on that file', 'Open it in its app']];

/** Controls, and what size, brightness and colour mean. */
export function Help() {
  const open = useShell((s) => s.help);
  const close = () => showHelp(false);
  const dialog = useDialog(open, close);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== '?' || isTyping(e)) return;
      e.preventDefault();
      showHelp(true);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const hands = tauriAdapter ? [...HANDS.slice(0, 2), ...DESKTOP_HANDS, ...HANDS.slice(2)] : HANDS;
  return (
    <dialog
      ref={dialog}
      className="help"
      aria-labelledby="help-title"
      // The dialog itself is only hit outside its contents.
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      {open && (
        <div>
          <header>
            <h2 id="help-title">Help</h2>
            <button
              className="plain square"
              title="Key: Esc"
              aria-label="Close help"
              onClick={close}
            >
              <Icon name="close" />
            </button>
          </header>
          <div className="columns">
            <div>
              <Meaning />
              <Controls title="Mouse" controls={MOUSE} />
            </div>
            <Controls
              title="Keyboard"
              keys
              controls={tauriAdapter ? [...KEYS, ...DESKTOP_KEYS] : KEYS}
            />
          </div>
          <Controls title="Hands" controls={hands} />
        </div>
      )}
    </dialog>
  );
}

function Controls({
  title,
  controls,
  keys,
}: {
  title: string;
  controls: Control[];
  keys?: boolean;
}) {
  return (
    <section className={keys ? 'keys' : undefined}>
      <h3>{title}</h3>
      <dl>
        {controls.map(([input, does]) => (
          <div key={does}>
            <dt>{keys ? [input].flat().map((key) => <kbd key={key}>{key}</kbd>) : input}</dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Says what node-visuals.ts and edit-glow.ts draw. */
function Meaning() {
  return (
    <section>
      <h3>What you see</h3>
      <p>
        The open folder is in the centre, with everything inside it around it. Bigger means a larger
        file, or a folder with more items. Brighter means changed more recently: full on the day of
        the change, dim after about three months.
      </p>
      <ul className="colours">
        <li className="folder">Folder</li>
        <li className="file">File</li>
        <li className="edited">Edited in the last 20 seconds</li>
        <li className="selected">Selected</li>
        <li className="hovered">Under the pointer</li>
        <li className="rest">Items past the first 200</li>
      </ul>
    </section>
  );
}
