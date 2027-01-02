import { useEffect, useRef } from 'react';
import { tauriAdapter } from '../adapters';
import { calibration } from '../input/hands/calibration';
import { view } from '../input/hands/gestures';
import {
  calibrator,
  endCalibration,
  seen,
  startCalibration,
  toggleHands,
  useHands,
} from '../input/hands/tracker';
import type { HandSample } from '../input/hands/types';
import { isTyping } from '../input/is-typing';
import { spotOf } from '../scene/pick';
import { Icon } from './Icon';

const WIDTH = 176;
const HEIGHT = 132;
const BONES = [
  [0, 1, 2, 3, 4],
  [0, 5, 6, 7, 8],
  [5, 9, 10, 11, 12],
  [9, 13, 14, 15, 16],
  [13, 17, 18, 19, 20],
  [0, 17],
];

function useFrameLoop(draw: () => void): void {
  const latest = useRef(draw);
  latest.current = draw;
  useEffect(() => {
    let request = requestAnimationFrame(function loop() {
      latest.current();
      request = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(request);
  }, []);
}

/** Footer switch. The camera never starts by itself. */
export function HandsToggle() {
  const status = useHands((s) => s.status);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== 'h' || e.repeat) return;
      if (!isTyping(e) && !e.ctrlKey && !e.metaKey && !e.altKey) toggleHands();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <button
      className="plain square"
      title={status === 'starting' ? 'Starting hands…' : `Hands are ${status} (key: H)`}
      aria-label="Hands"
      aria-pressed={status !== 'off'}
      aria-busy={status === 'starting'}
      onClick={toggleHands}
    >
      <Icon name="hand" />
    </button>
  );
}

/** Everything shown while hands are in use, and why they could not start. */
export function Hands() {
  const status = useHands((s) => s.status);
  const error = useHands((s) => s.error);
  if (status === 'on') {
    return (
      <>
        <Cursors />
        <Display />
      </>
    );
  }
  const text =
    status === 'starting'
      ? 'Starting the camera and hand tracking. The first time takes a few seconds.'
      : error;
  return text ? (
    <p className="hands-message" role="status">
      {text}
    </p>
  ) : null;
}

/**
 * A ring at each hand that shrinks as the hand closes and fills up while spreading, and a
 * circle around the node that closing the hand would take.
 */
function Cursors() {
  const rings = useRef<(SVGGElement | null)[]>([]);
  const tie = useRef<SVGLineElement>(null);
  const aim = useRef<SVGCircleElement>(null);
  const calibrating = useHands((s) => s.calibrating !== null);

  useFrameLoop(() => {
    const { hands, spread, target } = view;
    const { closeAbove } = calibration();
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      const hand = hands[i];
      ring.style.display = hand ? '' : 'none';
      if (!hand) return;
      ring.setAttribute('transform', `translate(${hand.x.toFixed(1)} ${hand.y.toFixed(1)})`);
      ring.classList.toggle('closed', hand.closed);
      const grip = hand.closed ? 1 : Math.min(1, hand.pose.curl / closeAbove);
      ring.firstElementChild?.setAttribute('r', (22 - 13 * grip).toFixed(1));
      ring.lastElementChild?.setAttribute('stroke-dasharray', `${Math.abs(spread ?? 0)} 1`);
    });
    const spot = target && spotOf(target.node);
    if (aim.current) {
      aim.current.style.display = spot ? '' : 'none';
      aim.current.classList.toggle('held', target?.held ?? false);
      aim.current.setAttribute('cx', (spot?.x ?? 0).toFixed(1));
      aim.current.setAttribute('cy', (spot?.y ?? 0).toFixed(1));
      aim.current.setAttribute('r', ((spot?.radius ?? 0) + (target?.held ? 7 : 13)).toFixed(1));
    }
    const line = tie.current;
    if (!line) return;
    const tied = spread !== null && hands.length === 2;
    line.style.display = tied ? '' : 'none';
    if (!tied) return;
    hands.forEach((hand, i) => {
      line.setAttribute(`x${i + 1}`, hand.x.toFixed(1));
      line.setAttribute(`y${i + 1}`, hand.y.toFixed(1));
    });
  });

  if (calibrating) return null;
  return (
    <svg className="cursors" aria-hidden="true">
      <circle ref={aim} className="aim" style={{ display: 'none' }} />
      <line ref={tie} style={{ display: 'none' }} />
      {[0, 1].map((i) => (
        <g key={i} ref={(el) => void (rings.current[i] = el)} style={{ display: 'none' }}>
          <circle className="ring" r={22} />
          <circle className="dot" r={2.5} />
          <circle className="fill" r={28} pathLength={1} transform="rotate(-90)" />
        </g>
      ))}
    </svg>
  );
}

function drawHand(g: CanvasRenderingContext2D, { landmarks }: HandSample): void {
  const x = (i: number) => (1 - landmarks[i].x) * WIDTH;
  const y = (i: number) => landmarks[i].y * HEIGHT;
  g.beginPath();
  for (const bone of BONES) {
    g.moveTo(x(bone[0]), y(bone[0]));
    for (const i of bone.slice(1)) g.lineTo(x(i), y(i));
  }
  g.stroke();
}

/** What the camera sees, what was made of it, and what the hands can do. */
function Display() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const label = useRef<HTMLParagraphElement>(null);
  const facts = useRef<HTMLParagraphElement>(null);
  const bar = useRef<HTMLProgressElement>(null);
  const drawnAt = useRef(0);
  const step = useHands((s) => s.calibrating);

  useFrameLoop(() => {
    if (bar.current) bar.current.value = calibrator?.progress ?? 0;
    if (label.current && label.current.textContent !== view.label) {
      label.current.textContent = view.label;
    }
    if (drawnAt.current === seen.at) return;
    drawnAt.current = seen.at;

    const { hands, video } = seen;
    if (facts.current) {
      const score = Math.round(100 * Math.min(1, ...hands.map((h) => h.confidence)));
      const count = hands.length === 1 ? '1 hand' : `${hands.length} hands`;
      facts.current.textContent =
        (hands.length > 0 ? `${count}, ${score}% sure, ` : 'Looking for hands, ') +
        `${useHands.getState().rate} per second`;
    }
    const g = canvas.current?.getContext('2d');
    if (!g || !video) return;
    g.save();
    g.scale(-1, 1);
    g.globalAlpha = 0.55;
    g.drawImage(video, -WIDTH, 0, WIDTH, HEIGHT);
    g.restore();
    g.strokeStyle = '#4cdfe9';
    g.lineWidth = 1.5;
    g.lineJoin = 'round';
    for (const hand of hands) drawHand(g, hand);
  });

  return (
    <section className="hands" aria-label="Hand tracking">
      <canvas ref={canvas} width={WIDTH} height={HEIGHT} />
      {step ? (
        <div>
          <h2>{step === 'open' ? 'Hold up one open hand' : 'Now make a fist'}</h2>
          <progress ref={bar} max={1} />
          <p>Hold it until the bar is full. This fits the gestures to your hand.</p>
          <button onClick={endCalibration}>Skip</button>
        </div>
      ) : (
        <div>
          <h2 ref={label} />
          <p ref={facts} />
          <ul>
            <li>Close your hand on an item, then open it, to select</li>
            {tauriAdapter && <li>Do it again on that file to open it in its app</li>}
            <li>Close your hand and move it to turn</li>
            <li>Close both hands, then spread to open or join to go up</li>
          </ul>
          <button onClick={startCalibration}>Calibrate</button>
        </div>
      )}
    </section>
  );
}
