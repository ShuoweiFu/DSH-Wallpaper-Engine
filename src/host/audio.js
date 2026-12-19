/**
 * System audio for audio-reactive web wallpapers.
 *
 * A wallpaper asks the engine for 128 spectrum values 16 times a second.
 * Wallpaper Engine itself reads the Windows loopback device. Electron can do
 * the same through getDisplayMedia, but only if the main process answers the
 * display-media request; otherwise Chromium opens a picker and may offer no
 * audio at all. This module installs that answer: video is a screen source
 * (Chromium insists on one), audio is the system loopback.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

let installed = false;
let lastError = null;

export function hostFacts() {
  const facts = {
    type: process.type || null,
    electron: process.versions.electron || null,
    node: process.versions.node || null,
    argv0: process.argv0,
    execPath: process.execPath,
    requireType: typeof require,
    hasMainModule: Boolean(process.mainModule)
  };
  try {
    const api = createRequire(process.execPath)('electron');
    facts.native = api ? typeof api : 'null';
    facts.nativeSession = Boolean(api && api.session);
  } catch (error) {
    facts.native = 'err: ' + ((error && error.message) || error);
  }
  return facts;
}

function loadElectron() {
  const tried = [];
  const attempt = (label, factory) => {
    try {
      const api = factory();
      if (api && api.session) return api;
      tried.push(label + ': ' + (api === null || api === undefined ? String(api) : typeof api));
    } catch (error) {
      tried.push(label + ': ' + ((error && error.message) || String(error)));
    }
    return null;
  };
  // Electron hands main-process modules the builtin through its own loader.
  // A plugin host spawned as ELECTRON_RUN_AS_NODE has none of that, so every
  // route is tried and reported: the response alone says which process we are.
  const routes = [
    ['import.meta', () => createRequire(import.meta.url)('electron')],
    ['execPath', () => createRequire(process.execPath)('electron')],
    ['mainModule', () => process.mainModule && process.mainModule.require('electron')],
    ['global', () => globalThis.require && globalThis.require('electron')]
  ];
  for (const [label, factory] of routes) {
    const api = attempt(label, factory);
    if (api) return api;
  }
  throw new Error(
    tried.join(' | ') +
      ' | type=' + (process.type || 'none') +
      ' electron=' + (process.versions.electron || 'none') +
      ' argv0=' + process.argv0
  );
}

export async function installLoopback() {
  if (installed) return { ok: true, installed: true };
  let api = null;
  try {
    api = loadElectron();
  } catch (error) {
    lastError = 'electron import: ' + ((error && error.message) || error);
    return { ok: false, installed: false, error: lastError };
  }
  if (!api || !api.session || !api.session.defaultSession) {
    lastError = 'electron session unavailable';
    return { ok: false, installed: false, error: lastError };
  }
  try {
    api.session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
      try {
        const sources = api.desktopCapturer ? await api.desktopCapturer.getSources({ types: ['screen'] }) : [];
        callback({ video: sources[0], audio: 'loopback' });
      } catch (error) {
        callback({});
      }
    }, { useSystemPicker: false });
    installed = true;
    lastError = null;
    return { ok: true, installed: true };
  } catch (error) {
    lastError = 'handler: ' + ((error && error.message) || error);
    return { ok: false, installed: false, error: lastError };
  }
}

export function loopbackStatus() {
  return { ok: true, installed, error: lastError };
}

// ---------------------------------------------------------------------------
// System loopback through bin/lg-audio.exe
//
// The plugin host is an Electron *utility* process (spawned with
// --expose-internals running dsh-desktop-host/lib/index.js), so the electron
// module is not there: no session, no display-media handler, and
// getDisplayMedia() in the page is refused. WASAPI is still reachable from an
// ordinary process, so the helper captures and analyses, printing 128 band
// levels per frame; this module keeps the newest line.
// ---------------------------------------------------------------------------

let spectrumChild = null;
const spectrum = { bins: null, at: 0, frames: 0, error: null };

/** Streams waiting for the next FFT frame. Pushed the moment one lands. */
const subscribers = new Set();

function publish() {
  if (!spectrum.bins) return;
  for (const subscriber of subscribers) {
    try {
      subscriber(spectrum);
    } catch (error) {
      subscribers.delete(subscriber);
    }
  }
}

function spectrumBinary() {
  return fileURLToPath(new URL('../bin/lg-audio.exe', import.meta.url));
}

function parseSpectrumLine(line) {
  const parts = line.split(',');
  if (parts.length !== 128) return null;
  const bins = new Float32Array(128);
  for (let i = 0; i < 128; i += 1) {
    const value = Number(parts[i]);
    if (!Number.isFinite(value)) return null;
    bins[i] = value < 0 ? 0 : value > 1 ? 1 : value;
  }
  return bins;
}

export function startSpectrum() {
  if (spectrumChild && !spectrumChild.killed) return spectrumStatus();
  try {
    spectrumChild = spawn(spectrumBinary(), [], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    spectrum.error = 'spawn: ' + ((error && error.message) || error);
    spectrumChild = null;
    return spectrumStatus();
  }
  spectrum.error = null;
  // Handlers close over this child, not the module variable: a stop/start pair
  // leaves the old process's exit event pending, and clearing `spectrumChild`
  // unconditionally there would orphan the new one.
  const child = spectrumChild;
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    // A stop/start pair leaves the old process's buffered stdout pending.
    // Never let it write bins or publish frames for the new helper.
    if (spectrumChild !== child) return;
    pending += chunk;
    const cut = pending.lastIndexOf('\n');
    if (cut < 0) {
      if (pending.length > 4096) pending = '';
      return;
    }
    const rows = pending.slice(0, cut).split('\n').filter((row) => row.indexOf(',') > 0);
    pending = pending.slice(cut + 1);
    const line = rows.length ? rows[rows.length - 1].trim() : '';
    const bins = line ? parseSpectrumLine(line) : null;
    if (!bins) return;
    spectrum.bins = bins;
    spectrum.at = Date.now();
    spectrum.frames += 1;
    // Push now instead of waiting for a poll slot: the helper writes a frame
    // every ~4 ms, and an 8 ms tick was the largest avoidable delay in the
    // chain (capture -> FFT -> host -> page -> wallpaper).
    publish();
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    if (spectrumChild !== child) return;
    const text = String(chunk).trim();
    if (text) spectrum.error = text.slice(0, 240);
  });
  // A helper that dies mid-write can raise EPIPE on either pipe; unhandled that
  // 'error' event is fatal for the whole host, so absorb both and let the exit
  // handler clear the child.
  child.stdout.on('error', () => {});
  child.stderr.on('error', () => {});
  child.on('error', (error) => {
    // A newer helper may already be running; only the current one may write.
    if (spectrumChild !== child) return;
    spectrum.error = 'child: ' + ((error && error.message) || error);
    spectrumChild = null;
  });
  child.on('exit', (code) => {
    // Check identity before touching shared state: an old helper killed by
    // stopSpectrum() exits with a non-zero code and used to poison the error
    // of the healthy helper that replaced it.
    if (spectrumChild !== child) return;
    if (code) spectrum.error = 'exit ' + code + (spectrum.error ? ': ' + spectrum.error : '');
    spectrum.bins = null;
    spectrumChild = null;
  });
  return spectrumStatus();
}

export function spectrumStatus() {
  const age = spectrum.at ? Date.now() - spectrum.at : -1;
  const live = Boolean(spectrum.bins) && age >= 0 && age < 800;
  return {
    ok: live,
    running: Boolean(spectrumChild && !spectrumChild.killed),
    ageMs: age,
    frames: spectrum.frames,
    error: spectrum.error,
    bins: spectrum.bins ? Array.from(spectrum.bins, (v) => Math.round(v * 1000) / 1000) : null
  };
}

export function streamSpectrum() {
  startSpectrum();
  const encoder = new TextEncoder();
  let heartbeat = null;
  let subscriber = null;
  const stream = new ReadableStream({
    start(controller) {
      const push = (chunk) => {
        try {
          controller.enqueue(encoder.encode(chunk));
          return true;
        } catch (error) {
          return false;
        }
      };
      const send = (frame) => {
        // sentAt lets the page measure transport delay without trusting its
        // own clock against the host's; ageMs is how old the frame already was
        // when the host latched it out of the helper's stdout.
        const payload = {
          sentAt: Date.now(),
          ageMs: frame.at ? Date.now() - frame.at : -1,
          bins: Array.from(frame.bins, (v) => Math.round(v * 1000) / 1000)
        };
        return push("data: " + JSON.stringify(payload) + "\n\n");
      };
      subscriber = (frame) => { if (!send(frame)) unsubscribe(); };
      subscribers.add(subscriber);
      const unsubscribe = () => {
        if (subscriber) subscribers.delete(subscriber);
        subscriber = null;
        if (heartbeat) clearInterval(heartbeat);
        heartbeat = null;
      };
      if (spectrum.bins) send(spectrum);
      // Only speaks when the helper is silent, so the stream stays open (and
      // the page can tell a stopped helper from a stalled pipe) without
      // waking anyone up for frames that are already pushed.
      heartbeat = setInterval(() => {
        if (!subscribers.has(subscriber)) { unsubscribe(); return; }
        if (spectrum.bins && Date.now() - spectrum.at < 250) return;
        if (!spectrumChild) push("event: idle\ndata: {}\n\n");
      }, 400);
    },
    cancel() {
      if (subscriber) subscribers.delete(subscriber);
      subscriber = null;
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = null;
    }
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive"
    }
  });
}

export function stopSpectrum() {
  if (!spectrumChild) return { ok: true, running: false };
  try { spectrumChild.kill(); } catch (error) { /* already gone */ }
  spectrumChild = null;
  spectrum.bins = null;
  return { ok: true, running: false };
}
