#!/usr/bin/env node
/**
 * Standalone host for the extracted wallpaper-engine routes.
 *
 *   node examples/server.mjs            # http://127.0.0.1:18787/wallpaper-engine/we
 *   PORT=9000 BASE_PATH=/custom node examples/server.mjs
 *
 * Implements the same `{ kind, path, resource | handler }` contract DSH's
 * webServer exposes, so the extracted route table runs unchanged on plain Node.
 */
import http from 'node:http';
import { Readable } from 'node:stream';

import { registerWallpaperHost, wallpaperHostRoutes } from '../src/host/routes.js';

// 8787 can fall inside a Windows/Hyper-V excluded port block (EACCES), so the
// default is 18787 and, unless PORT was set explicitly, the host walks a short
// list of nearby ports when a port is reserved or already busy.
const requestedPort = Number(process.env.PORT || 18787);
const explicitPort = Boolean(process.env.PORT);
const portCandidates = explicitPort
	? [requestedPort]
	: [requestedPort, 18788, 18789, 18790, 19787, 28787];
const basePath = process.env.BASE_PATH || '/wallpaper-engine';
const routes = wallpaperHostRoutes({ basePath });

/** Minimal DSH webServer adapter over node:http. */
const webServer = {
	register(route) {
		route.dispose = () => {
			routes.splice(routes.indexOf(route), 1);
		};
		return route.dispose;
	}
};

const server = http.createServer(async (req, res) => {
	const url = `http://${req.headers.host || `127.0.0.1:${port}`}${req.url || '/'}`;
	const pathname = new URL(url).pathname;
	let matched = null;
	for (const route of routes) {
		if (route.kind === 'exact' && route.path === pathname) {
			matched = route;
			break;
		}
		if (route.kind === 'prefix' && pathname.startsWith(route.path + '/')) {
			matched = route;
			break;
		}
		if (route.kind === 'prefix' && pathname === route.path) {
			matched = route;
			break;
		}
	}
	if (!matched) {
		res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
		res.end(JSON.stringify({ ok: false, error: 'not found', routes: routes.map((r) => `${r.kind} ${r.path}`) }));
		return;
	}
	if (matched.handler) {
		await matched.handler(req, res);
		return;
	}
	try {
		const request = new Request(url, {
			method: req.method || 'GET',
			headers: /** @type {any} */ (req.headers)
		});
		const response = await matched.resource(request);
		res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
		if (!response.body) {
			res.end();
			return;
		}
		Readable.fromWeb(/** @type {any} */ (response.body)).pipe(res);
	} catch (error) {
		res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
		res.end(JSON.stringify({ ok: false, error: String(error?.message || error) }));
	}
});

// The example does its own routing, so register against a throwaway adapter
// only to prove the DSH registration path also works.
registerWallpaperHost({ register: () => () => {} }, { basePath });

function listenAt(index) {
	const port = portCandidates[index];
	server.once('error', (error) => {
		if ((error?.code === 'EACCES' || error?.code === 'EADDRINUSE') && index + 1 < portCandidates.length) {
			console.warn(
				`[dsh-wallpaper-engine] port ${port} unavailable (${error.code}); trying ${portCandidates[index + 1]}…`,
			);
			listenAt(index + 1);
			return;
		}
		console.error(`[dsh-wallpaper-engine] cannot listen on 127.0.0.1:${port}: ${error?.message || error}`);
		process.exit(1);
	});
	server.listen(port, '127.0.0.1', () => {
		const note = port === requestedPort ? '' : `  (default ${requestedPort} was unavailable; use this port in the page host URL)`;
		console.log(`[dsh-wallpaper-engine] host on http://127.0.0.1:${port}${basePath}${note}`);
	console.log('  GET  /we                Wallpaper Engine library state');
	console.log('  POST /we/apply          switch Wallpaper Engine wallpaper ({ id })');
	console.log('  GET  /we/preview?id=    preview image / animation');
	console.log('  GET  /wwgl/scenes       scene projects for WebWallGL');
	console.log('  GET  /wwgl/manifest?id= scene.json + package entry table');
	console.log('  GET  /wwgl/entry?id=&path=  one package entry (supports offset/length)');
	console.log('  GET  /fs?path=          media file browser');
	console.log('  GET  /media?path=       stream a local media file');
	console.log('  GET  /web/open?dir=     mirror one web wallpaper folder');
	console.log('  GET  /web/props?dir=    web wallpaper property schema');
	console.log('  GET  /web-logs          sandboxed page logs');
	console.log('  GET  /audio, /audio/loopback, /audio/spectrum, /audio/stream, /audio/stop');
	console.log('  GET  /elysia            read-only elysia395 compatibility snapshot');
	console.log('  GET  /capture/state     start/query WGC live desktop capture (lg-capture.exe)');
	console.log('  GET  /capture/frame.jpg latest WGC desktop frame (windows behind the window)');
	console.log('  GET  /capture/stop      stop the WGC capture stream');
});
}

listenAt(0);
