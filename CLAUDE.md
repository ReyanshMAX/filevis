# CLAUDE.md

## Project overview

**Atlas** is a spatial 3D visualizer for files, projects, and tasks. The open folder sits at the centre of a spherical layout with its contents around it, and the camera looks at it from outside. Selecting a node "explodes" it into its children with a fly-through transition (discrete semantic zoom). Mouse and keyboard do everything. Hand tracking via webcam is optional and starts off.

Its job: you leave it open while a coding agent works, see where it is working, then review what it changed.

Designed as a **generic graph-rendering engine with pluggable adapters**. Filesystem and git history are implemented. Future adapters (AST, Supabase) plug in by implementing the same trait.

Aesthetic target: the Iron Man 2 scene where Stark discovers a new element. Cyan/blue glowing geometry in dark space, particle-laden transitions, bloom and depth fog. Replicated on a fixed 2D screen.

---

## Folder structure

```
├── CLAUDE.md              # this file
├── README.md
├── ENV.md
├── BUILDLOG.md            # the first version's log. A record, do not add to it
├── docs/                  # all spec docs (read before coding)
│   ├── ARCHITECTURE.md
│   ├── ADAPTERS.md
│   ├── RENDERING.md
│   ├── INTERACTION.md
│   ├── ANIMATION.md
│   ├── AUDIO.md
│   ├── BUILDPLAN.md       # phased build plan with checkboxes
│   ├── BUILDLOG.md        # session log, append as you go
│   ├── REVIVAL_PLAN.md    # a record
│   └── superpowers/specs/ # design of the current phase
├── scripts/               # checks, and the sample project's builder
├── src-tauri/             # Rust backend
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── src/
│       ├── main.rs
│       ├── lib.rs         # commands are registered here
│       ├── ipc.rs
│       ├── watch.rs       # live edits
│       ├── diff.rs        # changes compared with git
│       ├── types.rs
│       └── adapters/      # mod.rs, filesystem.rs, git.rs
├── src/                   # Frontend (TS + React + r3f)
│   ├── main.tsx
│   ├── App.tsx
│   ├── index.css
│   ├── state/
│   ├── scene/
│   ├── layout/
│   ├── input/             # hands/ holds the hand tracking
│   ├── animation/
│   ├── audio/
│   ├── ui/                # panels over the scene
│   └── adapters/
├── public/
├── package.json
├── tsconfig.json
└── vite.config.ts
```

---

## Tech stack

**Frontend:** Tauri 2 · Vite · React 19 · TypeScript · three.js · @react-three/fiber · @react-three/drei · @react-three/postprocessing · d3-force-3d · zustand · @mediapipe/tasks-vision · @tweenjs/tween.js · Web Audio API (native)

**Backend:** Rust · tauri · serde · tokio · anyhow · git2 · notify

Later adapters pull in: web-tree-sitter

---

## Code conventions

- **TypeScript strict mode**. No `any` without `// SPEC-DEFER:` justification.
- **Components are functions**, not classes. Hooks only.
- **r3f scene primitives** (`<mesh>`, `<instancedMesh>`) over imperative `new THREE.Mesh()`. Exception: hot paths where r3f reconciliation overhead matters (instance buffer updates).
- **State lives in Zustand**, not React Context, except for r3f-internal store hooks.
- **One InstancedMesh per geometry type**. Never one Mesh per node.
- **Input is uniform via the command bus**. Mouse and hand gestures emit the same command shapes. Renderer/animation never branch on input source.
- **Adapters never compute positions**. Layout is the engine's job.
- **All animation runs through the tween manager**. No ad-hoc `useFrame` mutations to scene properties.
- **Rust errors via `anyhow::Result`**, turned into a message for the user in `ipc.rs`.
- **Filenames in `kebab-case.ts`**, components in `PascalCase.tsx`.

---

## Dev commands

```bash
npm run tauri dev       # full dev (Rust + frontend)
npm run dev             # frontend only (no native shell)
cargo check             # in src-tauri/, fast Rust syntax check
cargo clippy            # in src-tauri/, lints
npm run lint            # eslint
npm run typecheck       # tsc --noEmit
cargo test              # in src-tauri/, backend tests

# Browser checks, with `npm run dev` running. DESKTOP=1 adds a pretend desktop backend.
node scripts/run-check.mjs scripts/journey.js        # also live-check.js, hands-check.js

# The real desktop app on Linux, after: npx tauri build --debug --no-bundle
node scripts/desktop-app-check.mjs
```

Without a GPU the checks render in software. Run at most three at a time, `scene-check` and `hands-check` alone, and not beside the running app: under load they time out and fail in places that have nothing to do with the change. Compare frame rates only by alternating two versions.

The frontend has no unit test framework. The checks above cover it, with manual acceptance per BUILDPLAN.md phase.

---

## Doc routing (per phase)

When working on a phase, load CLAUDE.md, BUILDPLAN.md (your phase only), BUILDLOG.md, and the spec docs listed below.

| Phase | Spec docs to load |
|---|---|
| 0 — Setup | ENV.md |
| 1 — Empty scene | ARCHITECTURE.md, RENDERING.md |
| 2 — FS adapter + IPC | ADAPTERS.md, ENV.md |
| 3 — Force layout + InstancedMesh | RENDERING.md, ARCHITECTURE.md |
| 4 — Mouse + command bus | INTERACTION.md, ARCHITECTURE.md |
| 5 — Discrete zoom animation | ANIMATION.md, RENDERING.md |
| 6 — Visual polish | RENDERING.md |
| 7 — Hand tracking | INTERACTION.md |
| 8 — Audio | AUDIO.md |
| 9 — Second adapter + perf | ADAPTERS.md, RENDERING.md |
| 12 — Watch and review an agent | superpowers/specs/2026-12-30-desktop-wayfinding-and-review-design.md |

---

## Rules for agents

- **Strict phase ordering.** Do not begin Phase N+1 until every item in Phase N is `[x]` in BUILDPLAN.md and acceptance has been verified.
- **One item at a time.** For each item: implement → verify → mark `[x]` → append BUILDLOG entry → move on.
- **Read BUILDLOG.md before starting a phase.** It carries forward decisions, deviations, and blockers from previous phases. Do not assume the spec was followed verbatim.
- **If a design decision arises that isn't covered in the docs, do not invent.** Pause and ask, or pick the simplest reversible option and tag it `// SPEC-DEFER: <reason>` in the code and in BUILDLOG.md under the current phase.
- **If a blocker requires external action** (missing dependency, webcam permission, OS-level issue), stop and surface it. Document in BUILDLOG.md.
- **Spec is authoritative.** If the spec is wrong, flag it. Do not silently work around it.

---

## What's deferred (not in v1)

- Sibling halo (faint context outside current level)
- Compass indicator for off-screen nodes
- Continuous semantic zoom
- Cross-level edge rendering
- Pagination / clustering when node count > 200 per level
- Persistent settings (volume, FOV, filter cutoffs)
- Real audio samples (pure synth in v1)
- AST adapter (tree-sitter)
- Supabase / task adapter
- Tauri mobile build
