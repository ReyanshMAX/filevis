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
   * Report file changes anywhere under `rootId` until the returned function is called.
   * Only one watch is active: starting another ends the previous one. Changes arrive in
   * small batches, oldest first, at most one per file in each.
   */
  watchEdits(rootId: string, onEdits: (edits: FileEdit[]) => void): Promise<() => void>;
}
