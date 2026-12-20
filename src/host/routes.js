/**
 * Wallpaper-engine host routes, extracted from DSH-Theme-Engine index.js.
 *
 * Every route here belongs to the wallpaper hub: Steam / Wallpaper Engine
 * library bridge, media streaming, the opaque-origin web-wallpaper mirror,
 * WebWallGL scene package access, system-audio loopback for audio-reactive
 * web wallpapers, and the read-only elysia395 compatibility view.
 *
 * DSH Theme Engine mounts these under `/liquid-glass/...`; this standalone
 * extraction defaults to `/wallpaper-engine/...` (pass `basePath` to change).
 *
 * The desktop-capture wallpaper output route (`/liquid-glass/wallpaper`) stays
 * in DSH Theme Engine because it depends on the capture helper; the low-level
 * helpers it uses (`detectWallpaper`, `readWallpaperEngine`, `streamFile`,
 * `mimeOf`) live in `./wallpaper.js`.
 */
import { readFile, stat } from 'node:fs/promises';

import {
	STEAM_APP_ID,
	applyWeWallpaper,
	elysiaEngineStatus,
	listDirectory,
	mediaFile,
	previewFor,
	weState
} from './wallpaper-engine.js';
import { elysiaSettingsSnapshot } from './elysia-compat.js';
import { mimeOf, streamFile } from './wallpaper.js';
import { openWebRoot, serveWebFile, webLogs, webProperties } from './web-frame.js';
import { wwglEntry, wwglEntryRange, wwglManifest, wwglScenes } from './webwallgl.js';
import {
	hostFacts,
	installLoopback,
	loopbackStatus,
	spectrumStatus,
	startSpectrum,
	stopSpectrum,
	streamSpectrum
} from './audio.js';
import { CAPTURE_IMAGE_PATH } from './paths.js';
import {
	DEFAULT_CAPTURE_TARGET,
	captureDesktop,
	captureStats,
	captureTarget,
	ensureCaptureHelper,
	helperAlive,
	setCaptureTarget,
	startStreaming,
	stopStreaming,
	streamDropCount,
	streamIsLive
} from './capture.js';

export const DEFAULT_BASE_PATH = '/wallpaper-engine';
export { CORS_HEADERS };

function jsonResponse(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
	});
}

function sendJson(res, status, payload, extra = {}) {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'content-length': Buffer.byteLength(body),
		'cache-control': 'no-store',
		...extra
	});
	res.end(body);
}

/** Bounded JSON body reader for POST handlers (node IncomingMessage). */
export function readJsonBody(req, limit) {
	const declared = Number(req.headers?.['content-length'] || 0);
	if (declared > limit) return Promise.resolve({ ok: false, status: 413, error: 'body too large' });
	return new Promise((resolve, reject) => {
		let size = 0;
		let done = false;
		const chunks = [];
		req.on('data', (chunk) => {
			if (done) return;
			size += chunk.length;
			if (size > limit) {
				done = true;
				resolve({ tooLarge: true });
				req.resume();
				return;
			}
			chunks.push(Buffer.from(chunk));
		});
		req.on('end', () => {
			if (!done) resolve({ raw: Buffer.concat(chunks).toString('utf8') });
		});
		req.on('error', reject);
	}).then((raw) => {
		if (raw && raw.tooLarge) return { ok: false, status: 413, error: 'body too large' };
		try {
			return { ok: true, value: JSON.parse((raw && raw.raw) || '{}') };
		} catch {
			return { ok: false, status: 400, error: 'invalid JSON' };
		}
	});
}

async function serveMedia(media, request) {
	if (media.kind === 'video' || media.kind === 'audio' || media.kind === 'animation') {
		return streamFile(media.path, mimeOf(null, media.path), String(media.mtime), request);
	}
	const data = await readFile(media.path);
	return new Response(new Uint8Array(data), {
		headers: {
			'content-type': mimeOf(data, media.path),
			'cache-control': 'no-store',
			'x-liquid-glass-mtime': String(media.mtime)
		}
	});
}

const CORS_HEADERS = {
	'access-control-allow-origin': '*',
	'access-control-allow-methods': 'GET, POST, OPTIONS',
	'access-control-allow-headers': 'content-type',
	'access-control-expose-headers': 'content-range, accept-ranges, content-length, content-type, x-wwgl-name'
};

/** Add CORS headers to a Fetch Response (needed when a web page on another origin, e.g. GitHub Pages, calls the local host). */
function withCors(response) {
	if (!response) return response;
	const headers = new Headers(response.headers);
	for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const plain = (status, text) =>
	new Response(text, {
		status,
		headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
	});

/**
 * Build the wallpaper host route table.
 *
 * GET routes use `resource(request) -> Response` (the DSH webServer contract);
 * the one POST route (`we/apply`) uses `handler(req, res)` because resource
 * routes are GET/HEAD only in DSH.
 *
 * @param {{ basePath?: string }} [options]
 */
let captureStreamRequest = null;

/**
 * Start (or reuse) the resident WGC live stream that feeds /capture/frame.jpg.
 * @param {boolean} behind composite windows below the anchor window
 * @param {string} [target] anchor spec: foreground | auto | dsh | hwnd:<n> | title:<text> | class:<name>
 */
async function ensureDesktopStream(behind = true, target = DEFAULT_CAPTURE_TARGET) {
	const spec = String(target ?? '').trim().slice(0, 160) || DEFAULT_CAPTURE_TARGET;
	if (process.platform !== 'win32') return { ok: false, error: 'WGC capture is Windows-only' };
	if (!(await ensureCaptureHelper())) {
		return { ok: false, error: captureStats.error || 'lg-capture.exe missing' };
	}
	if (captureStats.streaming && !helperAlive()) captureStats.streaming = false;
	if (captureStats.streaming) {
		if (captureTarget() !== spec && !(await setCaptureTarget(spec))) {
			return { ok: false, error: captureStats.error || 'WGC target switch failed' };
		}
		return { ok: true };
	}
	if (Date.now() < (captureStats.streamCooldownUntil || 0)) {
		return { ok: false, error: captureStats.error || 'WGC stream cooling down' };
	}
	if (!captureStreamRequest) {
		captureStreamRequest = (async () => {
			try {
				return await startStreaming(8, behind, spec);
			} finally {
				captureStreamRequest = null;
			}
		})();
	}
	const ok = await captureStreamRequest;
	if (ok && captureTarget() !== spec) await setCaptureTarget(spec).catch(() => false);
	return ok ? { ok: true } : { ok: false, error: captureStats.error || 'WGC stream start failed' };
}

function captureTargetParam(url) {
	return url.searchParams.get('target') || DEFAULT_CAPTURE_TARGET;
}

export function wallpaperHostRoutes(options = {}) {
	const base = String(options.basePath || DEFAULT_BASE_PATH).replace(/\/+$/, '');
	const routes = [];

	// ── Wallpaper Engine / Steam library bridge ───────────────────────────
	routes.push({
		kind: 'exact',
		path: `${base}/we`,
		resource: async (request) => {
			try {
				let force = false;
				try {
					force = new URL(request.url, 'http://127.0.0.1').searchParams.get('force') === '1';
				} catch {
					// Unreadable query string: use the cache.
				}
				return jsonResponse(await weState(force));
			} catch (error) {
				return jsonResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }, 500);
			}
		}
	});

	routes.push({
		kind: 'exact',
		path: `${base}/we/apply`,
		handler: async (req, res) => {
			if (String(req.method || 'GET').toUpperCase() !== 'POST') {
				sendJson(res, 405, { ok: false, error: 'POST required' }, { allow: 'POST' });
				return;
			}
			const parsed = await readJsonBody(req, 8 * 1024);
			if (!parsed.ok) {
				sendJson(res, parsed.status, { ok: false, error: parsed.error });
				return;
			}
			const body = parsed.value;
			const id = String(body && body.id ? body.id : '').trim();
			if (!/^\d+$/.test(id)) {
				sendJson(res, 400, { ok: false, error: 'invalid wallpaper id' });
				return;
			}
			try {
				sendJson(res, 200, await applyWeWallpaper(id));
			} catch (error) {
				sendJson(res, 500, { ok: false, error: String(error instanceof Error ? error.message : error) });
			}
		}
	});

	routes.push({
		kind: 'exact',
		path: `${base}/we/preview`,
		resource: async (request) => {
			try {
				const id = new URL(request.url, 'http://127.0.0.1').searchParams.get('id') ?? '';
				const media = await previewFor(id);
				if (!media) return plain(404, 'preview unavailable');
				return serveMedia(media, request);
			} catch (error) {
				return plain(500, `preview failed: ${String(error instanceof Error ? error.message : error)}`);
			}
		}
	});

	// ── Read-only elysia395 compatibility snapshot ─────────────────────────
	routes.push({
		kind: 'exact',
		path: `${base}/elysia`,
		resource: async () => {
			try {
				const status = await elysiaEngineStatus();
				const settings = status.installed ? await elysiaSettingsSnapshot(status).catch(() => null) : null;
				return jsonResponse({ ok: true, status, settings });
			} catch (error) {
				return jsonResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }, 500);
			}
		}
	});

	// ── WebWallGL scene package bridge ─────────────────────────────────────
	routes.push({
		kind: 'exact',
		path: `${base}/wwgl/scenes`,
		resource: async (request) => {
			try {
				const force = new URL(request.url, 'http://127.0.0.1').searchParams.get('force') === '1';
				return jsonResponse(await wwglScenes(force));
			} catch (error) {
				return jsonResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }, 500);
			}
		}
	});

	routes.push({
		kind: 'exact',
		path: `${base}/wwgl/manifest`,
		resource: async (request) => {
			try {
				const id = new URL(request.url, 'http://127.0.0.1').searchParams.get('id') ?? '';
				return jsonResponse(await wwglManifest(id));
			} catch (error) {
				return jsonResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }, 500);
			}
		}
	});

	routes.push({
		kind: 'exact',
		path: `${base}/wwgl/entry`,
		resource: async (request) => {
			try {
				const url = new URL(request.url, 'http://127.0.0.1');
				const id = url.searchParams.get('id') ?? '';
				const path = url.searchParams.get('path') ?? '';
				const offset = url.searchParams.get('offset');
				const length = url.searchParams.get('length');
				const entry =
					offset !== null || length !== null
						? await wwglEntryRange(id, path, Number(offset) || 0, Number(length) || 0)
						: await wwglEntry(id, path);
				if (!entry) return plain(404, 'entry not found');
				return new Response(new Uint8Array(entry.data), {
					headers: {
						'content-type': entry.mime,
						'content-length': String(entry.data.length),
						'cache-control': 'private, max-age=3600',
						'x-wwgl-name': encodeURIComponent(entry.name)
					}
				});
			} catch (error) {
				return plain(500, 'entry failed: ' + String(error instanceof Error ? error.message : error));
			}
		}
	});

	// ── Local media + filesystem browser ───────────────────────────────────
	routes.push({
		kind: 'exact',
		path: `${base}/fs`,
		resource: async (request) => {
			try {
				const target = new URL(request.url, 'http://127.0.0.1').searchParams.get('path') ?? '';
				return jsonResponse(await listDirectory(target));
			} catch (error) {
				return jsonResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }, 500);
			}
		}
	});

	routes.push({
		kind: 'exact',
		path: `${base}/media`,
		resource: async (request) => {
			try {
				const media = await mediaFile(new URL(request.url, 'http://127.0.0.1').searchParams.get('path') ?? '');
				if (!media) return plain(404, 'media unavailable');
				return serveMedia(media, request);
			} catch (error) {
				return plain(500, `media failed: ${String(error instanceof Error ? error.message : error)}`);
			}
		}
	});

	// ── Web wallpaper sandbox mirror ───────────────────────────────────────
	routes.push({
		kind: 'exact',
		path: `${base}/web/open`,
		resource: async (request) => {
			try {
				const dir = new URL(request.url, 'http://127.0.0.1').searchParams.get('dir') ?? '';
				return jsonResponse(await openWebRoot(dir));
			} catch (error) {
				return jsonResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }, 500);
			}
		}
	});

	routes.push({
		kind: 'exact',
		path: `${base}/web/props`,
		resource: async (request) => {
			try {
				const dir = new URL(request.url, 'http://127.0.0.1').searchParams.get('dir') ?? '';
				return jsonResponse(await webProperties(dir));
			} catch (error) {
				return jsonResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }, 500);
			}
		}
	});

	routes.push({
		kind: 'exact',
		path: `${base}/web-logs`,
		resource: async () => jsonResponse({ ok: true, logs: webLogs() })
	});

	routes.push({
		kind: 'prefix',
		path: `${base}/web`,
		resource: async (request) => {
			try {
				const url = new URL(request.url, 'http://127.0.0.1');
				const relative = url.pathname.slice(`${base}/web`.length).replace(/^\/+/, '');
				return await serveWebFile(relative, url.searchParams);
			} catch (error) {
				return plain(500, `web wallpaper failed: ${String(error instanceof Error ? error.message : error)}`);
			}
		}
	});

	// ── WGC live desktop capture (windows behind the window透出) ───────────
	routes.push({
		kind: 'exact',
		path: `${base}/capture/state`,
		resource: async (request) => {
			try {
				const url = new URL(request.url, 'http://127.0.0.1');
				const behind = url.searchParams.get('behind') !== '0';
				const target = captureTargetParam(url);
				const stream = await ensureDesktopStream(behind, target).catch((error) => ({
					ok: false,
					error: String(error instanceof Error ? error.message : error)
				}));
				let frameBytes = 0;
				try {
					frameBytes = (await stat(CAPTURE_IMAGE_PATH)).size;
				} catch {
					frameBytes = 0;
				}
				return jsonResponse({
					ok: true,
					platform: process.platform,
					streamOk: stream.ok,
					streamError: stream.ok ? '' : stream.error || '',
					available: frameBytes > 1000 || Boolean(captureStats.info),
					frame: frameBytes > 1000,
					frameBytes,
					frameUrl: `${base}/capture/frame.jpg?behind=${behind ? 1 : 0}&target=${encodeURIComponent(captureTarget())}`,
					behind,
					target: captureTarget(),
					targetRequested: target,
					streaming: captureStats.streaming === true,
					live: streamIsLive(),
					fps: captureStats.fps || 0,
					frames: captureStats.frames || 0,
					dropped: streamDropCount(),
					width: captureStats.info?.width || 0,
					height: captureStats.info?.height || 0,
					appsBehind: captureStats.info?.appsBehind === true,
					engine: captureStats.engine || '',
					error: captureStats.error || '',
					helperState: captureStats.helper || ''
				});
			} catch (error) {
				return jsonResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }, 500);
			}
		}
	});

	routes.push({
		kind: 'exact',
		path: `${base}/capture/frame.jpg`,
		resource: async (request) => {
			try {
				const url = new URL(request.url, 'http://127.0.0.1');
				const behind = url.searchParams.get('behind') !== '0';
				const target = captureTargetParam(url);
				const stream = await ensureDesktopStream(behind, target).catch(() => ({ ok: false }));
				// First frame after a fresh stream start can arrive a bit later; give
				// the resident helper a short window before trying an on-demand capture.
				if (!captureStats.info) {
					for (let attempt = 0; attempt < 20 && !captureStats.info; attempt += 1) {
						await new Promise((resolve) => setTimeout(resolve, 100));
					}
				}
				if (!captureStats.info && !stream.ok) await captureDesktop(behind).catch(() => false);
				const data = await readFile(CAPTURE_IMAGE_PATH);
				return new Response(new Uint8Array(data), {
					headers: {
						'content-type': 'image/jpeg',
						'content-length': String(data.length),
						'cache-control': 'no-store',
						'x-capture-engine': captureStats.engine || '',
						'x-capture-size': captureStats.info ? `${captureStats.info.width}x${captureStats.info.height}` : ''
					}
				});
			} catch (error) {
				return plain(404, `capture frame unavailable: ${String(error instanceof Error ? error.message : error)}`);
			}
		}
	});

	routes.push({
		kind: 'exact',
		path: `${base}/capture/stop`,
		resource: async () => {
			try {
				if (captureStats.streaming) await stopStreaming();
				return jsonResponse({ ok: true, streaming: captureStats.streaming === true });
			} catch (error) {
				return jsonResponse({ ok: false, error: String(error instanceof Error ? error.message : error) }, 500);
			}
		}
	});

	// ── System audio for audio-reactive web wallpapers ─────────────────────
	routes.push({
		kind: 'exact',
		path: `${base}/audio/loopback`,
		resource: async () => jsonResponse(await installLoopback())
	});
	routes.push({
		kind: 'exact',
		path: `${base}/audio`,
		resource: async () => jsonResponse({ ...loopbackStatus(), host: hostFacts() })
	});
	routes.push({
		kind: 'exact',
		path: `${base}/audio/spectrum`,
		resource: async () => jsonResponse({ ...startSpectrum(), ...spectrumStatus() })
	});
	routes.push({
		kind: 'exact',
		path: `${base}/audio/stream`,
		resource: async () => streamSpectrum()
	});
	routes.push({
		kind: 'exact',
		path: `${base}/audio/stop`,
		resource: async () => jsonResponse(stopSpectrum())
	});

	// Browser pages on another origin (for example https://shuoweifu.github.io/
	// dsh-wallpaper-engine/) may call this local host directly. Add CORS headers
	// to every response and answer OPTIONS preflights (POST /we/apply uses JSON).
	for (const route of routes) {
		if (typeof route.resource === 'function') {
			const resource = route.resource;
			route.resource = async (request) => {
				if (String(request.method || 'GET').toUpperCase() === 'OPTIONS') {
					return new Response(null, { status: 204, headers: CORS_HEADERS });
				}
				return withCors(await resource(request));
			};
		}
		if (typeof route.handler === 'function') {
			const handler = route.handler;
			route.handler = async (req, res) => {
				for (const [name, value] of Object.entries(CORS_HEADERS)) res.setHeader(name, value);
				if (String(req.method || 'GET').toUpperCase() === 'OPTIONS') {
					res.writeHead(204, CORS_HEADERS);
					res.end();
					return;
				}
				return handler(req, res);
			};
		}
	}

	return routes;
}

/**
 * Register every wallpaper route on a DSH `webServer` service (the contract
 * used by `ctx.webServer.register({ kind, path, resource | handler })`).
 * Returns a disposer that unregisters them.
 */
export function registerWallpaperHost(webServer, options = {}) {
	const disposers = [];
	for (const route of wallpaperHostRoutes(options)) {
		try {
			disposers.push(webServer.register(route));
		} catch (error) {
			// Keep whatever mounted; the caller still gets a disposer for it.
			console.warn('[wallpaper-engine] route failed:', route.path, error);
		}
	}
	return () => {
		for (const dispose of disposers) {
			try {
				dispose?.();
			} catch {
				// already disposed
			}
		}
	};
}

export { STEAM_APP_ID };
