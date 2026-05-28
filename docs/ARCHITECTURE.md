# ARCHITECTURE.md

System architecture, layer responsibilities, end-to-end data flow.

---

## Layers

1. **Backend adapters** (Rust). One struct per data source, all implement the `Adapter` trait. See ADAPTERS.md. Lazy: never walk a whole tree, only respond to "give me this node's direct children."

2. **IPC layer** (Tauri commands). Thin wrapper exposing adapter methods to the frontend. Defined in `src-tauri/src/ipc.rs`. Returns typed JSON.

3. **State** (Zustand store, `src/state/store.ts`). Single source of truth for current node, breadcrumb stack, cache of expanded levels, hover/select state, animation phase flags.

4. **Layout engine** (`src/layout/spherical-force.ts`). d3-force-3d wrapped with a custom spherical-constraint force. Computes node positions for the current level. Runs each frame until kinetic energy below threshold.

5. **Renderer** (`src/scene/`). r3f Canvas hosting the scene graph. One InstancedMesh per geometry type. Reads positions from state via Zustand. Post-FX pipeline applied via `@react-three/postprocessing`.

6. **Input pipeline** (`src/input/`). Two sources: mouse/keyboard (always on) and MediaPipe hands (off in dev, on by default in builds). Both feed the **command bus**. See INTERACTION.md.

7. **Animation system** (`src/animation/`). Tween manager orchestrates choreographed sequences (explode, collapse). Consumes commands from the bus. Mutates state. See ANIMATION.md.

8. **Audio system** (`src/audio/synth.ts`). Web Audio nodes. Synth bed on loop, event-triggered samples wired to the same commands as animation. See AUDIO.md.

---

## Data flow (one full interaction)

1. User points at a folder path on app launch.
2. Frontend invokes Tauri command `list_children(path)`.
3. Rust filesystem adapter walks one directory level (depth 1), builds `Vec<Node>` + `Vec<Edge>`, returns JSON.
4. Zustand store updates: `currentNodes`, `currentEdges`, `currentRootId`.
5. r3f scene rerenders: InstancedMesh attributes updated for the new node set.
6. Layout engine begins simulating: nodes start at random sphere points, forces converge them to equilibrium over ~30 frames.
7. Meanwhile, webcam loop is already running. MediaPipe HandLandmarker emits 21 landmarks × 2 hands at ~30fps. OneEuro filter smooths them. Gesture classifier inspects landmarks and may emit commands.
8. User pinches on a visible node. Classifier emits `{type: 'select', nodeId: 'X'}` into the command bus.
9. Animation system receives the select command, runs explode sequence (see ANIMATION.md §explode). Parent node tweens to "back affordance" pose. Children spawn.
10. During explode, the frontend invokes `list_children(X)` in parallel; result is cached in Zustand.
11. Children are added to state with spawn velocities; layout engine includes them in simulation.
12. Audio system, listening to the same bus, plays charge → burst → settle sound sequence.

Mouse input emits the same commands through the same bus. The renderer, animation, and audio layers are input-agnostic.

---

## Frontend / backend split

**Rust (src-tauri/):**
- All file I/O
- Adapter implementations (CPU-bound work like parsing, walking)
- Future: git, AST parsing (via tree-sitter Rust crate if not WASM)
- Process management (none in v1)

**TypeScript (src/):**
- Everything visual (WebGL, scene graph, post-FX)
- All animation
- Hand tracking (MediaPipe runs as WASM in the browser)
- Audio synthesis
- State management
- All UI

IPC boundary is minimal: a few commands returning typed JSON. No streaming, no shared memory, no Tauri events in v1.

---

## State shape

```typescript
interface AtlasState {
  // Current view
  currentRootId: string | null;
  currentNodes: Node[];
  currentEdges: Edge[];

  // Navigation history
  breadcrumbs: BreadcrumbEntry[];      // stack: each entry = {rootId, nodes, edges, positions, camera}

  // Cache of previously expanded levels (lazy invalidation)
  cache: Map<string, { nodes: Node[]; edges: Edge[]; positions: Map<string, Vec3> }>;

  // Selection state
  hoveredId: string | null;
  selectedId: string | null;

  // Animation phase (locks input while transitioning)
  phase: 'idle' | 'charging' | 'bursting' | 'settling' | 'collapsing';

  // Camera
  cameraOrientation: Quaternion;       // world-rotation, since camera is fixed at origin
  cameraDistance: number;              // dolly z-position, clamped [-3, -12]

  // Adapter selection
  adapterName: 'filesystem' | 'git' | ...;
}
```

Mutations happen through actions: `selectNode(id)`, `goBack()`, `commitExpansion(parentId, children, edges)`, `setHovered(id)`, etc. No direct setters from components.

---

## Command bus

Plain pub/sub. Defined in `src/input/command-bus.ts`. Commands are typed:

```typescript
type Command =
  | { type: 'select'; nodeId: string }
  | { type: 'back' }
  | { type: 'hover'; nodeId: string | null }
  | { type: 'rotate'; dx: number; dy: number }
  | { type: 'zoom'; delta: number };
```

Subscribers: animation system, state mutations, audio system. Multiple subscribers per command type. Order of dispatch matters (animation system locks `phase` before state mutations can run).

---

## Performance budget

- 60fps target with 200 nodes, 400 edges, full post-FX
- InstancedMesh updates batched per frame (single buffer.needsUpdate flush)
- d3-force-3d simulation capped at 16ms/frame; if it doesn't converge in time, freeze for that frame and resume next
- MediaPipe HandLandmarker runs in a worker if main-thread blocking exceeds 5ms (deferred to Phase 9 if needed)

---

## Why these choices

- **Tauri over Electron**: 10MB bundle vs 200MB, Rust backend gives clean access to the filesystem without Node's perf overhead.
- **r3f over raw three.js**: declarative scene graph composes with React state. Avoids imperative ref-chasing.
- **d3-force-3d over a custom physics sim**: well-tested, runs in plain JS, easy to add custom force functions (sphere constraint).
- **Zustand over Redux**: no boilerplate, no reducer ceremony, integrates with r3f without re-renders.
- **MediaPipe over OpenCV/MediaPipe Python**: ships as WASM, no install step, free, runs in the Chromium webview.
- **Web Audio over Tone.js**: no dep, sufficient for the synth sounds we need. Tone.js can be added later if the design demands sequencing.
