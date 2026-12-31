import { commandBus } from '../input/command-bus';
import { isFileOpen } from '../state/navigation';
import { showHelp } from '../state/shell';
import { useAtlasStore } from '../state/store';
import './scene-bar.css';

/** Buttons for moving around: up, reset, zoom and help. */
export function SceneBar() {
  // Where the next press leads, also while the view is still on its way: out of a folder
  // that is just opening, or one above the last level asked for.
  const parent = useAtlasStore((s) =>
    s.phase === 'charging'
      ? s.currentRoot?.label
      : s.breadcrumbs[(s.climbTo ?? s.breadcrumbs.length) - 1]?.root.label
  );
  // Back closes the file panel before it goes up.
  const file = useAtlasStore((s) => (isFileOpen(s) ? s.detailNode?.label : null));
  const back = file ? `Close ${file}` : parent ? `Up to ${parent}` : 'Up';
  const stuck = !file && !parent;

  return (
    <div className="scene-bar" role="group" aria-label="Move around">
      <button
        className="back"
        title={`${back} (key: Backspace)`}
        // Not `disabled`: it would lose the focus on reaching the top, and the keys with it.
        aria-disabled={stuck}
        onClick={() => !stuck && commandBus.emit({ type: 'back' })}
      >
        {back}
      </button>
      <button title="Key: R" onClick={() => commandBus.emit({ type: 'reset_view' })}>
        Reset view
      </button>
      <button
        className="glyph"
        title="Zoom out (key: -)"
        aria-label="Zoom out"
        onClick={() => commandBus.emit({ type: 'zoom', delta: -1 })}
      >
        −
      </button>
      <button
        className="glyph"
        title="Zoom in (key: +)"
        aria-label="Zoom in"
        onClick={() => commandBus.emit({ type: 'zoom', delta: 1 })}
      >
        +
      </button>
      <button title="Key: ?" aria-haspopup="dialog" onClick={() => showHelp(true)}>
        Help
      </button>
    </div>
  );
}
