# ARCHITECTURE.md

System architecture, layer responsibilities, end-to-end data flow.

> Written as a plan before the code. On 30 December 2026 the layers, state, commands and hand tracking were corrected against the code. The other samples and numbers are the original plan and can differ from the source.

---

## Layers

1. **Backend adapters** (Rust). One struct per data source, all implement the `Adapter` trait. See ADAPTERS.md. Lazy: never walk a whole tree, only respond to "give me this node's direct children."

2. **IPC layer** (Tauri commands). Thin wrapper exposing adapter methods to the frontend. Defined in `src-tauri/src/ipc.rs`. Returns typed JSON.

3. **State** (Zustand store, `src/state/store.ts`). Single source of truth for current node, breadcrumb stack, hover/select state, animation phase flags. The view (rotation, zoom) is in `src/scene/camera-rig.ts`, and node positions in `src/scene/positions-map.ts`, because both change every frame.

4. **Layout engine** (`src/layout/spherical-force.ts`). d3-force-3d wrapped with a custom spherical-constraint force. Computes node positions for the current level. Runs each frame until the simulation has cooled down.

5. **Renderer** (`src/scene/`). r3f Canvas hosting the scene graph. One InstancedMesh per geometry type. Reads positions from `positions-map.ts`. Post-FX pipeline applied via `@react-three/postprocessing`.

6. **Input pipeline** (`src/input/`). Two sources: mouse/keyboard (always on) and MediaPipe hands (off until the user turns them on). Both feed the **command bus**. See INTERACTION.md.

7. **Animation system** (`src/animation/`). Tween manager orchestrates choreographed sequences (explode, collapse). Consumes commands from the bus. Mutates state. See ANIMATION.md.

8. **Audio system** (`src/audio/synth.ts`). Web Audio nodes. Synth bed on loop, event sounds wired to the same commands as animation. Off until the user turns it on. See AUDIO.md.

---

## Data flow (one full interaction)

1. User points at a folder path on app launch.
2. Frontend invokes the Tauri commands `adapter_root` and `adapter_list_children`.
3. Rust filesystem adapter walks one directory level (depth 1), builds `Vec<Node>`, returns JSON.
4. Zustand store updates: `currentRoot`, `currentNodes`, `levelNodes`.
5. r3f scene rerenders: InstancedMesh attributes updated for the new node set.
6. Layout engine begins simulating: nodes start in a tight ball at the centre, and forces spread them over the sphere.
7. If the user turned hands on, a worker runs MediaPipe HandLandmarker on the webcam picture: 21 landmarks for each of up to 2 hands. A One Euro filter smooths each hand's position. `src/input/hands/gestures.ts` turns it into commands.
8. User clicks a node, or closes a hand on it and opens it again. The input emits `{type: 'select', nodeId: 'X'}` into the command bus.
9. Animation system receives the select command, runs explode sequence (see ANIMATION.md §explode). The node flies to the centre. Children spawn.
10. During explode, the frontend invokes `adapter_list_children(X)` in parallel.
11. Children are added to state and seeded at the centre; the layout engine spreads them out.
12. Audio system, listening to the same bus, plays charge → burst → settle sound sequence.

Mouse input emits the same commands through the same bus. The renderer, animation, and audio layers are input-agnostic.

---

## Frontend / backend split

**Rust (src-tauri/):**
- All file I/O
- Adapter implementations (CPU-bound work like parsing, walking)
- Watching the opened folder for edits, and comparing files with git
- Future: AST parsing (via tree-sitter Rust crate if not WASM)
- Process management (none in v1)

**TypeScript (src/):**
- Everything visual (WebGL, scene graph, post-FX)
- All animation
- Hand tracking (MediaPipe runs as WASM in a worker)
- Audio synthesis
- State management
- All UI

IPC boundary is minimal: a few commands returning typed JSON. The one stream is live edits, sent over a Tauri `Channel` by `watch_start`. No shared memory, no Tauri events.

---

## State shape

```typescript
interface AtlasState {
  currentRoot: Node | null;            // the open node, drawn at the centre
  currentNodes: Node[];                // its children on screen, at most 200
  levelNodes: Node[];                  // all its children
  levelTotal: number;
  breadcrumbs: Breadcrumb[];           // levels above, each with its positions and orientation

  hoveredId: string | null;
  selectedId: string | null;
  detailNode: Node | null;             // shown in the file panel

  // Animation phase (locks input while transitioning)
  phase: 'idle' | 'charging' | 'bursting' | 'settling' | 'collapsing';
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  notice: { text: string; at: number } | null;
}
```

Loading data and moving between levels goes through `src/state/navigation.ts`: `activate(id)`, `goBack()`, `goTo(index)`, `focusNode(node)`.

---

## Command bus

Plain pub/sub. Defined in `src/input/command-bus.ts`. Commands are typed:

```typescript
type Command =
  | { type: 'select'; nodeId: string }
  | { type: 'open'; nodeId: string }          // in its own app, outside Atlas
  | { type: 'back' }
  | { type: 'hover'; nodeId: string | null }
  | { type: 'grab' }
  | { type: 'release' }
  | { type: 'rotate'; dx: number; dy: number }
  | { type: 'zoom'; delta: number }
  | { type: 'reset_view' };
```

Subscribers: `Scene.tsx` (hover, select, open, back), `Camera.tsx` (grab, release, rotate, zoom, reset), `state/activity.ts` (any deliberate move ends Follow) and the audio system.

---

## Performance budget

- 60fps target with 200 nodes, 400 edges, full post-FX
- InstancedMesh updates batched per frame (single buffer.needsUpdate flush)
- d3-force-3d simulation capped at 6ms/frame; if it doesn't converge in time, freeze for that frame and resume next
- MediaPipe HandLandmarker runs in a worker

---

## Why these choices

- **Tauri over Electron**: 10MB bundle vs 200MB, Rust backend gives clean access to the filesystem without Node's perf overhead.
- **r3f over raw three.js**: declarative scene graph composes with React state. Avoids imperative ref-chasing.
- **d3-force-3d over a custom physics sim**: well-tested, runs in plain JS, easy to add custom force functions (sphere constraint).
- **Zustand over Redux**: no boilerplate, no reducer ceremony, integrates with r3f without re-renders.
- **MediaPipe over OpenCV/MediaPipe Python**: ships as WASM, no install step, free, runs in the Chromium webview.
- **Web Audio over Tone.js**: no dep, sufficient for the synth sounds we need. Tone.js can be added later if the design demands sequencing.
