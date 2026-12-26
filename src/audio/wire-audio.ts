import { commandBus } from '../input/command-bus';
import { audioEngine } from './synth';

let wired = false;

export function wireAudio(): void {
  if (wired) return;
  wired = true;
  commandBus.subscribe((cmd) => {
    if (!audioEngine.isInitialized()) return;
    switch (cmd.type) {
      case 'hover':
        audioEngine.playHover();
        break;
      case 'select':
      case 'open':
        audioEngine.playSelect();
        break;
      case 'back':
        audioEngine.playBack();
        break;
    }
  });
}
