# BUILDPLAN.md

10 phases, executed strictly in order. Each item must be completed and verified before checking `[x]`. Append an entry to `BUILDLOG.md` for each completed item.

If a design decision arises that isn't covered in the docs, stop. Either ask, or pick the simplest reversible option and tag `// SPEC-DEFER: <reason>` in the code AND log it in BUILDLOG.md under the current phase.

---

## Phase 0 — Setup

**Spec docs to load:** ENV.md

- [ ] 0.1 — Initialize Tauri 2 project with `npm create tauri-app@latest atlas`, choosing TypeScript + React + npm + Vite.
- [ ] 0.2 — Install npm dependencies per ENV.md (three, r3f, drei, postprocessing, d3-force-3d, zustand, mediapipe, tween, jetbrains-mono).
- [ ] 0.3 — Add Rust dependencies in `src-tauri/Cargo.toml` per ENV.md (serde, walkdir, anyhow, thiserror, tokio, async-trait).
- [ ] 0.4 — Configure `tauri.conf.json` window settings (1400×900, min 1000×700, "Atlas" title).
- [ ] 0.5 — Configure CSP in `tauri.conf.json` per ENV.md (allow wasm-unsafe-eval + jsdelivr + googleapis).
- [ ] 0.6 — Configure macOS camera entitlement + NSCameraUsageDescription per ENV.md.
- [ ] 0.7 — Set up ESLint + Prettier + dev scripts in `package.json`.
- [ ] 0.8 — Verify `npm run tauri dev` opens a window with the default React template.

**Acceptance:** `npm run tauri dev` opens a window successfully, hot reload works on edits to `src/App.tsx`. Mark all items `[x]` and log.

---

## Phase 1 — Empty 3D scene

**Spec docs to load:** ARCHITECTURE.md, RENDERING.md

- [ ] 1.1 — Strip the default Tauri template UI. Replace `App.tsx` with a fullscreen `<Canvas>` from `@react-three/fiber`.
- [ ] 1.2 — Add a `PerspectiveCamera` at `(0, 0, 0)`, FOV 95°, near 0.1, far 100, looking down -Z.
- [ ] 1.3 — Implement the radial-gradient background as a fullscreen quad with a custom shader. Center `#050810`, edge `#000204`.
- [ ] 1.4 — Add `ambientLight` (intensity 0.15) and `pointLight` at origin (intensity 0.5, color `#4CDFE9`).
- [ ] 1.5 — Add a single test `<mesh>` at `(0, 0, -5)` with `IcosahedronGeometry` and `MeshStandardMaterial` (cyan emissive).
- [ ] 1.6 — Add `drei`'s `<OrbitControls>` temporarily (will be removed in Phase 4).

**Acceptance:** Window shows a glowing cyan icosphere on a dark radial-gradient background. Mouse-drag orbits the camera. Mark items `[x]` and log.

---

## Phase 2 — Filesystem adapter + IPC

**Spec docs to load:** ADAPTERS.md, ENV.md

- [ ] 2.1 — Create `src-tauri/src/types.rs` with `Node`, `Edge`, `NodeType`, `EdgeType`, `AdapterResult` per ADAPTERS.md.
- [ ] 2.2 — Create `src-tauri/src/adapters/mod.rs` defining the `Adapter` trait.
- [ ] 2.3 — Create `src-tauri/src/adapters/filesystem.rs` implementing `FilesystemAdapter`.
- [ ] 2.4 — `list_children`: walk one directory level, skip hidden files, return nodes + Contains edges.
- [ ] 2.5 — `root`: return the configured root path as a Folder node.
- [ ] 2.6 — `get_node`: stat the path, return matching Node.
- [ ] 2.7 — Permission-denied directories return empty AdapterResult (not error).
- [ ] 2.8 — Create `src-tauri/src/ipc.rs` with Tauri commands `adapter_root`, `adapter_list_children`, `adapter_get_node`, `set_adapter`.
- [ ] 2.9 — Register commands in `main.rs`, set up `AdapterRegistry` state (Mutex<Box<dyn Adapter>>).
- [ ] 2.10 — Create `src/state/types.ts` mirroring Rust types (Node, Edge, NodeType, EdgeType, AdapterResult).
- [ ] 2.11 — Create `src/adapters/filesystem.ts` with typed `invoke` wrappers around Tauri commands.
- [ ] 2.12 — Add runtime validation: reject orphan edges, dedupe nodes by id.
- [ ] 2.13 — Wire a temporary debug button in `App.tsx`: "List children of [hardcoded path]" that calls the adapter and logs results.

**Acceptance:** Clicking the debug button logs a typed `AdapterResult` with the contents of the chosen test directory. Mark `[x]` and log.

---

## Phase 3 — Force layout + InstancedMesh rendering

**Spec docs to load:** RENDERING.md, ARCHITECTURE.md

- [ ] 3.1 — Create `src/state/store.ts` with Zustand store: `currentRootId`, `currentNodes`, `currentEdges`, `breadcrumbs`, `cache`, `hoveredId`, `selectedId`, `phase`.
- [ ] 3.2 — Create `src/layout/spherical-force.ts`. Wrap d3-force-3d with the custom `sphereConstraintForce` (radius 5, strength 0.3).
- [ ] 3.3 — Configure forces: manyBody strength -30, link distance 1.5 strength 0.5, collide 0.4, velocityDecay 0.4.
- [ ] 3.4 — Create `src/scene/geometry-registry.ts` exporting `Map<NodeType, BufferGeometry>` per RENDERING.md geometry table.
- [ ] 3.5 — Create `src/scene/Nodes.tsx`: one `<instancedMesh>` per NodeType, pre-allocated 512 instances each.
- [ ] 3.6 — Per-frame in `useFrame`: read positions from the layout sim, write to InstancedMesh matrix buffer, flush `needsUpdate` once.
- [ ] 3.7 — Per-instance color + emissiveIntensity + alpha attributes via `InstancedBufferAttribute`s, wired into the material.
- [ ] 3.8 — Create `src/scene/Edges.tsx`: `<lineSegments>` rendering Contains edges with `LineBasicMaterial` color `#1A5F6F`, opacity 0.6.
- [ ] 3.9 — Create `src/scene/Scene.tsx` composing camera, lights, background, Nodes, Edges.
- [ ] 3.10 — On app launch, call `adapter_root` + `adapter_list_children`, populate the store, the scene renders.
- [ ] 3.11 — Confirm 200-node hard cap: if `nodes.length > 200`, slice and add one truncation placeholder.

**Acceptance:** On launch, pointing at a populated folder shows its children rendered as glowing nodes in a rough spherical arrangement, force-simulated to equilibrium. Edges visible between parent and children. 60fps. Mark `[x]` and log.

---

## Phase 4 — Mouse interaction + command bus

**Spec docs to load:** INTERACTION.md, ARCHITECTURE.md

- [ ] 4.1 — Create `src/input/command-bus.ts` per INTERACTION.md (subscribe/emit).
- [ ] 4.2 — Remove `<OrbitControls>`.
- [ ] 4.3 — Create `src/input/mouse.ts`. Wire pointerdown/move/up to emit `rotate` commands during drag (with the 3px click threshold).
- [ ] 4.4 — Wire scroll wheel to emit `zoom` commands.
- [ ] 4.5 — Wire right-click + Backspace key to emit `back`.
- [ ] 4.6 — In Nodes.tsx, wire `onPointerOver` / `onPointerOut` to emit `hover` commands. Map `event.instanceId` back to node id via a parallel array.
- [ ] 4.7 — Wire `onClick` to emit `select` (only if no drag occurred).
- [ ] 4.8 — Create `src/scene/Camera.tsx` (or inline in Scene). Subscribe to `rotate` → accumulate angular velocity, apply to a `worldRotation` quaternion on a root group. Damping 0.88/frame.
- [ ] 4.9 — Camera subscribes to `zoom` → clamp cameraZ in `[-12, -3]`.
- [ ] 4.10 — Hover handler in store: set `hoveredId`, bump emissive intensity to 2.0 via tween (use `tween-manager` from next phase, but stub it here as a direct mutation).
- [ ] 4.11 — `select` handler: console.log only for now (animation comes in Phase 5).
- [ ] 4.12 — `back` handler: console.log only for now.

**Acceptance:** Drag rotates the world. Scroll zooms. Hover highlights a node. Click logs the selected node id. Right-click logs back. Mark `[x]` and log.

---

## Phase 5 — Discrete zoom animation

**Spec docs to load:** ANIMATION.md, RENDERING.md

- [ ] 5.1 — Create `src/animation/tween-manager.ts` per ANIMATION.md.
- [ ] 5.2 — Wire `tweenManager.update(performance.now())` in a `useFrame` in Scene.
- [ ] 5.3 — Add `phase` lock: command bus drops `select`/`back` while `phase !== 'idle'`. `rotate`/`zoom` still accepted.
- [ ] 5.4 — Create `src/animation/explode.ts`. Implements the full charge → burst → settle sequence per ANIMATION.md.
- [ ] 5.5 — Explode subscribes to `select`. Sets `phase = 'charging'` immediately.
- [ ] 5.6 — Charge phase: scale + emissive tween of selected node, particle ring spawn.
- [ ] 5.7 — In parallel with charge, invoke `adapter_list_children(selectedId)`. Cache result.
- [ ] 5.8 — Burst phase: spawn children at parent position with radial velocity (8 u/s, ±15%) on spherical Fibonacci unit vectors. Stagger 10ms each. Alpha + emissive tween in over 200ms.
- [ ] 5.9 — Camera orientation slerps to face burst centroid over 400ms.
- [ ] 5.10 — Settle phase: hand to d3-force-3d, sphere constraint pulls children to r=5. Fade previous level out over 300ms.
- [ ] 5.11 — Selected node becomes "parent ring" (translucent, camera-forward -2, scale 0.6). Persistent until back.
- [ ] 5.12 — Push breadcrumb entry (cached previous level nodes/edges/positions/camera). On settle complete, `phase = 'idle'`.
- [ ] 5.13 — Create `src/animation/collapse.ts`. Implements pull-in (400ms ease-in) → re-expand siblings (600ms) per ANIMATION.md.
- [ ] 5.14 — Collapse subscribes to `back`. Pops breadcrumb, restores cached positions/camera, fades siblings back in.
- [ ] 5.15 — Verify mid-explode `back` interrupt during `charging` snaps state back. During `bursting` and later, `back` is ignored until settle.

**Acceptance:** Clicking a folder runs the explode choreography end-to-end, children appear and settle around the camera, parent ring is visible. Right-click runs the collapse and returns to the previous level. Multiple levels deep works. Mark `[x]` and log.

---

## Phase 6 — Visual polish

**Spec docs to load:** RENDERING.md

- [ ] 6.1 — Create `src/scene/PostFX.tsx`. Add `EffectComposer` from `@react-three/postprocessing` with UnrealBloom (threshold 0.4, strength 0.8, radius 0.6).
- [ ] 6.2 — Add THREE.Fog (color `#050810`, near 4, far 14) on the scene.
- [ ] 6.3 — Add ChromaticAberration (offset 0.0008).
- [ ] 6.4 — Add Vignette (offset 0.5, darkness 0.6).
- [ ] 6.5 — Confirm geometry-per-type: folder = icosphere, file = box, task = octahedron, etc. (RENDERING.md geometry table).
- [ ] 6.6 — Tune emissive intensities per state (idle 1.0, hover 2.0, selected 3.0).
- [ ] 6.7 — Install `@fontsource/jetbrains-mono` and import in `main.tsx`.
- [ ] 6.8 — Create `src/scene/Labels.tsx`. Use drei `<Html>` overlay per node with the typography + visibility rules from RENDERING.md.
- [ ] 6.9 — Implement edge-particle pass: `Points` mesh sharing edge endpoints, fract(time*speed + phase) for position. 1-3 particles per edge.
- [ ] 6.10 — Visual diff against the Iron Man 2 reference. Adjust bloom strength and node emissive until the aesthetic matches "close enough."

**Acceptance:** Visual is recognizable as the Stark aesthetic: glowing nodes, dark space, particle-laden edges, bloomed atmosphere. Mark `[x]` and log a screenshot path in BUILDLOG.

---

## Phase 7 — Hand tracking

**Spec docs to load:** INTERACTION.md

- [ ] 7.1 — Create `src/input/one-euro-filter.ts` per INTERACTION.md.
- [ ] 7.2 — Add a "Start hand tracking" button in the UI corner. On click, request webcam permission, init MediaPipe HandLandmarker (GPU delegate).
- [ ] 7.3 — Create the detection loop (`requestAnimationFrame`, calls `detectForVideo`).
- [ ] 7.4 — Apply OneEuro filter to all landmark coordinates (126 filter instances).
- [ ] 7.5 — Create `src/input/gesture-classifier.ts` per INTERACTION.md. Implements all 5 gestures + per-hand state machine.
- [ ] 7.6 — Open-palm drag emits `rotate` commands with palm-center delta * sensitivity.
- [ ] 7.7 — Two-hand pinch + scale emits `zoom` commands from inter-hand distance change.
- [ ] 7.8 — Single pinch on node: ray from index_tip → raycast Nodes → emit `hover` on entry, `select` on release.
- [ ] 7.9 — Open palm push (z-velocity toward camera above threshold) emits `back`. Add 300ms cooldown.
- [ ] 7.10 — Index point emits passive `hover` only (no select).
- [ ] 7.11 — Build the debug HUD (top-right, toggle with `~`): webcam thumbnail with landmark overlay, gesture state per hand, raw vs filtered toggle, detection FPS.
- [ ] 7.12 — Tune OneEuro params (`min_cutoff`, `beta`) and gesture thresholds in the HUD until gestures feel responsive without jitter.
- [ ] 7.13 — Pause detection loop when window loses focus.
- [ ] 7.14 — Permission-denied fallback: gray out the hand-tracking toggle, surface "permission denied" message. Mouse still works.

**Acceptance:** All 5 gestures successfully drive navigation equivalent to mouse. End-to-end latency under 100ms. Mouse still works in parallel. Mark `[x]` and log.

---

## Phase 8 — Audio

**Spec docs to load:** AUDIO.md

- [ ] 8.1 — Create `src/audio/synth.ts` with `AudioEngine` class.
- [ ] 8.2 — Init `AudioContext` on first user gesture (the "Start" button is fine).
- [ ] 8.3 — Implement ambient bed (40 + 60 Hz sines, low-pass 200 Hz, gain 0.15, slow LFO modulation).
- [ ] 8.4 — Implement `hover` sound (filtered noise click).
- [ ] 8.5 — Implement `select` sound (click + 880 Hz chime).
- [ ] 8.6 — Implement `charge` sound (200→800 Hz exponential sweep, detuned).
- [ ] 8.7 — Implement `burst` sound (noise transient + chord stab at 220+330+440 Hz).
- [ ] 8.8 — Implement `collapse` sound (800→200 Hz descending sweep, 400ms).
- [ ] 8.9 — Implement `back` sound (120 Hz low-passed transient).
- [ ] 8.10 — Wire animation event hooks: charge/burst/collapse on explode/collapse phases.
- [ ] 8.11 — Wire `hover` and `select` from command bus.
- [ ] 8.12 — Add corner UI: mute toggle (M key), master volume slider, ambient on/off.

**Acceptance:** Every navigation action has audible feedback. Ambient bed is pleasant at default volume. Mute works. Mark `[x]` and log.

---

## Phase 9 — Second adapter + perf pass

**Spec docs to load:** ADAPTERS.md, RENDERING.md

- [ ] 9.1 — Add `git2` to `Cargo.toml`. Create `src-tauri/src/adapters/git.rs`.
- [ ] 9.2 — Implement `GitAdapter` per ADAPTERS.md skeleton. Root = HEAD commit. `list_children` returns parent commits.
- [ ] 9.3 — Node type = `Commit`. Metadata: author, timestamp, message (truncated).
- [ ] 9.4 — Add adapter picker UI: dropdown at startup or on a settings panel. Calls `set_adapter` command.
- [ ] 9.5 — Confirm engine handles git adapter without code changes (proves the abstraction).
- [ ] 9.6 — Profile with Chrome DevTools Performance tab. Identify hotspots.
- [ ] 9.7 — Verify 60fps held at 200 nodes with all post-FX on.
- [ ] 9.8 — If MediaPipe blocks main thread >5ms, move detection loop to a Web Worker.
- [ ] 9.9 — Verify InstancedMesh buffer updates are batched (single `needsUpdate` flush per frame, not per node).

**Acceptance:** Can swap between filesystem and git adapters from UI; both render correctly with the same engine. 60fps confirmed at 200 nodes with full post-FX. Mark `[x]` and log perf numbers.

---

## Phase 10 — Polish + ship-readiness

**Spec docs to load:** all

- [ ] 10.1 — Build production binary with `npm run tauri build`. Verify it runs.
- [ ] 10.2 — Test full user journey on each phase's acceptance criteria, top to bottom.
- [ ] 10.3 — Fix any visual regressions or input bugs surfaced.
- [ ] 10.4 — Write a one-page README.md at repo root: what Atlas is, how to run dev, how to build.
- [ ] 10.5 — Confirm CSP and permissions are correct in the production build.
- [ ] 10.6 — Bundle size check: target <15MB compressed.

**Acceptance:** Production binary runs the full v1 feature set. Mark `[x]` and log final build size + any open issues.

---

## After v1 (post-MVP candidates)

Surface to user before starting any of these:

- AST adapter (tree-sitter WASM): drilling into a file shows its functions/classes.
- Supabase / task adapter: repurpose for MetaJarvis workflows.
- Sibling halo: faint context outside current level.
- Compass indicator for off-screen nodes.
- Continuous semantic zoom (replace discrete).
- Cross-level edge rendering.
- Pagination / clustering for node counts > 200/level.
- Persistent settings.
- Real audio samples layered with synth.
- Screen-recording / GIF export.
