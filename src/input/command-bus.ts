type Command =
  | { type: 'select'; nodeId: string }
  /** Open a file outside Atlas, in its own app. */
  | { type: 'open'; nodeId: string }
  | { type: 'back' }
  | { type: 'hover'; nodeId: string | null }
  | { type: 'grab' }
  | { type: 'release' }
  | { type: 'rotate'; dx: number; dy: number }
  | { type: 'zoom'; delta: number }
  | { type: 'reset_view' };

type Subscriber = (cmd: Command) => void;

class CommandBus {
  private subs = new Set<Subscriber>();

  subscribe(fn: Subscriber): () => void {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  }

  emit(cmd: Command): void {
    for (const sub of this.subs) sub(cmd);
  }
}

export const commandBus = new CommandBus();
export type { Command };
