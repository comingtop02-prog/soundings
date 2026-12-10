// Soundings renderer: the session flow, the keyboard, the SDK wiring and the display.

'use strict';

import { SmartSpectraSDK, ProcessingStatus, SmartSpectraErrorCode as E, breathingMetrics } from '@smartspectra/node-sdk/renderer';
import { decodeMetrics } from '@smartspectra/node-sdk/messages';
import { AudioEngine } from './audio.js';
import { BreathTracker } from './breath.js';
import { Guidance } from './guidance.js';
import { Pacer, FLOOR_BPM } from './pacer.js';
import { Voice } from './voice.js';

const $ = (id) => document.getElementById(id);
const ui = {
  status: $('status'),
  rate: $('rate'),
  target: $('target'),
  targetRow: $('target-row'),
  wave: $('wave'),
  preview: $('preview'),
  previewWrap: $('preview-wrap'),
  live: $('live'),
  alert: $('alert'),
  notice: $('notice'),
  phase: $('phase'),
  rec: $('rec'),
  start: $('btn-start'),
  stop: $('btn-stop'),
  bell: $('btn-bell'),
  voiceBtn: $('btn-voice'),
  camera: $('btn-camera'),
  help: $('btn-help'),
};

const WELCOME =
  'Welcome to Soundings. Soundings listens to your breathing through your camera and turns it into the sound of the sea, ' +
  'so you can keep your eyes closed. The camera picture is processed on this computer and is never recorded. ' +
  'Nothing is saved when you finish. Soundings needs the internet while it runs, because Presage checks the app’s key. ' +
  'It is for relaxation, not for medical use. To turn on the camera and begin, press Space. For the list of keys, press H.';

const HELP =
  'Keys. Space: start, or hear what is happening now. Escape: end the session and turn the camera off. ' +
  'B: hear your breathing rate. G: turn the guiding bell on or off. V: turn the app’s voice on or off, if you use a screen reader. ' +
  'Up and down arrows: louder or quieter. C: show the camera picture, blurred, then clear, then hidden, for someone helping you. ' +
  'R: repeat the last message. H: hear this list again.';

const ERRORS = {
  [E.kAuthenticationFailed]: 'Presage did not accept the API key. Check the key in the .env file, then restart Soundings.',
  [E.kCreditExhausted]: 'This Presage account has no measurement time left this month.',
  [E.kNetworkError]: 'Soundings could not reach Presage. Check the internet connection and press Space to try again.',
  [E.kServerError]: 'Presage’s service had a problem. Press Space to try again in a moment.',
  [E.kInputUnavailable]: 'I couldn’t open the camera. Another app may be using it. Close it and press Space to try again.',
};

let config = null;
let audio = null;
let voice = null;
let sdk = null;
let state = 'welcome';           // welcome | starting | framing | listening | reconnecting | ending
let previewMode = 0;             // 0 hidden, 1 blurred, 2 clear
const breath = new BreathTracker();
let pacer = null;
let guidance = null;
let sessionStart = null;
let lastSampleAt = 0;
let settled = true;
let rateAnnounced = false;
let bellOffered = false;
let firstReadyAt = null;
let retries = 0;                 // reconnect attempts since the last calm stretch
let lastErrorAt = -Infinity;
let reconnectLoop = null;        // the promise of a running reconnect, if any
let lastReconnectNotice = -Infinity;
let startNoticeAt = null;        // when to next reassure the person during a slow start
let startNotices = 0;

// Errors worth retrying on our own: the connection, Presage's service, or a stalled start.
const RETRY_CODES = new Set([E.kNetworkError, E.kServerError, E.kProcessingFailed, E.kTimestampGap, E.kNonMonotonicTimestamp]);
const MAX_RETRIES = 6;             // reconnects allowed before two calm minutes pass
const RECONNECT_GIVE_UP_S = 90;    // one reconnect keeps trying for this long
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowS = () => performance.now() / 1000;

function setPhase(next) {
  state = next;
  ui.phase.textContent = {
    welcome: 'Ready to begin',
    starting: 'Starting the camera',
    framing: 'Finding you',
    listening: 'Listening to your breathing',
    reconnecting: 'Reconnecting',
    ending: 'Ending',
  }[next];
  ui.start.disabled = next !== 'welcome';
  ui.stop.disabled = next === 'welcome' || next === 'ending';
  document.body.dataset.phase = next;
}

function say(text, opts) {
  ui.status.textContent = text;
  voice.say(text, opts);
}

// --- Session ------------------------------------------------------------------

async function begin() {
  if (state !== 'welcome') return;
  if (!config.hasApiKey) {
    say('There is no Presage API key yet. Add it to the .env file in the Soundings folder, then restart.', { urgent: true });
    return;
  }
  // Claim the state before the first await, so a second key press can't start twice.
  setPhase('starting');
  logEvent('begin');
  say('Turning on the camera.', { urgent: true });
  await audio.resume();
  breath.reset();
  guidance.reset();
  rateAnnounced = false;
  bellOffered = false;
  firstReadyAt = null;
  settled = true;
  retries = 0;
  lastErrorAt = -Infinity;
  sessionStart = nowS();
  startNoticeAt = sessionStart + 7;
  startNotices = 0;

  // The SDK keeps one callback per event: register each event exactly once.
  const current = new SmartSpectraSDK({
    apiKey: config.apiKey,
    requestedMetrics: [...breathingMetrics],
    enableTelemetry: false,
    enableAccumulatedOutput: false,
  });
  sdk = current;
  current.on('streamAvailable', (stream) => { if (sdk === current) ui.preview.srcObject = stream; });
  current.on('processingStatus', (status) => { if (sdk === current) onProcessingStatus(status); });
  current.on('validationStatus', (code, _ts, hint) => {
    if (sdk !== current) return;
    if (config.debug) debug.validation[code] = (debug.validation[code] || 0) + 1;
    guidance.update(code, hint);
  });
  current.on('metrics', (buf) => { if (sdk === current) onMetrics(buf); });
  current.on('error', (code, message, retryable) => { if (sdk === current) onSdkError(code, message, retryable); });

  try {
    await current.start();
  } catch (err) {
    console.error('start failed', err);
    if (sdk !== current || state !== 'starting') return;
    const code = err && err.code;
    say(ERRORS[code] || 'I couldn’t start the camera. Press Space to try again.', { urgent: true });
    await end({ silent: true });
  }
}

function onProcessingStatus(status) {
  logEvent('status', status);
  if (status !== ProcessingStatus.kRunning) return;
  if (state === 'starting') {
    setPhase('framing');
    say('The camera is on. Sit facing the screen, and I’ll tell you when I can see you.');
  } else if (state === 'reconnecting') {
    setPhase('framing');
    guidance.restart();
    say('Connected again. Stay where you are.');
  }
}

function onSdkError(code, message, retryable) {
  console.error('SmartSpectra error', code, message, retryable);
  logEvent('error', code, message);
  if (state === 'welcome' || state === 'ending') return;
  if (reconnectLoop) return;   // the running reconnect will notice and try again
  const t = nowS();
  if (t - lastErrorAt > 120) retries = 0;   // a calm two minutes earns a fresh set of retries
  lastErrorAt = t;
  if ((retryable || RETRY_CODES.has(code)) && retries < MAX_RETRIES) {
    // A restart that fails again before it is running counts as the same reconnect.
    if (state === 'reconnecting') stillReconnecting();
    reconnectLoop = reconnect().finally(() => { reconnectLoop = null; });
    return;
  }
  say(ERRORS[code] || `Something went wrong: ${message}. Press Space to try again.`, { urgent: true });
  end({ silent: true });
}

// Said at most every 20 seconds, however often the restarts fail.
function stillReconnecting() {
  if (nowS() - lastReconnectNotice < 20) return;
  lastReconnectNotice = nowS();
  say('Still reconnecting. Keep breathing, or press Escape to stop.');
}

// Rebuild the SDK session after a dropped connection. On a slow or lossy connection
// the SDK's checks with Presage can time out for a while, so keep trying, more slowly
// each time, for up to 90 seconds. The bell, if on, keeps going, so the person still
// has a guide while the tide is quiet.
async function reconnect() {
  const current = sdk;
  const already = state === 'reconnecting';
  retries += 1;
  setPhase('reconnecting');
  settled = true;
  audio.settleTide();
  if (!already) {
    lastReconnectNotice = nowS();
    say('I lost the connection to Presage for a moment. Reconnecting. Keep breathing.', { urgent: true });
  }
  const startedAt = nowS();
  let attempt = 0;
  while (nowS() - startedAt < RECONNECT_GIVE_UP_S) {
    attempt += 1;
    await sleep(Math.min(10000, 1500 * attempt));
    if (sdk !== current || state !== 'reconnecting') return;
    stillReconnecting();
    try { await current.reset(); } catch (err) { console.warn('reset failed', err); }
    if (sdk !== current || state !== 'reconnecting') return;
    breath.resync();
    try {
      await current.start();
      logEvent('restarted', retries, attempt);
      return;   // onProcessingStatus moves on to framing when the graph is running
    } catch (err) {
      console.warn('restart failed', err);
      if (sdk !== current || state !== 'reconnecting') return;
    }
  }
  say(ERRORS[E.kNetworkError], { urgent: true });
  await end({ silent: true });
}

async function end({ silent = false } = {}) {
  if (state === 'welcome' || state === 'ending') return;
  setPhase('ending');
  if (pacer) { pacer.stop(); pacer = null; }
  audio.setTide(false, 3);
  const minutes = sessionStart ? (nowS() - sessionStart) / 60 : 0;
  logEvent('end');
  const current = sdk;
  sdk = null;   // late events from this session are ignored from here on
  try { if (current) await current.stop(); } catch (err) { console.warn('stop failed', err); }
  try { if (current) current.destroy(); } catch (err) { console.warn('destroy failed', err); }
  ui.preview.srcObject = null;
  updateTarget(null);
  if (!silent) say(summary(minutes), { urgent: true });
  setPhase('welcome');
}

function summary(minutes) {
  const parts = [];
  const mins = Math.max(1, Math.round(minutes));
  parts.push(minutes < 1 ? 'Session ended after less than a minute.' : `Session ended after about ${mins} minute${mins === 1 ? '' : 's'}.`);
  const first = breath.medianFirst(60);
  const last = breath.medianLast(60);
  if (first && last && minutes >= 2) {
    parts.push(`Your breathing started at about ${Math.round(first)} breaths a minute and finished at about ${Math.round(last)}.`);
  } else if (last) {
    parts.push(`Your breathing was about ${Math.round(last)} breaths a minute.`);
  }
  parts.push('The camera is off, and nothing from this session was saved.');
  return parts.join(' ');
}

// --- Metrics --------------------------------------------------------------------

// Debug counters (SOUNDINGS_DEBUG=1): numbers only, kept in memory, never saved.
const debug = { metrics: 0, traceSamples: 0, rates: [], validation: {}, events: [], slices: [], lastTrace: [], delay: [], trace: [] };
window.__soundingsDebug = debug;
function logEvent(ev, ...args) {
  if (config && config.debug) debug.events.push({ at: +nowS().toFixed(2), ev, args });
}

function onMetrics(buf) {
  let m;
  try { m = decodeMetrics(buf); } catch (err) { console.warn('decode failed', err); return; }
  if (!m || m instanceof Uint8Array) return;
  const trace = m.breathing && m.breathing.upperTrace;
  const rates = m.breathing && m.breathing.rate;
  if (config.debug) {
    debug.metrics += 1;
    debug.traceSamples += trace ? trace.length : 0;
    if (debug.slices.length < 400) debug.slices.push({ at: +nowS().toFixed(2), n: trace ? trace.length : 0, rates: rates ? rates.length : 0 });
    if (rates) for (const r of rates) debug.rates.push({ v: r.value, c: r.confidence, s: r.stable });
    if (trace && trace.length) debug.lastTrace = trace.slice(-5).map((s) => ({ ts: String(s.timestamp), v: s.value, c: s.confidence }));
    if (trace && debug.trace.length < 6000) for (const s of trace) debug.trace.push([+String(s.timestamp) / 1e6, s.value]);
  }
  if (trace && trace.length) {
    const scheduled = breath.addTrace(trace, audio.now());
    if (config.debug && debug.metrics % 140 === 0) debug.delay.push(+breath.delay.toFixed(2));
    if (state === 'listening') {
      if (settled) { settled = false; }
      for (const s of scheduled) audio.scheduleSwell(s.swell, s.at);
      if (config.debug) debug.swells = (debug.swells || 0) + scheduled.length;
    }
    lastSampleAt = nowS();
  }
  if (rates && rates.length) {
    breath.addRates(rates, nowS());
    const r = breath.currentRate();
    if (r && breath.rateSettled()) ui.rate.textContent = r.toFixed(0);
    onRate(r);
  }
}

function onRate(rate) {
  if (state !== 'listening' || rate == null || !breath.rateSettled()) return;
  if (!rateAnnounced) {
    rateAnnounced = true;
    say(`You’re breathing about ${Math.round(rate)} times a minute. Keep breathing the way you are, and listen to the tide.`);
    setTimeout(offerBell, 20000);
  }
  if (pacer) {
    const next = pacer.adapt(rate);
    if (next != null) {
      updateTarget(next);
      if (next <= FLOOR_BPM) say('The bell has reached its slowest pace. Stay here as long as you like.');
    }
  }
}

function offerBell() {
  if (state !== 'listening' || bellOffered || pacer) return;
  bellOffered = true;
  say('If you’d like a guide, press G for the bell. A higher bell means breathe in, a lower bell means breathe out. It starts at your own pace and slows down a little at a time.');
}

function toggleBell() {
  if (!pacer && state !== 'listening') { say('The bell is available once I can hear your breathing.', { urgent: true }); return; }
  if (pacer) {
    pacer.stop();
    pacer = null;
    updateTarget(null);
    say('Bell off. The tide keeps following your breathing.');
    return;
  }
  bellOffered = true;
  pacer = new Pacer(audio);
  const rate = breath.currentRate() || 12;
  pacer.start(rate);
  updateTarget(pacer.target);
  say(`Bell on, at ${formatRate(pacer.target)} breaths a minute. Breathe in with the higher bell, and out with the lower one.`);
}

function updateTarget(target) {
  ui.targetRow.hidden = target == null;
  ui.target.textContent = target == null ? '' : formatRate(target);
  ui.bell.setAttribute('aria-pressed', String(target != null));
}

function formatRate(r) { return Number.isInteger(r) ? String(r) : r.toFixed(1); }

// --- Guidance callbacks ------------------------------------------------------------

function onReady(first) {
  audio.chimeReady();
  if (state === 'starting' || state === 'framing') setPhase('listening');
  logEvent('ready', first);
  audio.setTide(true);
  if (first) {
    firstReadyAt = nowS();
    say('Good, I can see you. Close your eyes if you like, and breathe normally. In a moment the tide will follow your breathing.');
  } else {
    say('I can see you again.');
  }
}

function onLost() {
  audio.chimeLost();
  audio.settleTide();
}

// Watchdog: if trace samples stop arriving while listening, let the sea settle.
// While the SDK is still starting (the first start can take 20 seconds), say so,
// so nobody is left wondering in silence.
setInterval(() => {
  if (guidance) guidance.tick();
  if (state === 'starting' && startNoticeAt != null && nowS() > startNoticeAt) {
    startNotices += 1;
    startNoticeAt = nowS() + 10;
    say(startNotices === 1
      ? 'Still starting. Presage is checking the key and getting ready. The first start can take up to half a minute.'
      : 'Still starting. Nearly there.');
  }
  if (state === 'listening' && !settled && nowS() - lastSampleAt > 3) {
    settled = true;
    audio.settleTide();
  }
}, 250);

// --- Status on demand ------------------------------------------------------------------

function sayStatus() {
  if (state === 'welcome') { say(WELCOME, { urgent: true }); return; }
  if (state === 'starting' || state === 'framing') { say('I’m still looking for you. Sit facing the screen.', { urgent: true }); return; }
  if (state === 'reconnecting') { say('I’m reconnecting to Presage. Keep breathing, or press Escape to stop.', { urgent: true }); return; }
  const r = breath.rateSettled() ? breath.currentRate() : null;
  const parts = [r ? `You’re breathing about ${Math.round(r)} times a minute.` : 'I’m still measuring your breathing.'];
  if (pacer) parts.push(`The bell is at ${formatRate(pacer.target)}.`);
  say(parts.join(' '), { urgent: true });
}

function sayRate() {
  const r = breath.rateSettled() ? breath.currentRate() : null;
  say(r ? `About ${Math.round(r)} breaths a minute.` : 'I don’t have a breathing rate yet.', { urgent: true });
}

function cyclePreview() {
  previewMode = (previewMode + 1) % 3;
  ui.previewWrap.dataset.mode = ['hidden', 'blurred', 'clear'][previewMode];
  ui.camera.setAttribute('aria-pressed', String(previewMode !== 0));
  say(['Camera picture hidden.', 'Camera picture shown, blurred.', 'Camera picture shown clearly.'][previewMode], { urgent: true });
}

function toggleVoice() {
  const on = !voice.enabled;
  voice.setEnabled(on);
  ui.voiceBtn.setAttribute('aria-pressed', String(on));
  // Announce through the live region either way, so screen readers confirm it.
  say(on ? 'App voice on.' : 'App voice off. Messages still go to your screen reader.', { urgent: true });
}

function volume(delta) {
  const v = audio.changeVolume(delta);
  say(`Volume ${Math.round(v * 100)} percent.`, { urgent: true });
}

// --- Keyboard and buttons -------------------------------------------------------------

document.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
  const k = e.key;
  let handled = true;
  if (k === ' ' || k === 'Enter') { state === 'welcome' ? begin() : sayStatus(); }
  else if (k === 'Escape') { state === 'welcome' ? say('Soundings is waiting. Press Space to begin.', { urgent: true }) : end(); }
  else if (k === 'b' || k === 'B') sayRate();
  else if (k === 'g' || k === 'G') toggleBell();
  else if (k === 'v' || k === 'V') toggleVoice();
  else if (k === 'c' || k === 'C') cyclePreview();
  else if (k === 'h' || k === 'H' || k === '?') say(HELP, { urgent: true });
  else if (k === 'r' || k === 'R') voice.repeat();
  else if (k === 'ArrowUp') volume(0.1);
  else if (k === 'ArrowDown') volume(-0.1);
  else if (k === 'F9' && config && config.recording) toggleRecording();
  else handled = false;
  if (handled) e.preventDefault();
});

ui.start.addEventListener('click', begin);
ui.stop.addEventListener('click', () => end());
ui.bell.addEventListener('click', toggleBell);
ui.voiceBtn.addEventListener('click', toggleVoice);
ui.camera.addEventListener('click', cyclePreview);
ui.help.addEventListener('click', () => say(HELP, { urgent: true }));

// --- Drawing (for anyone watching) --------------------------------------------------------

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function draw() {
  const c = ui.wave;
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const pts = breath.recent(20);
  if (pts.length > 1 && state === 'listening') {
    // The wave stays below the readout (about 150 px tall), so the numbers stay legible.
    const top = Math.min(160, h * 0.45);
    const x = (t) => w + (t / 20) * w;
    const y = (v) => h - 12 - v * (h - top - 12);
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(120, 214, 232, 0.55)');
    grad.addColorStop(1, 'rgba(20, 70, 100, 0.05)');
    g.beginPath();
    g.moveTo(x(pts[0].t), h);
    for (const p of pts) g.lineTo(x(p.t), y(p.y));
    g.lineTo(x(pts[pts.length - 1].t), h);
    g.closePath();
    g.fillStyle = grad;
    g.fill();
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(x(p.t), y(p.y)) : g.moveTo(x(p.t), y(p.y))));
    g.strokeStyle = '#bff3ff';
    g.lineWidth = 2.5;
    g.stroke();
  }
  if (!reduceMotion || state !== 'listening') requestAnimationFrame(draw);
  else setTimeout(() => requestAnimationFrame(draw), 500);
}

// --- Demo recording (npm run record, then F9) -------------------------------------------

let recorder = null;
let recorderStarting = false;
async function toggleRecording() {
  if (recorder) {
    recorder.stop();
    return;
  }
  if (recorderStarting) return;
  recorderStarting = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
  } catch (err) {
    console.error('recording could not start', err);
    return;
  } finally {
    recorderStarting = false;
  }
  recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9,opus', videoBitsPerSecond: 6_000_000 });
  // Chunks are written strictly in order, and the file is closed only after the last one.
  let writes = Promise.resolve();
  recorder.ondataavailable = (e) => {
    if (!e.data || !e.data.size) return;
    const blob = e.data;
    writes = writes.then(async () => window.soundings.recordChunk(new Uint8Array(await blob.arrayBuffer())));
  };
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    recorder = null;
    ui.rec.hidden = true;
    await writes;
    const file = await window.soundings.recordFinish();
    console.log('recording saved to', file);
  };
  recorder.start(1000);
  ui.rec.hidden = false;
}

// --- Start-up --------------------------------------------------------------------------

(async function init() {
  config = await window.soundings.config();
  audio = new AudioEngine();
  voice = new Voice({ liveRegion: ui.live, alertRegion: ui.alert, onSpeakingChange: (on) => audio.setDucked(on) });
  guidance = new Guidance({
    onSpeak: (text) => say(text, { urgent: true }),
    onReady,
    onLost,
  });
  ui.notice.hidden = config.hasApiKey;
  // Testing aid (SOUNDINGS_DEBUG=1 only): pretend the SDK reported an error.
  if (config.debug) window.__soundingsSimulateError = (code, retryable = true) => { if (sdk) onSdkError(code, 'simulated', retryable); };
  setPhase('welcome');
  ui.previewWrap.dataset.mode = 'hidden';
  requestAnimationFrame(draw);
  // Speak the welcome once the voices are loaded.
  setTimeout(() => say(WELCOME), 600);
  window.addEventListener('beforeunload', () => { if (sdk) { try { sdk.destroy(); } catch (_) {} } });
})();
