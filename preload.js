// Soundings preload: the SmartSpectra bridge plus a small, read-only API for the page.
// Bundled with esbuild into dist/preload.js so it can run in Electron's sandbox.

'use strict';

require('@smartspectra/node-sdk/preload');
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('soundings', {
  config: () => ipcRenderer.invoke('soundings:config'),
  recordChunk: (bytes) => ipcRenderer.invoke('soundings:record-chunk', bytes),
  recordFinish: () => ipcRenderer.invoke('soundings:record-finish'),
});
