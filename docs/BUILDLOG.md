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

---

## Revival Phase 0 — Baseline (2026-12-25)

Measured at `80daaae` on Windows 11, Intel integrated graphics (Core Ultra 7 155U), 60 Hz display.
Nothing in `src/` or `src-tauri/` was changed.

### Results
| Check | Result |
|---|---|
| `npm ci` in a fresh clone | pass, 373 packages, 34 s |
| `npm run typecheck` | pass, 0 errors |
| `npm run lint` | **fail**, 87 errors (all `no-undef`: eslint config lacks browser globals), 3 warnings |
| `vite build` | pass, 1,393.78 kB JS (394.33 kB gzip) |
| `cargo check` | pass, 1 warning (`Adapter::name` unused) |
| `npm run tauri dev` | launches; 28 nodes in store, **0 with a finite position**, 0 edges |
| Browser (`:1420`) | 0 nodes; `invoke` undefined error, as expected without a Tauri shell |
| Frame rate, no nodes visible | 35–45 fps; static-page control in the same window 59–60 fps |

### Root cause of the invisible nodes (not in REVIVAL_PLAN or PROPOSAL)
`spherical-force.ts` calls `forceSimulation(nodes).numDimensions(3)`. The constructor initialises
nodes in 2D, and `numDimensions()` re-initialises forces but not nodes, so `vz` stays undefined and
`z` is NaN after the first tick. Reproduced headlessly for every N tried, 1–201, and live in Tauri.
It is deterministic, not the intermittent divergence PROPOSAL describes. `b61c623` escaped it because
`initNodePositions` set `vz = 0` on the same objects the sim used; `122ce0e` split seeding and sim into
two effects that rebuild the objects without velocities.

Passing the dimension to the constructor, `forceSimulation(nodes, 3)`, gave no NaN headlessly, but the
force constants are then wrong: 201 nodes settle at a median radius of 21.6–21.9 (target 5, camera at 8).
The layout needs retuning together with the fix.

### REVIVAL_PLAN diagnosis points that differ at HEAD
The plan describes `e41d86d`; three later commits are on main.
- C (camera): the sync half is fixed by `a9533ce`. Per-frame orientation writes to zustand remain.
- I (labels): replaced by a per-frame DOM overlay in `f8e4486`. The remaining corner-pin is the NaN bug.
- Diagnostic spheres: already removed in `a9533ce`.
- E (empty folder): `_simAlphaRef` is 0 after a settled level, so by reading the code the lock needs a
  sim interrupted mid-run. Not reproduced yet.
- H (icons): the PNGs exist locally but `.gitignore` has `*.png`, so a fresh clone lacks them.
- B, D, F, G hold by code reading. B also confirmed live: every contains edge is filtered.

### Also found
- `forceLink` throws `node not found` if an edge's source is not a sim node, so fixing B by only
  exempting the root in validation would crash the sim.
- `TweenManager.add` sets its own `onComplete`; tween.js keeps one callback, so callers' `onComplete`
  handlers (including the override cleanup in `collapse.ts`) never run.
- A build made with `.env` present contains the key (confirmed by searching `dist`).

### Changed
- `.env` untracked and added to `.gitignore`. The key is still in history (`122ce0e`).

### Not tested
Hand tracking, camera permission in WebView2, audio, `tauri build`, git adapter, the cause of the
low frame rate.

---

## Revival Phases 1 to 3 — Core, search, preview (2026-12-25)

### Second root cause
tween.js 25 only advances tweens that belong to a `Group`; `TWEEN.update()` ignores the rest. No Atlas
animation had ever run. Exploded children were set to alpha 0 and never faded in, so they would have
stayed invisible even with valid positions. `TweenManager` now owns its groups.

### Decisions
- **Open node at the centre.** This settles the edge problem: edges run from the centre to each child
  and are derived by the engine, so adapters no longer return any that matter.
- **Replaced rather than patched:** `explode.ts` and `collapse.ts` became `transitions.ts`. Both relied on
  tweens that never ran and on simulation energy to leave `settling`. Phases now end on timers and carry
  an epoch, so a new load cancels a running transition.
- **Camera orientation left zustand** for `camera-rig.ts`, shared by mouse, transitions and (later) hands.
- **Layout:** total charge is constant instead of per node, and speed is capped. RENDERING.md's constants
  (-30 per node, constraint 0.3) are superseded.
- **One shader patch** in `Nodes.tsx`, although shader work was cut. Emissive was shared, so hover and
  selection were close to invisible, and hand input depends on that feedback.
- **Bloom multisampling 8 to 0**, chromatic aberration removed.
- **Search index** walks the tree in the background, up to 5,000 nodes. The plan allowed level-only search.
- **Voice navigation removed**, with groq-sdk. Search replaces it.
- **Sound starts off.** Audio has still not been listened to.
- `SPEC-DEFER`: hand controls show in dev builds only, until verified.

### Measured
| | |
|---|---|
| Layout, 1 to 201 nodes | settles at radius 5.00 to 5.04 in 1.5 s, no invalid positions |
| Frame rate, desktop app, 1925x1170 | 61 fps with 13 and with 201 nodes (Phase 0: 35 to 45 with none) |
| `scripts/journey.js`, browser | 19 of 19 |
| `scripts/journey.js`, desktop dev app on a real folder | 19 of 19, no console errors |
| Desktop only | home folder on first launch (40 nodes), bad path reported and scene kept, git history opens |
| Rust | 19 tests pass, clippy clean |
| Lint | 0 errors (Phase 0: 87) |

### Key purge
`.env` was removed from every commit on all branches and `main` was force-pushed. A fresh clone contains
no trace. GitHub may still serve the old commits by SHA to people with repo access, so the key must be
rotated.

---

## Revival — Review fixes, web bundle, packaged app (2026-12-25)

An independent review of the rebuilt core reported 10 bugs, 5 of them reproduced against the real modules.
All were fixed. The worst: one arrow-key press span the scene about 152 degrees instead of 17, and Back
stopped working if you pressed Escape while a slow folder was opening.

### Decisions
- `AdapterResult.edges` became `total`. The frontend never read edges, and for a 100,000-entry folder they
  were 17 of 43 MB. Rust now returns at most 5,000 children plus the real count.
- Search budget raised from 5,000 to 15,000 nodes, plus 3,000 for each folder opened by hand. Folders over
  2,000 entries are indexed only when opened.
- `set_adapter` calls are numbered, so a slow one cannot replace a newer one.
- Tauri CSP: added `ipc:` and `http://ipc.localhost` to `connect-src`, and `font-src 'self' data:`. Blocked
  fonts showed up only in the packaged app.

### Measured
| | |
|---|---|
| `scripts/journey.js`, browser | 24 of 24 |
| `scripts/demo-check.js`, production bundle, fresh context | 8 of 8, no outside hosts contacted |
| Web bundle | about 365 kB of JS gzipped, plus 64 kB for the sample project; no key or personal strings |
| Packaged app, home folder and `atlas-sample` | 10 of 10; 61 fps with 40 nodes, while indexing, and with 201 nodes |
| Installer / executable | 3.0 MB / 10.8 MB |
| Rust | 20 tests pass, clippy clean |

### Known gaps
- Hand tracking has not been tested. Release builds hide it.
- Audio plays without errors but nobody has listened to it.
- three.js logs one deprecation warning (`THREE.Clock`), from react-three-fiber.

---

## Revival — Demo deployed (2026-12-25)

Live at https://atlas-files-omega.vercel.app (Vercel project `atlas-files`), built from `main` at `32a32ae`.

- `scripts/demo-check.js` against the live link in a fresh signed-out context: 8 of 8, first labels in 750 ms,
  no console errors, no outside hosts contacted. The script now points at the live link by default.
- Live HTML, JS and CSS scanned: no key or personal strings. `/.env` returns 404.
- Deployed with the Vercel CLI from a clean `git archive` of `main`, so untracked files such as `.env` cannot
  be uploaded. The project is not connected to GitHub: a push does not redeploy.

Next: hand tracking.

---

## Revival — Live edits, open in native apps (2026-12-25)

Built by a backend agent (`src-tauri/`) and a frontend agent (`src/`) against a fixed contract in
`src/adapters/adapter.ts`, then reviewed and tested together. Both features were asked for by the user and
moved ahead of hand tracking.

### Decisions
- The source is a file watcher (`notify`), not agent logs. It catches edits from any tool, including shell
  commands, but cannot say who made them, so the feature is called "Live edits". SPEC-DEFER: naming the agent
  from Claude Code's session logs.
- One watch at a time, on the top folder. Batches are sent 150 ms after the last change, 400 ms at most, up to
  200 edits. A temp file renamed over its target arrives as one edit.
- The open level is updated in place. New nodes go into the widest gaps and nothing else moves.
- The browser demo replays a scripted session, labelled "Replay of sample edits".
- `Open` refuses program types (`.exe`, `.bat` and similar). `O` is one key, and opening these would run them.
  `.js` is not on the list: Windows runs it only where no editor has claimed it.
- Review fix: Follow and the panel now read their way down to folders the search index has not reached.
  Before, an edit deep below the home folder was skipped.

### Measured
| | |
|---|---|
| Rust | 42 tests pass, clippy clean |
| Simulated agent, 20 quick edits | 20 reported, in 40 of 40 runs |
| Tauri app, real files | 7 of 7 edits shown, none from `.git`, `node_modules` or temp files; Follow opened a new nested folder; 61 fps |
| Tauri app, home folder | Follow reached a file in `Desktop/atlas-live-test/firmware/src` |
| Open, Show in File Explorer, open folder | Notepad and Explorer opened the right items, also with spaces, `&` and `ü` in the name; `.bat` was refused |
| `scripts/live-check.js` | 27 of 27, twice; one earlier run stopped at its first click, straight after the dev server's first page load |
| `scripts/journey.js` | 24 of 24 |
| `scripts/demo-check.js`, local production build | 9 of 9 |
| Packaged app | 5 of 5: watches, shows a real edit, follows it, no console errors. Installer 3.1 MB |

The installer was run on the development laptop. The installed app opened the home folder and this repository.

### Known gaps
- Renaming, moving or recycling a whole folder reports nothing for the files inside.
- Not tested with a long real agent session, on macOS or Linux, or with a screen reader.

---

## Revival — Hand tracking (2026-12-25)

### Why June's recogniser was replaced, not fixed
`hands.ts`, `gesture-classifier.ts` and `DebugHUD.tsx` are gone. They had never run. The picture was not
mirrored, so every movement was backwards. Pinch and pointing were judged by distance in the picture, so they
changed with how far away the user sat. Filters belonged to a detection's position in a list, so they swapped
between hands. Detection ran on the drawing thread. The command bus, the camera request, the One Euro filter
and the MediaPipe model stay.

### Decisions
- `src/input/hands/`: `worker.ts` detects, `pose.ts` reads one hand, `gestures.ts` turns hands into the same
  commands the mouse sends, `calibration.ts` fits the pinch to the user, `tracker.ts` runs the camera.
- Pinch and finger positions come from MediaPipe's coordinates in metres, relative to the palm.
- The model and its WebAssembly are bundled (19 MB), so nothing is downloaded and the CSP no longer allows
  jsdelivr or googleapis. BUILDPLAN had put the worker off. Detection takes 30 ms or more, two drawn frames.
- GPU detection on a 320 px picture. Median per frame on this laptop (Core Ultra 7 155U, integrated graphics):
  GPU 30 ms at 320 px and 103 ms at 640 px, CPU 106 to 181 ms.
- The scene draws at pixel ratio 1 while hands are on, because it shares the GPU with detection.
- Pointing never goes up a level through the centre node: it is too easy to do by accident. A pinch does.
- The camera starts only when asked, and never at launch.

### Measured
| | |
|---|---|
| `scripts/hands-check.js`, simulated hands with jitter | 23 of 23; cursor wobble about 1 px; 60 fps |
| Photo of two hands as the camera picture | both found, skeleton in the right place |
| Detections per second with hands in view, Chrome | 9 to 23, depending on what else uses the GPU; scene 55 to 60 fps |
| Production build under the desktop CSP | starts, finds both hands, no outside hosts, no errors |
| `journey.js` / `live-check.js` / `demo-check.js` | 24 of 24 / 27 of 27 / 9 of 9 |

### Known gaps
- Nobody has used it at a camera yet. Real hands, light, and the camera prompt in WebView2 are untested.
- With a second Atlas open on the same GPU, detections fall below 10 per second.

## Revival — Fists instead of pinches (2026-12-25)

First use by a person at a real camera: pinches were recognised badly, and selecting was unreliable.

### Decisions
- **A closed fist is the only grab**, at the user's request. `pose.ts` gives each finger a curl from how far it
  bends and how far it reaches, and takes the middle two of four. Photos: loosely open fingers read 0 to 0.2,
  curled ones near 1. A straight index finger is pointing, never a fist.
- **Selecting has one way**: close on a node, open again. Pointing and waiting is gone. It opened things nobody
  asked for, and a closing hand passes through it.
- The cursor follows the palm, not the fingertips, which moved as the hand closed.
- The target is what was aimed at before the hand began to close. It holds on against neighbours, names count,
  and a circle marks it. It is amber while held.
- The centre must be hit exactly, because hands rest there and it goes up a level.
- Closing on a spinning scene only stops it. A hand that arrives as a fist holds nothing until it opens.
- Hands may be missed for 0.5 s, fists for 0.7 s. One odd detection changes nothing unless it is clear and
  detections are slow.

### Measured
| | |
|---|---|
| `scripts/hands-check.js`, simulated hands with jitter | 34 of 34; 60 fps; 29 detections per second |
| Photos of open and pointing hands as the camera picture | never read as closed |
| Photo of two hands, detections per second | 15 to 29; drawing the scene less often did not reliably help |
| `journey.js` | 24 of 24 |

### Known gaps
- No photo or person making a real fist has been through this version. Only curled fingers in the pointing photo.

## Revival — Open a file in its app by hand (2026-12-26)

The user, after trying fists at a real camera: "much better". Asked for a way to actually open the file.

### Decisions
- Close on a file: show it, as before. Close on it again, or anywhere on its panel: open it in its default app.
  Desktop only. New bus command `open`, the same path as the `O` key and the Open button.
- While a file's panel shows, a hand over it aims at that file, not at whatever is hidden behind the panel.
- A second close counts from 180 ms after the first let go (a fist misread as open for two detections must not
  start an app), and not for 2.5 s after opening (apps start slowly).
- The panel now says "show" for files and "open" for folders. It said "open" for both.
- "Opening ... in its app" shows for every way of opening.

### Measured
| | |
|---|---|
| `scripts/hands-check.js` | 41 of 42; the new desktop part uses a pretend backend |
| Failed: 50 fps while turning by hand | 43 fps, with the user's Atlas open on the same GPU. It was 60 without |
| `journey.js` | 24 of 24. 40 fps at 201 nodes with hands off, 61 before, so the load is not from this change |
| Desktop checks with a pretend backend (not in the repo) | all pass |

### Known gaps
- No real app has been opened by a real hand yet. The backend command behind it was checked before.

## Revival — Demo updated (2026-12-27)

The user confirmed that opening a file by hand works in the installed app. `main` (`98d37ad`) is pushed and
deployed to https://atlas-files-omega.vercel.app from a clean export, by CLI.

| Live link, signed out | |
|---|---|
| `scripts/demo-check.js` | 9 of 9, first labels after 1.8 s, no outside hosts |
| Hands, with a photo of two hands as the camera picture | both found, about 20 detections per second, no errors |
| Key or personal strings in the bundle | none |

Not checked on the live link: a real webcam and its permission prompt.

## Phase 12 — Watch and review an agent, desktop (2026-12-31)

Answers the hackathon feedback: easier to find your way around, and a clear use. Design:
`superpowers/specs/2026-12-30-desktop-wayfinding-and-review-design.md`. The browser demo waits for approval.

### Decisions
- A diff compares with the commit from when watching started, so it stays after the agent commits. A repository the
  agent makes itself is compared with nothing. **Start over** begins a new comparison.
- There is no active folder in the backend any more. `open_source` gives each opened folder a number and every command
  names it, so a slow or failed folder switch can't touch the folder on screen.
- Working files are read with `std::fs`, not mapped by libgit2: a mapped file could make an agent's save fail on
  Windows, or end Atlas on Linux.
- The view is stored as yaw and pitch, so the world can't roll. Every folder opens at a front chosen so that its items
  and names hide each other as little as possible.
- Panels reserve their space in `scene/viewport.ts`. Camera, labels, picking and hands all read the shift from there.
- On Linux, a new folder is searched once for files written before its watch began.
- 9.6, 9.8, 10.2 and 10.3 were still open when this phase started.

### Fixed after two reviews
Lost baselines on a quick folder switch, work hidden after `git init`, the mapped files, a recap lost with Live edits
off, a review that lost its place, search picks and Up presses lost during a transition, panels over items.

### Measured
| | |
|---|---|
| `scripts/desktop-app-check.mjs`, real app on Linux, real git repo | 44 of 44, 51 s |
| `journey` / `live-check` / `hands-check` / `scene-check` | 24 / 27 / 50 / 39, all pass |
| `shell-check` / `review-check` / `review-flow-check`, pretend desktop | 104 / 67 / 37, all pass |
| `cargo test`, Linux | 75 of 77, see known gaps |
| Typecheck, lint, clippy for Linux and Windows, web build | clean |

`scene-check` crashed once when `hands-check` ran beside it on a fresh dev server, because Vite reloaded the page. It
passed alone.

### Known gaps
- Nothing has run on Windows. It compiles for Windows with MinGW, not with MSVC. Wine did not start here, so not even
  the tests ran.
- `cargo test` on Windows may not start ("entry point not found"), because the dialog plugin needs a manifest that Tauri
  gives the app but not the tests.
- Not checked: the frame rate on a real GPU, a real camera with the new layout, sound, a screen reader, a network share.
- Two watcher tests fail on Linux: a file saved by replacing it is called created instead of modified.
- Files that existed before the agent made the repository count as new.
- At 1000 x 700 some items can sit under a panel, or stay unnamed, while both sides are open.
- Without git there is no diff, and the panel says so only after the first edit.

---

## Phase 12 — Panels and bars redrawn (2027-01-01)

Branch `ui-polish`. Reyansh asked for a better interface for the desktop app. The scene was left as it is.

### What changed
- One meaning per colour: blue and cyan say what a thing is, pink what the agent touched, yellow what you selected.
  Controls are neutral, and one button at a time is solid. Sizes, radii and colours are variables in `index.css`.
- The changes panel comes before the outline when there is little room. It has the review button, and now also Follow
  and pause, which were in the footer. It stays while paused, so there is a way to resume.
- The file panel has one fixed height for edited files. Previous, Next and the buttons of the bar no longer move.
- Search results and edits show the folder from the top of the project. Long paths keep the file's name. Counts of 0
  are left out.
- Change folder starts with the recent folders. The first run has a picture that explains the colours.
- Icons are Lucide paths in `ui/Icon.tsx`, without a new dependency.

### Found on the way
- The line to the file panel was written to the page on every frame, also when nothing moved, and the browser painted
  the area around it again each time. It is now written only when it changes, and has a layer of its own. Software
  rendering in a review: 33 to 56 fps before, 56 to 60 after.
- At 1000 px the left column may take 296 px. With 8 more, a name in the scene is lost.

### Measured
| | |
|---|---|
| `shell-check` / `review-check` / `review-flow-check` | 105 / 67 / 40, all pass |
| `journey` / `demo-check` / `scene-check` | 24 / 9 / 39, all pass |
| `live-check` | 26 of 27. Frame rate fails in software rendering, as on `main` |
| `hands-check` | Not reliable here without a GPU. Served alike, `main` and this branch both got from 7 to 49 of 50 |
| Real app on Windows, real git repo | 10 screens, no errors, 60 fps in a review |
| Typecheck, lint, web build | clean |

Checks that find a button by its name were changed with the names. New ones: five files fit at 1283 x 780, nothing moves
during a review, and a search result says where it is.

### Known gaps
- `desktop-app-check.mjs` was changed for the new names but not run: it needs Linux.
- Not checked: a real camera, sound, a screen reader.
- The demo shares these files, so its next deploy gets them too.
