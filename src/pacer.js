// The pacing bell. It starts at your own breathing rate and eases down slowly,
// half a breath per minute every 30 seconds, but only while you are keeping up.
// A higher bell means "breathe in", a lower one "breathe out".

'use strict';

export const FLOOR_BPM = 6;
const STEP_BPM = 0.5;
const STEP_EVERY_S = 30;
const INHALE_SHARE = 0.4;

export class Pacer {
  constructor(audio) {
    this.audio = audio;
    this.running = false;
    this.target = null;
    this.timer = null;
  }

  start(measuredRate) {
    const start = Math.round(Math.min(20, Math.max(FLOOR_BPM + 1, measuredRate || 12)) * 2) / 2;
    this.target = start;
    this.startRate = start;
    this.running = true;
    this.nextCue = this.audio.now() + 0.6;
    this.phase = 'in';
    this.lastStepAt = this.audio.now();
    this.timer = setInterval(() => this.schedule(), 100);
    this.schedule();
  }

  stop() {
    this.running = false;
    clearInterval(this.timer);
    this.timer = null;
  }

  // Look ahead 1.5 s and schedule the strikes that fall in that window.
  schedule() {
    if (!this.running) return;
    const horizon = this.audio.now() + 1.5;
    while (this.nextCue < horizon) {
      const cycle = 60 / this.target;
      if (this.phase === 'in') {
        this.audio.bell(this.nextCue, { pitch: 1.5, level: 0.9, decay: 3.2 });
        this.nextCue += cycle * INHALE_SHARE;
        this.phase = 'out';
      } else {
        this.audio.bell(this.nextCue, { pitch: 1.0, level: 0.8, decay: 4.8 });
        this.nextCue += cycle * (1 - INHALE_SHARE);
        this.phase = 'in';
      }
    }
  }

  // Called with the latest measured rate. Returns the new target if it changed.
  adapt(measuredRate) {
    if (!this.running || measuredRate == null) return null;
    const now = this.audio.now();
    if (now - this.lastStepAt < STEP_EVERY_S) return null;
    this.lastStepAt = now;
    const following = measuredRate <= this.target + 1.5;
    if (!following || this.target <= FLOOR_BPM) return null;
    this.target = Math.max(FLOOR_BPM, this.target - STEP_BPM);
    return this.target;
  }
}
