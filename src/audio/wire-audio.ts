import { commandBus } from '../input/command-bus';
import { audioEngine } from './synth';

export function wireAudio(): void {
  commandBus.subscribe((cmd) => {
    if (!audioEngine.isInitialized()) return;
    switch (cmd.type) {
      case 'hover':
        audioEngine.playHover();
        break;
      case 'select':
        audioEngine.playSelect();
        break;
      case 'back':
        audioEngine.playBack();
        break;
    }
  });
}
