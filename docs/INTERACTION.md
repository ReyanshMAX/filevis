# INTERACTION.md

Input pipeline: mouse + keyboard (always on) and webcam hand tracking (off until the user turns it on). Both feed the same command bus.

> Written as a plan before the code. On 30 December 2026 the commands, the shortcuts and the hand tracking section were corrected against the code. The other samples and numbers are the original plan and can differ from the source.

---

## Command bus

`src/input/command-bus.ts`. Plain pub/sub, no library.

```typescript
type Command =
  | { type: 'select'; nodeId: string }
  | { type: 'open'; nodeId: string }                // in its own app, outside Atlas
  | { type: 'back' }
  | { type: 'hover'; nodeId: string | null }
  | { type: 'grab' }
  | { type: 'release' }
  | { type: 'rotate'; dx: number; dy: number }       // pixels
  | { type: 'zoom'; delta: number }                  // signed scalar
  | { type: 'reset_view' };

type Subscriber = (cmd: Command) => void;

class CommandBus {
  private subs = new Set<Subscriber>();
  subscribe(fn: Subscriber): () => void { ... }
  emit(cmd: Command): void { ... }
}

export const commandBus = new CommandBus();
```

Subscribers: `Scene.tsx` (hover, select, open, back), `Camera.tsx` (grab, release, rotate, zoom, reset), `state/activity.ts` (any deliberate move ends Follow) and the audio system.

---

## Mouse + keyboard input

`src/input/mouse.ts`. Built first, always-on, full parity with hand gestures.

| Input | Command emitted |
|---|---|
| Left-click + drag | `{type:'rotate', dx, dy}` per mousemove |
| Scroll wheel | `{type:'zoom', delta: -event.deltaY * 0.008}` |
| Click on node (no drag threshold exceeded) | `{type:'select', nodeId}` |
| Right-click anywhere | `{type:'back'}` |
| Backspace key | `{type:'back'}` |
| Arrow keys | `grab`, `rotate` by 60 px, `release` |
| `+` / `-` keys | `{type:'zoom', delta: 1}` / `-1` |
| `R` key | `{type:'reset_view'}` |
| Mouse hover (raycast) | `{type:'hover', nodeId}` or `{type:'hover', nodeId: null}` |

### Drag-vs-click discrimination

Track the pointerdown position. Once the pointer has moved 6 px it is a drag, and the click that follows is ignored.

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

`src/input/hands/`:

| File | What it does |
|---|---|
| `tracker.ts` | Runs the camera and the worker, and passes on what they see |
| `worker.ts` | MediaPipe HandLandmarker, off the main thread. At most 2 hands |
| `model/hand_landmarker.task` | The model. Bundled with its WASM runtime, so nothing is fetched from the network |
| `pose.ts` | Position, size and curl of a hand from its 21 landmarks |
| `one-euro-filter.ts` | Smooths each hand's position |
| `calibration.ts` | Fits the thresholds to the user: an open hand, then a fist |
| `gestures.ts` | Turns hands into the same commands the mouse sends |

`src/ui/Hands.tsx` draws the cursors and the small camera view. `scripts/hands-check.js` checks the gestures with simulated hands.

### Gestures

A closed fist is the only grab. Pinches and pointing were tried and removed: see BUILDLOG.md, 25 December 2026.

| Gesture | Command |
|---|---|
| Close a hand and move it | `grab`, `rotate`, `release` |
| Close a hand on a node, then open it | `select`. Moving away first cancels |
| The same on the file whose panel is open, or on the panel | `open` |
| Close both hands, then spread | `select` the folder between them, or `zoom` on empty space |
| Close both hands, then bring them together | `back` |

### Permissions and lifecycle

- The camera starts only when the user turns hands on, with the button or `H`. Atlas is fully usable without it.
- If the camera is refused, the reason shows on screen and hands stay off.
- The picture is never stored or sent anywhere. Each frame goes to the worker and is discarded.

---

## Latency target

End-to-end (gesture starts → scene responds): **<100ms**. Budget:

- Camera frame capture: ~15ms
- MediaPipe inference: ~25ms (GPU delegate)
- Filtering + classification: <1ms
- Command emit + state mutation: <1ms
- r3f render frame: ~16ms

These are the planned numbers. BUILDLOG.md has the detection rates that were measured.
