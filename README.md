# Atlas

Spatial 3D visualizer for files, projects, and tasks. The camera sits at the center of a spherical layout; data nodes surround it. Selecting a node explodes it into its children with a fly-through transition. Hand tracking via webcam is the primary input; mouse and keyboard work as full-parity fallback.

Aesthetic target: the Iron Man 2 holographic workspace. Cyan/blue glowing geometry in dark space, particle-laden transitions, bloom and depth fog.

---

## Tech stack

**Frontend:** Tauri 2 · Vite · React 18 · TypeScript · three.js · @react-three/fiber · @react-three/drei · @react-three/postprocessing · d3-force-3d · zustand · @mediapipe/tasks-vision · @tweenjs/tween.js · Web Audio API

**Backend:** Rust · Tauri · walkdir · git2 · serde · tokio · async-trait · anyhow

---

## Prerequisites

- Node.js ≥ 20
- Rust stable ≥ 1.76 (install via [rustup](https://rustup.rs))
- Windows: MSVC build tools + WebView2 (built into Windows 11)
- macOS: Xcode Command Line Tools
- Linux: `webkit2gtk-4.1`, `libssl-dev`, `patchelf`

---

## Run (dev)

```bash
npm install
npm run tauri dev      # full dev — Rust + frontend, hot reload on both
# or:
npm run dev            # frontend only (Tauri IPC unavailable, useful for UI work)
```

First run compiles Rust deps (~3-5 min). Subsequent runs are fast (<5s Rust, instant Vite HMR).

---

## Build (production)

```bash
npm run tauri build
```

Outputs:
- **Windows:** `src-tauri/target/release/bundle/nsis/Atlas_*.exe` + `.msi`
- **macOS:** `src-tauri/target/release/bundle/macos/Atlas.app` + `.dmg`
- **Linux:** `.AppImage` + `.deb`

---

## Controls

| Input | Action |
|---|---|
| Left-drag | Rotate world |
| Scroll | Zoom in/out |
| Click node | Drill into it (explode) |
| Right-click / Backspace | Go back (collapse) |
| Open palm + move | Rotate (hand tracking) |
| Two-hand pinch + scale | Zoom (hand tracking) |
| Pinch on node | Select (hand tracking) |
| Palm push toward screen | Back (hand tracking) |
| Index point at node | Hover (hand tracking) |
| M | Toggle mute |
| ~ (tilde) | Toggle hand-tracking debug HUD |

---

## Adapters

Switch adapters via the dropdown at the top of the window:

- **Filesystem** — browse any directory tree. Defaults to `C:\Users\<you>\Desktop\Projects`.
- **Git** — walk commit history of the current repo. Root = HEAD, children = parent commits.

Future adapters (AST, Supabase tasks) plug in by implementing the `Adapter` trait in `src-tauri/src/adapters/`.

---

## Dev commands

```bash
npm run dev          # Vite frontend only
npm run typecheck    # tsc --noEmit
npm run lint         # eslint
npm run fmt          # prettier

cd src-tauri
cargo check          # fast type check
cargo clippy         # lints
```
