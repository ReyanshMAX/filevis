import type { AdapterResult, Node } from '../state/types';

/** What the detail panel shows for a file. */
export type NodePreview =
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'image'; dataUrl: string }
  | { kind: 'none'; reason: string };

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
}
