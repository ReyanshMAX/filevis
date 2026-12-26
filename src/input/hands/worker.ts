/**
 * Finds hands in camera frames, off the main thread so the scene keeps its frame rate.
 * The model and its runtime are bundled, so nothing is fetched from the network.
 */
import { HandLandmarker } from '@mediapipe/tasks-vision';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import modelAssetPath from './model/hand_landmarker.task?url';
import type { FromWorker, HandSample, ToWorker } from './types';

const post = (message: FromWorker) => self.postMessage(message);
let landmarker: HandLandmarker | null = null;

async function load(delegate: 'GPU' | 'CPU'): Promise<void> {
  landmarker = await HandLandmarker.createFromOptions(
    { wasmLoaderPath, wasmBinaryPath },
    { baseOptions: { modelAssetPath, delegate }, numHands: 2, runningMode: 'VIDEO' }
  );
}

function detect(frame: ImageBitmap, at: number): void {
  const started = performance.now();
  const hands: HandSample[] = [];
  try {
    const found = landmarker?.detectForVideo(frame, at);
    found?.landmarks.forEach((landmarks, i) =>
      hands.push({
        landmarks,
        world: found.worldLandmarks[i],
        confidence: found.handedness[i]?.[0]?.score ?? 0,
      })
    );
  } finally {
    frame.close();
  }
  post({ type: 'hands', at, hands, ms: performance.now() - started });
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'frame') {
    detect(data.frame, data.at);
    return;
  }
  load(data.delegate).then(
    () => post({ type: 'ready' }),
    (err: unknown) =>
      post({ type: 'failed', reason: err instanceof Error ? err.message : String(err) })
  );
};
