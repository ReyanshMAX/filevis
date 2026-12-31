import { Channel, invoke } from '@tauri-apps/api/core';
import type { AdapterResult, Node } from '../state/types';
import type { Adapter, ChangeCount, FileDiff, FileEdit, NodePreview } from './adapter';

/** A folder or repository that was opened and listed, but is not on screen yet. */
export interface Opened {
  level: { root: Node } & AdapterResult;
  /** Call it when `level` goes on screen. Until then, everything asked is about the old one. */
  show: () => void;
}

/** Real files and git history, through the Rust backend. */
export class TauriAdapter implements Adapter {
  readonly kind = 'tauri';
  /** The backend's number for what is on screen. Every command names it. */
  private source: number | null = null;

  private ask<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.source === null) return Promise.reject(new Error('No folder is open.'));
    return invoke<T>(command, { source: this.source, ...args });
  }

  root(): Promise<Node> {
    return this.ask<Node>('adapter_root');
  }

  listChildren(parentId: string): Promise<AdapterResult> {
    return this.ask<AdapterResult>('adapter_list_children', { parentId });
  }

  preview(id: string): Promise<NodePreview> {
    return this.ask<NodePreview>('adapter_preview', { id });
  }

  diff(id: string): Promise<FileDiff> {
    return this.ask<FileDiff>('diff_file', { id });
  }

  changeCounts(ids: string[]): Promise<(ChangeCount | null)[]> {
    return this.ask<(ChangeCount | null)[]>('diff_counts', { ids });
  }

  /** The system's folder picker. Null when the user cancels. */
  pickFolder(): Promise<string | null> {
    return invoke<string | null>('pick_folder');
  }

  async watchEdits(
    rootId: string,
    onEdits: (edits: FileEdit[]) => void,
    keepBaseline: boolean
  ): Promise<() => void> {
    const channel = new Channel<FileEdit[]>();
    channel.onmessage = onEdits;
    const watchId = await this.ask<number>('watch_start', {
      root: rootId,
      onEdits: channel,
      keepBaseline,
    });
    return () => {
      channel.onmessage = () => {};
      void invoke('watch_stop', { watchId });
    };
  }

  /** Open a file in its default app, or a folder in the file manager. */
  openInApp(id: string): Promise<void> {
    return this.ask<void>('open_in_app', { id });
  }

  /** Show a file or folder selected inside its parent in the file manager. */
  reveal(id: string): Promise<void> {
    return this.ask<void>('reveal_in_folder', { id });
  }

  /**
   * Open a folder or repository. An empty path means the home folder. If it is the one on
   * screen, that one goes on, with its watch and what its diffs are compared with.
   */
  async open(type: 'filesystem' | 'git', path: string): Promise<Opened> {
    const { source, root, children } = await invoke<{
      source: number;
      root: Node;
      children: AdapterResult;
    }>('open_source', { name: type, config: { path }, shown: this.source });
    return {
      level: { root, ...children },
      show: () => {
        this.source = source;
      },
    };
  }
}
