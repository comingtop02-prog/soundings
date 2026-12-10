// Spoken camera framing. The SDK reports why it cannot measure yet (no face,
// too dark, too far...) through ValidationCode. Each code becomes a short
// instruction that works without looking at the screen. Messages are spoken
// only once a condition has lasted a moment, and not repeated too often.

'use strict';

import { ValidationCode as V } from '@smartspectra/node-sdk/renderer';

export const MESSAGES = {
  [V.kNoFaceFound]: 'I can’t find your face. Sit facing the screen, about an arm’s length away.',
  [V.kMultipleFacesFound]: 'I can see more than one face. Soundings follows one person at a time.',
  [V.kFaceNotCentered]: 'You’re off to one side. Move toward the middle of the screen.',
  [V.kFaceSizeOutOfRange]: 'Move a little closer or a little farther back, until you hear the chime.',
  [V.kTooDark]: 'It’s too dark for the camera. Turn on a lamp, or turn toward a light.',
  [V.kTooBright]: 'There’s too much light. Turn away from a bright window or lamp.',
  [V.kChestNotVisible]: 'I need to see your shoulders too. Sit back a little, or tilt the screen down.',
  [V.kCameraTuning]: 'One moment. The camera is adjusting.',
  [V.kFrameRateTooLow]: 'The camera is running slowly. More light usually helps.',
  [V.kExcessiveMotion]: 'Try to stay still. Rest your back against the chair.',
  [V.kFaceTooClose]: 'You’re a little too close. Lean back.',
  [V.kFaceTooFar]: 'You’re a little far away. Move closer.',
  [V.kFaceTooHigh]: 'Your face is near the top of the picture. Tilt the screen back a little, or sit a bit lower.',
  [V.kFaceTooLow]: 'Your face is near the bottom of the picture. Sit up straight, or tilt the screen forward a little.',
  [V.kFaceNotForward]: 'Turn your face toward the screen.',
};

// Codes that are normal for a moment and only worth mentioning if they last.
const SLOW = new Set([V.kCameraTuning, V.kExcessiveMotion, V.kFrameRateTooLow]);

export class Guidance {
  constructor({ onSpeak, onReady, onLost, now = () => performance.now() / 1000 }) {
    this.onSpeak = onSpeak;
    this.onReady = onReady;
    this.onLost = onLost;
    this.now = now;
    this.reset();
  }

  reset() {
    this.restart();
    this.everReady = false;
  }

  // After a reconnect: wait for a fresh kOk, but remember that we saw the person before.
  restart() {
    this.code = null;
    this.since = 0;
    this.lastSpoken = null;
    this.lastSpokenAt = -Infinity;
    this.ready = false;
  }

  // Called for every validationStatus event.
  update(code, hint) {
    const t = this.now();
    if (code !== this.code) { this.code = code; this.since = t; this.hint = hint; }
    this.tick();
  }

  // Also called on a timer, so a condition that persists is noticed without new events.
  tick() {
    if (this.code == null) return;
    const t = this.now();
    const held = t - this.since;
    if (this.code === V.kOk) {
      if (!this.ready && held >= 1.5) {
        this.ready = true;
        const first = !this.everReady;
        this.everReady = true;
        this.lastSpoken = V.kOk;
        this.onReady(first);
      }
      return;
    }
    const wait = SLOW.has(this.code) ? 3.5 : 1.2;
    if (held < wait) return;
    if (this.ready) { this.ready = false; this.onLost(); }
    const repeatAfter = 12;
    if (this.code !== this.lastSpoken || t - this.lastSpokenAt > repeatAfter) {
      this.lastSpoken = this.code;
      this.lastSpokenAt = t;
      this.onSpeak(MESSAGES[this.code] || this.hint || 'The camera can’t measure right now.', this.code);
    }
  }
}
