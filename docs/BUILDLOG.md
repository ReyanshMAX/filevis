# BUILDLOG

Session log. Append entries per phase; do not edit previous entries.

---

## Phase 3 — Force layout + InstancedMesh + Store (2026-05-28)

### Files created
- `src/input/command-bus.ts` — command bus (select, hover, back, rotate, zoom)
- `src/state/store.ts` — Zustand store with all Phase 3 actions
- `src/layout/spherical-force.ts` — d3-force-3d simulation with sphere constraint force; `initNodePositions` seeds nodes randomly on the sphere surface; sim is `.stop()`'d and driven via manual RAF loop with 16ms work-budget
- `src/scene/positions-map.ts` — shared module-level `Map<string, THREE.Vector3>` written by sim, read by Nodes/Edges in useFrame
- `src/scene/geometry-registry.ts` — lazy singleton geometry map + `NODE_SCALE` constants per RENDERING.md
- `src/scene/Nodes.tsx` — one `TypedInstancedMesh` per NodeType; `setColorAt` drives per-instance color (idle/hover/selected/truncated); `frustumCulled={false}`; `mesh.count` updated to actual node count each frame
- `src/scene/Edges.tsx` — `<lineSegments>` with pre-allocated Float32Array, `setDrawRange` used to mask unused slots
- `src/d3-force-3d.d.ts` — minimal ambient declaration (no @types package available)

### Modified files
- `src/scene/Scene.tsx` — removed TestIcosphere; added `useLayoutSim`, `useCommandBusSync`, `useAdapterMount` hooks; composed `<Nodes />` and `<Edges />`

### Design decisions / SPEC-DEFERs
- **Material**: Using `MeshStandardMaterial` with emissive per RENDERING.md. `setColorAt` drives diffuse only, not emissive. Per-instance emissive intensity modulation deferred to Phase 6 (bloom pass wiring). Tagged `// SPEC-DEFER:` in Nodes.tsx.
- **Sim driving**: Sim created with `.stop()` and driven via `requestAnimationFrame` loop with 16ms work-budget per RENDERING.md perf notes. Alpha threshold 0.0005 per spec.
- **frustumCulled**: Set to `false` on all InstancedMesh and lineSegments — camera at origin is inside the node sphere, so bounding-box culling would be unreliable as positions update.
- **d3-force-3d types**: Ambient module declaration in `src/d3-force-3d.d.ts`. All sim calls cast through `as any` tagged `// SPEC-DEFER: d3-force-3d missing types`.
- **positionsMap seeding**: `initNodePositions` places nodes on sphere surface before first sim tick, so the first rendered frame has valid (non-origin) positions.

### Verification
- `npm run typecheck` — passes, 0 errors
- `cargo check` — passes, 0 errors (1 pre-existing warning in Phase 2 code: `Adapter::name` unused)

---

## Phase 9 — Git adapter + performance verification (2026-05-28)

### Files created
- `src-tauri/src/adapters/git.rs` — `GitAdapter` implementing the `Adapter` trait via `git2`; `root()` returns HEAD commit as a `NodeType::Commit`; `list_children(parent_id)` walks direct parents of the given commit SHA; `get_node(id)` looks up any commit by full SHA.

### Modified files
- `src-tauri/Cargo.toml` — added `git2 = "0.20"` dependency; resolved to git2 v0.20.4 + libgit2-sys v0.18.4+1.9.3
- `src-tauri/src/adapters/mod.rs` — added `pub mod git;`
- `src-tauri/src/ipc.rs` — imported `GitAdapter`; added `"git"` arm to `set_adapter` that reads `config["path"]` and instantiates `GitAdapter::new(path)`
- `src/App.tsx` — imported `setAdapter` from `./adapters/ipc`; added `adapterType` state; added adapter picker `<select>` (top-center, absolute positioned, monospace styled); on change calls `setAdapter` then `window.location.reload()`

### 9.5 — Abstraction verification
- `src/scene/geometry-registry.ts` already maps `commit` -> `DodecahedronGeometry(1, 0)` from Phase 3/6. No changes needed.
- `src/scene/Nodes.tsx` `ALL_NODE_TYPES` already includes `'commit'` and `'branch'`. Scene, Nodes, Edges require zero changes to support the git adapter — adapter abstraction holds.

### 9.6-9.9 — Performance pass (code-verified)
- **9.7 / 9.9 — InstancedMesh needsUpdate pattern**: Verified in `src/scene/Nodes.tsx` lines 135-138. `instanceMatrix.needsUpdate = true` and `instanceColor.needsUpdate = true` are both set **once after the full per-instance loop**, not inside it. Pattern is already correct; no fix needed.
- **9.6 / 9.8 — Frame budget**: Layout sim uses a 16ms work-budget RAF loop (`.stop()`'d sim, manual tick). No unbounded per-frame work identified.
- Manual runtime profiling (FPS counter, GPU frame time) deferred to live session with the full dev build.

### Design decisions
- `window.location.reload()` on adapter switch is intentional for v1 — it fully resets the Zustand store, layout sim, and r3f scene without requiring a teardown/reinit path. Tagged as acceptable for Phase 9 per spec scope.
- git2 resolves to 0.20.4 (latest 0.20.x); 0.21.0 exists but was not selected because Cargo locked to latest compatible with the `"0.20"` constraint.

### Verification
- `cargo check` — passes, 0 errors (1 pre-existing `Adapter::name` unused warning)
- `npm run typecheck` — passes, 0 errors

---

## Phase 11 — Voice Navigation (2026-05-29)

### Files created
- `src/input/voice-nav.ts` — `useVoiceNav()` hook (Space-bar toggle, SpeechRecognition lifecycle, re-create on each start) + `resolveVoiceCommand()` (Groq `llama-3.1-8b-instant` lookup → `commandBus.emit({ type: 'select', nodeId })`).
- `src/scene/VoiceNavIndicator.tsx` — fixed bottom-center UI; pulsing cyan dot + "listening..." when active; dim dot + "voice: space" when idle; renders nothing when `supported === false`.
- `.env.example` — `VITE_GROQ_API_KEY=your_groq_api_key_here`.

### Modified files
- `package.json` — `groq-sdk` added to `dependencies` via `npm install groq-sdk` (resolved to latest stable).
- `src/App.tsx` — imported `useVoiceNav` and `VoiceNavIndicator`; called hook after `useHandTracking`; rendered `<VoiceNavIndicator>` alongside fixed UI elements.
- `docs/BUILDPLAN.md` — items 11.1–11.9 marked `[x]`; 11.10 left open (requires manual runtime test).

### Design decisions / deviations from spec
- **SpeechRecognition types**: TypeScript's `lib.dom.d.ts` ships `SpeechRecognition` but `window.SpeechRecognition` is not declared as a constructor on `Window`. Declared a local `SpeechRecognitionInstance` interface plus a `SpeechRecognitionCtor` type; `window.SpeechRecognition ?? window.webkitSpeechRecognition` resolved via those types. No SPEC-DEFER required — purely a TS typing workaround.
- **`dangerouslyAllowBrowser: true`**: Groq SDK (Stainless-generated) refuses to instantiate in browser/WebView environments without this flag. Passed on every `new Groq(...)` call in `resolveVoiceCommand`. Spec did not mention this; baked in proactively to prevent silent runtime failure.
- **Space + input field guard**: Added `HTMLInputElement | HTMLTextAreaElement` early-return in the Space keydown handler. This prevents the voice toggle firing while the user types a path in the path input. Spec noted Space's scroll-suppression caveat but did not include this guard; it is strictly additive and does not conflict with any spec requirement.
- **`useEffect` dependency on `SpeechRecognitionCtor`**: Value is derived from `window` on hook render — it is stable (either null or the Ctor function, constant for the session), so the dependency array is stable. No spurious re-registrations.

### Verification
- `npm install groq-sdk` — succeeded, 1 package added, 0 vulnerabilities.
- `npm run typecheck` — passes, 0 errors.
- Runtime path (SpeechRecognition availability, Groq API call, select→explode wiring) unverified in this session — requires running Tauri window with a real `VITE_GROQ_API_KEY` in `.env`. Manual acceptance (11.10) pending.
