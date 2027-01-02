import { stopFollowing } from '../state/activity';
import { goTo } from '../state/navigation';
import { FILE_MANAGER, isOpenable, openInApp } from '../state/open-externally';
import { useAtlasStore } from '../state/store';
import { Icon } from './Icon';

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
              <button
                onClick={() => {
                  stopFollowing();
                  goTo(i);
                }}
              >
                {c.root.label}
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="heading">
        <h1>{root.label}</h1>
        {isOpenable(root) && (
          <button
            className="plain square"
            title={`Open in ${FILE_MANAGER}`}
            aria-label={`Open in ${FILE_MANAGER}`}
            onClick={() => void openInApp(root)}
          >
            <Icon name="folder" />
          </button>
        )}
      </div>
      <p>
        {total === 0 ? 'Empty' : total === 1 ? '1 item' : `${total.toLocaleString('en')} items`}
      </p>
    </nav>
  );
}
