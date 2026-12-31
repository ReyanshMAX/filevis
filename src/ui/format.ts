export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['kB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function formatAge(unixSeconds: number): string {
  const s = Math.max(0, Date.now() / 1000 - unixSeconds);
  const fmt = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (s < 3600) return fmt.format(-Math.round(s / 60), 'minute');
  if (s < 86_400) return fmt.format(-Math.round(s / 3600), 'hour');
  if (s < 86_400 * 60) return fmt.format(-Math.round(s / 86_400), 'day');
  return new Date(unixSeconds * 1000).toLocaleDateString('en', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/** "1 file", "8 files", "1,200 lines". */
export function countOf(n: number, thing: string): string {
  return `${n.toLocaleString('en')} ${thing}${n === 1 ? '' : 's'}`;
}

/** What "+12 −3" means, in words. */
export function sayLines(added: number, removed: number): string {
  return `${countOf(added, 'line')} added, ${removed.toLocaleString('en')} removed`;
}
