// Spoken prompts. Every message goes to an ARIA live region (for screen readers
// and for anyone watching) and, unless the app voice is off, to speech synthesis.

'use strict';

export class Voice {
  constructor({ liveRegion, alertRegion, onSpeakingChange }) {
    this.liveRegion = liveRegion;
    this.alertRegion = alertRegion;
    this.onSpeakingChange = onSpeakingChange || (() => {});
    this.enabled = true;
    this.voice = null;
    this.pending = 0;
    this.lastText = '';
    if ('speechSynthesis' in window) {
      const pick = () => { this.voice = pickVoice(window.speechSynthesis.getVoices()); };
      pick();
      window.speechSynthesis.addEventListener('voiceschanged', pick);
    }
  }

  // urgent: interrupt whatever is being said (camera problems, errors, the end of a session).
  say(text, { urgent = false } = {}) {
    this.lastText = text;
    const region = urgent ? this.alertRegion : this.liveRegion;
    // Clear first so screen readers announce a repeated message again.
    region.textContent = '';
    setTimeout(() => { region.textContent = text; }, 30);
    if (!this.enabled || !('speechSynthesis' in window)) return;
    if (urgent) window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (this.voice) u.voice = this.voice;
    u.rate = 0.92;
    u.pitch = 1.0;
    u.onstart = () => { this.pending += 1; this.onSpeakingChange(true); };
    const done = () => {
      this.pending = Math.max(0, this.pending - 1);
      if (this.pending === 0) this.onSpeakingChange(false);
    };
    u.onend = done;
    u.onerror = done;
    window.speechSynthesis.speak(u);
  }

  repeat() { if (this.lastText) this.say(this.lastText, { urgent: true }); }

  setEnabled(on) {
    this.enabled = on;
    if (!on && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  }
}

function pickVoice(voices) {
  const english = voices.filter((v) => /^en[-_]/i.test(v.lang));
  return english.find((v) => v.localService && /aria|jenny|zira|natural/i.test(v.name))
    || english.find((v) => v.localService)
    || english[0]
    || voices[0]
    || null;
}
