/**
 * The scripted edits behind the browser demo. The story: an agent adds a battery charge
 * reading, from the settings file through the firmware to a new gauge on the dashboard.
 */
export interface SampleEdit {
  /** Pause before this edit. */
  wait: number;
  /** Relative to the sample project. */
  path: string;
  /** Bytes the file has gained compared with the original. */
  grows: number;
  creates?: true;
}

export const NEW_FILE = 'dashboard/src/components/battery-gauge.ts';

export const NEW_FILE_TEXT = `import { percent } from '../lib/format';
import type { DashboardState } from '../lib/types';

const LOW_PERCENT = 20;

export function batteryGauge(container: HTMLElement) {
  container.innerHTML = \`
    <h2>Battery</h2>
    <svg viewBox="0 0 120 40" role="img" aria-label="Battery charge">
      <rect x="5" y="5" width="100" height="30" rx="3" fill="none" stroke="var(--muted)" />
      <rect id="battery-level" x="8" y="8" width="0" height="24" fill="var(--sky)" />
    </svg>
    <p></p>\`;
  const level = container.querySelector('#battery-level');
  const label = container.querySelector('p');

  return ({ status }: DashboardState) => {
    if (!status || !label) return;
    level?.setAttribute('width', String(0.94 * status.batteryPercent));
    label.textContent = percent(status.batteryPercent);
    container.classList.toggle('low', status.batteryPercent < LOW_PERCENT);
  };
}
`;

export const SAMPLE_SESSION: SampleEdit[] = [
  { wait: 900, path: 'helios.yaml', grows: 74 },
  { wait: 1900, path: 'tools/flash.py', grows: 138 },
  { wait: 2800, path: 'firmware/include/config.h', grows: 92 },
  { wait: 2600, path: 'firmware/src/power.h', grows: 61 },
  { wait: 1200, path: 'firmware/src/power.cpp', grows: 388 },
  { wait: 2300, path: 'firmware/src/telemetry.cpp', grows: 47 },
  { wait: 700, path: 'firmware/src/power.cpp', grows: 431 },
  { wait: 1700, path: 'firmware/src/main.cpp', grows: 58 },
  { wait: 2900, path: 'docs/protocol.md', grows: 96 },
  { wait: 2700, path: 'dashboard/src/lib/types.ts', grows: 26 },
  { wait: 800, path: 'dashboard/src/lib/api.ts', grows: 71 },
  { wait: 1500, path: 'dashboard/src/lib/format.ts', grows: 88 },
  { wait: 3000, path: NEW_FILE, grows: 0, creates: true },
  { wait: 1900, path: NEW_FILE, grows: 0 },
  { wait: 1100, path: 'dashboard/src/components/status-bar.ts', grows: 112 },
  { wait: 2600, path: 'dashboard/src/app.ts', grows: 121 },
  { wait: 600, path: 'dashboard/src/style.css', grows: 143 },
  { wait: 2400, path: 'dashboard/index.html', grows: 39 },
  { wait: 2800, path: 'dashboard/tests/format.test.ts', grows: 167 },
  { wait: 2500, path: 'dashboard/src/lib/format.ts', grows: 97 },
  { wait: 2200, path: NEW_FILE, grows: 0 },
  { wait: 3000, path: 'firmware/include/version.h', grows: 0 },
  { wait: 2700, path: 'docs/architecture.md', grows: 154 },
  { wait: 500, path: 'docs/protocol.md', grows: 118 },
  { wait: 2600, path: 'CHANGELOG.md', grows: 83 },
  { wait: 900, path: 'ROADMAP.md', grows: 52 },
];

/** Between the last edit and playing it all again. */
export const REPLAY_PAUSE_MS = 9000;
