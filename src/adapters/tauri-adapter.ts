import { Channel, invoke } from '@tauri-apps/api/core';
import type { AdapterResult, Node } from '../state/types';
import type { Adapter, FileEdit, NodePreview } from './adapter';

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

  async watchEdits(rootId: string, onEdits: (edits: FileEdit[]) => void): Promise<() => void> {
    const channel = new Channel<FileEdit[]>();
    channel.onmessage = onEdits;
    const watchId = await invoke<number>('watch_start', { root: rootId, onEdits: channel });
    return () => {
      channel.onmessage = () => {};
      void invoke('watch_stop', { watchId });
    };
  }

  /** Open a file in its default app, or a folder in the file manager. */
  openInApp(id: string): Promise<void> {
    return invoke<void>('open_in_app', { id });
  }

  /** Show a file or folder selected inside its parent in the file manager. */
  reveal(id: string): Promise<void> {
    return invoke<void>('reveal_in_folder', { id });
  }

  /** Point the backend at a folder or repository. An empty path means the home folder. */
  open(source: 'filesystem' | 'git', path: string): Promise<void> {
    return invoke<void>('set_adapter', { name: source, config: { path } });
  }
}
