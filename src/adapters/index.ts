import { isTauri } from '@tauri-apps/api/core';
import type { Adapter } from './adapter';
import { SampleAdapter } from './sample-adapter';
import { TauriAdapter } from './tauri-adapter';

/** Desktop shell reads real files; a plain browser gets the bundled sample project. */
export const tauriAdapter: TauriAdapter | null = isTauri() ? new TauriAdapter() : null;
export const adapter: Adapter = tauriAdapter ?? new SampleAdapter();
