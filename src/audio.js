// The sound of Soundings: a tide that follows your breathing, a bell that paces it,
// and a few short earcons. Everything is synthesized with Web Audio; no audio files.

'use strict';

export class AudioEngine {
  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'playback' });
    this.volume = 0.8;

    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 8;
    this.master.connect(limiter).connect(this.ctx.destination);

    // Ducking bus: everything except speech goes through it, so prompts stay clear.
    this.duck = this.ctx.createGain();
    this.duck.connect(this.master);

    this.buildTide();
    this.bellBus = this.ctx.createGain();
    this.bellBus.gain.value = 0.55;
    this.bellBus.connect(this.duck);
  }

  async resume() { if (this.ctx.state !== 'running') await this.ctx.resume(); }
  now() { return this.ctx.currentTime; }

  // --- Tide -----------------------------------------------------------------
  // Brown noise through two filters. `swell` (0..1) is the breath: in = the wave comes in.
  buildTide() {
    const ctx = this.ctx;
    const seconds = 6;
    const buffer = ctx.createBuffer(2, ctx.sampleRate * seconds, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let last = 0;
      for (let i = 0; i < data.length; i++) {
        last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
        data[i] = last * 3.5;
      }
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;

    // Low body of the sea: always there, quietly.
    this.bed = ctx.createBiquadFilter();
    this.bed.type = 'lowpass';
    this.bed.frequency.value = 380;
    this.bedGain = ctx.createGain();
    this.bedGain.gain.value = 0.0;

    // The wash: brighter and louder as the breath comes in.
    this.wash = ctx.createBiquadFilter();
    this.wash.type = 'lowpass';
    this.wash.frequency.value = 500;
    this.wash.Q.value = 0.6;
    this.washGain = ctx.createGain();
    this.washGain.gain.value = 0.0;

    noise.connect(this.bed).connect(this.bedGain).connect(this.duck);
    noise.connect(this.wash).connect(this.washGain).connect(this.duck);
    noise.start();
    this.tideOn = false;
  }

  // Fade the sea in (quiet bed) or out.
  setTide(on, seconds = 2.5) {
    const t = this.now();
    this.tideOn = on;
    this.bedGain.gain.cancelScheduledValues(t);
    this.bedGain.gain.setTargetAtTime(on ? 0.22 : 0.0, t, seconds / 3);
    if (!on) {
      this.washGain.gain.cancelScheduledValues(t);
      this.washGain.gain.setTargetAtTime(0.0, t, seconds / 3);
    }
  }

  // Schedule one breath sample at audio time `at`. swell is 0 (fully out) .. 1 (fully in).
  scheduleSwell(swell, at) {
    if (!this.tideOn) return;
    const s = Math.min(1, Math.max(0, swell));
    const gain = 0.04 + 0.9 * Math.pow(s, 1.6);
    const cutoff = 320 + 2600 * Math.pow(s, 1.3);
    this.washGain.gain.linearRampToValueAtTime(gain, at);
    this.wash.frequency.linearRampToValueAtTime(cutoff, at);
  }

  // When samples stop arriving (face lost, paused), let the wash settle.
  settleTide(seconds = 1.5) {
    const t = this.now();
    this.washGain.gain.cancelScheduledValues(t);
    this.wash.frequency.cancelScheduledValues(t);
    this.washGain.gain.setTargetAtTime(0.05, t, seconds / 3);
    this.wash.frequency.setTargetAtTime(400, t, seconds / 3);
  }

  // --- Bell -----------------------------------------------------------------
  // A singing-bowl strike: inharmonic partials with long, gentle decays.
  bell(at, { pitch = 1, level = 1, decay = 4.5 } = {}) {
    const ctx = this.ctx;
    const base = 196 * pitch; // G3
    const partials = [[1, 1.0], [2.01, 0.45], [2.76, 0.32], [5.4, 0.12], [8.93, 0.05]];
    for (const [ratio, amp] of partials) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base * ratio, at);
      const g = ctx.createGain();
      const peak = 0.22 * amp * level;
      const d = decay / Math.sqrt(ratio);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(peak, at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, at + d);
      osc.connect(g).connect(this.bellBus);
      osc.start(at);
      osc.stop(at + d + 0.1);
    }
  }

  // --- Earcons --------------------------------------------------------------
  chimeReady() {
    const t = this.now() + 0.05;
    this.bell(t, { pitch: 1.5, level: 0.7, decay: 2.2 });
    this.bell(t + 0.32, { pitch: 2.0, level: 0.6, decay: 2.8 });
  }

  chimeLost() {
    const t = this.now() + 0.05;
    this.bell(t, { pitch: 1.5, level: 0.5, decay: 1.6 });
    this.bell(t + 0.28, { pitch: 1.12, level: 0.5, decay: 2.0 });
  }

  // --- Mix ------------------------------------------------------------------
  setDucked(on) {
    const t = this.now();
    this.duck.gain.cancelScheduledValues(t);
    this.duck.gain.setTargetAtTime(on ? 0.45 : 1.0, t, on ? 0.08 : 0.5);
  }

  changeVolume(delta) {
    this.volume = Math.min(1.5, Math.max(0.1, this.volume + delta));
    this.master.gain.setTargetAtTime(this.volume, this.now(), 0.05);
    return this.volume;
  }
}
