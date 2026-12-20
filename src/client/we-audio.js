/**
 * Web-wallpaper runtime bridge extracted from DSH Theme Engine
 * client/src/12-apply.js (the web wallpaper iframe effect).
 *
 * Two responsibilities:
 *
 * 1. Audio-reactive wallpapers (音域回响, id 3747222633): the page calls
 *    `wallpaperRegisterAudioListener(cb)` inside the sandboxed iframe and
 *    posts `{ __lg: "frame", kind: "audio" }` to the parent. This controller
 *    then feeds it 128 spectrum values through `postMessage({ __lg: "audio",
 *    bins })`:
 *      a. host loopback: /audio/spectrum probe + /audio/stream SSE (128 bins
 *         produced by the WASAPI helper when the host ships lg-audio.exe);
 *      b. browser loopback: getDisplayMedia({ audio: true }) + AnalyserNode
 *         (fftSize 256 → 128 bins), started from a user gesture;
 *      c. if neither is available, the shim inside the iframe keeps its
 *         synthetic sweep so the wallpaper never sits on a flat frame.
 *
 * 2. Property + scheme helpers: posts the wallpaper's own project.json
 *    properties, reads the shim's reported surface colour, and resolves the
 *    light/dark scheme — 音域回响 exposes its own light/dark switch as a
 *    boolean property; a light picture gets the light pane + dark ink and a
 *    dark picture gets the dark pane + light ink.
 */

export const SPECTRUM_BINS = 128;
/** Wallpaper Engine workshop id of 音域回响 (the audio-reactive web wallpaper). */
export const YUYU_WALLPAPER_ID = "3747222633";

/** Clamp any numeric array to exactly `length` values in 0..1. */
export function normalizeBins(values, length = SPECTRUM_BINS) {
	const out = new Array(length).fill(0);
	if (!values || typeof values.length !== "number") return out;
	const count = Math.min(length, values.length);
	for (let i = 0; i < count; i += 1) {
		const value = Number(values[i]);
		out[i] = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
	}
	return out;
}

/**
 * Find a boolean light/dark switch among the wallpaper's own properties.
 * Matches the host rule used for 音域回响: a boolean property whose key
 * contains light / day / bright decides the picture scheme.
 * Accepts raw values or `{ value }` property entries.
 */
export function detectYuyuScheme(props) {
	if (!props || typeof props !== "object") return null;
	for (const key of Object.keys(props)) {
		const raw = props[key];
		const flag = raw && typeof raw === "object" && !Array.isArray(raw) && "value" in raw ? raw.value : raw;
		if (typeof flag === "boolean" && /light|day|bright/i.test(key)) {
			return { key, scheme: flag ? "light" : "dark" };
		}
	}
	return null;
}

/**
 * Resolve the picture scheme for a web wallpaper:
 *   - a boolean light/day/bright property wins (音域回响's own switch);
 *   - otherwise the preview luminance decides with hysteresis (0.42 / 0.5).
 */
export function resolveWallpaperScheme({ id, props, previewLum, previous } = {}) {
	const yuyu = String(id || "") === YUYU_WALLPAPER_ID;
	const detected = detectYuyuScheme(props);
	if (detected) {
		return { scheme: detected.scheme, source: `prop:${detected.key}=${detected.scheme === "light"}`, yuyu };
	}
	if (Number.isFinite(previewLum)) {
		const threshold = previous === "light" ? 0.42 : 0.5;
		return { scheme: previewLum >= threshold ? "light" : "dark", source: `lum:${Number(previewLum).toFixed(3)}`, yuyu };
	}
	return { scheme: previous === "light" ? "light" : "dark", source: "default", yuyu };
}

/** Glass pane mode for a picture scheme: 音域回响 follows its own switch directly. */
export function paneModeForScheme(scheme) {
	return scheme === "light" ? "light" : "dark";
}

/** Ink polarity for a picture scheme: always the opposite of the pane. */
export function inkForScheme(scheme) {
	return scheme === "light" ? "dark" : "light";
}

function errorText(error) {
	return String((error && error.message) || error || "unknown error");
}

/**
 * Attach the audio / property bridge to one web-wallpaper iframe.
 *
 * @param {HTMLIFrameElement} frame
 * @param {{
 *   baseUrl?: string,
 *   hostAudio?: boolean,
 *   capture?: boolean,
 *   onState?: (state: { state: string, detail?: string }) => void,
 *   onSurface?: (cssColor: string) => void,
 *   onLog?: (line: string) => void
 * }} [options]
 */
export function createWebWallpaperBridge(frame, options = {}) {
	const base = String(options.baseUrl || "/wallpaper-engine").replace(/\/+$/, "");
	const onState = typeof options.onState === "function" ? options.onState : () => {};
	const onSurface = typeof options.onSurface === "function" ? options.onSurface : () => {};
	const onLog = typeof options.onLog === "function" ? options.onLog : () => {};
	const allowHost = options.hostAudio !== false;
	const allowCapture = options.capture !== false;
	let disposed = false;
	let audio = null;

	const emit = (state, detail = "") => {
		if (!disposed) onState({ state, detail });
	};
	const post = (payload) => {
		try {
			const win = frame && frame.contentWindow;
			if (!win) return false;
			win.postMessage(payload, "*");
			return true;
		} catch {
			return false;
		}
	};
	const pushBins = (bins, source) => {
		const normalized = normalizeBins(bins);
		if (!post({ __lg: "audio", bins: normalized })) return;
		if (audio) {
			audio.gotBins = true;
			audio.bins = normalized;
			audio.frames += 1;
		}
		if (source && source !== audio?.source) {
			if (audio) audio.source = source;
			onLog(`audio live: ${source} bins=${SPECTRUM_BINS}`);
		}
	};

	function postProps(props) {
		return post({ __lg: "props", props: props && typeof props === "object" ? props : {} });
	}

	function stopAudio() {
		if (!audio) return;
		const current = audio;
		audio = null;
		try {
			if (current.timer) clearInterval(current.timer);
			if (current.timeout) clearTimeout(current.timeout);
			if (current.controller) current.controller.abort();
			if (current.stopHost) fetch(`${base}/audio/stop`, { cache: "no-store" }).catch(() => {});
			if (current.stream) for (const track of current.stream.getTracks()) track.stop();
			if (current.ctx) current.ctx.close().catch(() => {});
		} catch {
			// best effort
		}
		emit("idle", "");
	}

	async function startHostAudio() {
		try {
			const probeResponse = await fetch(`${base}/audio/spectrum`, { cache: "no-store" });
			if (!probeResponse.ok) return false;
			const probe = await probeResponse.json();
			if (!probe || !(probe.ok || probe.running)) return false;
			const controller = new AbortController();
			let pollTimer = null;
			let started = false;
			const poll = () => {
				if (pollTimer || !audio) return;
				pollTimer = setInterval(async () => {
					if (!audio) return;
					try {
						const beat = await fetch(`${base}/audio/spectrum`, { cache: "no-store" }).then((r) => r.json());
						if (beat && beat.ok && Array.isArray(beat.bins)) pushBins(beat.bins, "host-poll");
					} catch {
						/* keep trying until stopped */
					}
				}, 16);
			};
			const current = {
				source: "host",
				stopHost: true,
				controller,
				gotBins: false,
				frames: 0,
				bins: null,
				clear() {
					if (pollTimer) clearInterval(pollTimer);
					pollTimer = null;
				},
			};
			audio = current;
			emit("live", "host stream · 128 bins");
			(async () => {
				try {
					const response = await fetch(`${base}/audio/stream`, { cache: "no-store", signal: controller.signal });
					if (!response.ok || !response.body) throw new Error(`status ${response.status}`);
					const reader = response.body.getReader();
					const decoder = new TextDecoder();
					let buffer = "";
					for (;;) {
						const { value, done } = await reader.read();
						if (done) break;
						buffer += decoder.decode(value, { stream: true });
						let cut = buffer.indexOf("\n\n");
						while (cut >= 0) {
							const block = buffer.slice(0, cut);
							buffer = buffer.slice(cut + 2);
							cut = buffer.indexOf("\n\n");
							const line = block.split("\n").find((row) => row.indexOf("data: ") === 0);
							if (!line) continue;
							try {
								const beat = JSON.parse(line.slice(6));
								if (beat && Array.isArray(beat.bins)) pushBins(beat.bins, "host");
							} catch {
								// half-written frame; the next one is already in flight
							}
						}
					}
				} catch {
					// stream ended or aborted
				}
				if (audio === current) poll();
			})();
			// A host without the lg-audio helper answers the probe but never
			// produces bins: give up and let the caller fall back.
			current.timeout = setTimeout(() => {
				if (!current.gotBins && audio === current) {
					stopAudio();
					emit("needs-user", "未收到宿主频谱（可能缺少 lg-audio.exe），可点击启用系统音频");
				}
			}, 900);
			started = Boolean(audio === current);
			return started;
		} catch (error) {
			onLog(`host audio unavailable: ${errorText(error)}`);
			return false;
		}
	}

	async function startCaptureAudio() {
		if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
			throw new Error("getDisplayMedia 不可用");
		}
		const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
		const tracks = stream.getAudioTracks();
		for (const track of stream.getVideoTracks()) {
			track.stop();
			stream.removeTrack(track);
		}
		if (!tracks.length) {
			for (const track of stream.getTracks()) track.stop();
			throw new Error("没有选中音频轨道");
		}
		const Ctx = window.AudioContext || window.webkitAudioContext;
		if (!Ctx) {
			for (const track of tracks) track.stop();
			throw new Error("AudioContext 不可用");
		}
		const ctx = new Ctx();
		if (ctx.state === "suspended") await ctx.resume().catch(() => {});
		const source = ctx.createMediaStreamSource(new MediaStream(tracks));
		const analyser = ctx.createAnalyser();
		analyser.fftSize = 256;
		analyser.smoothingTimeConstant = 0.72;
		source.connect(analyser);
		const raw = new Uint8Array(analyser.frequencyBinCount);
		const current = {
			source: "capture",
			stopHost: false,
			stream,
			ctx,
			gotBins: false,
			frames: 0,
			bins: null,
			clear() {},
		};
		current.timer = setInterval(() => {
			if (audio !== current) return;
			analyser.getByteFrequencyData(raw);
			const bins = new Array(raw.length);
			for (let i = 0; i < raw.length; i += 1) bins[i] = raw[i] / 255;
			pushBins(bins, "capture");
		}, 16);
		audio = current;
		emit("live", "system audio capture · 128 bins");
		return true;
	}

	/**
	 * Start feeding spectrum data. `fromUser` is true when called from a click,
	 * which is required by the browser before getDisplayMedia may show its picker.
	 */
	async function startAudio(fromUser = false) {
		if (disposed || audio) return Boolean(audio);
		emit("requesting", "");
		if (allowHost && (await startHostAudio())) return true;
		if (disposed) return false;
		if (fromUser && allowCapture) {
			try {
				return await startCaptureAudio();
			} catch (error) {
				onLog(`audio capture denied: ${errorText(error)}`);
				emit("denied", errorText(error));
				return false;
			}
		}
		emit("needs-user", "音域回响 需要系统音频：点击「启用系统音频」授权后送入 128 段频谱；未启用时使用内置合成谱");
		return false;
	}

	const onMessage = (event) => {
		if (!frame || !frame.contentWindow || event.source !== frame.contentWindow) return;
		const data = event.data;
		if (!data || data.__lg !== "frame") return;
		if (data.kind === "audio") {
			onLog(`frame audio: ${data.text || "listener registered"}`);
			void startAudio(false);
		} else if (data.kind === "surface") {
			onSurface(String(data.text || ""));
		}
	};
	window.addEventListener("message", onMessage);

	return {
		postProps,
		/** User gesture entry point: also allows getDisplayMedia capture. */
		startAudio: () => startAudio(true),
		stopAudio,
		dispose() {
			if (disposed) return;
			stopAudio();
			disposed = true;
			window.removeEventListener("message", onMessage);
		},
		state() {
			return audio
				? { state: "live", detail: `${audio.source} · 128 bins`, source: audio.source, frames: audio.frames, bins: audio.bins }
				: { state: "idle", detail: "", bins: null };
		},
	};
}
