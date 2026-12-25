import { invoke } from '@tauri-apps/api/core';
import type { AdapterResult, Node } from '../state/types';
import type { Adapter, NodePreview } from './adapter';

/** Real files and git history, through the Rust backend. */
export class TauriAdapter implements Adapter {
  readonly kind = 'tauri';

  root(): Promise<Node> {
    return invoke<Node>('adapter_root');
  }

  listChildren(parentId: string): Promise<AdapterResult> {
    return invoke<AdapterResult>('adapter_list_children', { parentId });
  }

  preview(id: string): Promise<NodePreview> {
    return invoke<NodePreview>('adapter_preview', { id });
  }

  /** Point the backend at a folder or repository. An empty path means the home folder. */
  open(source: 'filesystem' | 'git', path: string): Promise<void> {
    return invoke<void>('set_adapter', { name: source, config: { path } });
  }
}
