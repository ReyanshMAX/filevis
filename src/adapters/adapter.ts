import type { AdapterResult, Node } from '../state/types';

/** What the detail panel shows for a file. */
export type NodePreview =
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'image'; dataUrl: string }
  | { kind: 'none'; reason: string };

/** One change to a file under the opened folder. Mirrors `FileEdit` in `src-tauri/src/watch.rs`. */
export interface FileEdit {
  /** Same form as the node's id, so it can be compared directly. */
  id: string;
  kind: 'created' | 'modified' | 'removed';
  /** Unix milliseconds. */
  at: number;
}

export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  /** Line number before the change. Null on added lines. */
  before: number | null;
  /** Line number after the change. Null on removed lines. */
  after: number | null;
  text: string;
}

/** What changed in a file since the baseline. Mirrors `FileDiff` in `src-tauri/src/diff.rs`. */
export type FileDiff =
  | {
      kind: 'diff';
      /** Changed places in order, each with a few unchanged lines around it. */
      hunks: DiffLine[][];
      added: number;
      removed: number;
      /** The diff was cut short. `added` and `removed` still count everything. */
      truncated: boolean;
      /** Short id of the commit it is compared with. */
      base: string;
    }
  /** `reason` is shown as is. Also used when nothing changed. */
  | { kind: 'none'; reason: string };

export interface ChangeCount {
  added: number;
  removed: number;
}

/**
 * Data source for the scene. Mirrors the Rust `Adapter` trait.
 *
 * Contract:
 * - `listChildren` returns only the children, never the parent. The engine draws an edge
 *   from the open node to each. Huge folders may be cut short; `total` is the real count.
 * - `metadata.size` is bytes, `metadata.modified` is unix seconds,
 *   `metadata.child_count` is set on folders.
 * - Methods reject with a human-readable message; the UI shows it as is.
 */
export interface Adapter {
  readonly kind: 'tauri' | 'sample';
  root(): Promise<Node>;
  listChildren(parentId: string): Promise<AdapterResult>;
  preview(id: string): Promise<NodePreview>;
  /**
   * What changed in a file since watching started. The baseline stays the same when the
   * file is committed. Works for deleted files too.
   */
  diff(id: string): Promise<FileDiff>;
  /** Lines added and removed per file, in the order asked. Null where there is no diff. */
  changeCounts(ids: string[]): Promise<(ChangeCount | null)[]>;
  /**
   * Report file changes anywhere under `rootId` until the returned function is called.
   * Only one watch is active: starting another ends the previous one. Changes arrive in
   * small batches, oldest first, at most one per file in each.
   *
   * With `keepBaseline`, diffs go on comparing with what they were compared with before,
   * if anything. Otherwise they start over from now. Stopping a watch does not change that.
   */
  watchEdits(
    rootId: string,
    onEdits: (edits: FileEdit[]) => void,
    keepBaseline: boolean
  ): Promise<() => void>;
}
