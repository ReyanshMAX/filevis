import { useEffect, useRef } from 'react';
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
    <button aria-pressed={status === 'on'} onClick={toggleHands}>
      {status === 'starting' ? 'Starting hands…' : `Hands ${status}`}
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

/** A ring at each hand: it closes on a pinch and fills up while pointing or spreading. */
function Cursors() {
  const rings = useRef<(SVGGElement | null)[]>([]);
  const tie = useRef<SVGLineElement>(null);
  const calibrating = useHands((s) => s.calibrating !== null);

  useFrameLoop(() => {
    const { hands, spread, dwell } = view;
    rings.current.forEach((ring, i) => {
      if (!ring) return;
      const hand = hands[i];
      ring.style.display = hand ? '' : 'none';
      if (!hand) return;
      ring.setAttribute('transform', `translate(${hand.x.toFixed(1)} ${hand.y.toFixed(1)})`);
      ring.classList.toggle('pinching', hand.pinching);
      const filled = spread !== null ? Math.abs(spread) : i === 0 || hands.length === 1 ? dwell : 0;
      ring.lastElementChild?.setAttribute('stroke-dasharray', `${filled} 1`);
    });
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
      <line ref={tie} />
      {[0, 1].map((i) => (
        <g key={i} ref={(el) => void (rings.current[i] = el)} style={{ display: 'none' }}>
          <circle className="ring" r={17} />
          <circle className="dot" r={2.5} />
          <circle className="fill" r={23} pathLength={1} transform="rotate(-90)" />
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
  for (const i of [4, 8]) {
    g.beginPath();
    g.arc(x(i), y(i), 3, 0, 7);
    g.fill();
  }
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
    g.fillStyle = '#ffe066';
    g.lineWidth = 1.5;
    g.lineJoin = 'round';
    for (const hand of hands) drawHand(g, hand);
  });

  return (
    <section className="hands" aria-label="Hand tracking">
      <canvas ref={canvas} width={WIDTH} height={HEIGHT} />
      {step ? (
        <div>
          <h2>{step === 'open' ? 'Hold up one open hand' : 'Now pinch thumb and index finger'}</h2>
          <progress ref={bar} max={1} />
          <p>Hold it until the bar is full. This fits the gestures to your hand.</p>
          <button onClick={endCalibration}>Skip</button>
        </div>
      ) : (
        <div>
          <h2 ref={label} />
          <p ref={facts} />
          <ul>
            <li>Pinch and drag to turn</li>
            <li>Tap a pinch, or point, to select</li>
            <li>Pinch both hands and spread to open, close to go up</li>
          </ul>
          <button onClick={startCalibration}>Calibrate</button>
        </div>
      )}
    </section>
  );
}
