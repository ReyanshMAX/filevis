# Atlas

Atlas shows your files as a 3D scene you can move through. The folder you are in sits at the centre, with everything inside it arranged on a sphere around it. Open a folder and it flies to the centre and bursts into its contents.

It is modelled on the hologram workspace in Iron Man 2.

**Demo:** https://atlas-files-omega.vercel.app. It runs in a browser on a bundled sample project. The desktop app opens your own folders.

## Controls

| Input | Action |
|---|---|
| Drag, or arrow keys | Turn the scene. It keeps some momentum when you let go |
| Scroll, or `+` and `-` | Zoom |
| Click a folder | Open it |
| Click a file | Show its details and a preview |
| Click the centre, right-click, or `Backspace` | Go up a level |
| `/` or `Ctrl+K` | Find a file or folder anywhere in the opened tree |
| `Esc` | Close the file panel |
| `R` | Reset the view |
| `M` | Sound on or off. It starts off |

Size shows how big a file is, or how many items a folder holds. Brightness shows how recently it changed.

## Run it

You need Node.js 20 or later. The desktop app also needs stable Rust and, on Windows, the MSVC build tools.

```bash
npm install
npm run dev            # browser, with the sample project, at http://localhost:1420
npm run tauri dev      # desktop app, with your files
npm run tauri build    # Windows installer, in src-tauri/target/release/bundle/nsis
```

The desktop app opens the last folder you used, or your home folder the first time. It can also open a git repository and step back through its commits.

## How it works

- **Rust adapters** (`src-tauri/src/adapters`) list folders, read previews and walk git history. The frontend talks to them through one `Adapter` interface (`src/adapters/adapter.ts`), and in a browser a bundled sample project implements the same interface.
- **Layout** (`src/layout`) is a d3-force-3d simulation that pulls nodes onto a sphere.
- **Transitions** (`src/animation/transitions.ts`) run each level change and always end on a timer, so a slow or empty folder cannot lock the scene.
- **Input** goes through a command bus, so every input device drives the same actions.

To rebuild the sample project after editing it: `node scripts/build-sample-tree.mjs <folder>`.

## Status

Works, and was tested on Windows 11:

- The full journey in a browser, and in the packaged desktop app on real files: load, turn, zoom, open two levels, go back, preview, search, empty folder
- 60 fps with 201 nodes on Intel integrated graphics

Limits:

- A folder shows at most 200 items. Search still finds the rest.
- Search covers about the first 15,000 items under the folder you opened, and says so when it has not seen everything. Opening a folder extends it from there. It skips folders with more than 2,000 items, and ones like `node_modules`, until you open them.
- Git history follows parent commits, so most levels hold one or two nodes.
- macOS and Linux are untested.

Not done yet: hand tracking. The code from May is in `src/input`, but it has never been tested end to end, so release builds hide it.

## Changelog, 21 to 27 December 2026

Atlas was started on 28 May 2026 and stopped on 1 June with no nodes visible on screen. This week:

- Fixed the two bugs that hid everything. The layout simulation ran in 2D and produced invalid positions, and the animations were set up in a way that never ran.
- Rebuilt loading, level transitions, camera, labels and edges.
- Added search, file previews, path links, and size and recency encoding.
- Added the browser demo and its sample project.
- Rewrote the Rust backend's error handling and added 20 tests.
- Removed voice navigation, which depended on a third-party API key.
