/** Which of the windows over the scene are open. */
import { create } from 'zustand';
import type { Source } from './sources';

/** Why a source did not open. Without a source, the folder picker itself failed. */
export interface Problem {
  source: Source | null;
  reason: string;
}

interface ShellState {
  start: boolean;
  /** Shown on the start screen. */
  problem: Problem | null;
  help: boolean;
}

export const useShell = create<ShellState>(() => ({ start: false, problem: null, help: false }));

export function showStart(problem: Problem | null = null): void {
  useShell.setState({ start: true, problem });
}

export function hideStart(): void {
  useShell.setState({ start: false, problem: null });
}

export function showHelp(help: boolean): void {
  useShell.setState({ help });
}
