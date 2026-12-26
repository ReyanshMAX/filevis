export interface Point {
  x: number;
  y: number;
  z: number;
}

/** One detected hand in one camera frame. 21 points each, in MediaPipe's order. */
export interface HandSample {
  /** In the camera image, 0 to 1, not mirrored. */
  landmarks: Point[];
  /** In metres around the hand's centre. Does not change with distance to the camera. */
  world: Point[];
  confidence: number;
}

export type ToWorker =
  | { type: 'load'; delegate: 'GPU' | 'CPU' }
  | { type: 'frame'; frame: ImageBitmap; at: number };

export type FromWorker =
  | { type: 'ready' }
  | { type: 'failed'; reason: string }
  | { type: 'hands'; at: number; hands: HandSample[]; ms: number };
