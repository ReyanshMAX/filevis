/**
 * A pretend desktop backend for a browser page, so the desktop UI can be checked without
 * building the app. Used by run-check.mjs with DESKTOP=1, or with page.addInitScript.
 *
 * window.__desk:
 *   files      Map of path to { size, modified, text }. Folders follow from the paths.
 *   edit(path, kind, text)   change a file and report it: 'created', 'modified' or 'removed'
 *   diffs      Map of path to a FileDiff, for files that should have one
 *   picks      what the folder picker returns next. Null means cancelled
 *   calls      every command received, as [name, args]
 */
(() => {
  window.isTauri = true;
  const ROOT = '/home/dev/lamp';
  const HOME = '/home/dev';
  const now = Math.floor(Date.now() / 1000);
  const files = new Map();
  const put = (path, text, age = 86_400) =>
    files.set(path, { text, size: text.length, modified: Math.floor(Date.now() / 1000) - age });

  [
    ['README.md', '# Lamp\n\nA desk lamp that follows the sun.\n', 40],
    ['package.json', '{ "name": "lamp" }\n', 9],
    ['src/main.ts', "import { dim } from './light/dim';\n\ndim(0.4);\n", 0.1],
    ['src/settings.ts', 'export const STEP = 0.05;\n', 3],
    ['src/light/dim.ts', 'export function dim(level: number) {\n  return level;\n}\n', 0.2],
    ['src/light/colour.ts', "export const WARM = '#ffd9a0';\n", 20],
    ['src/light/curve.ts', 'export const curve = (x: number) => x * x;\n', 60],
    ['src/ui/panel.ts', 'export const panel = 1;\n', 5],
    ['src/ui/button.ts', 'export const button = 1;\n', 30],
    ['tests/dim.test.ts', "import { dim } from '../src/light/dim';\n", 2],
    ['tests/colour.test.ts', "import { WARM } from '../src/light/colour';\n", 25],
    ['docs/wiring.md', '# Wiring\n', 80],
    ['docs/parts.md', '# Parts\n', 90],
  ].forEach(([path, text, days]) => put(`${ROOT}/${path}`, text, days * 86_400));
  for (let i = 1; i <= 24; i++) put(`${ROOT}/assets/icon-${i}.svg`, '<svg/>', i * 86_400);
  put(`${HOME}/notes/today.md`, 'Buy solder.\n');

  const parent = (path) => path.slice(0, path.lastIndexOf('/')) || '/';
  const inside = (dir) => [...files.keys()].filter((p) => p.startsWith(`${dir}/`));
  const isDir = (path) => !files.has(path) && inside(path).length > 0;
  const childrenOf = (dir) => [
    ...new Set(inside(dir).map((p) => `${dir}/${p.slice(dir.length + 1).split('/')[0]}`)),
  ];
  const node = (path) => {
    const file = files.get(path);
    return {
      id: path,
      parent_id: path === root ? null : parent(path),
      node_type: file ? 'file' : 'folder',
      label: path.split('/').pop(),
      metadata: file
        ? { size: file.size, modified: file.modified }
        : {
            size: 4096,
            modified: Math.max(0, ...inside(path).map((p) => files.get(p).modified)) || now,
            child_count: childrenOf(path).length,
          },
    };
  };

  let root = ROOT;
  let nextId = 1;
  let watch = null;
  const callbacks = new Map();
  const desk = (window.__desk = { files, diffs: new Map(), picks: ROOT, calls: [], ROOT, HOME });

  desk.edit = (path, kind, text = `${Date.now()}\n`) => {
    const id = path.startsWith('/') ? path : `${ROOT}/${path}`;
    if (kind === 'removed') files.delete(id);
    else put(id, text, 0);
    if (watch && id.startsWith(`${watch.root}/`)) {
      callbacks.get(watch.channel)?.({ index: watch.sent++, message: [{ id, kind, at: Date.now() }] });
    }
    return id;
  };

  const commands = {
    set_adapter({ config }) {
      const path = config.path || HOME;
      if (!isDir(path)) throw `Not found: ${path}`;
      root = path;
    },
    adapter_root: () => node(root),
    adapter_get_node: ({ id }) => node(id),
    adapter_list_children({ parentId }) {
      if (!isDir(parentId)) throw `Not found: ${parentId}`;
      const nodes = childrenOf(parentId).map(node);
      nodes.sort(
        (a, b) =>
          Number(b.node_type === 'folder') - Number(a.node_type === 'folder') ||
          a.label.localeCompare(b.label)
      );
      return { nodes, total: nodes.length };
    },
    adapter_preview({ id }) {
      const file = files.get(id);
      if (!file) return { kind: 'none', reason: 'This is a folder.' };
      return { kind: 'text', text: file.text, truncated: false };
    },
    diff_file: ({ id }) =>
      desk.diffs.get(id) ?? { kind: 'none', reason: 'Nothing changed since watching started.' },
    diff_counts: ({ ids }) =>
      ids.map((id) => {
        const diff = desk.diffs.get(id);
        return diff?.kind === 'diff' ? { added: diff.added, removed: diff.removed } : null;
      }),
    pick_folder: () => desk.picks,
    watch_start({ root, onEdits }) {
      watch = { id: nextId++, root, channel: onEdits.id, sent: 0 };
      return watch.id;
    },
    watch_stop({ watchId }) {
      if (watch?.id === watchId) watch = null;
    },
    open_in_app() {},
    reveal_in_folder() {},
  };

  window.__TAURI_INTERNALS__ = {
    transformCallback(callback) {
      const id = nextId++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
    async invoke(name, args = {}) {
      desk.calls.push([name, args]);
      if (!commands[name]) throw `Unknown command: ${name}`;
      return commands[name](args) ?? null;
    },
  };
})();
