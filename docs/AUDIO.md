# AUDIO.md

Web Audio API. All synthesized in v1, no samples. Small bundle, full control. Real samples can layer in later without changing the structure.

---

## Architecture

`src/audio/synth.ts`. Single `AudioContext` initialized on first user gesture (browser policy; init on app's first click). All events route through a master `GainNode` so a single volume slider works.

```typescript
class AudioEngine {
  ctx: AudioContext;
  master: GainNode;
  ambient: { osc: OscillatorNode[]; gain: GainNode } | null = null;

  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.6;
    this.master.connect(this.ctx.destination);
  }

  startAmbient(): void { ... }
  stopAmbient(): void { ... }

  play(event: AudioEvent): void { ... }
  setMuted(muted: boolean): void { this.master.gain.value = muted ? 0 : 0.6; }
}

type AudioEvent =
  | 'hover' | 'select' | 'charge' | 'burst' | 'collapse' | 'back';
```

`audioEngine.play(...)` is subscribed to animation events (see ANIMATION.md §event-hooks).

---

## Master mix

| Bus | Default gain |
|---|---|
| Master | `0.6` |
| Ambient bed | `0.15` (inside ambient sub-graph) |
| Events | `0.3` average (per-event below) |

---

## Ambient bed

Started after first user gesture. Looped indefinitely.

- Two `OscillatorNode`s:
  - Fundamental: `sine`, 40 Hz
  - Harmonic: `sine`, 60 Hz (perfect fifth-ish)
- Routed through a low-pass `BiquadFilterNode` (cutoff 200 Hz, Q 0.7) for warmth.
- Gain: `0.15`, modulated very slowly by a `GainNode` whose value oscillates `0.12` ↔ `0.18` via an LFO oscillator (`sine`, 0.05 Hz) connected to gain.
- Stereo placement: small detune (`+5` and `-5` cents) on the two oscillators for natural width.

Should sound like a warm low hum, not melodic. Below the perceived foreground.

---

## Event sounds

All events use the same building blocks: oscillator + gain envelope + optional filter. Each function returns void; it creates nodes, schedules envelopes, and lets garbage collection clean up after `stop()`.

### `hover` — soft click

- Source: filtered noise (white noise via `AudioBufferSourceNode` looped 50ms buffer, or just a single sample of `BufferSource`).
- Filter: `bandpass`, freq 1800 Hz, Q 8.
- Envelope: attack 5ms, decay 45ms, no sustain, release 0.
- Gain: `0.2`.

### `select` — bright click + small chime

- Layer 1: same as hover but slightly higher (bandpass 2400 Hz).
- Layer 2: sine osc at 880 Hz, envelope attack 10ms, decay 90ms, total 100ms.
- Gain: `0.3`.

### `charge` — rising sine sweep

- Sine osc.
- Frequency tween: 200 Hz → 800 Hz over 200ms, using `frequency.exponentialRampToValueAtTime`.
- Envelope: attack 20ms, sustain through sweep at `0.4` gain, release 50ms.
- Slight detuned second osc (`+7` cents) for thickness.

### `burst` — filtered noise transient + chord stab

- Layer 1: noise burst, high-pass at 500 Hz, envelope attack 5ms, decay 150ms. Gain `0.5`.
- Layer 2: three sine oscillators at fundamental + 5th + octave (e.g. 220, 330, 440 Hz), envelope attack 10ms, decay 250ms. Gain `0.3`.
- Optional: bit of stereo widening (split layers L/R).

### `collapse` — descending sweep

- Mirror of charge: 800 Hz → 200 Hz over 400ms (slower).
- `exponentialRampToValueAtTime`.
- Same envelope shape, slightly lower gain (`0.35`).

### `back` — muted low transient

- Sine osc, fixed 120 Hz, envelope attack 10ms, decay 200ms.
- Low-pass at 400 Hz for muffled feel.
- Gain `0.25`.

---

## Spatialization

**Skip in v1.** Camera at origin, all nodes nearby — spatial audio doesn't earn its complexity. If later we render >100 nodes and want directional cues for off-screen hovers, add a `PannerNode` per event tied to the node's screen-space x position.

---

## Implementation pattern

Single function per event, no event classes:

```typescript
function playCharge(ctx: AudioContext, master: GainNode) {
  const osc = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const gain = ctx.createGain();
  const now = ctx.currentTime;

  osc.type = 'sine';
  osc.frequency.setValueAtTime(200, now);
  osc.frequency.exponentialRampToValueAtTime(800, now + 0.2);

  osc2.type = 'sine';
  osc2.detune.value = 7;
  osc2.frequency.setValueAtTime(200, now);
  osc2.frequency.exponentialRampToValueAtTime(800, now + 0.2);

  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(0.4, now + 0.02);
  gain.gain.setValueAtTime(0.4, now + 0.2);
  gain.gain.linearRampToValueAtTime(0, now + 0.25);

  osc.connect(gain);
  osc2.connect(gain);
  gain.connect(master);

  osc.start(now);
  osc2.start(now);
  osc.stop(now + 0.3);
  osc2.stop(now + 0.3);
}
```

Same pattern for each event sound. Schedule everything ahead of time using `setValueAtTime` / `*RampToValueAtTime`; do not modulate from JS-side `requestAnimationFrame` loops.

---

## UI controls

Tiny corner UI:

- Mute toggle (M key)
- Master volume slider (0.0 – 1.0, default 0.6)
- Ambient on/off (default on)

Persistence deferred — controls reset on each launch in v1.

---

## Latency

Web Audio scheduling is sample-accurate (~5ms granularity). For perceived snap, schedule audio events using the **same `performance.now()` timestamp** that triggers the animation, converted to `ctx.currentTime`. Don't `setTimeout` to defer; play immediately and let the envelope do the work.
