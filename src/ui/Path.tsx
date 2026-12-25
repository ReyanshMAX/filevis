import { goTo } from '../state/navigation';
import { useAtlasStore } from '../state/store';

/** Where you are: ancestors on one line, the open folder below them. */
export function Path() {
  const root = useAtlasStore((s) => s.currentRoot);
  const crumbs = useAtlasStore((s) => s.breadcrumbs);
  const total = useAtlasStore((s) => s.levelTotal);
  if (!root) return null;

  return (
    <nav className="path" aria-label="Location">
      {crumbs.length > 0 && (
        <ol>
          {crumbs.map((c, i) => (
            <li key={c.root.id}>
              <button onClick={() => goTo(i)}>{c.root.label}</button>
            </li>
          ))}
        </ol>
      )}
      <h1>{root.label}</h1>
      <p>
        {total === 0 ? 'Empty' : total === 1 ? '1 item' : `${total.toLocaleString('en')} items`}
      </p>
    </nav>
  );
}
