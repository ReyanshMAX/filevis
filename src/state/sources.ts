/** Which folder or repository was opened last, and the ones before it. Kept between runs. */
import { create } from 'zustand';

export interface Source {
  type: 'filesystem' | 'git';
  /** Empty means the home folder. */
  path: string;
}

const LAST_KEY = 'atlas:last-source';
const RECENT_KEY = 'atlas:recent-sources';
const MAX_RECENT = 5;

function isSource(value: unknown): value is Source {
  const s = value as Partial<Source> | null;
  return (s?.type === 'filesystem' || s?.type === 'git') && typeof s.path === 'string';
}

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    // Not readable. The same as nothing saved.
    return null;
  }
}

function toSource({ type, path }: Source): Source {
  return { type, path };
}

export function isSameSource(a: Source, b: Source): boolean {
  return a.type === b.type && a.path === b.path;
}

/** What to open at the start. Null before the user has chosen a folder. */
export function savedSource(): Source | null {
  const saved = read(LAST_KEY);
  if (!isSource(saved)) return null;
  // Versions without a list opened the home folder by themselves, and saved that.
  if (saved.path === '' && localStorage.getItem(RECENT_KEY) === null) return null;
  return toSource(saved);
}

/** Without a list yet, the last folder is the only one known. The home folder has its own button. */
function readRecent(): Source[] {
  const saved = read(RECENT_KEY) ?? [savedSource()];
  if (!Array.isArray(saved)) return [];
  return saved
    .filter(isSource)
    .filter((s) => s.path !== '')
    .slice(0, MAX_RECENT)
    .map(toSource);
}

/** Folders opened before, latest first. */
export const useRecent = create<{ sources: Source[] }>(() => ({ sources: readRecent() }));

function setRecent(sources: Source[]): void {
  localStorage.setItem(RECENT_KEY, JSON.stringify(sources));
  useRecent.setState({ sources });
}

/** `path` is where it really is, which can be written differently from what was asked for. */
export function rememberSource(asked: Source, path: string): void {
  const opened = { type: asked.type, path: asked.path === '' ? '' : path };
  localStorage.setItem(LAST_KEY, JSON.stringify(opened));
  const { sources } = useRecent.getState();
  if (opened.path === '') {
    // Saves the list even if it is empty: this home folder was asked for.
    setRecent(sources);
    return;
  }
  const others = sources.filter((s) => !isSameSource(s, opened) && !isSameSource(s, asked));
  setRecent([opened, ...others].slice(0, MAX_RECENT));
}

/** Take a source off the list. If it was the last one opened, the next run asks again. */
export function forgetSource(source: Source): void {
  const last = savedSource();
  if (last && isSameSource(last, source)) localStorage.removeItem(LAST_KEY);
  setRecent(useRecent.getState().sources.filter((s) => !isSameSource(s, source)));
}
