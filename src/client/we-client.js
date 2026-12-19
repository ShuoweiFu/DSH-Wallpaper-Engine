/**
 * Tiny fetch client for the wallpaper-engine host routes.
 *
 * Extracted call shapes from DSH Theme Engine client/src/13-we.js: the panel
 * calls these endpoints directly; this module gives non-React consumers the
 * same API with a configurable base path.
 */
export function createWeClient(options = {}) {
	const base = String(options.apiBase || '/wallpaper-engine').replace(/\/+$/, '');
	const query = (params) => {
		const qs = new URLSearchParams();
		for (const [key, value] of Object.entries(params || {})) {
			if (value !== undefined && value !== null && value !== '') qs.set(key, String(value));
		}
		const text = qs.toString();
		return text ? `?${text}` : '';
	};
	const json = async (path) => {
		const response = await fetch(`${base}${path}`, { cache: 'no-store', credentials: 'same-origin' });
		if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
		return response.json();
	};
	return {
		apiBase: base,
		state: (force = false) => json(`/we${force ? '?force=1' : ''}`),
		apply: async (id) => {
			const response = await fetch(`${base}/we/apply`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ id: String(id) }),
				credentials: 'same-origin'
			});
			return response.json();
		},
		previewUrl: (id) => `${base}/we/preview${query({ id })}`,
		wwglScenes: (force = false) => json(`/wwgl/scenes${force ? '?force=1' : ''}`),
		wwglManifest: (id) => json(`/wwgl/manifest${query({ id })}`),
		wwglEntryUrl: (id, path, range) => `${base}/wwgl/entry${query({ id, path, ...(range || {}) })}`,
		listDirectory: (path = '') => json(`/fs${query({ path })}`),
		mediaUrl: (path) => `${base}/media${query({ path })}`,
		openWeb: (dir) => json(`/web/open${query({ dir })}`),
		webProps: (dir) => json(`/web/props${query({ dir })}`),
		webUrl: (relative = '') => `${base}/web/${String(relative).replace(/^\/+/, '')}`,
		webLogs: () => json('/web-logs'),
		elysia: () => json('/elysia'),
		audioLoopback: () => json('/audio/loopback'),
		audio: () => json('/audio'),
		audioSpectrum: () => json('/audio/spectrum'),
		audioStop: () => json('/audio/stop'),
		audioStreamUrl: () => `${base}/audio/stream`
	};
}
