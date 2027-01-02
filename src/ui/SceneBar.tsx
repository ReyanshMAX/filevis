import { commandBus } from '../input/command-bus';
import { isFileOpen } from '../state/navigation';
import { useAtlasStore } from '../state/store';
import { Icon } from './Icon';
import './scene-bar.css';

/** Buttons for moving around: up, zoom and reset. They keep their place whatever the first says. */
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
    <div className="bar scene-bar" role="group" aria-label="Move around">
      <button
        className="plain back"
        title={`${back} (key: Backspace)`}
        // Not `disabled`: it would lose the focus on reaching the top, and the keys with it.
        aria-disabled={stuck}
        onClick={() => !stuck && commandBus.emit({ type: 'back' })}
      >
        <Icon name={file ? 'close' : 'up'} />
        <span>{back}</span>
      </button>
      <button
        className="plain square"
        title="Zoom out (key: -)"
        aria-label="Zoom out"
        onClick={() => commandBus.emit({ type: 'zoom', delta: -1 })}
      >
        <Icon name="minus" />
      </button>
      <button
        className="plain square"
        title="Zoom in (key: +)"
        aria-label="Zoom in"
        onClick={() => commandBus.emit({ type: 'zoom', delta: 1 })}
      >
        <Icon name="plus" />
      </button>
      <button
        className="plain square"
        title="Reset view (key: R)"
        aria-label="Reset view"
        onClick={() => commandBus.emit({ type: 'reset_view' })}
      >
        <Icon name="reset" />
      </button>
    </div>
  );
}
