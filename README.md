# Soundings

**Close your eyes. Your breath becomes the tide.**

![Soundings listening: 9 breaths a minute, the breathing wave, and a blurred camera picture](media/screenshot.png)

**[Watch the demo (3 min 57 s, MP4, with sound)](https://cdn.jsdelivr.net/gh/comingtop02-prog/soundings@main/media/soundings-demo.mp4)**: turn the sound on, because the sound is the app. The video has one cut: the spoken welcome was recorded separately; everything after 0:28 is one continuous take, including two real connection drops that Soundings recovers from.

Soundings is an eyes-free breathing companion. It watches your breathing through an ordinary webcam with the [Presage SmartSpectra SDK](https://smartspectra.presagetech.com/docs) and turns each breath into the sound of the sea: the wave comes in as you breathe in and draws back as you breathe out. A soft bell can guide you to a slower pace, starting from your own.

Breathing apps usually ask you to watch a circle grow and shrink. Soundings is built to be used without looking at the screen at all, for blind and low-vision people, and for anyone who would rather close their eyes:

- **Spoken camera setup.** The SDK reports why it can't measure yet (no face, too dark, too far, face too high in the picture...). Soundings turns each of those into a short spoken instruction, and plays a chime when the camera can see you.
- **Your breath as sound.** The live chest-breathing waveform drives the tide in real time.
- **A bell that meets you where you are.** It starts at your measured breathing rate and slows by half a breath per minute every 30 seconds, only while you keep up, down to 6 breaths a minute.
- **Keyboard only, screen-reader friendly.** Every message is also sent to an ARIA live region. Press V to turn the app's own voice off and rely on your screen reader.
- **Never silent when something is wrong.** A slow start, a lost connection or a camera problem is always said out loud. If the connection to Presage drops, Soundings reconnects on its own while the bell keeps time.
- **Nothing stored.** No video is recorded, no measurements are saved, SDK telemetry is off.

Soundings is for relaxation. It is not a medical device and makes no health claims.

## Keys

| Key | What it does |
|---|---|
| Space | Start; during a session, hear what is happening now |
| Esc | End the session and turn the camera off; you hear a short summary |
| B | Hear your current breathing rate |
| G | Bell on or off |
| V | App voice on or off (messages still go to screen readers) |
| ↑ / ↓ | Louder / quieter |
| C | Camera picture for someone helping you: blurred, clear, hidden |
| R | Repeat the last message |
| H | Hear all keys |

## Run it

Requirements:

- Windows 10/11 x64 with a webcam. The SDK also supports macOS on Apple Silicon and Linux x64/ARM64 (glibc 2.35+); Soundings was built and tested on Windows.
- [Node.js](https://nodejs.org) 22.12 or newer.
- An internet connection: the SDK checks your key with Presage when a session starts and again every so often while it runs. The first start takes about 20 seconds. On a slow connection a check can time out; Soundings then reconnects by itself and tells you.
- A free Presage API key from [physiology.presagetech.com](https://physiology.presagetech.com/auth/register).

```bash
git clone https://github.com/comingtop02-prog/soundings.git
cd soundings
npm install          # downloads Electron and the SmartSpectra native runtime (a few hundred MB)
cp .env.example .env # then put your key after SMARTSPECTRA_API_KEY=
npm start
```

For a demo video, `npm run record` starts Soundings with recording available: F9 starts and stops a recording of the Soundings window and its sound, saved to `recordings/`. Nothing is recorded unless you press F9.

If Soundings exits at once when started from a VS Code terminal, VS Code has set `ELECTRON_RUN_AS_NODE`. Start it from a normal terminal, or clear the variable first (`set ELECTRON_RUN_AS_NODE=` in cmd, `Remove-Item Env:ELECTRON_RUN_AS_NODE` in PowerShell).

## How it uses SmartSpectra

The app requests the SDK's breathing metrics (`breathingMetrics`: chest trace, abdomen trace, breathing rate) with `enableTelemetry: false`:

- `metrics` events: each one carries the new slice of the chest-breathing trace (`breathing.upperTrace`, about 30 samples a second) and breathing-rate estimates (`breathing.rate`).
  - The trace is scaled to your own recent range (10th to 90th percentile) and replayed on the Web Audio clock half a second behind real time, so the tide stays smooth. The delay grows by itself if slices arrive late.
  - In testing, the trace fell as the chest rose (in every breath, the falling part was the shorter in-breath), so Soundings flips it: the tide swells as you breathe in.
  - The spoken rate is the median of the last five estimates, because the first estimate of a session is often well off.
- `validationStatus` events: every `ValidationCode` has a spoken instruction (`src/guidance.js`). A short code (no face, too far...) is spoken after 1.2 seconds; one that is normal for a moment (camera tuning, motion) only after 3.5 seconds.
- `processingStatus` events: `kRunning` is when the app starts listening for you.
- `error` events: a key, credit or camera problem is spoken in plain words and ends the session. A network or server error, or any error the SDK marks retryable, leads to `reset()` and `start()` again, retried for up to 90 seconds.

| File | What it does |
|---|---|
| `main.js` | Electron main process: binds the SDK's IPC, grants only the camera to the app's own page, reads the key from `.env` |
| `preload.js` | The SDK's preload bridge plus a small read-only API |
| `src/renderer.js` | Session flow, keyboard, SDK events, display |
| `src/breath.js` | Trace normalization, audio-clock scheduling, rate history |
| `src/audio.js` | The tide (filtered brown noise), the bell (synthesized singing bowl), chimes |
| `src/pacer.js` | The adaptive pacing bell |
| `src/guidance.js` | Validation codes to spoken camera instructions |
| `src/voice.js` | Speech synthesis plus ARIA live regions |
| `media/` | The demo video and the screenshot above |

## Consent and data handling

- The camera turns on only after you press Space, following a spoken explanation. Esc turns it off at any time.
- Camera frames are processed on this computer by the SmartSpectra SDK. Raw video and face images are not sent anywhere and are never written to disk.
- Soundings saves nothing: no video, no measurements, no history. The summary at the end of a session is spoken once and discarded. The only exception is demo recording (`npm run record`), which saves a screen recording only after you press F9.
- The SDK contacts Presage's service to validate the API key (there is no offline mode). SDK telemetry is turned off (`enableTelemetry: false`). See Presage's [Telemetry & Privacy](https://smartspectra.presagetech.com/docs/telemetry-and-privacy) page.
- No AI services are used.
- The camera picture is hidden by default; C shows it blurred first, for someone helping with setup.

## License

Soundings' own code is MIT licensed (see `LICENSE`). The Presage SmartSpectra SDK is distributed by Presage under its own license and is installed from npm.
