// Breath tracking: turns the SDK's chest-breathing trace into a 0..1 "swell"
// scheduled on the audio clock, and keeps the breathing-rate history.

'use strict';

export function tsToSeconds(ts) {
  if (ts == null) return null;
  if (typeof ts === 'number') return ts / 1e6;
  if (typeof ts === 'bigint') return Number(ts) / 1e6;
  if (typeof ts.toNumber === 'function') return ts.toNumber() / 1e6;
  if (typeof ts.low === 'number') return ((ts.high >>> 0) * 4294967296 + (ts.low >>> 0)) / 1e6;
  return Number(ts) / 1e6;
}

// Trace slices arrive about every 50 ms (99% within 0.25 s in testing), so half a
// second of buffering keeps the tide smooth without lagging far behind the breath.
const START_DELAY = 0.5;
// Breathing rates outside this range are treated as measurement noise.
const MIN_BPM = 3;
const MAX_BPM = 40;

export class BreathTracker {
  // invert: the chest trace falls as the chest rises (testing on a laptop camera:
  // in 15 of 15 breaths the falling part was the short one, the in-breath), so it is
  // flipped to make the tide swell on the in-breath.
  constructor({ windowSeconds = 25, invert = true } = {}) {
    this.windowSeconds = windowSeconds;
    this.invert = invert;
    this.samples = [];        // { t, v } in SDK seconds, raw trace values
    this.rates = [];          // { t, value, confidence } breaths per minute
    this.lo = null;
    this.hi = null;
    this.offset = null;       // audioTime = sdkTime + offset
    this.delay = START_DELAY; // seconds of buffering between the SDK and the speakers
    this.lastSampleT = null;
  }

  reset() {
    this.samples = [];
    this.rates = [];
    this.lo = this.hi = null;
    this.resync();
  }

  // After the SDK restarts, its clock may start again from a new point: forget the
  // trace and the clock mapping, but keep the rate history and the learned range.
  resync() {
    this.samples = [];
    this.offset = null;
    this.delay = START_DELAY;
    this.lastSampleT = null;
  }

  // Add a slice of trace samples. Returns [{ at, swell }] to schedule on the audio clock.
  addTrace(measurements, audioNow) {
    const out = [];
    if (!measurements || measurements.length === 0) return out;
    const fresh = [];
    for (const m of measurements) {
      const t = tsToSeconds(m.timestamp);
      if (t == null || typeof m.value !== 'number' || !Number.isFinite(m.value)) continue;
      if (this.lastSampleT != null && t <= this.lastSampleT) continue;
      this.lastSampleT = t;
      fresh.push({ t, v: this.invert ? -m.value : m.value });
    }
    if (fresh.length === 0) return out;
    this.samples.push(...fresh);
    const newest = fresh[fresh.length - 1].t;
    while (this.samples.length && this.samples[0].t < newest - this.windowSeconds) this.samples.shift();
    this.updateRange();

    // Map SDK time to audio time with a jitter buffer. If a slice arrives too late
    // to be played on time, grow the buffer a little; if the buffer is much larger
    // than needed, shrink it slowly.
    if (this.offset == null) {
      this.offset = audioNow - fresh[0].t + this.delay;
      this.minSlack = Infinity;
      this.windowStart = audioNow;
    }
    const lateness = audioNow + 0.05 - (fresh[0].t + this.offset);
    if (lateness > 0) {
      this.delay = Math.min(4, this.delay + lateness + 0.15);
      this.offset += lateness + 0.15;
    } else {
      // Every 10 s, if even the latest slice had time to spare, give some back.
      this.minSlack = Math.min(this.minSlack, -lateness);
      if (audioNow - this.windowStart > 10) {
        if (this.minSlack > 0.2 && this.delay > START_DELAY) {
          const d = Math.min(this.minSlack - 0.15, this.delay - START_DELAY, 0.1);
          this.offset -= d;
          this.delay -= d;
        }
        this.minSlack = Infinity;
        this.windowStart = audioNow;
      }
    }
    for (const s of fresh) out.push({ at: s.t + this.offset, swell: this.normalize(s.v) });
    return out;
  }

  // Robust range of the recent trace (10th to 90th percentile), smoothed over time.
  updateRange() {
    if (this.samples.length < 20) return;
    const vals = this.samples.map((s) => s.v).sort((a, b) => a - b);
    const p = (q) => vals[Math.min(vals.length - 1, Math.floor(q * vals.length))];
    const lo = p(0.1);
    const hi = p(0.9);
    const k = 0.15;
    this.lo = this.lo == null ? lo : this.lo + k * (lo - this.lo);
    this.hi = this.hi == null ? hi : this.hi + k * (hi - this.hi);
  }

  normalize(v) {
    if (this.lo == null || this.hi == null || this.hi - this.lo < 1e-9) return 0.4;
    const x = (v - this.lo) / (this.hi - this.lo);
    return Math.min(1, Math.max(0, 0.1 + 0.8 * x));
  }

  // The recent trace for drawing, newest last, normalized.
  recent(seconds = 20) {
    if (this.samples.length === 0) return [];
    const newest = this.samples[this.samples.length - 1].t;
    return this.samples.filter((s) => s.t >= newest - seconds).map((s) => ({ t: s.t - newest, y: this.normalize(s.v) }));
  }

  // Rates are stamped with the session clock (seconds), not the SDK's, so the history
  // survives a reconnect.
  addRates(measurements, now) {
    if (!measurements) return;
    for (const m of measurements) {
      if (typeof m.value !== 'number' || !Number.isFinite(m.value)) continue;
      if (m.value < MIN_BPM || m.value > MAX_BPM) continue;
      this.rates.push({ t: now, value: m.value, confidence: m.confidence ?? null, stable: m.stable ?? null });
    }
  }

  // The median of the last few rates: the first estimate is often far off, and the
  // median ignores a single outlier.
  currentRate() {
    if (this.rates.length === 0) return null;
    const vals = this.rates.slice(-5).map((r) => r.value).sort((a, b) => a - b);
    return vals[Math.floor(vals.length / 2)];
  }

  // Enough estimates to say a number out loud.
  rateSettled() {
    return this.rates.length >= 3;
  }

  // Median rate over the first, or the last, `seconds` of the rate history.
  medianFirst(seconds) {
    if (this.rates.length === 0) return null;
    const t0 = this.rates[0].t;
    return median(this.rates.filter((r) => r.t <= t0 + seconds));
  }

  medianLast(seconds) {
    if (this.rates.length === 0) return null;
    const tEnd = this.rates[this.rates.length - 1].t;
    return median(this.rates.filter((r) => r.t >= tEnd - seconds));
  }
}

function median(rates) {
  if (rates.length === 0) return null;
  const vals = rates.map((r) => r.value).sort((x, y) => x - y);
  return vals[Math.floor(vals.length / 2)];
}
