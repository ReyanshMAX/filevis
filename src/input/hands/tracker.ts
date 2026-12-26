/** Runs the camera and the detection worker, and feeds what they see to the gestures. */
import { create } from 'zustand';
import { Calibrator, isCalibrated } from './calibration';
import type { CalibrationStep } from './calibration';
import { ingest, reset, step } from './gestures';
import { readPose } from './pose';
import type { FromWorker, HandSample, ToWorker } from './types';

/** Detection takes three times as long at the camera's full 640. */
const DETECT_WIDTH = 320;
const DETECT_HEIGHT = 240;
/** The first frame also compiles shaders, which can take several seconds. */
const STALLED_MS = 20_000;

interface HandsState {
  status: 'off' | 'starting' | 'on';
  error: string | null;
  /** Null when not calibrating. */
  calibrating: CalibrationStep | null;
  /** Detections in the last second. */
  rate: number;
}

export const useHands = create<HandsState>(() => ({
  status: 'off',
  error: null,
  calibrating: null,
  rate: 0,
}));

/** The latest camera picture and what was found in it, for the on-screen display. */
export const seen = {
  video: null as HTMLVideoElement | null,
  hands: [] as HandSample[],
  at: 0,
};
export let calibrator: Calibrator | null = null;

let run = 0;
let stop: () => void = () => {};

export function startCalibration(): void {
  reset();
  calibrator = new Calibrator();
  useHands.setState({ calibrating: calibrator.step });
}

export function endCalibration(): void {
  calibrator = null;
  useHands.setState({ calibrating: null });
}

function cameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError')
    return 'Atlas may not use the camera. Allow it in Windows Settings, Privacy, Camera, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera found.';
  if (name === 'NotReadableError') return 'Another app is using the camera.';
  return `The camera did not start: ${err instanceof Error ? err.message : String(err)}`;
}

export function onHands(hands: HandSample[], at: number): void {
  seen.hands = hands;
  seen.at = at;
  const aspect = DETECT_WIDTH / DETECT_HEIGHT;
  const poses = hands.map((hand) => readPose(hand, aspect));
  if (!calibrator) {
    ingest(poses, aspect, at);
    return;
  }
  if (poses[0]) calibrator.add(poses[0], at);
  if (calibrator.done) endCalibration();
  else if (useHands.getState().calibrating !== calibrator.step)
    useHands.setState({ calibrating: calibrator.step });
}

export function stopHands(error: string | null = null): void {
  run++;
  stop();
  stop = () => {};
  endCalibration();
  reset();
  seen.video = null;
  seen.hands = [];
  useHands.setState({ status: 'off', error, rate: 0 });
}

export async function startHands(): Promise<void> {
  stopHands();
  const current = run;
  const isCurrent = () => current === run;
  useHands.setState({ status: 'starting' });

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, frameRate: { ideal: 30 }, facingMode: 'user' },
    });
  } catch (err) {
    if (isCurrent()) stopHands(cameraError(err));
    return;
  }
  const endStream = () => stream.getTracks().forEach((track) => track.stop());
  if (!isCurrent()) return endStream();

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const send = (message: ToWorker, transfer: Transferable[] = []) =>
    worker.postMessage(message, transfer);
  let frameRequest = 0;
  let stall = 0;
  stop = () => {
    cancelAnimationFrame(frameRequest);
    clearTimeout(stall);
    worker.terminate();
    video.srcObject = null;
    endStream();
  };
  stream.getVideoTracks()[0].onended = () => {
    if (isCurrent()) stopHands('The camera was disconnected.');
  };

  /** The newest picture not sent yet. Older ones are dropped, so the hands never lag behind. */
  let fresh: { frame: ImageBitmap; at: number } | null = null;
  let detecting = false;
  const detectNext = () => {
    if (detecting || !fresh) return;
    detecting = true;
    send({ type: 'frame', ...fresh }, [fresh.frame]);
    fresh = null;
  };
  const grabFrames = () => {
    video.requestVideoFrameCallback(async () => {
      if (!isCurrent()) return;
      grabFrames();
      const at = performance.now();
      const frame = await createImageBitmap(video, {
        resizeWidth: DETECT_WIDTH,
        resizeHeight: DETECT_HEIGHT,
        resizeQuality: 'low',
      }).catch(() => null); // The picture was not ready.
      if (!frame || !isCurrent()) return frame?.close();
      fresh?.frame.close();
      fresh = { frame, at };
      detectNext();
    });
  };

  let counted = 0;
  let countedSince = 0;
  let lastFrame = performance.now();
  const loop = (now: number) => {
    if (!isCurrent()) return;
    frameRequest = requestAnimationFrame(loop);
    if (!calibrator) step(performance.now(), Math.min(100, now - lastFrame));
    lastFrame = now;
  };

  worker.onerror = (e) => {
    if (isCurrent()) stopHands(`Hand tracking stopped: ${e.message || 'it could not be loaded'}`);
  };
  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (!isCurrent()) return;
    if (data.type === 'failed') return stopHands(`Hand tracking did not start: ${data.reason}`);
    if (data.type === 'ready') return grabFrames();

    clearTimeout(stall);
    if (useHands.getState().status === 'starting') {
      useHands.setState({ status: 'on' });
      countedSince = data.at;
      loop(performance.now());
      if (!isCalibrated()) startCalibration();
    }
    counted++;
    if (data.at - countedSince >= 1000) {
      useHands.setState({ rate: Math.round((counted * 1000) / (data.at - countedSince)) });
      counted = 0;
      countedSince = data.at;
    }
    detecting = false;
    detectNext();
    onHands(data.hands, data.at);
  };

  try {
    await video.play();
  } catch (err) {
    if (isCurrent()) stopHands(cameraError(err));
    return;
  }
  if (!isCurrent()) return;
  seen.video = video;
  stall = window.setTimeout(() => stopHands('Hand tracking took too long to start.'), STALLED_MS);
  send({ type: 'load', delegate: 'GPU' });
}

export function toggleHands(): void {
  if (useHands.getState().status === 'off') void startHands();
  else stopHands();
}
