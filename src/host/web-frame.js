/* Web wallpaper mirror.
 *
 * A web wallpaper is a folder with an index.html and its assets. The client
 * cannot load that folder directly (dsh-app:// cannot read the disk), so the
 * host exposes exactly one folder at a time under /liquid-glass/web/ and the
 * client points an opaque-origin iframe at it.
 *
 * Three rules keep this narrow:
 *   - the folder must be a Wallpaper Engine workshop project that really has
 *     an index.html, so the route is not a general-purpose file server;
 *   - a request may only resolve inside the folder that was opened last, so
 *     `..` and absolute paths cannot escape it;
 *   - nothing is ever written: the page can read its own folder and post log
 *     lines, and that is the whole API.
 */
import { readFile, stat } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';

import { STEAM_APP_ID, steamRoots } from './wallpaper-engine.js';

const WORKSHOP_DIR = join('steamapps', 'workshop', 'content', STEAM_APP_ID);
const MAX_BYTES = 96 * 1024 * 1024;
const SHIM_PATH = '__shim.js';
const LOG_PATH = '__log';
const MAX_LOGS = 160;

/** Types a web wallpaper is allowed to be made of. Anything else is refused. */
const MIME = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.atlas': 'text/plain; charset=utf-8',
  '.skel': 'application/octet-stream',
  '.moc3': 'application/octet-stream',
  '.moc': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.data': 'application/octet-stream',
  '.srt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
}));

/** @type {{ root: string, name: string, openedAt: number }} */
let current = { root: '', name: '', openedAt: 0 };

/** @type {{ at: number, level: string, message: string, path: string }[]} */
const logs = [];

/**
 * What the sandboxed page itself reported. Kept in memory: the settings page
 * shows it, and `GET /liquid-glass/web/log` hands it back for bug reports.
 */
export function webLogs() {
  return logs.slice();
}

function recordLog(level, message, path) {
  logs.push({
    at: Date.now(),
    level: String(level || 'info').slice(0, 16),
    message: String(message || '').slice(0, 500),
    path: String(path || '').slice(0, 240),
  });
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
}

/*
 * The sandbox gives the page an opaque origin, so `localStorage` throws a
 * SecurityError the moment a wallpaper touches it — and most of them do, on
 * the first line of their boot script. This shim runs before anything else in
 * the page and gives it a memory-backed storage that behaves the same way for
 * the lifetime of the frame. It also forwards errors to the host, which is how
 * we get a real stack out of a window that has no devtools.
 */
const SHIM = String.raw`(function () {
  function makeStore() {
    var map = new Map();
    return {
      getItem: function (k) { k = String(k); return map.has(k) ? map.get(k) : null; },
      setItem: function (k, v) { map.set(String(k), String(v)); },
      removeItem: function (k) { map.delete(String(k)); },
      clear: function () { map.clear(); },
      key: function (i) { var keys = Array.from(map.keys()); return i < keys.length ? keys[i] : null; },
      get length() { return map.size; }
    };
  }
  var local = makeStore();
  var session = makeStore();
  try {
    Object.defineProperty(window, 'localStorage', { configurable: true, get: function () { return local; } });
  } catch (e) {}
  try {
    Object.defineProperty(window, 'sessionStorage', { configurable: true, get: function () { return session; } });
  } catch (e) {}
  function send(level, text) {
    try {
      var url = '__log?level=' + encodeURIComponent(level) + '&path=' + encodeURIComponent(location.pathname) + '&msg=' + encodeURIComponent(String(text).slice(0, 400));
      new Image().src = url;
    } catch (e) {}
  }
  window.addEventListener('error', function (event) {
    send('error', (event && event.message) + ' @ ' + (event && event.filename) + ':' + (event && event.lineno));
  });
  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    send('reject', (reason && (reason.stack || reason.message)) || reason);
  });
  var original = console.error;
  console.error = function () {
    send('console', Array.prototype.map.call(arguments, function (v) { try { return typeof v === 'string' ? v : JSON.stringify(v); } catch (e) { return String(v); } }).join(' '));
    return original.apply(console, arguments);
  };
  // A wallpaper that ships its own control drawer usually opens it once, stores
  // the answer, and stays quiet afterwards. Our storage dies with the frame, so
  // the drawer came back on every reload — on top of the chat. Seed the page's
  // own defaults with the drawer closed instead; ?lgpanel=1 brings it back.
  try {
    // The host sets this flag for the folders that actually carry a
    // loadJson.json, so wallpapers without one no longer log a 404 here.
    if (window.__lgPanelSeed && !/(?:^|[?&])lgpanel=1(?:&|$)/.test(location.search)) {
      var seed = new XMLHttpRequest();
      seed.open('GET', 'loadJson.json', false);
      seed.send(null);
      if (seed.status === 200 || seed.status === 0) {
        var seeded = JSON.parse(seed.responseText);
        var model = seeded && seeded.SettingModel;
        if (model && model.skel && model.panelDisplay === true) {
          model.panelDisplay = false;
          local.setItem(model.skel, JSON.stringify(seeded));
          send('panel', 'seeded panelDisplay=false');
        }
      }
    }
  } catch (e) { send('panel', 'seed failed: ' + e); }
  // ---- Wallpaper Engine runtime API -------------------------------------
  // Audio-reactive wallpapers expect the engine to drive them: they call
  // wallpaperRegisterAudioListener with a callback and the engine feeds it
  // 128 spectrum values about 16 ms apart. In a bare iframe nothing calls it,
  // so their analyser never fires and the scene sits on one flat frame.
  var audioListeners = [];
  var BINS = 128;
  var spectrum = new Array(BINS).fill(0);
  var realAudio = false;
  window.wallpaperRegisterAudioListener = function (callback) {
    if (typeof callback !== "function") return;
    audioListeners.push(callback);
    // Tell the host a page wants spectrum data, so only those wallpapers
    // open the loopback capture.
    try { parent.postMessage({ __lg: "frame", kind: "audio", text: "listener registered" }, "*"); } catch (error) {}
  };
  window.wallpaperRegisterMediaPlaybackListener = function (callback) {
    if (typeof callback === "function") callback({ state: 0 });
  };
  window.wallpaperRegisterMediaThumbnailListener = function () {};
  window.wallpaperRegisterMediaStatusListener = function () {};
  window.wallpaperRegisterMediaPropertiesListener = function () {};
  window.wallpaperRequestRandomFileForProperty = function () { return null; };
  window.wallpaperPropertyListener = window.wallpaperPropertyListener || {
    applyUserProperties: function () {},
    applyGeneralProperties: function () {},
    setPaused: function () {}
  };
  // This object is ours until the wallpaper overwrites or patches it. Mark the
  // no-op so handing defaults to it does not look like a successful delivery.
  var stubListener = window.wallpaperPropertyListener;
  var stubApply = stubListener && stubListener.applyUserProperties;
  if (typeof stubApply === "function") stubApply.__lgStub = true;
  // ---- Wallpaper Engine user properties --------------------------------
  // project.json carries a value for every control in the wallpaper's own
  // settings panel. The engine sends them once through applyUserProperties and
  // again on every change, and a wallpaper that gets nothing renders its
  // built-in defaults. The host injects the defaults into the page (so they are
  // there before the page boots) and forwards panel edits over postMessage.
  var propDefaults = (window.__lgPropDefaults && typeof window.__lgPropDefaults === "object") ? window.__lgPropDefaults : {};
  var propOverrides = {};
  function propMap() {
    var out = {};
    for (var dk in propDefaults) out[dk] = { value: propDefaults[dk] };
    for (var ok in propOverrides) out[ok] = { value: propOverrides[ok] };
    return out;
  }
  function applyProps() {
    var listener = window.wallpaperPropertyListener;
    if (!listener || typeof listener.applyUserProperties !== "function") return false;
    if (listener.applyUserProperties.__lgStub === true) return false;
    try {
      var payload = propMap();
      listener.applyUserProperties(payload);
      send("props", "applyUserProperties keys=" + Object.keys(payload).length);
      return true;
    } catch (error) {
      send("error", "applyUserProperties: " + (error && error.message));
      return false;
    }
  }
  function retryProps(tries) {
    if (applyProps() || tries <= 0) return;
    setTimeout(function () { retryProps(tries - 1); }, 120);
  }
  window.addEventListener("message", function (event) {
    var data = event && event.data;
    if (!data || data.__lg !== "props") return;
    propOverrides = (data.props && typeof data.props === "object") ? data.props : {};
    if (!applyProps()) retryProps(8);
  });
  // The wallpaper's own bundle assigns wallpaperPropertyListener, usually after
  // this shim has run; keep trying for a moment so the defaults survive the race.
  setTimeout(function () { retryProps(12); }, 0);
  window.addEventListener("load", function () { setTimeout(function () { retryProps(4); }, 60); });
  var lastDispatch = 0;
  function dispatch() {
    var now = (window.performance && performance.now()) || 0;
    // Two wallpapers in a row should not both cost a frame: a burst from the
    // host is coalesced, a single frame goes out the moment it lands.
    if (now - lastDispatch < 4) return;
    lastDispatch = now;
    for (var i = 0; i < audioListeners.length; i += 1) {
      try { audioListeners[i](spectrum); } catch (e) { send("error", "audio listener: " + (e && e.message)); }
    }
  }
  window.addEventListener("message", function (event) {
    var data = event && event.data;
    if (!data || data.__lg !== "audio") return;
    if (!Array.isArray(data.bins) || !data.bins.length) return;
    spectrum = data.bins.slice(0, BINS).map(function (v) { return Math.max(0, Math.min(1, Number(v) || 0)); });
    while (spectrum.length < BINS) spectrum.push(0);
    realAudio = true;
    // Wallpaper Engine calls the listener at the moment it has new values, not
    // on a timer; a wallpaper that renders in its own rAF gets the same frame
    // either way, but one that reads on the callback no longer waits up to
    // 16 ms for a tick that has nothing to add.
    dispatch();
  });
  // The page knows its own backdrop; the engine cannot read it through an
  // opaque origin. Report it so the ink pairs with what is really painted.
  // A canvas wallpaper clears the page to black and paints over it, so the body
  // colour under a full-bleed canvas is not the picture. Reporting it made the
  // page pick white ink for a bright wallpaper, which is unreadable everywhere.
  function canvasOwnsViewport() {
    var list = document.querySelectorAll("canvas");
    var area = window.innerWidth * window.innerHeight;
    if (!area) return false;
    for (var i = 0; i < list.length; i += 1) {
      var box = list[i].getBoundingClientRect();
      if (box.width * box.height >= area * 0.85) return true;
    }
    return false;
  }
  function surfaceColor() {
    var els = [document.body, document.documentElement];
    var canvas = canvasOwnsViewport();
    for (var i = 0; i < els.length; i += 1) {
      if (!els[i]) continue;
      var c = getComputedStyle(els[i]).backgroundColor;
      if (!c || c === "transparent" || c === "rgba(0, 0, 0, 0)") continue;
      var parts = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(c);
      if (canvas && parts) {
        var r = Number(parts[1]), g = Number(parts[2]), b = Number(parts[3]);
        if ((r === 0 && g === 0 && b === 0) || (r === 255 && g === 255 && b === 255)) continue;
      }
      return c;
    }
    return "";
  }
  function reportSurface() {
    var c = surfaceColor();
    if (!c) return;
    try { parent.postMessage({ __lg: "frame", kind: "surface", text: c }, "*"); } catch (error) {}
  }
  setTimeout(reportSurface, 400);
  setTimeout(reportSurface, 1600);
  window.addEventListener("load", function () { setTimeout(reportSurface, 200); });
  var startedAt = (window.performance && performance.now()) || 0;
  function synth() {
    var t = (((window.performance && performance.now()) || 0) - startedAt) / 1000;
    for (var i = 0; i < BINS; i += 1) {
      var band = i / BINS;
      var decay = Math.pow(1 - band, 1.4);
      var wave = 0.5 + 0.5 * Math.sin(t * 1.9 - i * 0.19);
      var breathe = 0.6 + 0.4 * Math.sin(t * 0.7);
      spectrum[i] = Math.max(0, Math.min(1, decay * wave * breathe));
    }
  }
  setInterval(function () {
    if (!audioListeners.length || realAudio) return;
    // No system capture (or the helper never started): keep the page alive with
    // the synthetic sweep instead of a flat line.
    synth();
    dispatch();
  }, 16);
  function probeContexts() {
    var out = { webgl2: false, webgl: false, error: null };
    try {
      var c2 = document.createElement("canvas");
      var gl2 = c2.getContext("webgl2");
      out.webgl2 = Boolean(gl2);
      if (gl2) { var lose = gl2.getExtension("WEBGL_lose_context"); if (lose) lose.loseContext(); }
      else out.webgl = Boolean(document.createElement("canvas").getContext("webgl"));
    } catch (e) { out.error = e && e.message; }
    return out;
  }
  function reportProbe() {
    var r = probeContexts();
    var text = "webgl2=" + (r.webgl2 ? "ok" : "null") + " webgl1=" + (r.webgl ? "ok" : "no") + (r.error ? " err=" + r.error : "");
    send("probe", text);
    try { parent.postMessage({ __lg: "frame", kind: "probe", text: text }, "*"); } catch (e) {}
  }
  setTimeout(reportProbe, 600);
  setTimeout(function () { if (!audioListeners.length) send("probe", "no audio listener registered after 3 s"); }, 3000);
  window.__lgSandbox = { storage: 'memory', origin: location.origin };
  send('boot', 'shim ready, origin=' + location.origin);
})();`;

const SHIM_TAG = `<script src="${SHIM_PATH}"></script>`;

function key(value) {
  return String(value ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

/**
 * Point the mirror at one workshop folder. Returns the URL the iframe should use.
 * @param {string} dir absolute folder holding index.html
 */
export async function openWebRoot(dir) {
  const target = resolve(String(dir ?? ''));
  const rootInfo = await stat(target).catch(() => null);
  if (!rootInfo || !rootInfo.isDirectory()) return { ok: false, error: 'not-a-folder' };
  const index = await stat(join(target, 'index.html')).catch(() => null);
  if (!index || !index.isFile()) return { ok: false, error: 'no-index' };
  // Only folders that live inside a Steam library's workshop content qualify.
  const roots = await steamRoots();
  const allowed = roots.some((root) => key(target).startsWith(`${key(join(root, WORKSHOP_DIR))}${sep}`));
  if (!allowed) return { ok: false, error: 'outside-library' };
  current = { root: target, name: basename(target), openedAt: Date.now() };
  recordLog('open', target, '/');
  return { ok: true, root: target, name: current.name, url: '/wallpaper-engine/web/index.html' };
}

export function webRoot() {
  return { root: current.root, name: current.name };
}

function plain(status, message) {
  return new Response(message, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      ...CORS,
    },
  });
}

const CORS = {
  // The page has an opaque origin, so every request it makes is cross-origin.
  // Its own folder is a read-only mirror, so allowing it costs nothing.
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'cross-origin-resource-policy': 'cross-origin',
};

function propDefaultsTag(defaults) {
  if (!defaults || !Object.keys(defaults).length) return '';
  const json = JSON.stringify(defaults).replace(/</g, '\\u003c');
  return `<script>window.__lgPropDefaults=${json};</script>`;
}

function panelSeedTag(enabled) {
  return enabled ? '<script>window.__lgPanelSeed=1;</script>' : '';
}

function injectShim(html, defaults, panelSeed) {
  const text = html.toString('utf8');
  const tags = propDefaultsTag(defaults) + panelSeedTag(panelSeed) + SHIM_TAG;
  const head = text.search(/<head[^>]*>/i);
  if (head >= 0) {
    const end = text.indexOf('>', head) + 1;
    return text.slice(0, end) + tags + text.slice(end);
  }
  const doc = text.search(/<html[^>]*>/i);
  if (doc >= 0) {
    const end = text.indexOf('>', doc) + 1;
    return text.slice(0, end) + tags + text.slice(end);
  }
  return tags + text;
}

// Locating Steam means shelling out to reg, and this runs once per HTML load;
// the library list does not change while a wallpaper is on screen.
let libraryRoots = { at: 0, roots: [] };

async function workshopRoots() {
  const now = Date.now();
  if (now - libraryRoots.at < 30000 && libraryRoots.roots.length) return libraryRoots.roots;
  const roots = await steamRoots();
  libraryRoots = { at: now, roots };
  return roots;
}

/**
 * Read the wallpaper's own settings schema out of project.json. The engine
 * renders a panel from it and pushes the values in through applyUserProperties.
 * @param {string} dir workshop folder
 */
export async function webProperties(dir) {
  const target = resolve(String(dir ?? ''));
  const roots = await workshopRoots();
  const inside = roots.some((root) => key(target).startsWith(`${key(join(root, WORKSHOP_DIR))}${sep}`));
  if (!inside) return { ok: false, error: 'outside-library' };
  const raw = await readFile(join(target, 'project.json'), 'utf8').catch(() => '');
  if (!raw) return { ok: false, error: 'no-project' };
  let project;
  try {
    project = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'bad-project' };
  }
  const source = (project && project.general && project.general.properties) || (project && project.properties) || {};
  const props = [];
  for (const propKey of Object.keys(source)) {
    const meta = source[propKey];
    if (!meta || typeof meta !== 'object') continue;
    const type = String(meta.type ?? '').toLowerCase();
    // Spacer entries (" ") exist to break up the engine's own panel; this panel
    // draws real headings only, so they would just add empty rules.
    if (type === 'text' && !String(meta.text ?? '').trim()) continue;
    const entry = {
      key: String(propKey),
      type,
      text: String(meta.text ?? propKey),
      order: Number(meta.order ?? meta.index ?? 0),
    };
    if (type === 'slider') {
      entry.min = Number(meta.min ?? 0);
      entry.max = Number(meta.max ?? 1);
      entry.step = Number(meta.step ?? 0.01) || 0.01;
      const value = Number(meta.value ?? entry.min);
      entry.value = Number.isFinite(value) ? value : entry.min;
    } else if (type === 'bool') {
      entry.value = meta.value === true;
    } else if (type === 'combo') {
      entry.value = meta.value ?? null;
      entry.options = Array.isArray(meta.options)
        ? meta.options
            .filter((option) => option && option.value !== undefined)
            .map((option) => ({ label: String(option.label ?? option.value), value: option.value }))
        : [];
    } else if (type === 'color') {
      entry.value = String(meta.value ?? '1 1 1');
    } else if (type === 'text') {
      entry.value = null;
    } else {
      continue;
    }
    props.push(entry);
  }
  props.sort((left, right) => left.order - right.order || left.key.localeCompare(right.key));
  return { ok: true, title: String(project?.title ?? ''), props };
}

function webDefaults(props) {
  const out = {};
  for (const prop of props || []) {
    if (prop.type !== 'text') out[prop.key] = prop.value;
  }
  return out;
}

/** Live2D-style uploads keep their saved panel state in loadJson.json. */
async function hasPanelSettings() {
  if (!current.root) return false;
  const info = await stat(join(current.root, 'loadJson.json')).catch(() => null);
  return Boolean(info && info.isFile());
}

async function pageDefaults() {
  if (!current.root) return {};
  const schema = await webProperties(current.root).catch(() => ({ ok: false }));
  return webDefaults(schema.ok ? schema.props : []);
}

/**
 * Answer one request under /liquid-glass/web/. Relative asset URLs in the page
 * resolve against their own path, which is why this has to be a prefix route
 * and not a ?file= query.
 * @param {string} relative pathname below the mirrored root, may be empty
 * @param {URLSearchParams} [query]
 */
export async function serveWebFile(relative, query) {
  if (relative === LOG_PATH) {
    recordLog(query?.get('level') ?? 'page', query?.get('msg') ?? '', query?.get('path') ?? '');
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store', ...CORS } });
  }
  if (relative === SHIM_PATH) {
    return new Response(SHIM, {
      status: 200,
      headers: {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...CORS,
      },
    });
  }
  if (!current.root) return plain(404, 'no web wallpaper is open');
  let decoded = '';
  try {
    decoded = decodeURIComponent(String(relative ?? ''));
  } catch {
    return plain(400, 'bad path');
  }
  if (!decoded || decoded.endsWith('/')) decoded += 'index.html';
  const rootPrefix = current.root.endsWith(sep) ? current.root : current.root + sep;
  // resolve() collapses `..` before the prefix test, so neither `../..` nor a
  // drive-letter absolute path can step outside the opened folder.
  const target = resolve(current.root, `.${sep}${decoded.replace(/^[\\/]+/, '')}`);
  if (!target.startsWith(rootPrefix)) {
    recordLog('blocked', decoded, '/wallpaper-engine/web');
    return plain(403, 'outside the web wallpaper');
  }
  const ext = extname(target).toLowerCase();
  // Live2D wallpapers ship .atlas/.skel pairs, and other uploads carry .bin or
  // .data blobs; refusing anything outside a short whitelist left them stuck on
  // their loading splash. Unknown types are served as opaque bytes instead —
  // the response is nosniff and the frame is sandboxed, so nothing runs.
  const type = MIME.get(ext) || 'application/octet-stream';
  if (!MIME.has(ext)) recordLog('octet-stream', decoded, '/wallpaper-engine/web');
  const info = await stat(target).catch(() => null);
  if (!info || !info.isFile()) {
    recordLog('404', decoded, '/wallpaper-engine/web');
    return plain(404, 'not found');
  }
  if (info.size > MAX_BYTES) return plain(413, 'too large');
  const raw = await readFile(target);
  const body =
    ext === '.html' || ext === '.htm'
      ? Buffer.from(injectShim(raw, await pageDefaults(), await hasPanelSettings()), 'utf8')
      : raw;
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': type,
      'content-length': String(body.byteLength),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...CORS,
    },
  });
}
