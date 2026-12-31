import { commandBus } from '../input/command-bus';
import { isFileOpen } from '../state/navigation';
import { showHelp } from '../state/shell';
import { useAtlasStore } from '../state/store';
import './scene-bar.css';

/** Buttons for moving around: up, reset, zoom and help. */
export function SceneBar() {
  const parent = useAtlasStore((s) => s.breadcrumbs[s.breadcrumbs.length - 1]?.root.label ?? null);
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
