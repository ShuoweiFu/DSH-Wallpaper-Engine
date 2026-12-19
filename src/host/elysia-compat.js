/**
 * Read-only view of the elysia395 wallpaper engine's settings.
 *
 * This module never writes anything: elysia owns its config file and its own
 * settings panel. We only read the JSON so the compatibility tab can show the
 * values the user already has, and we deliberately avoid importing elysia's
 * modules or depending on its schema: a future version may add, rename or
 * reshape keys, so unknown keys still flow through and missing keys simply
 * disappear. Everything is discovered from the file itself.
 */

import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const CONFIG_FILE = 'config.json';
const MAX_CONFIG_BYTES = 4 * 1024 * 1024;

// Groups are presentation only. A key missing from every group (a newer
// elysia build) lands in "other" and keeps its raw name.
const GROUPS = [
	{
		id: 'look',
		keys: [
			'scrim', 'border', 'blur', 'wallpaperBlur', 'backgroundBrightness',
			'backgroundContrast', 'backgroundSaturate', 'wallpaperOpacity',
			'objectFit', 'flip', 'contentRatingFilter', 'typeFilter'
		]
	},
	{
		id: 'playback',
		keys: [
			'playbackRate', 'videoVolume', 'videoAudioEnabled', 'fpsCap',
			'sceneLive', 'sceneLiveFps', 'liveBootDelay', 'audioSource',
			'adapterTarget', 'mediaIntegration', 'mediaLyricsOnline',
			'pauseOnHidden', 'pauseOnBlur', 'pauseOnBattery'
		]
	},
	{
		id: 'glass',
		keys: [
			'glassAlpha', 'glassColor', 'accent', 'themeFollow', 'glassWindow',
			'edgeCompat', 'sidebarGlass', 'sidebarBlur', 'sidebarAlpha',
			'sidebarContentAlpha', 'leftSidebarGlass', 'sidebarColor',
			'sidebarContentColor', 'caretColor'
		]
	},
	{
		id: 'library',
		keys: [
			'rotationEnabled', 'rotationGroupId', 'rotationGroups', 'hiddenIds',
			'userProps', 'pickerLayout', 'switchTransition', 'switchTransitionDir',
			'switchTransitionSpeed', 'rotationSeeded', 'fontCustom', 'ropeShown',
			'ropeForm', 'ropeScale', 'noticeSeen'
		]
	}
];

const GROUP_IDS = ['look', 'playback', 'glass', 'library', 'other'];
const GROUP_OF = new Map();
const KEY_ORDER = new Map();
for (const group of GROUPS) {
	for (const key of group.keys) {
		GROUP_OF.set(key, group.id);
		KEY_ORDER.set(key, KEY_ORDER.size);
	}
}

// Arrays/objects whose individual entries are not useful in a one-line value.
const COUNT_KEYS = new Set(['hiddenIds', 'rotationGroups', 'userProps', 'sceneLiveFailures']);
// Root keys that mark an old config that kept settings at the top level.
const LEGACY_PROBE = ['scrim', 'border', 'blur', 'wallpaperBlur', 'glassAlpha'];

function isPlainObject(value) {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPrimitive(value) {
	return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** The config file location elysia itself would use, best first. */
export function elysiaConfigCandidates(env = process.env) {
	const paths = [];
	const dataDir = String(env?.DSH_WE_DATA_DIR || '').trim();
	if (dataDir) paths.push(join(resolve(dataDir), CONFIG_FILE));
	paths.push(join(homedir(), '.dsh-wallpaper-engine', CONFIG_FILE));
	return [...new Set(paths.map((path) => resolve(path)))];
}

function colorPair(value) {
	if (!isPlainObject(value)) return null;
	const light = value.light ?? value.lightColor ?? value.day;
	const dark = value.dark ?? value.darkColor ?? value.night;
	const isColor = (entry) => typeof entry === 'string' && /^#[0-9a-f]{3,8}$/i.test(entry.trim());
	if (!isColor(light) || !isColor(dark)) return null;
	return { light: light.trim(), dark: dark.trim() };
}

function short(value, max = 160) {
	const text = String(value);
	return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function describeValue(key, value) {
	if (typeof value === 'boolean') return { kind: 'boolean', value };
	if (typeof value === 'number') {
		return Number.isFinite(value)
			? { kind: 'number', value }
			: { kind: 'string', value: String(value) };
	}
	if (typeof value === 'string') return { kind: 'string', value };
	if (Array.isArray(value)) {
		if (COUNT_KEYS.has(key)) return { kind: 'count', value: value.length };
		if (value.length === 0) return { kind: 'string', value: '' };
		if (value.every(isPrimitive)) {
			return {
				kind: 'list',
				value: short(value.slice(0, 8).map((entry) => String(entry)).join(', ')),
				count: value.length
			};
		}
		return { kind: 'count', value: value.length };
	}
	if (isPlainObject(value)) {
		const pair = colorPair(value);
		if (pair) return { kind: 'string', value: pair.light + ' / ' + pair.dark, colorPair: pair };
		return { kind: 'count', value: Object.keys(value).length };
	}
	return { kind: 'string', value: short(String(value)) };
}

/**
 * Turn one elysia config object into the view model the client renders.
 *
 * config.settings is the current shape; a root-level blob is the older shape
 * used before settings were namespaced. Unknown shapes return null rather than
 * inventing values.
 */
export function normalizeElysiaConfig(config, meta = {}) {
	if (!isPlainObject(config)) return null;
	const namespaced = isPlainObject(config.settings);
	const legacy = !namespaced && LEGACY_PROBE.some((key) => key in config);
	const settings = namespaced ? config.settings : legacy ? config : null;
	if (!settings) return null;

	const version = Number.isFinite(Number(config.settingsVersion)) ? Number(config.settingsVersion) : null;
	const wallpaperId = typeof settings.id === 'string' ? settings.id : '';
	const items = [];
	for (const [key, value] of Object.entries(settings)) {
		if (key === 'id' || key === 'settingsVersion') continue;
		items.push({ key, group: GROUP_OF.get(key) || 'other', ...describeValue(key, value) });
	}
	items.sort((a, b) => {
		const groupA = GROUP_IDS.indexOf(a.group);
		const groupB = GROUP_IDS.indexOf(b.group);
		if (groupA !== groupB) return groupA - groupB;
		if (a.group === 'other') return a.key.localeCompare(b.key);
		return (KEY_ORDER.get(a.key) ?? 0) - (KEY_ORDER.get(b.key) ?? 0);
	});

	return {
		available: true,
		legacy,
		version,
		wallpaperId,
		total: Object.keys(settings).length,
		shown: items.length,
		items,
		updatedAt: Number(meta.updatedAt) || 0,
		path: typeof meta.path === 'string' ? meta.path : ''
	};
}

async function readConfig() {
	const candidates = elysiaConfigCandidates();
	let firstError = '';
	for (const path of candidates) {
		try {
			const info = await stat(path);
			if (!info.isFile()) continue;
			if (info.size > MAX_CONFIG_BYTES) {
				firstError = 'too-large';
				continue;
			}
			const raw = await readFile(path, 'utf8');
			return { path, config: JSON.parse(raw), updatedAt: info.mtimeMs };
		} catch (error) {
			if (!firstError) {
				firstError = error && error.code === 'ENOENT' ? 'missing' : 'unreadable';
			}
		}
	}
	return { path: candidates[0] || '', error: firstError || 'missing' };
}

/**
 * Read the settings snapshot for one detected elysia installation.
 *
 * The caller passes the detection result (which carries the plugin folder);
 * the config file still lives in elysia's data dir, not in the plugin folder.
 */
export async function elysiaSettingsSnapshot(status = {}) {
	const base = {
		available: false,
		path: '',
		error: 'missing',
		version: null,
		wallpaperId: '',
		total: 0,
		shown: 0,
		items: [],
		updatedAt: 0
	};
	if (!status || status.installed !== true) return base;
	try {
		const found = await readConfig();
		if (!found.config) {
			return { ...base, path: found.path || '', error: found.error || 'missing' };
		}
		const normalized = normalizeElysiaConfig(found.config, {
			path: found.path,
			updatedAt: found.updatedAt
		});
		if (!normalized) {
			return { ...base, path: found.path || '', error: 'no-settings' };
		}
		return normalized;
	} catch (error) {
		return {
			...base,
			error: 'unreadable',
			detail: String(error && error.message ? error.message : error)
		};
	}
}
