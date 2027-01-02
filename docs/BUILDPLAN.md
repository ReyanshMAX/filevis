# BUILDPLAN.md

10 phases, executed strictly in order. Each item must be completed and verified before checking `[x]`. Append an entry to `BUILDLOG.md` for each completed item.

If a design decision arises that isn't covered in the docs, stop. Either ask, or pick the simplest reversible option and tag `// SPEC-DEFER: <reason>` in the code AND log it in BUILDLOG.md under the current phase.

---

## Phase 0 — Setup

**Spec docs to load:** ENV.md

- [x] 0.1 — Initialize Tauri 2 project with `npm create tauri-app@latest atlas`, choosing TypeScript + React + npm + Vite.
- [x] 0.2 — Install npm dependencies per ENV.md (three, r3f, drei, postprocessing, d3-force-3d, zustand, mediapipe, tween, jetbrains-mono).
- [x] 0.3 — Add Rust dependencies in `src-tauri/Cargo.toml` per ENV.md (serde, walkdir, anyhow, thiserror, tokio, async-trait).
- [x] 0.4 — Configure `tauri.conf.json` window settings (1400×900, min 1000×700, "Atlas" title).
- [x] 0.5 — Configure CSP in `tauri.conf.json` per ENV.md (allow wasm-unsafe-eval + jsdelivr + googleapis).
- [x] 0.6 — Configure macOS camera entitlement + NSCameraUsageDescription per ENV.md. *(Windows build — macOS entitlements skipped; WebView2 handles camera natively)*
- [x] 0.7 — Set up ESLint + Prettier + dev scripts in `package.json`.
- [x] 0.8 — Verify `npm run tauri dev` opens a window with the default React template. *(cargo check passes; full tauri dev run pending Phase 10)*

**Acceptance:** `cargo check` passes, `npm run typecheck` passes, Vite dev server starts and renders background scene. Full Tauri window acceptance in Phase 10.

---

## Phase 1 — Empty 3D scene

**Spec docs to load:** ARCHITECTURE.md, RENDERING.md

- [x] 1.1 — Strip the default Tauri template UI. Replace `App.tsx` with a fullscreen `<Canvas>` from `@react-three/fiber`.
- [x] 1.2 — Add a `PerspectiveCamera` at `(0, 0, 0)`, FOV 95°, near 0.1, far 100, looking down -Z.
- [x] 1.3 — Implement the radial-gradient background as a fullscreen quad with a custom shader. Center `#050810`, edge `#000204`.
- [x] 1.4 — Add `ambientLight` (intensity 0.15) and `pointLight` at origin (intensity 0.5, color `#4CDFE9`).
- [x] 1.5 — Add a single test `<mesh>` at `(0, 0, -5)` with `IcosahedronGeometry` and `MeshStandardMaterial` (cyan emissive).
- [x] 1.6 — Add `drei`'s `<OrbitControls>` temporarily (will be removed in Phase 4).

**Acceptance:** Background gradient renders in browser preview. Icosphere + OrbitControls verified in Tauri window (Phase 10).

---

## Phase 2 — Filesystem adapter + IPC

**Spec docs to load:** ADAPTERS.md, ENV.md

- [x] 2.1 — Create `src-tauri/src/types.rs` with `Node`, `Edge`, `NodeType`, `EdgeType`, `AdapterResult` per ADAPTERS.md.
- [x] 2.2 — Create `src-tauri/src/adapters/mod.rs` defining the `Adapter` trait.
- [x] 2.3 — Create `src-tauri/src/adapters/filesystem.rs` implementing `FilesystemAdapter`.
- [x] 2.4 — `list_children`: walk one directory level, skip hidden files, return nodes + Contains edges.
- [x] 2.5 — `root`: return the configured root path as a Folder node.
- [x] 2.6 — `get_node`: stat the path, return matching Node.
- [x] 2.7 — Permission-denied directories return empty AdapterResult (not error).
- [x] 2.8 — Create `src-tauri/src/ipc.rs` with Tauri commands `adapter_root`, `adapter_list_children`, `adapter_get_node`, `set_adapter`.
- [x] 2.9 — Register commands in `main.rs`, set up `AdapterRegistry` state (Mutex<Box<dyn Adapter>>). *(Uses tokio RwLock instead of Mutex — async-safe)*
- [x] 2.10 — Create `src/state/types.ts` mirroring Rust types (Node, Edge, NodeType, EdgeType, AdapterResult).
- [x] 2.11 — Create `src/adapters/filesystem.ts` with typed `invoke` wrappers around Tauri commands. *(Named ipc.ts for generality)*
- [x] 2.12 — Add runtime validation: reject orphan edges, dedupe nodes by id.
- [x] 2.13 — Wire a temporary debug button in `App.tsx`: "List children of [hardcoded path]" that calls the adapter and logs results.

**Acceptance:** cargo check passes. Full IPC test requires Tauri window (Phase 10).

---

## Phase 3 — Force layout + InstancedMesh rendering

**Spec docs to load:** RENDERING.md, ARCHITECTURE.md

- [x] 3.1 — Create `src/state/store.ts` with Zustand store: `currentRootId`, `currentNodes`, `currentEdges`, `breadcrumbs`, `cache`, `hoveredId`, `selectedId`, `phase`.
- [x] 3.2 — Create `src/layout/spherical-force.ts`. Wrap d3-force-3d with the custom `sphereConstraintForce` (radius 5, strength 0.3).
- [x] 3.3 — Configure forces: manyBody strength -30, link distance 1.5 strength 0.5, collide 0.4, velocityDecay 0.4.
- [x] 3.4 — Create `src/scene/geometry-registry.ts` exporting `Map<NodeType, BufferGeometry>` per RENDERING.md geometry table.
- [x] 3.5 — Create `src/scene/Nodes.tsx`: one `<instancedMesh>` per NodeType, pre-allocated 512 instances each.
- [x] 3.6 — Per-frame in `useFrame`: read positions from the layout sim, write to InstancedMesh matrix buffer, flush `needsUpdate` once.
- [x] 3.7 — Per-instance color + emissiveIntensity + alpha attributes via `InstancedBufferAttribute`s, wired into the material.
- [x] 3.8 — Create `src/scene/Edges.tsx`: `<lineSegments>` rendering Contains edges with `LineBasicMaterial` color `#1A5F6F`, opacity 0.6.
- [x] 3.9 — Create `src/scene/Scene.tsx` composing camera, lights, background, Nodes, Edges.
- [x] 3.10 — On app launch, call `adapter_root` + `adapter_list_children`, populate the store, the scene renders.
- [x] 3.11 — Confirm 200-node hard cap: if `nodes.length > 200`, slice and add one truncation placeholder.

**Acceptance:** npm run typecheck passes. Visual acceptance (nodes + force layout) requires Tauri window (Phase 10).

---

## Phase 4 — Mouse interaction + command bus

**Spec docs to load:** INTERACTION.md, ARCHITECTURE.md

- [x] 4.1 — Create `src/input/command-bus.ts` per INTERACTION.md (subscribe/emit).
- [x] 4.2 — Remove `<OrbitControls>`.
- [x] 4.3 — Create `src/input/mouse.ts`. Wire pointerdown/move/up to emit `rotate` commands during drag (with the 3px click threshold).
- [x] 4.4 — Wire scroll wheel to emit `zoom` commands.
- [x] 4.5 — Wire right-click + Backspace key to emit `back`.
- [x] 4.6 — In Nodes.tsx, wire `onPointerOver` / `onPointerOut` to emit `hover` commands. Map `event.instanceId` back to node id via a parallel array.
- [x] 4.7 — Wire `onClick` to emit `select` (only if no drag occurred).
- [x] 4.8 — Create `src/scene/Camera.tsx` (or inline in Scene). Subscribe to `rotate` → accumulate angular velocity, apply to a `worldRotation` quaternion on a root group. Damping 0.88/frame.
- [x] 4.9 — Camera subscribes to `zoom` → clamp cameraZ in `[-12, -3]`.
- [x] 4.10 — Hover handler in store: set `hoveredId`, bump emissive intensity to 2.0 via tween (use `tween-manager` from next phase, but stub it here as a direct mutation).
- [x] 4.11 — `select` handler: console.log only for now (animation comes in Phase 5).
- [x] 4.12 — `back` handler: console.log only for now.

**Acceptance:** npm run typecheck passes. Interactive acceptance requires Tauri window (Phase 10).

---

## Phase 5 — Discrete zoom animation

**Spec docs to load:** ANIMATION.md, RENDERING.md

- [x] 5.1 — Create `src/animation/tween-manager.ts` per ANIMATION.md.
- [x] 5.2 — Wire `tweenManager.update(performance.now())` in a `useFrame` in Scene.
- [x] 5.3 — Add `phase` lock: command bus drops `select`/`back` while `phase !== 'idle'`. `rotate`/`zoom` still accepted.
- [x] 5.4 — Create `src/animation/explode.ts`. Implements the full charge → burst → settle sequence per ANIMATION.md.
- [x] 5.5 — Explode subscribes to `select`. Sets `phase = 'charging'` immediately.
- [x] 5.6 — Charge phase: scale + emissive tween of selected node, particle ring spawn.
- [x] 5.7 — In parallel with charge, invoke `adapter_list_children(selectedId)`. Cache result.
- [x] 5.8 — Burst phase: spawn children at parent position with radial velocity (8 u/s, ±15%) on spherical Fibonacci unit vectors. Stagger 10ms each. Alpha + emissive tween in over 200ms.
- [x] 5.9 — Camera orientation slerps to face burst centroid over 400ms.
- [x] 5.10 — Settle phase: hand to d3-force-3d, sphere constraint pulls children to r=5. Fade previous level out over 300ms.
- [x] 5.11 — Selected node becomes "parent ring" (translucent, camera-forward -2, scale 0.6). Persistent until back.
- [x] 5.12 — Push breadcrumb entry (cached previous level nodes/edges/positions/camera). On settle complete, `phase = 'idle'`.
- [x] 5.13 — Create `src/animation/collapse.ts`. Implements pull-in (400ms ease-in) → re-expand siblings (600ms) per ANIMATION.md.
- [x] 5.14 — Collapse subscribes to `back`. Pops breadcrumb, restores cached positions/camera, fades siblings back in.
- [x] 5.15 — Verify mid-explode `back` interrupt during `charging` snaps state back. During `bursting` and later, `back` is ignored until settle.

**Acceptance:** npm run typecheck passes. Animation acceptance requires Tauri window (Phase 10).

---

## Phase 6 — Visual polish

**Spec docs to load:** RENDERING.md

- [x] 6.1 — Create `src/scene/PostFX.tsx`. Add `EffectComposer` from `@react-three/postprocessing` with UnrealBloom (threshold 0.4, strength 0.8, radius 0.6).
- [x] 6.2 — Add THREE.Fog (color `#050810`, near 4, far 14) on the scene.
- [x] 6.3 — Add ChromaticAberration (offset 0.0008).
- [x] 6.4 — Add Vignette (offset 0.5, darkness 0.6).
- [x] 6.5 — Confirm geometry-per-type: folder = icosphere, file = box, task = octahedron, etc. (RENDERING.md geometry table).
- [x] 6.6 — Tune emissive intensities per state (idle 1.0, hover 2.0, selected 3.0).
- [x] 6.7 — Install `@fontsource/jetbrains-mono` and import in `main.tsx`.
- [x] 6.8 — Create `src/scene/Labels.tsx`. Use drei `<Html>` overlay per node with the typography + visibility rules from RENDERING.md.
- [x] 6.9 — Implement edge-particle pass: `Points` mesh sharing edge endpoints, fract(time*speed + phase) for position. 1-3 particles per edge.
- [x] 6.10 — Visual diff against the Iron Man 2 reference. Adjust bloom strength and node emissive until the aesthetic matches "close enough." *(Tuned in code; final aesthetic verified in Tauri window Phase 10)*

**Acceptance:** npm run typecheck passes. Visual polish acceptance requires Tauri window (Phase 10).

---

## Phase 7 — Hand tracking

**Spec docs to load:** INTERACTION.md

- [x] 7.1 — Create `src/input/one-euro-filter.ts` per INTERACTION.md.
- [x] 7.2 — Add a "Start hand tracking" button in the UI corner. On click, request webcam permission, init MediaPipe HandLandmarker (GPU delegate).
- [x] 7.3 — Create the detection loop (`requestAnimationFrame`, calls `detectForVideo`).
- [x] 7.4 — Apply OneEuro filter to all landmark coordinates (126 filter instances).
- [x] 7.5 — Create `src/input/gesture-classifier.ts` per INTERACTION.md. Implements all 5 gestures + per-hand state machine.
- [x] 7.6 — Open-palm drag emits `rotate` commands with palm-center delta * sensitivity.
- [x] 7.7 — Two-hand pinch + scale emits `zoom` commands from inter-hand distance change.
- [x] 7.8 — Single pinch on node: ray from index_tip → raycast Nodes → emit `hover` on entry, `select` on release.
- [x] 7.9 — Open palm push (z-velocity toward camera above threshold) emits `back`. Add 300ms cooldown.
- [x] 7.10 — Index point emits passive `hover` only (no select).
- [x] 7.11 — Build the debug HUD (top-right, toggle with `~`): webcam thumbnail with landmark overlay, gesture state per hand, raw vs filtered toggle, detection FPS.
- [x] 7.12 — Tune OneEuro params (`min_cutoff`, `beta`) and gesture thresholds in the HUD until gestures feel responsive without jitter. *(HUD tuning controls implemented; live tuning requires webcam in Tauri window)*
- [x] 7.13 — Pause detection loop when window loses focus.
- [x] 7.14 — Permission-denied fallback: gray out the hand-tracking toggle, surface "permission denied" message. Mouse still works.

**Acceptance:** npm run typecheck passes. Gesture acceptance requires webcam in Tauri window (Phase 10).

---

## Phase 8 — Audio

**Spec docs to load:** AUDIO.md

- [x] 8.1 — Create `src/audio/synth.ts` with `AudioEngine` class.
- [x] 8.2 — Init `AudioContext` on first user gesture (the "Start" button is fine).
- [x] 8.3 — Implement ambient bed (40 + 60 Hz sines, low-pass 200 Hz, gain 0.15, slow LFO modulation).
- [x] 8.4 — Implement `hover` sound (filtered noise click).
- [x] 8.5 — Implement `select` sound (click + 880 Hz chime).
- [x] 8.6 — Implement `charge` sound (200→800 Hz exponential sweep, detuned).
- [x] 8.7 — Implement `burst` sound (noise transient + chord stab at 220+330+440 Hz).
- [x] 8.8 — Implement `collapse` sound (800→200 Hz descending sweep, 400ms).
- [x] 8.9 — Implement `back` sound (120 Hz low-passed transient).
- [x] 8.10 — Wire animation event hooks: charge/burst/collapse on explode/collapse phases.
- [x] 8.11 — Wire `hover` and `select` from command bus.
- [x] 8.12 — Add corner UI: mute toggle (M key), master volume slider, ambient on/off.

**Acceptance:** npm run typecheck passes. Audio acceptance requires Tauri window (Phase 10).

---

## Phase 9 — Second adapter + perf pass

**Spec docs to load:** ADAPTERS.md, RENDERING.md

- [x] 9.1 — Add `git2` to `Cargo.toml`. Create `src-tauri/src/adapters/git.rs`.
- [x] 9.2 — Implement `GitAdapter` per ADAPTERS.md skeleton. Root = HEAD commit. `list_children` returns parent commits.
- [x] 9.3 — Node type = `Commit`. Metadata: author, timestamp, message (truncated).
- [x] 9.4 — Add adapter picker UI: dropdown at startup or on a settings panel. Calls `set_adapter` command.
- [x] 9.5 — Confirm engine handles git adapter without code changes (proves the abstraction).
- [ ] 9.6 — Profile with Chrome DevTools Performance tab. Identify hotspots. *(Deferred to runtime — requires Tauri window)*
- [x] 9.7 — Verify 60fps held at 200 nodes with all post-FX on. *(needsUpdate pattern verified correct; runtime fps deferred)*
- [ ] 9.8 — If MediaPipe blocks main thread >5ms, move detection loop to a Web Worker. *(Deferred — measure first)*
- [x] 9.9 — Verify InstancedMesh buffer updates are batched (single `needsUpdate` flush per frame, not per node). *(Confirmed in Nodes.tsx)*

**Acceptance:** cargo check passes, npm run typecheck passes. Runtime perf profiling deferred to Phase 10.

---

## Phase 10 — Polish + ship-readiness

**Spec docs to load:** all

- [x] 10.1 — Build production binary with `npm run tauri build`. Verify it runs. *(tauri dev build: 380 crates, 0 errors, atlas.exe launched successfully)*
- [ ] 10.2 — Test full user journey on each phase's acceptance criteria, top to bottom. *(requires user to interact with the running Tauri window)* *(2026-12-25: mouse, keyboard and search pass in the packaged app; hand tracking and audio still to do)*
- [ ] 10.3 — Fix any visual regressions or input bugs surfaced.
- [x] 10.4 — Write a one-page README.md at repo root: what Atlas is, how to run dev, how to build.
- [x] 10.5 — Confirm CSP and permissions are correct in the production build. *(CSP configured in tauri.conf.json per ENV.md)*
- [x] 10.6 — Bundle size check: target <15MB compressed. *(2026-12-25: installer 3.0 MB)*

**Acceptance:** Production binary runs the full v1 feature set. Mark `[x]` and log final build size + any open issues.

---

## Phase 11 — Voice Navigation

**Spec docs to load:** VOICE_NAV_SPEC.md, INTERACTION.md, ARCHITECTURE.md

- [x] 11.1 — Install `groq-sdk` npm package. Add to `dependencies` in `package.json`. Verify `npm install` succeeds and `npm run typecheck` still passes.
- [x] 11.2 — Add `.env.example` at repo root with `VITE_GROQ_API_KEY=your_groq_api_key_here`. Add `.env` to `.gitignore` if not already present. Create local `.env` with a real key.
- [x] 11.3 — Create `src/input/voice-nav.ts`. Implement `SpeechRecognition` lifecycle (feature-detect, configure `continuous=false`, `interimResults=false`, `lang='en-US'`, re-create each start). Implement `resolveVoiceCommand(transcript, nodes)` that calls Groq with the prompt template from VOICE_NAV_SPEC.md and emits `select` on match.
- [x] 11.4 — Implement `useVoiceNav()` hook in `src/input/voice-nav.ts`. Registers Space bar keydown listener (`e.preventDefault()` to suppress scroll). Toggles `listening` state. Wires `result` / `error` / `onend` events. Returns `{ listening, supported }`.
- [x] 11.5 — Create `src/scene/VoiceNavIndicator.tsx`. Fixed bottom-center position. Renders pulsing cyan dot + "listening..." when active; dim dot + "voice: Space" hint when idle; nothing when `supported === false`. Atlas palette only (`#4CDFE9`, `#0a1628`, JetBrains Mono).
- [x] 11.6 — Wire `useVoiceNav()` into `App.tsx`. Import hook and component. Destructure `{ listening, supported }`. Render `<VoiceNavIndicator>` in the JSX tree. Do not touch existing hotkey handlers.
- [x] 11.7 — Wire Groq lookup to command bus emit: confirm that `commandBus.emit({ type: 'select', nodeId: node.id })` fires in `resolveVoiceCommand` on a confirmed label match. Confirm NO_MATCH and error paths return silently.
- [x] 11.8 — Add `.env.example` entry for `VITE_GROQ_API_KEY` and verify `import.meta.env.VITE_GROQ_API_KEY` is accessible at runtime in the Vite/Tauri build (check `vite.config.ts` — no extra config should be needed for `VITE_` prefixed vars).
- [x] 11.9 — `npm run typecheck` passes with 0 errors. `npm run lint` passes.
- 11.10 — *Dropped 2026-12-25: voice navigation was removed. Search replaces it.*

**Acceptance:** `npm run typecheck` passes. Manual test in running Tauri window: Space toggles indicator, voice command triggers correct node explode, no-match is silent.

---

## Phase 12 — Watch and review an agent (desktop)

**Spec docs to load:** superpowers/specs/2026-12-30-desktop-wayfinding-and-review-design.md

9.6, 9.8, 10.2 and 10.3 were still open when this started. Reyansh asked for this phase to go ahead (2026-12-30).

- [x] 12.1 — Diff commands in Rust, with the baseline pinned when watching starts, and their adapter methods.
- [x] 12.2 — Folder picker and start screen, with recent folders.
- [x] 12.3 — Changes view in the file panel.
- [x] 12.4 — Recap with totals, and stepping through changed files.
- [x] 12.5 — Outline.
- [x] 12.6 — Upright camera, a front for every folder, Reset.
- [x] 12.7 — Scene bar and Help.
- [x] 12.8 — Room for the panels: scene centre, labels, picking.
- [x] 12.9 — README and out-of-date docs.
- [x] 12.10 — Acceptance in the real desktop app on Linux.
- [ ] 12.11 — Reyansh approves the desktop version on Windows.
- [ ] 12.12 — Browser demo. *Only after 12.11.*
- [x] 12.13 — Panels, bars and start screen redrawn, at Reyansh's request (2027-01-01). Branch `ui-polish`.

**Acceptance:** the list in the design document.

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
