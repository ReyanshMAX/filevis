# INTERACTION.md

Input pipeline: mouse + keyboard (dev), webcam hand tracking (primary in builds). Both feed the same command bus.

---

## Command bus

`src/input/command-bus.ts`. Plain pub/sub, no library.

```typescript
type Command =
  | { type: 'select'; nodeId: string }
  | { type: 'back' }
  | { type: 'hover'; nodeId: string | null }
  | { type: 'rotate'; dx: number; dy: number }       // pixels or normalized; see below
  | { type: 'zoom'; delta: number }                  // signed scalar
  | { type: 'reset_view' };                          // future: keyboard shortcut

type Subscriber = (cmd: Command) => void;

class CommandBus {
  private subs = new Set<Subscriber>();
  subscribe(fn: Subscriber): () => void { ... }
  emit(cmd: Command): void { ... }
}

export const commandBus = new CommandBus();
```

Subscribers (set up in `App.tsx`):

1. **Animation system** — `select`, `back` lock the animation phase before state mutates.
2. **State actions** — handle `select`, `back`, `hover`.
3. **Camera controller** — handle `rotate`, `zoom`.
4. **Audio system** — listens to all event-type commands for sound triggers.

Order matters: animation system subscribes first so it can set `phase` flags before state actions read them.

---

## Mouse + keyboard input

`src/input/mouse.ts`. Built first, always-on, full parity with hand gestures.

| Input | Command emitted |
|---|---|
| Left-click + drag | `{type:'rotate', dx, dy}` per mousemove |
| Scroll wheel | `{type:'zoom', delta: -event.deltaY * 0.01}` |
| Click on node (no drag threshold exceeded) | `{type:'select', nodeId}` |
| Right-click anywhere | `{type:'back'}` |
| Backspace key | `{type:'back'}` |
| Mouse hover (raycast) | `{type:'hover', nodeId}` or `{type:'hover', nodeId: null}` |

### Drag-vs-click discrimination

Track mousedown position. If mouseup occurs within 3px (manhattan), it's a click. Otherwise it's the end of a drag.

### Raycaster for hover/click

Use r3f's built-in raycaster via `<mesh onPointerOver onClick>`. But because we use **InstancedMesh**, you must inspect `event.instanceId` and map it back to the node id via a parallel array maintained by `Nodes.tsx`.

```typescript
<instancedMesh
  ref={meshRef}
  args={[geometry, material, MAX_INSTANCES]}
  onPointerOver={(e) => {
    e.stopPropagation();
    const nodeId = instanceIdToNodeId[e.instanceId!];
    commandBus.emit({ type: 'hover', nodeId });
  }}
  onPointerOut={() => commandBus.emit({ type: 'hover', nodeId: null })}
  onClick={(e) => {
    if (dragOccurred) return;
    const nodeId = instanceIdToNodeId[e.instanceId!];
    commandBus.emit({ type: 'select', nodeId });
  }}
/>
```

---

## Hand tracking input

`src/input/hands.ts`. Wired after Phase 4 (Phase 7 in BUILDPLAN).

### MediaPipe setup

```typescript
import { HandLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

const vision = await FilesetResolver.forVisionTasks(
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm'
);

const handLandmarker = await HandLandmarker.createFromOptions(vision, {
  baseOptions: {
    modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
    delegate: 'GPU',
  },
  numHands: 2,
  runningMode: 'VIDEO',
});
```

Webcam stream via `navigator.mediaDevices.getUserMedia({video: {width: 640, height: 480}})`. Permission flow: request on first launch, show a "permission denied → mouse-only mode" fallback if denied.

### Detection loop

```typescript
function loop() {
  if (videoEl.readyState >= 2) {
    const ts = performance.now();
    const result = handLandmarker.detectForVideo(videoEl, ts);
    // result.landmarks: array of arrays of 21 {x,y,z} normalized 0-1
    processLandmarks(result.landmarks, result.handednesses);
  }
  requestAnimationFrame(loop);
}
```

### Landmark indexing

MediaPipe returns 21 landmarks per hand in a fixed order (see MediaPipe docs). Key ones:

- `0` — wrist
- `4` — thumb tip
- `8` — index tip
- `12` — middle tip
- `16` — ring tip
- `20` — pinky tip
- `5, 9, 13, 17` — finger MCPs (base joints)

A "palm center" estimate: average of landmarks `0, 5, 9, 13, 17`.

---

## OneEuro filter

`src/input/one-euro-filter.ts`. Applied to **every landmark coordinate** before gesture classification. The same low-pass filter used in motion capture and AR.

### Parameters

- `min_cutoff = 1.0` (Hz). Lower = more lag, smoother.
- `beta = 0.007`. Higher = more responsive to fast motion, less smooth.
- `d_cutoff = 1.0` (Hz). Derivative low-pass cutoff.

Tune in Phase 7 with the debug HUD. Starting values are the published defaults that work well for hands at 30fps.

### Implementation sketch

```typescript
class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private tPrev = 0;

  constructor(
    private minCutoff: number,
    private beta: number,
    private dCutoff: number,
  ) {}

  filter(x: number, t: number): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.tPrev = t;
      return x;
    }
    const dt = (t - this.tPrev) / 1000; // seconds
    const dx = (x - this.xPrev) / dt;
    const aD = this.alpha(dt, this.dCutoff);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = this.alpha(dt, cutoff);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    this.tPrev = t;
    return xHat;
  }

  private alpha(dt: number, cutoff: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
}
```

One instance per (landmark_index, axis). 21 landmarks × 3 axes × 2 hands = 126 filter instances. Cheap.

---

## Gesture classifier

`src/input/gesture-classifier.ts`. Runs every frame after filtering. Stateful: gestures have entry/exit and minimum-duration thresholds to prevent flicker.

### Gesture vocabulary (full)

| Gesture | Detection | Command emitted |
|---|---|---|
| **Open-palm drag** | All 5 fingertips > 0.10 normalized distance from palm center; track palm-center delta frame-to-frame | `rotate` with `dx, dy` proportional to palm motion |
| **Two-hand pinch + scale** | Both hands have `dist(thumb_tip, index_tip) < 0.04`; track inter-hand distance | `zoom` with `delta` = `currentDist - prevDist` |
| **Single pinch on node** | One hand has `dist(thumb_tip, index_tip) < 0.04` and index_tip ray intersects a node | `hover` on entry, `select` on release |
| **Open palm push toward screen** | Open palm (all fingertips extended) with z-velocity > threshold toward camera | `back` |
| **Index point** | Index extended (`dist(8, 5) > 0.10`), middle/ring/pinky curled (`dist(tip, mcp) < 0.05`), index_tip ray intersects a node | `hover` only |

### Gesture state machine (per hand)

```
idle ─[fingers curl + thumb-index close]→ pinching
pinching ─[release]→ idle
idle ─[open palm + motion]→ dragging
dragging ─[motion stops > 200ms]→ idle
idle ─[index extended, others curled]→ pointing
pointing ─[finger config changes]→ idle
```

Cooldown of 300ms after a `select` or `back` before the same gesture can fire again. Prevents accidental double-triggers from jitter.

### Mapping landmarks to scene coordinates

Hand landmarks come in normalized image coordinates `[0,1]`. To convert a fingertip ray into a 3D scene ray:

1. Map landmark `x, y` to NDC: `(2x - 1, 1 - 2y)`.
2. Use the camera's `unproject` to get a world-space ray.
3. Raycast against the InstancedMesh as in mouse hover.

Z from MediaPipe is relative depth, not metric. Don't use it for depth selection in v1.

### Debug HUD

Phase 7 deliverable. Overlay in top-right of the viewport:

- Webcam feed thumbnail (160×120) with landmark overlay
- Detected gesture name + current state per hand
- Filtered vs raw fingertip positions (toggle)
- Frame rate of the detection loop

Toggle with `~` key.

---

## Permissions and lifecycle

- Webcam request runs on first launch behind a "Start hand tracking?" button so users have agency. Mouse mode is fully usable without webcam.
- If permission is denied, gray out the hand-tracking toggle and surface "permission denied" in settings.
- When the window loses focus, pause the detection loop. Resume on focus.
- Webcam stream is **never** stored or transmitted. Stays on `MediaStream` → `HTMLVideoElement` → MediaPipe → discarded each frame.

---

## Latency target

End-to-end (gesture starts → scene responds): **<100ms**. Budget:

- Camera frame capture: ~15ms
- MediaPipe inference: ~25ms (GPU delegate)
- Filtering + classification: <1ms
- Command emit + state mutation: <1ms
- r3f render frame: ~16ms

If MediaPipe blocks the main thread, move it to a Web Worker. Defer until measured.
