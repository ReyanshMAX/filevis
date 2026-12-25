# Atlas (filevis) — Diagnosis, 1-Day Revival Plan, and Claude Code Prompt

Repo: `ReyanshMAX/filevis` (private), created 2026-05-28, last commit 2026-06-01 `e41d86d` "SHIT IS BROKEN WTF". Checkpoint-eligible (started before Dec 14); Dec 21–27 work is judged; closes Dec 27, 4am PT; judges need a tryable link.

---

## Part 1 — Diagnosis

### What Atlas was supposed to be

Spatial 3D visualizer for files/projects/tasks, Iron Man 2 holographic aesthetic. Camera outside a spherical node layout (radius 5, camera z=8, fov 95); click a node to "explode" into its children with a fly-through, right-click/Backspace to collapse back. Hand tracking via webcam (MediaPipe) as primary input, mouse/keyboard full-parity fallback, later voice navigation (Space + speech recognition + Groq matching). Generic graph engine with pluggable adapters: filesystem (v1) and git commit history implemented in Rust behind a Tauri IPC trait. Stack: Tauri 2, Vite, React 19 (docs say 18 — stale), TypeScript, three.js + react-three-fiber/drei/postprocessing, d3-force-3d, zustand, tween.js, Web Audio synth. ~122 BUILDPLAN checkboxes marked done across phases 0–11; the unchecked ones are exactly the runtime acceptance items (9.6, 9.8, 10.2, 10.3, 10.6, 11.10).

### What actually works (evidence)

- Rust backend compiles: BUILDLOG Phase 10, `cargo check` clean, 380 crates, `atlas.exe` launched via `npm run tauri dev`. Typecheck clean across all phases at that point.
- Files were showing at commit `b61c623` "SHOWING FILES" (May 29), followed by "files easier to see + pan fix" (`1db301c`). So the core pipeline — Rust FS adapter → IPC → zustand → force sim → InstancedMesh — demonstrably rendered real directory nodes at least once.
- Browser preview renders background + UI overlays; the `invoke` undefined error in plain browser is expected (no Tauri shell) and caught.
- Filesystem and git adapters are real, complete implementations (`src-tauri/src/adapters/filesystem.rs`, `git.rs`), not stubs. IPC surface is small and correct: `adapter_root`, `adapter_list_children`, `adapter_get_node`, `set_adapter`.

### What is broken — verified in code/commits

**A. The last two commits added voice nav + auto-load on top of a working-but-unverified core, and that's when it died.** Timeline: `31116ed` phases 0–10 → fixes → `b61c623` SHOWING FILES → `1db301c` pan fix → `122ce0e` "stuff" → `e41d86d` SHIT IS BROKEN. Between SHOWING FILES and HEAD: voice-nav (`src/input/voice-nav.ts`, groq-sdk dep), auto-load on mount + store reset + Scene remount in `App.tsx`, camera distance sign flip (`-5` → `8`, clamp `[-12,-3]` → `[2,30]` in `store.ts`), sim seeding split into `useLayoutEffect` + `useEffect` in `Scene.tsx`, NaN guard in `Nodes.tsx`. The NaN guard and diagnostic spheres still in `Scene.tsx` (red sphere at origin, lime at [3,0,0], comment "remove after diagnosis") are the fingerprints of an unfinished debugging session: nodes were disappearing / going NaN and it was never resolved.

**B. Edges can never render.** `list_children` returns edges with `source = parent_id`, `target = child.id`; the parent node itself is not in the returned `nodes` array. `validateAdapterResult` in `src/adapters/ipc.ts` filters out any edge whose source or target isn't in `nodes` — which is every single contains edge, always. `Edges.tsx` therefore always receives `currentEdges = []` and returns null. The whole edge/particle system is dead code in practice. Fix: include the parent as a node, or exempt the root id in validation, or synthesize edges client-side from `parent_id`.

**C. Camera orientation has two sources of truth that fight.** `Camera.tsx` keeps `orientationRef`, syncs it from the store only on mount, and overwrites `worldRef.current.quaternion` from it every frame. Explode/collapse camera slerps (`_slerpCameraToward`, `_slerpCameraTo`) write only to the store. Result: slerps are invisible — the world rotation never reflects them, and the next drag snaps from the stale ref. Also `Camera.tsx` writes `updateCameraOrientation` to zustand every frame during rotation, re-rendering every store subscriber at 60fps.

**D. Load flow races itself.** On mount, `Scene.useAdapterMount` loads root+children from the Rust default adapter (home dir / `ATLAS_ROOT`), while `App` simultaneously auto-loads the hardcoded `C:\Users\reyan\Desktop` via `setAdapter`, then resets the store and remounts Scene via `sceneKey`. Two loads, two different roots, cancellation only via unmount flag. Flicker at best, wrong directory or empty scene at worst. Hardcoded personal path also means it loads nothing useful on any other machine; README says default is `Desktop\Projects`, code says `Desktop` — drift.

**E. Clicking a file (or the truncation node, or an empty folder) breaks the state machine.**
- File click → `startExplode` → `adapterListChildren(filePath)` → Rust `read_dir` on a file errors → rollback pops breadcrumb and sets phase idle, but the charge tween's scale/emissive overrides on that node are never reset.
- Empty folder → children = 0 → phase goes to `settling`, but the sim effect early-returns on 0 nodes and `_simAlphaRef` may never drop, so phase can stick in `settling` with `_running = true` forever. No further explode/collapse possible (both gate on phase). Soft-lock.
- `__truncated__` node (200-node cap in `store.ts`) is clickable and explodes into a guaranteed IPC error. Edges are not capped with nodes, so edge count can exceed the renderer's 200 cap silently.

**F. Keyboard handlers fire while typing in the path input.** `mouse.ts` Backspace handler does `preventDefault()` + emits `back` with no input-focus guard — you literally cannot backspace in the path field; it collapses the scene instead. `M` mute toggle in `App.tsx` has the same flaw. Voice-nav's Space handler does guard inputs, proving the pattern was known and not applied elsewhere.

**G. Voice nav cannot work as shipped, and leaks a key.**
- `.env` is committed to the repo and `.env` is **not** in `.gitignore`. `voice-nav.ts` reads `VITE_GROQ_API_KEY` and constructs Groq with `dangerouslyAllowBrowser: true` — any Vite build inlines that key into the shipped bundle. Treat the key as compromised: rotate it, scrub history or at minimum remove + gitignore before anything goes public. (Values not reproduced here.)
- Tauri CSP in `tauri.conf.json` `connect-src` allows only `cdn.jsdelivr.net` and `storage.googleapis.com` — `api.groq.com` is blocked, so the Groq call fails inside the Tauri shell even with a valid key.
- Web Speech API in Tauri's WebView2 is unverified and likely unsupported; BUILDPLAN 11.10 manual acceptance was never checked.
- The whole feature is replaceable with local fuzzy matching against visible labels — no API key, no network, works in browser demo too.

**H. Production build is broken by missing icons.** `tauri.conf.json` bundle icons reference `icons/32x32.png`, `128x128.png`, `128x128@2x.png`; `src-tauri/icons/` contains only `icon.icns` and `icon.ico`. `tauri build` will fail or produce a broken bundle. Never verified (BUILDLOG 10.1/10.6 deferred).

**I. Labels don't follow nodes.** `Labels.tsx` renders drei `<Html position={...}>` from `positionsMap` at React render time; positions mutate every frame in the sim without triggering re-render, so labels sit at stale coordinates while nodes move/rotate. Up to 60 DOM Html nodes is also a perf risk. Needs per-frame position sync via refs or a different label strategy (sprites / troika text).

**J. No search exists.** Despite the plan, there is no text search/select UI — voice was the only "find a node" path, and it's broken per G. For Checkpoint judges, search + click is the discoverable path.

### Unverified / risky (no evidence either way)

- **Hand tracking end-to-end.** Code-complete (OneEuro filters, gesture classifier, DebugHUD) but never acceptance-tested. Known soft spots tagged in code: gesture raycasting applies store `cameraOrientation` without full inverse-quaternion mapping (SPEC-DEFER in `gesture-classifier.ts`), hit radius 0.8 tuned visually, z-axis push direction guessed, MediaPipe wasm/model loaded from CDN at runtime (needs network; CSP allows it), camera permission inside WebView2 untested, detection on main thread (9.8 worker question open).
- **Force sim stability at 200 nodes.** Charge strength -30, sphere constraint 0.3, velocityDecay 0.4 — the NaN guard in Nodes suggests divergence was observed. 60fps at 200 nodes (9.7) deferred, never measured.
- **Explode/collapse visual quality.** Burst directions are computed (`sphericalFibonacci`) then discarded — `scheduleChildSpawn` ignores dx/dy/dz; children spawn at parent position and the sim sorts it out. Parent ring node is suppressed (alpha override doesn't work per-instance with shared material, SPEC-DEFER). It may look fine or like a pop; nobody verified.
- **Git adapter UX.** Children = parent commits (1–2 nodes per level). Technically works, visually near-empty sphere. Needs a rethink (e.g. load N commits as one level) or demotion to a secondary demo.
- **Audio.** Synth engine code-complete, never listened to in acceptance. Low risk, easy cut.
- **Adapter switching.** The `<select>` only sets state; nothing loads until Enter/Load. Minor, confusing.

### Root-cause summary

Atlas didn't fail on architecture — adapters, IPC, instancing, and state shape are sound, and files demonstrably rendered. It failed on **verification debt**: 11 phases of code-complete with manual acceptance deferred every time, then feature additions (voice, auto-load) layered on an unproven core until a debugging session (diagnostic spheres, NaN guard) ended in "SHIT IS BROKEN WTF" and abandonment. The revival is mostly fixing B–F, deleting or replacing G, and finally doing the acceptance pass — not a rewrite.

---

## Part 2 — One-day plan to fully working

**Definition of done (Checkpoint-grade):**
1. Tauri app: launch → real folder loads → 3D nodes + edges + labels render and move together → drag rotate, scroll zoom → click folder explodes to children → right-click/Backspace collapses → click file shows detail (no soft-lock) → search finds and selects a node → adapter switch to git works → no diagnostic spheres, no console errors.
2. Browser demo: same scene with a bundled sample tree (mock adapter), mouse/keyboard/search fully working, hand tracking optional-on, deployed to Vercel as the judge link. No API keys anywhere in the bundle.
3. `.env` scrubbed + key rotated + `.gitignore` fixed before repo/demo goes public. README updated with demo link, controls, honest status. BUILDLOG/STATUS updated with verification numbers.

Total ≈ 8–10 focused hours. Sequence is risk-first; each phase has a cut line.

**Phase 0 — Secrets + baseline (30 min).** Rotate the Groq key (assume compromised). Remove `.env` from repo, add to `.gitignore`, decide history scrub vs fresh public mirror. Clone fresh, `npm install`, `npm run typecheck`, `cargo check`, `npm run tauri dev`; screenshot current state, record console errors. *Cut line: none — this gates everything public.*

**Phase 1 — Single load flow + mock adapter (1.5h).** Kill the race: one loader owns root+children; Scene stops self-loading; App auto-loads a sane default (home dir via Rust default, or last path) with visible loading/error state instead of silent catch. Introduce a TS `Adapter` interface mirroring the Rust trait with two implementations: `TauriAdapter` (existing IPC) and `MockAdapter` (bundled sample tree JSON, ~3 levels, ~120 nodes, mixed folders/files/projects). Runtime select: Tauri shell → TauriAdapter; plain browser → MockAdapter automatically. This one change makes the browser demo real and gives every later phase a deterministic test fixture. Verify: browser `npm run dev` shows sample nodes; Tauri shows real folder; node counts logged.

**Phase 2 — Core journey fixes (2h).** Edges (fix B: parent node included or validation exempted — pick one, document it). Camera single source of truth (fix C: store orientation is authoritative; Camera reads it, drag writes it; throttle store writes or keep orientation out of zustand entirely with a shared ref — decide and document). File/truncation/empty-folder clicks (fix E: file → detail panel; truncation node non-explodable; empty level → immediate idle with "empty" state; settling timeout failsafe → idle after 2s regardless of alpha). Keyboard guards (fix F). Remove diagnostic spheres. Labels follow nodes (fix I: per-frame ref sync, cap visible labels ~30). Verify with a scripted checklist + screenshots: load, rotate, zoom, explode ×2 levels, collapse ×2, file click, empty folder, search (Phase 3), 200-node folder fps reading.

**Phase 3 — Search + detail panel (1h).** Text search over current level (and ideally cached levels): type → highlight matches → Enter/click selects + explodes or focuses. Detail panel for selected node: label, type, size, modified, path/sha. This replaces voice as the findability story. *Cut line: current-level-only search is acceptable.*

**Phase 4 — Voice replacement + hand tracking verdict (1h, hard timebox).** Replace Groq matching with local fuzzy match (label normalization + Levenshtein/substring scoring) behind the same Space-to-talk UX; delete groq-sdk dep and key plumbing. Then test hand tracking in Tauri: camera permission, model load, FPS, rotate/pinch/select/back each once. *Cut lines: if SpeechRecognition is absent in WebView2, voice becomes browser-demo-only or is cut entirely — search already covers it. If hand tracking isn't usable within the hour, ship it as "experimental, off by default" with the DebugHUD, and say so in README. Do not let either eat Phase 5–6.*

**Phase 5 — Browser demo deploy (1h).** Production Vite build with MockAdapter sample tree, deploy to Vercel, verify in incognito: loads, nodes/edges/labels, explode/collapse, search, no keys in bundle (grep dist), no console errors. Add demo banner ("sample data — desktop app browses your real folders") + link to repo. *This is the Checkpoint judge link; it outranks Tauri packaging.*

**Phase 6 — Tauri production build (1h).** Generate missing icon PNGs from `icon.ico`/source, `npm run tauri build`, install/run the bundle, repeat the Phase 2 checklist in the packaged app. Record bundle size (closes 10.6). *Cut line: if packaging fights for >1h, ship dev-build video + browser demo and document the blocker; judges score the link.*

**Phase 7 — Submission assets (45 min).** README rewrite (what it is, demo link, controls, adapters, honest status incl. hand-tracking verdict, Dec 21–27 changelog for Checkpoint judging), BUILDLOG entry with verification numbers, 60–90s demo video (browser demo journey + Tauri real-folder shot + hand tracking only if it works). Final secret sweep: grep repo + dist for key patterns.

**Explicitly not in the day:** AST/Supabase adapters, sibling halo, compass, continuous zoom, clustering >200, audio polish, git adapter redesign (load-as-is or hide behind "experimental"), MediaPipe worker, per-instance emissive shaders.

### Feature adds / cuts (Reyansh, Dec 24 evening)

**Hands are the identity, not garnish.** Atlas is based on the Iron Man 2 hologram scene: standing in the hologram, grabbing, rotating, throwing panels around. Without hands it is a 3D file browser; with hands it is the thing people remember and show others. Demoting hand tracking to an afterthought was wrong. The correct constraint is sequencing, not importance: prove the core journey with mouse/keyboard first (hands cannot be the only way in, and must not stay unverified like they did across phases 0–11), then give hands the biggest feature block of the day, ahead of junk-finder and git timeline. Cut line remains only if hands are genuinely unusable after a real test — not because they are secondary.

Hand-tracking build spec:
- One-hand pinch-drag rotates the whole sphere; release keeps a little momentum/inertia — that is what sells the hologram feel.
- Two-hand spread explodes into a folder / scales; pinch together collapses back. Gestures map to scene verbs, not generic cursor emulation.
- Point + dwell or pinch-tap selects, node charging/glowing while held (charge scale/emissive overrides already exist in code — right feedback language).
- Gesture HUD: tracked hands, recognized gesture, confidence. Judges must see it is really tracking; Reyansh needs it to debug.
- One Euro smoothing on landmarks (already present — tune it) + ~5s calibration for hand size/distance. Jitter makes hand UIs feel fake; smoothing makes them feel like the movie.
- Demo choreography: Checkpoint video opens on hands — rotate, spread to explode, pinch a file, preview opens. Mouse untouched for the first 30 seconds.

**Cut / demote:**
- Voice nav as a headline. Keep only if local fuzzy matching is basically free; search does the same job reliably. Voice is demo garnish. Groq is deleted regardless (see diagnosis G: LLM as fuzzy string matcher, key leaked, CSP-blocked).
- Generic adapter framework expansion. Filesystem is the product. Git adapter (1–2 nodes/level) either becomes a proper timeline mode or is marked experimental and stops being fed.
- Ambient audio synth polish and extra bloom/postprocessing. Aesthetic is already there; perf and clarity beat more glow at 200 nodes.
- Labels on every node. Cap visible labels (~30), fade by distance/importance.

**Add, highest value per hour:**
1. Command palette / search with fly-to (~1h): fuzzy match across cached levels, camera flies to node and highlights it. Discoverability judges will actually use; replaces voice honestly.
2. Preview panel (~1h): file click shows image thumbnail, code/text snippet, size, modified, path, git status. Without it Atlas is a pretty filename viewer; with it, a browser you'd open on purpose.
3. Meaningful encoding (~1–2h): node size = file/folder size, color/glow = recently modified, pulsing = uncommitted git changes. Metadata already exists; one glance shows mass and activity.
4. Breadcrumbs + minimap + back/forward history (~1h): orientation anchors so users don't get lost in their own files.
5. "Find the junk" mode (~1–2h on top of size encoding): largest files, oldest untouched folders, duplicate names highlighted in place. Gives Atlas a job (reclaim disk / clean a project), very demoable.

**Stretch, only after core + browser demo verified:**
- Git timeline scrub: drag through commit history, nodes appear/grow/change. Rescues the git adapter as a time machine. Highest wow, most work.
- Semantic clusters: group by type/topic with colored halos, explode by cluster instead of folder. Cheap version is extension-based, no embeddings.
- Saved views / shareable snapshot: bookmark camera + path, export PNG/link.
- Focus mode: dim everything except selected subtree. Trivial, makes demos look intentional.

**Revised build order:** core fixes + mock/browser demo first (judges need a link), then hands as the biggest feature block, then search/fly-to, preview panel, size/recency encoding, breadcrumbs. Junk-finder if time remains. Git timeline only if basics are verified — layering features on an unverified core is the exact mistake that killed Atlas in June.

---

## Part 3 — Claude Code prompt (self-contained; paste into a fresh clone)

```markdown
You are reviving Atlas, my spatial 3D file visualizer, in this repo (filevis). It was built in May–June 2026, abandoned mid-debugging ("SHIT IS BROKEN WTF" is the last commit), and I want it fully working in about a day for the Checkpoint hackathon (project started May 28, so it's eligible; work done Dec 21–27 is judged; closes Dec 27 4am PT; judges need a tryable link). Read README.md, CLAUDE.md, BUILDLOG.md, and docs/BUILDPLAN.md first — but trust the diagnosis below over the docs where they conflict; the docs claim phases complete that were never acceptance-tested.

## What Atlas is

Tauri 2 + Vite + React 19 + TypeScript + three.js/react-three-fiber/drei/postprocessing + d3-force-3d + zustand. Camera outside a spherical node layout; click a folder node to explode into its children, right-click/Backspace to collapse. Rust adapters (filesystem, git) behind Tauri IPC (`adapter_root`, `adapter_list_children`, `adapter_get_node`, `set_adapter`). MediaPipe hand tracking, Web Audio synth, voice navigation. Iron Man 2 holographic aesthetic: cyan glowing geometry, bloom, fog. **Hands are the identity of this product** — it is based on the Iron Man 2 hologram scene, and hand interaction is the headline feature, not garnish. Mouse/keyboard must remain full-parity (hands are never the only way in), but do not demote hands to an afterthought: after the core journey is verified, hands get the biggest feature block of the day. Gesture spec: one-hand pinch-drag rotates the sphere with release momentum; two-hand spread explodes/scales, pinch together collapses; point + dwell or pinch-tap selects with charge/glow feedback; gesture HUD showing tracked hands, recognized gesture, confidence; One Euro smoothing tuned + ~5s calibration. Demo video opens on hands for the first 30 seconds.

## Diagnosis (verified in code — fix these, don't rediscover them)

1. **Edges never render.** Rust `list_children` returns edges `source=parent_id → target=child`, parent not in `nodes`; `validateAdapterResult` (src/adapters/ipc.ts) filters every edge whose endpoints aren't both in `nodes`. All contains edges die. Fix by including the parent node, exempting the root id, or synthesizing edges from `parent_id` — pick one and document it in BUILDLOG.
2. **Camera orientation fights itself.** `Camera.tsx` overwrites world quaternion from a local `orientationRef` every frame and only syncs from the store on mount; explode/collapse slerps write only to the store, so they're invisible. Make one source of truth. Also stop writing orientation to zustand at 60fps if you can avoid subscriber re-renders.
3. **Load flow races.** `Scene.useAdapterMount` loads the Rust default root while `App` auto-loads a hardcoded `C:\Users\reyan\Desktop`, resets the store, and remounts Scene. Replace with a single loader, visible loading/error states, no hardcoded personal path (default to the Rust-side home/`ATLAS_ROOT` or a folder picker if cheap).
4. **State-machine soft-locks.** Clicking a file explodes into a `read_dir` error and leaves charge scale/emissive overrides set. Empty folder can stick phase in `settling` forever (sim effect early-returns on 0 nodes, alpha gate never fires, `_running` never clears). The `__truncated__` cap node is clickable and guaranteed to error. Fix all three; add a settling timeout failsafe to idle. File click should open a detail panel, not explode.
5. **Keyboard handlers fire while typing.** Backspace in the path input triggers scene collapse (`mouse.ts`, no focus guard, `preventDefault`); `M` mute likewise. Guard all global keys against input/textarea focus.
6. **Voice nav is broken and leaks a key.** `.env` is committed and not in `.gitignore`; `VITE_GROQ_API_KEY` gets inlined into any Vite bundle; Tauri CSP `connect-src` blocks `api.groq.com` anyway; Web Speech in WebView2 is unverified. Replace Groq matching with local fuzzy matching over visible labels, delete the groq-sdk dependency and all key plumbing. I will rotate the key myself — remind me, never print or commit any key value.
7. **Production build lacks icons.** `tauri.conf.json` references `icons/32x32.png`, `128x128.png`, `128x128@2x.png`; only `.icns`/`.ico` exist. Generate the PNGs.
8. **Labels don't follow nodes.** `Labels.tsx` positions drei Html at render time from a mutating positionsMap. Sync per-frame via refs or change strategy; cap visible labels.
9. **Leftovers:** diagnostic red/lime spheres in `Scene.tsx` (remove), adapter `<select>` doesn't load on change, docs say React 18 (it's 19), no search UI exists at all, git adapter yields 1–2 nodes per level (leave as-is or mark experimental; do not redesign it today).

Unverified, timebox before believing: hand tracking end-to-end (camera permission in WebView2, CDN model load, gesture raycast has a SPEC-DEFER on inverse-quaternion mapping), sim stability/fps at 200 nodes (a NaN guard in Nodes.tsx suggests divergence was seen), explode/collapse visual quality (burst directions are computed then discarded in `scheduleChildSpawn`), audio quality.

## Definition of done

Tauri: launch → real folder loads → nodes+edges+labels render and move together → drag/scroll → explode two levels → collapse back → file click shows detail → empty folder doesn't lock → search finds/selects a node → git adapter loads → zero console errors, no diagnostic geometry.
Browser: same journey on a bundled sample tree via a mock adapter, deployed to Vercel, verified in incognito, no secrets in the bundle. This link is what Checkpoint judges click — it outranks Tauri packaging if time gets tight.
Repo: `.env` removed + gitignored, README with demo link/controls/honest status/Dec 21–27 changelog, BUILDLOG updated with verification numbers.

## Plan (risk-first, ~8–10h; report after each phase with evidence)

Phase 0 (30m): baseline — fresh install, typecheck, cargo check, tauri dev, screenshot + console errors recorded. Confirm .env removal/gitignore (I rotate the key).
Phase 1 (1.5h): single load flow + TS Adapter interface with TauriAdapter (existing IPC) and MockAdapter (bundled sample tree, ~3 levels/~120 nodes). Browser auto-uses mock; Tauri uses real. Verify node counts in both.
Phase 2 (2h): core fixes 1–5, 8, 9 above. Verify with a written checklist + screenshots and an fps reading on a 200-node folder.
Phase 3 (1h): text search (current level minimum) + node detail panel.
Phase 4 (biggest feature block, after core verified): hands first — pinch-drag rotate with momentum, two-hand spread/pinch explode/collapse, dwell/pinch-tap select with charge feedback, gesture HUD, smoothing + calibration; verify each gesture end-to-end in Tauri and browser with fps numbers. Then, only if free: local fuzzy voice matching. Cut lines: voice browser-only or cut if SpeechRecognition absent; hands ship "experimental, off by default" ONLY if genuinely unusable after a real test, with evidence — they are the headline, so exhaust the timebox before cutting. Feature adds in priority order after hands: search/fly-to command palette, preview panel (thumbnail/snippet/metadata), size/recency/git-status encoding, breadcrumbs+minimap+history, junk-finder mode. Stretch only if basics verified: git timeline scrub, semantic clusters, saved views, focus mode. Cuts: voice as headline, generic adapter expansion, audio/bloom polish, labels on every node.
Phase 5 (1h): Vercel deploy of browser demo, incognito verification, grep dist for secrets.
Phase 6 (1h): icons + `tauri build`, run packaged app through the Phase 2 checklist, record bundle size. If packaging fights >1h, stop and document; demo link + video carry submission.
Phase 7 (45m): README/BUILDLOG/STATUS, demo video shot list for me, final secret sweep.

## Hard rules

- Do not rewrite from scratch. Architecture (adapters/IPC/instancing/zustand) is sound and files demonstrably rendered at commit b61c623. Fix, don't replace — justify any exception in BUILDLOG before doing it.
- Verify each phase with numbers/screenshots/console state before moving on. "Code complete" without runtime verification is exactly how this repo died; do not repeat it. Typecheck passing is necessary, not sufficient.
- Keep BUILDLOG.md and a STATUS section updated as you go: what works, what's next, measured numbers, known bugs. Mark BUILDPLAN items only when acceptance-verified.
- No secrets in chat, code, commits, or bundle. Scrub before anything public.
- Scope cuts are final for today: no new adapters, no clustering, no audio polish, no git redesign, no MediaPipe worker, no shader work. If I ask for one, show me the deadline math first.
- Blunt, dense updates. If something is broken, say so with evidence and propose the fallback. No hedging, no salesy claims about the project.

## Ask me only where genuinely blocking

Expected questions, ask in one batch at the start with your recommended defaults: (1) sample-tree content for the mock adapter — invent a plausible project tree or mirror a real one? (2) default folder on Tauri launch — home dir, last-used, or picker every time? (3) hand tracking in the demo video if it half-works — show it or hide it? (4) repo public for Checkpoint or private with demo link only? Anything else: pick the simplest reversible option, tag it in BUILDLOG, keep moving.

Start with Phase 0 and report the baseline before fixing anything.
```
