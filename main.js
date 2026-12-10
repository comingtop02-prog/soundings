// Soundings: Electron main process.
//
// Owns three things:
//   1. The window, locked to the app's own bundled page.
//   2. The SmartSpectra SDK, bound to that window through the SDK's IPC bridge.
//      The renderer captures camera frames; the SDK processes them in this process.
//   3. The API key, read from .env and handed to the renderer on request.
//
// Optional demo recording (npm run record): the window and the system audio
// are captured with MediaRecorder and written to recordings/. Off by default.

'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main');

const ROOT = __dirname;
const RECORD = process.argv.includes('--record');

function readEnvFile(file) {
  const values = {};
  if (!fs.existsSync(file)) return values;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#')) values[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return values;
}

const env = { ...readEnvFile(path.join(ROOT, '.env')), ...process.env };
const API_KEY = (env.SMARTSPECTRA_API_KEY || '').trim();

let win = null;
let recordingFile = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#07131c',
    title: 'Soundings',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(ROOT, 'dist', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Spoken prompts and the tide must play without a click: the app is used with eyes closed.
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  bindSmartSpectraIpc(win);

  // The window only ever shows the bundled page.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(ROOT, 'index.html'));
  win.on('closed', () => { win = null; });
}

ipcMain.handle('soundings:config', () => ({
  apiKey: API_KEY,
  hasApiKey: API_KEY.length > 0,
  recording: RECORD,
  debug: env.SOUNDINGS_DEBUG === '1',
  platform: process.platform,
}));

// Demo recording: chunks arrive from the renderer's MediaRecorder.
ipcMain.handle('soundings:record-chunk', (_event, bytes) => {
  if (!RECORD) return false;
  if (!recordingFile) {
    const dir = path.join(ROOT, 'recordings');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    recordingFile = path.join(dir, `soundings-${stamp}.webm`);
  }
  fs.appendFileSync(recordingFile, Buffer.from(bytes));
  return recordingFile;
});

ipcMain.handle('soundings:record-finish', () => {
  const file = recordingFile;
  recordingFile = null;
  return file;
});

app.whenReady().then(() => {
  // Grant the camera, and only the camera, and only to the app's own page.
  // Recording mode additionally allows capturing this window with system audio.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
    const own = url.startsWith('file://');
    const types = (details && details.mediaTypes) || [];
    const cameraOnly = types.length === 1 && types[0] === 'video';
    if (permission === 'media' && own && cameraOnly) return callback(true);
    // Screen capture (getDisplayMedia) arrives as 'media' with no media types; a microphone
    // request would list 'audio' and is always refused.
    if (RECORD && own && (permission === 'display-capture' || (permission === 'media' && types.length === 0))) return callback(true);
    callback(false);
  });

  if (RECORD) {
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      // Capture the app's own page directly (listing every window first is slow),
      // and with 'loopback' what the speakers play: the tide, the bell and the spoken prompts.
      callback({ video: request.frame, audio: 'loopback' });
    });
  }

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => app.quit());
