# Atlas

Leave Atlas open while a coding agent works. It shows your project as a 3D scene, marks each file as the agent changes it, and afterwards lets you step through every changed file and see what changed.

The folder you are in sits at the centre, with everything inside it on a sphere around it. Open a folder and it flies to the centre and bursts into its contents. The look is modelled on the hologram workspace in Iron Man 2.

**Demo:** https://atlas-files-omega.vercel.app. It runs in a browser on a bundled sample project, with a scripted replay instead of real edits. Opening your own folders and reviewing changes are in the desktop app only.

## Start

Build it from source. You need Node.js 20 or later, stable Rust and, on Windows, the MSVC build tools.

```bash
npm install
npm run tauri dev      # desktop app, with your files
npm run tauri build    # Windows installer, in src-tauri/target/release/bundle/nsis
npm run dev            # browser, with the sample project, at http://localhost:1420
```

1. The first time, Atlas asks for a folder. **Choose a project folder** opens the system's folder picker. You can also type a path, open a git repository's history, or look around your home folder. After that, Atlas opens the last folder you used. **Change folder** lists up to 5 recent folders, and the same ways to open another.
2. Let your agent work in that folder. The panel at the bottom left says **Watching**, unless you paused it.
3. When it is done, press **Review** in that panel.

## Watch

A marker flies to each file as it changes, edited files glow for about 20 seconds, and new and deleted files appear and disappear in place. Folders that hold files edited in this session are marked in the outline. Turn on **Follow** in the changes panel and the view goes wherever the edits are. Any input from you turns it off.

Atlas watches the folder you opened, so it shows edits from any agent, editor or shell command. It does not know who made them. It ignores hidden files, temporary files, and folders such as `node_modules` and `target`.

## Review

The changes panel lists the files changed since watching started, with the lines added and removed in each and in total. Deleted files stay in the list and can be opened. **Review 5 files** opens the first one. Previous and Next step through the rest, and the scene turns to each one. Files you have seen get a tick. Close the panel halfway and **Continue review** takes you back to where you were.

The pause button in the panel stops new edits from being listed, and pressing it again goes on with the same list. **Start over** clears it, for example before you give the agent another task.

For a file edited in this session, the file panel opens on **Changes**: the added and removed lines with their line numbers. **File** shows the contents.

Changes are compared with git:

- The baseline is the commit the repository was on when Atlas started watching. It stays the same when the agent commits, so committed work still shows. For a repository inside the folder you opened, it is the commit it was on when its first edit arrived.
- Opening another folder, or **Start over**, starts again from the current commit.
- Work that was already uncommitted when watching started is included, because git has no earlier version to compare with. The panel says so.
- Without a git repository there is nothing to compare with, and binary and very large files are not compared. The panel gives the reason.

Atlas only shows changes. It does not edit, stage, commit or undo anything.

## Controls

| Input | Action |
|---|---|
| Drag, or arrow keys | Turn and tilt the scene. It stays upright, and keeps some momentum when you let go |
| Scroll, or `+` and `-` | Zoom |
| Click a folder | Open it |
| Click a file | Show its changes or its contents |
| Click the centre, right-click, or `Backspace` | Go up a level |
| `/` or `Ctrl+K` | Find a file or folder anywhere in the opened tree |
| `L` | Outline on or off. It lists the folders above, beside and inside the open one. Click one to go there |
| `Esc` | Close the file panel |
| `R`, or **Reset view** | Go back to the view the folder opened with |
| `?`, or **Help** | List the controls, and say what size, brightness and colours mean |
| `N` and `P` | Next and previous file, while you review changes |
| `H` | Hand tracking on or off. It starts off, and so does the camera |
| `M` | Sound on or off. It starts off |
| `O` | Desktop: open the selected or hovered item in its default app, or a folder in File Explorer |
| `E` | Desktop: show it in File Explorer |

The bar at the bottom left goes up a level, zooms and resets the view. The one at the bottom right has hands, sound and Help.

Size shows how big a file is, or how many items a folder holds. Brightness shows how recently it changed.

## Hands

Turn on **Hands** and Atlas follows your hands through the webcam. The first time, it asks for an open hand and a fist, to fit the gestures to you.

| Gesture | Action |
|---|---|
| Close your hand and move it | Turn the scene. It keeps some momentum when you let go |
| Close your hand on an item, then open it | Open a folder, or show a file. A circle marks the item first; moving away cancels |
| Do it again on the file, or on its panel | Desktop: open the file in its default app |
| Close both hands, then spread | Open the folder between them |
| Close both hands, then bring them together | Close the file panel, or go up a level |

A small view shows what the camera sees and what was recognised. Everything runs on your computer: the model ships with Atlas, and no picture leaves it.

## How it works

- **Rust adapters** (`src-tauri/src/adapters`) list folders, read previews and walk git history. The frontend talks to them through one `Adapter` interface (`src/adapters/adapter.ts`), and in a browser a bundled sample project implements the same interface.
- **Layout** (`src/layout`) is a d3-force-3d simulation that pulls nodes onto a sphere.
- **Changes** come from a file watcher (`src-tauri/src/watch.rs`) and are compared with git in `src-tauri/src/diff.rs`.
- **Transitions** (`src/animation/transitions.ts`) run each level change and always end on a timer, so a slow or empty folder cannot lock the scene.
- **Input** goes through a command bus, so every input device drives the same actions.

The checks are scripts, and each says at the top how to run it:

- `scripts/journey.js`, `live-check.js` and `hands-check.js` drive the page in headless Chromium, through `scripts/run-check.mjs`. With `DESKTOP=1` the page gets a pretend desktop backend.
- `scripts/desktop-app-check.mjs` drives the real desktop app on Linux, on a temporary git repository, and compares what it shows with `git diff`.
- `cargo test` in `src-tauri` runs the backend's tests.

To rebuild the sample project after editing it: `node scripts/build-sample-tree.mjs <folder>`.

## Status

Tested on Windows 11, before the review parts were added:

- The full journey in a browser, and in the packaged desktop app on real files: load, turn, zoom, open two levels, go back, preview, search, empty folder
- Live edits on real files, including atomic saves, new nested folders, deletions, and an edit deep below a watched home folder
- Opening files in their default app and showing them in File Explorer
- 60 fps with 201 nodes, and while following edits, on Intel integrated graphics

New on 30 December 2026: the start screen, the outline, the scene bar and Help, the upright scene, and reviewing changes. These were tested in two ways:

- The real desktop app on Linux, in a virtual display, with `scripts/desktop-app-check.mjs` and a real git repository. Files were edited, created, deleted and committed, and every diff and line count matched `git diff`.
- The page in Chromium, with a pretend desktop backend and with the sample project.

**None of this has been tested on Windows yet.** Nor has the new layout been tried with a real camera or GPU, and sound was not tested.

Limits:

- A folder shows at most 200 items. Search still finds the rest.
- Search covers about the first 15,000 items under the folder you opened, and says so when it has not seen everything. Opening a folder extends it from there. It skips folders with more than 2,000 items, and ones like `node_modules`, until you open them.
- Renaming, moving or deleting a whole folder is not reported as edits to the files in it.
- Atlas does not open programs, such as `.exe` and `.bat` files, because that would run them. It shows them in File Explorer.
- Git history follows parent commits, so most levels hold one or two nodes.
- macOS is untested. On Linux it has only been run in a virtual display with software drawing, by `scripts/desktop-app-check.mjs`. A file written in the same instant as its new folder can be missed there until it is edited again.
- A recap holds at most 200 files, and says so when there are more.

Hand gestures were tested with simulated hands, and hand detection with a photo. The first version, based on pinching, was hard to control on a real camera and was replaced. The current one, based on a closed fist, works much better for its first user. The same person has opened files in their apps by hand.

## Changelog, 30 December 2026

- Added reviewing: the changes in each file compared with git, a recap with line counts, and a way to step through all of it.
- Added the start screen with the system's folder picker, the outline, the scene bar and Help.
- The scene stays upright, opens each folder at a fixed view, and leaves room for the panels.

## Changelog, 21 to 27 December 2026

Atlas was started on 28 May 2026 and stopped on 1 June with no nodes visible on screen. This week:

- Fixed the two bugs that hid everything. The layout simulation ran in 2D and produced invalid positions, and the animations were set up in a way that never ran.
- Rebuilt loading, level transitions, camera, labels and edges.
- Added search, file previews, path links, and size and recency encoding.
- Added the browser demo and its sample project.
- Added hand control: a new gesture recogniser, calibration, and on-screen feedback. Detection runs off the main thread with a bundled model.
- Added live edits: a file watcher, the marker, Follow, and the replay in the demo.
- Added opening files and folders in their default app or File Explorer.
- Rewrote the Rust backend's error handling and added 42 tests.
- Removed voice navigation, which depended on a third-party API key.
