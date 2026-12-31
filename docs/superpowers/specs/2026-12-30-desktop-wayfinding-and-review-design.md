# Atlas desktop: watch and review a coding agent

Phase 12. Desktop first. The browser demo is a separate step that starts only after Reyansh approves the
finished desktop version.

## Why

Hackathon feedback: "make it easier to find your way around, and show what someone could use it for".
Usefulness scored lowest (2.5), presentation highest (4.0). So this phase adds purpose and wayfinding, and
leaves the look and the hand gestures alone.

**The job Atlas does:** you leave it open while a coding agent works. You see where it is working, then review
what it changed.

The judges did not say where they got lost. The causes below come from running the app, not from them.

## Goals

1. Someone who opens Atlas for the first time can say what it is for.
2. They can open their project without typing a path.
3. They always see where they are, what is next to it, and how to get back.
4. After an agent has worked, they can go through every changed file and see what changed.

**Not goals:** new adapters, new effects, new gestures, a disk-space mode, editing or reverting files, staging or
committing, telling apart who made an edit.

**It fails if** the scene becomes decoration beside a normal file tree. The outline supports the scene; it
does not replace it.

## Approaches considered

| | For | Against |
|---|---|---|
| **A. Watch and review an agent (chosen)** | Live edits already work. A scene you leave open suits it. | Needs diffs. |
| B. Find what fills the disk | Easy to explain | Many tools do it. The backend does not total folder sizes. |
| C. Learn an unfamiliar repo | Fits the graph idea | Needs code parsing, which is deferred. |

For the baseline of a diff:

| | For | Against |
|---|---|---|
| **Git, pinned when watching starts (chosen)** | Cheap. Still correct after the agent commits. | Needs a git repo. |
| Always the current HEAD | Simplest | The diff vanishes when the agent commits, which agents often do. |
| Copy every file at the start | Works without git | Slow and large on a home folder. |

## What changes, and why

### 1. A start screen that says what Atlas is for
Shown when there is no saved folder, and from a "Change folder" button. One sentence, a **Choose a project folder**
button that opens the system's folder picker, up to 5 recent folders, and "Look around my home folder".
*Why:* today the first run opens the home folder without a word, and any other folder has to be typed as a path.
The typed path stays, behind "Type a path", as does Git history.

### 2. Changes, not only locations
The file panel gets two views, **Changes** and **File**. Changes shows added and removed lines with line numbers
and "+12 −3". It opens first when the file was edited in this session. A line below says what it is compared with.
*Why:* clicking an edited file shows its contents today, so you know where the agent was but not what it did.

Rules:
- The baseline is the repo's HEAD when Atlas started watching. For repos below the opened folder, it is HEAD when
  the first edit in that repo arrives. It stays the same until another folder is opened, Atlas restarts, or the user chooses **Start over**.
  Turning Live edits off only pauses.
- If the agent creates the repo itself, everything in it counts as new.
- New files show as all added, deleted files as all removed. Deleted files can be opened from the list.
- Work that was uncommitted before watching started is included. The panel says so.
- No git repo, binary files and very large files each give a plain reason instead of a diff.
- The id must be inside the opened folder, by the same check as every other command.

### 3. A recap you can step through
The Recent edits panel gets a total ("8 files changed, +120 −34"), a count per file, and shows every file, scrolling.
**Review changes** opens the first file. The panel then has Previous, Next and "3 of 8". Stepping also turns
the scene to the file.
Before the first edit the panel says that Atlas is watching. **Start over** clears the list and compares from then on,
for the next task. A review can be left and continued, and ends with **Done**.
*Why:* this makes Atlas useful after the agent finishes, not only while it runs.

### 4. An outline of where you are
A panel on the left lists the folders on the way down, the folders beside them, and what is in the open one. The
open folder is marked. Clicking goes there; hovering a row lights up its node, and the other way round.
Folders holding files edited in this session have a mark in the live colour. `L` hides it, and that is remembered.
*Why:* the path shows only parents. To get to the folder next door you have to go up and come down again.

### 5. A scene that keeps its shape
- The world stays upright. Dragging turns and tilts it, but never rolls it or tips it over.
- A folder always opens facing its own front. That view is chosen so that as few items as possible hide each other,
  and the items changed most recently are in front, larger ones first among equals.
- **Reset** returns to that view.

*Why:* it can end up any way round, so no place can be remembered. In the sample project the folder that holds
64% of the bytes starts hidden behind another item, without a name.

### 6. Buttons for what only keys could do
A small bar in the scene: **Up to `<parent>`**, **Reset view**, zoom in, zoom out, and **Help**. Help (`?`) lists the
mouse, keyboard and hand controls, and explains what size, brightness and colours mean. It replaces the sentence
in the footer.
*Why:* going up is explained only in the footer, Reset is not mentioned on screen, and nothing on screen says what
size and brightness mean.

### 7. Room for the panels
The centre of the scene moves to the middle of the free space between the panels, and the scene moves back a little
when that space is narrow. The names of items hidden behind a selected or hovered item are not drawn over it.
Nothing in the scene is drawn under the footer's buttons.
*Why:* the file panel covers items next to the selected one, and names are printed across it.

### 8. Documents that match
README leads with the use, and docs that are out of date (React 18, the removed voice navigation) are corrected.

## How the parts fit

- `src/adapters/adapter.ts` gains `diff(id)` and `changeCounts(ids)`. `TauriAdapter` calls new Rust commands in
  `src-tauri/src/diff.rs`. `SampleAdapter` returns "no changes to show", and the UI then hides the Changes view, so
  the demo keeps working as it does now.
- `src/scene/viewport.ts` holds the free area that panels leave. Camera, labels and picking all read from it, so
  a click, a name and a hand agree on where a node is.
- `camera-rig.ts` stores yaw and pitch. `cameraRig.orientation` stays, derived from them, for its readers.
- Every new action that moves around goes through the command bus or `navigation.ts`. No component moves the scene
  directly.
- New dependency: `tauri-plugin-dialog`, for the folder picker. Its only permission is to open a dialog.

## Limits kept on purpose

- Without git there is no diff.
- At most 200 files in the recap. It says so when there are more.
- Going up is always one level up in the tree, not "where I was before". The outline and search cover jumps.

## Acceptance

Checked in the real desktop app on Linux under a virtual display, and with a pretend backend in Chromium for what
needs exact timing. **Not checkable here:** Windows, a real GPU's frame rate, a camera, and sound. Reyansh checks
those on the installed app.

1. First run shows the start screen. Choosing a folder opens it. The next run opens it straight away.
2. A script edits, creates, deletes and commits files in a real repo. The recap lists each one, and every diff matches
   `git diff <baseline>`.
3. From any folder, one click reaches the folder beside it.
4. After any amount of dragging the scene is upright, and Reset gives the same view each time.
5. With the file panel and outline open at 1400×900 and 1000×700, the selected node is visible and clicking a node's
   pixel selects that node.
6. `journey`, `live-check`, `hands-check` and the Rust tests pass, changed only where this document changes behaviour.

After that, three people who have not seen Atlas should try to find a file, get back, and say what it is for.

## After approval: the browser demo

Scripted before-and-after text for the replay, a start screen for the demo, and a new deployment. Not started here.

## Changes after review (2026-12-31)

Two reviewers read the merged work, one of them using it as a newcomer. That added: pausing without losing the
recap, Start over, the message that Atlas is watching, continuing a review, and the case where the agent creates the
repo. The browser demo is still not started.
