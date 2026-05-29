/**
 * AudioEngine — Web Audio API synthesis for all Atlas navigation sounds.
 * All sounds use procedural synthesis; no audio files are loaded.
 */

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ambientGain: GainNode | null = null;
  private muted = false;
  private masterVolume = 0.7;
  private ambientEnabled = true;

  /** Call on first user gesture to satisfy browser autoplay policy. */
  init(): void {
    if (this.ctx) return;
    this.ctx = new AudioContext();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : this.masterVolume;
    this.masterGain.connect(this.ctx.destination);
    this.startAmbient();
  }

  isInitialized(): boolean {
    return this.ctx !== null;
  }

  // ── Ambient ─────────────────────────────────────────────────────────────────

  private startAmbient(): void {
    const ctx = this.ctx!;
    const masterGain = this.masterGain!;

    // 40 Hz oscillator
    const osc40 = ctx.createOscillator();
    osc40.type = 'sine';
    osc40.frequency.value = 40;

    // 60 Hz oscillator
    const osc60 = ctx.createOscillator();
    osc60.type = 'sine';
    osc60.frequency.value = 60;

    // Low-pass filter at 200 Hz
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.value = 200;

    // Ambient gain 0.15
    const ambGain = ctx.createGain();
    ambGain.gain.value = this.ambientEnabled ? 0.15 : 0;

    // LFO on gain (0.1 Hz, depth 0.05)
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.1;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.05;
    lfo.connect(lfoGain);
    lfoGain.connect(ambGain.gain);

    // Chain: [osc40, osc60] → lpf → ambGain → masterGain
    osc40.connect(lpf);
    osc60.connect(lpf);
    lpf.connect(ambGain);
    ambGain.connect(masterGain);

    lfo.start();
    osc40.start();
    osc60.start();

    this.ambientGain = ambGain;
  }

  // ── One-shot sounds ─────────────────────────────────────────────────────────

  /** Filtered noise click ~30ms — played on node hover. */
  playHover(): void {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const masterGain = this.masterGain!;

    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.03), ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'bandpass';
    lpf.frequency.value = 2000;
    lpf.Q.value = 0.5;

    const g = ctx.createGain();
    g.gain.value = 0.15;

    src.connect(lpf);
    lpf.connect(g);
    g.connect(masterGain);
    src.start();
  }

  /** Short click + 880 Hz chime 200ms decay — played on node select. */
  playSelect(): void {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const masterGain = this.masterGain!;

    this.playHover();

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 880;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.3, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);

    osc.connect(g);
    g.connect(masterGain);
    osc.start();
    osc.stop(ctx.currentTime + 0.2);
  }

  /** 200→800 Hz exponential frequency sweep over 200ms, two detuned oscillators. */
  playCharge(): void {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const masterGain = this.masterGain!;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'sawtooth';

    osc1.frequency.setValueAtTime(200, ctx.currentTime);
    osc1.frequency.exponentialRampToValueAtTime(800, ctx.currentTime + 0.2);
    osc2.frequency.setValueAtTime(205, ctx.currentTime);
    osc2.frequency.exponentialRampToValueAtTime(805, ctx.currentTime + 0.2);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.1, ctx.currentTime);
    g.gain.linearRampToValueAtTime(0.2, ctx.currentTime + 0.15);
    g.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.2);

    [osc1, osc2].forEach((o) => {
      o.connect(g);
      o.start();
      o.stop(ctx.currentTime + 0.2);
    });
    g.connect(masterGain);
  }

  /** Noise transient (50ms) + chord stab at 220+330+440 Hz (150ms decay). */
  playBurst(): void {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const masterGain = this.masterGain!;

    // Noise transient 50ms
    const bufLen = Math.floor(ctx.sampleRate * 0.05);
    const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / bufLen);
    }
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = buf;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0.3;
    noiseSrc.connect(noiseGain);
    noiseGain.connect(masterGain);
    noiseSrc.start();

    // Chord: 220 + 330 + 440 Hz
    [220, 330, 440].forEach((freq) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.12, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
      osc.connect(g);
      g.connect(masterGain);
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
    });
  }

  /** 800→200 Hz descending sweep, 400ms — played on collapse start. */
  playCollapse(): void {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const masterGain = this.masterGain!;

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(800, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(200, ctx.currentTime + 0.4);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.15, ctx.currentTime);
    g.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.4);

    osc.connect(g);
    g.connect(masterGain);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  }

  /** 120 Hz low-passed transient 100ms — played on back navigation. */
  playBack(): void {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const masterGain = this.masterGain!;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 120;

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.value = 200;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.3, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.1);

    osc.connect(lpf);
    lpf.connect(g);
    g.connect(masterGain);
    osc.start();
    osc.stop(ctx.currentTime + 0.1);
  }

  // ── Controls ─────────────────────────────────────────────────────────────────

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain) {
      this.masterGain.gain.value = muted ? 0 : this.masterVolume;
    }
  }

  setVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (!this.muted && this.masterGain) {
      this.masterGain.gain.value = this.masterVolume;
    }
  }

  setAmbientEnabled(enabled: boolean): void {
    this.ambientEnabled = enabled;
    if (this.ambientGain) {
      this.ambientGain.gain.value = enabled ? 0.15 : 0;
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  getVolume(): number {
    return this.masterVolume;
  }

  isAmbientEnabled(): boolean {
    return this.ambientEnabled;
  }
}

export const audioEngine = new AudioEngine();
