/** Node ids of real and sample files are paths. Both separators are accepted: ids are the OS's own. */

function lastSeparator(id: string): number {
  return Math.max(id.lastIndexOf('/'), id.lastIndexOf('\\'));
}

export function baseName(id: string): string {
  return id.slice(lastSeparator(id) + 1) || id;
}

/** The folder holding `id`, or `id` itself when it is already the outermost one. */
export function parentPath(id: string): string {
  const cut = lastSeparator(id);
  if (cut < 0) return id;
  const parent = id.slice(0, cut);
  // The top of a drive or a share keeps its separator: / and C:\ and \\server\share\
  const isTop = parent === '' || parent.endsWith(':') || /^\\\\[^\\]+\\[^\\]+$/.test(parent);
  return isTop ? id.slice(0, cut + 1) : parent;
}

/** True when `id` is somewhere below `folder`. */
export function isInside(id: string, folder: string): boolean {
  if (id.length <= folder.length || !id.startsWith(folder)) return false;
  return /[/\\]$/.test(folder) || /[/\\]/.test(id[folder.length]);
}
