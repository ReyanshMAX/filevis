# VOICE_NAV_SPEC.md — Phase 11: Voice Navigation

## Feature Summary

Voice navigation lets the user say "open [node name]" while in any idle state to trigger the same explode animation as a mouse click. The browser's Web Speech API handles transcription (no server round-trip). A Groq LLM call (llama-3.1-8b-instant) fuzzy-matches the transcript against the visible node labels and returns the best match. The matched node's id is emitted as a `select` command on the existing command bus, triggering the Phase 5 explode animation unchanged.

Space bar toggles listening on/off. A small fixed-position indicator shows mic state.

---

## Hotkey Choice: Space Bar

**Why Space is safe:**

| Key | Current binding |
|-----|----------------|
| `Backspace` | `back` command (mouse.ts line 72) |
| Right-click | `back` command (mouse.ts) |
| `M` / `m` | mute toggle (App.tsx line 61) |
| `` ` `` / `~` | DebugHUD toggle (DebugHUD.tsx line 35) |
| `Enter` | path input submit (App.tsx input onKeyDown) |
| `Space` | **unbound** |

Space has one caveat: browser default scroll behavior. The keydown handler must call `e.preventDefault()` when the listening toggle fires to suppress page scroll. Space is also semantically natural for a push-to-talk / toggle-listen pattern.

---

## New Files

### `src/input/voice-nav.ts`

Responsibilities:
- Owns the `SpeechRecognition` instance lifecycle (create, configure, start, stop).
- Exports `useVoiceNav()` — a React hook that:
  - Tracks `listening: boolean` state.
  - Registers the Space bar keydown listener.
  - On `result` event: calls `resolveVoiceCommand(transcript, nodes)`.
  - Returns `{ listening, supported }` for the indicator component.
- Exports `resolveVoiceCommand(transcript: string, nodes: Node[]): Promise<void>`:
  - If `nodes` is empty, returns early.
  - Sends transcript + node labels to Groq API.
  - On a confident match, emits `{ type: 'select', nodeId: matched.id }` on `commandBus`.
  - On no match or Groq error, silently returns.
- SpeechRecognition config: `continuous = false`, `interimResults = false`, `lang = 'en-US'`.
- Does not import audio engine or animation modules — only `commandBus` and the Zustand store.

### `src/scene/VoiceNavIndicator.tsx`

Responsibilities:
- A pure UI component, positioned `fixed` bottom-center.
- Props: `{ listening: boolean; supported: boolean }`.
- When `supported === false`: renders nothing (feature degrades silently).
- When `listening === true`: renders a small pulsing cyan dot + "listening..." label.
- When `listening === false`: renders a dim dot + "voice: Space" hint label.
- Styled with the existing Atlas palette (`#4CDFE9`, `#0a1628`, `JetBrains Mono`). No external deps.
- No state of its own; entirely driven by props.

---

## Changes to Existing Files

### `package.json`
Add `groq-sdk` to `dependencies`:
```
"groq-sdk": "^0.x.x"   (install latest stable)
```

### `src/App.tsx`
1. Import `useVoiceNav` from `./input/voice-nav`.
2. Import `VoiceNavIndicator` from `./scene/VoiceNavIndicator`.
3. Call `const { listening, supported } = useVoiceNav();` inside the component body.
4. Render `<VoiceNavIndicator listening={listening} supported={supported} />` alongside the other fixed UI elements (suggested: bottom-center, above the hand tracking button to avoid overlap).

No changes to the existing M-key or ~-key handlers.

### `.env` (new, gitignored) / `.env.example` (checked in)
```
VITE_GROQ_API_KEY=your_groq_api_key_here
```
`voice-nav.ts` reads via `import.meta.env.VITE_GROQ_API_KEY`.

---

## Data Flow

```
[Space bar keydown]
        |
        v
useVoiceNav() toggles listening state
        |
   listening=true
        |
        v
SpeechRecognition.start()
        |
   [user speaks]
        |
        v
'result' event fires
  transcript = event.results[0][0].transcript
        |
        v
resolveVoiceCommand(transcript, currentNodes)
        |
        v
Build node label list from currentNodes[].label
        |
        v
POST to Groq API (llama-3.1-8b-instant)
  prompt: see Groq Prompt Template below
        |
   [response]
        |
        v
Parse returned name string
        |
  Find node in currentNodes where node.label === returnedName
        |
        v (match found)
commandBus.emit({ type: 'select', nodeId: node.id })
        |
        v
Existing Phase 5 explode animation runs unchanged
```

---

## Groq Prompt Template

**System message:**
```
You are a file navigator assistant. The user has spoken a navigation command.
You will be given a list of visible node names and the user's spoken text.
Reply with ONLY the exact node name from the list that best matches what the user said.
If no node is a reasonable match, reply with exactly: NO_MATCH
Do not explain, do not add punctuation, do not wrap in quotes.
```

**User message:**
```
Visible nodes:
{{nodeLabels joined by newline}}

User said: "{{transcript}}"

Which node did the user mean?
```

**Parsing:** If the response is `NO_MATCH` or does not exactly equal any label in `currentNodes`, treat as no match and return without emitting.

---

## Edge Cases

| Case | Behavior |
|------|----------|
| `SpeechRecognition` not available (non-Chromium) | `supported = false`; `useVoiceNav` is a no-op; indicator hidden |
| `currentNodes` is empty when Space pressed | `listening` toggles on, speech still recorded, but `resolveVoiceCommand` returns early before calling Groq |
| Groq API key missing (`VITE_GROQ_API_KEY` undefined) | Log a single `console.warn` on first call; return without emitting |
| Groq request throws (network error, rate limit) | Catch + silent return; do not surface to UI |
| Phase is not `idle` when `select` is emitted | Command bus subscriber in Phase 5 already drops `select` during non-idle phases — no special handling needed here |
| User says something with no reasonable match | Groq returns `NO_MATCH`; nothing happens |
| Space pressed while `listening === true` | Stop current recognition session, set `listening = false` |
| SpeechRecognition `error` event | Set `listening = false`; silent return |
| `onend` fires without a `result` (user said nothing) | `listening` resets to `false`; nothing emitted |
| Multiple rapid Space presses | Guard with a `listening` flag; ignore press if already transitioning |

---

## Notes for Implementation

- `SpeechRecognition` is `window.SpeechRecognition || window.webkitSpeechRecognition`. Feature-detect on hook init.
- Re-create the `SpeechRecognition` instance each time `start()` is called — the API does not support reuse after `.stop()` in all browsers.
- The Groq call is fire-and-forget from the hook's perspective. No loading state is shown; the indicator returns to idle as soon as the `result` event fires (not when Groq responds). This avoids a "stuck listening" state on slow network.
- `Node.label` is the display string (maps to the filesystem entry name). `Node.id` is the full path string used by the adapter. The command bus `select` command takes `nodeId` = `Node.id`, not `Node.label`.
- Tauri WebView2 (Windows) supports `webkitSpeechRecognition` via the underlying Chromium engine, so this feature works in the Tauri window.
