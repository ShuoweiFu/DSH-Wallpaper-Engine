import test from "node:test";
import assert from "node:assert/strict";

import {
	SPECTRUM_BINS,
	YUYU_WALLPAPER_ID,
	normalizeBins,
	detectYuyuScheme,
	resolveWallpaperScheme,
	paneModeForScheme,
	inkForScheme
} from "../src/client/we-audio.js";

test("normalizeBins clamps, pads and truncates to exactly 128 bins", () => {
	const out = normalizeBins([0.5, -2, 7, "0.25", "x", NaN]);
	assert.equal(out.length, SPECTRUM_BINS);
	assert.deepEqual(out.slice(0, 5), [0.5, 0, 1, 0.25, 0]);
	assert.equal(out[5], 0);
	assert.ok(out.slice(6).every((v) => v === 0));
	assert.equal(normalizeBins(null).length, SPECTRUM_BINS);
	const many = normalizeBins(new Array(256).fill(0.3), 128);
	assert.equal(many.length, 128);
	assert.equal(many[127], 0.3);
});

test("detectYuyuScheme reads boolean light/day/bright switches from raw props or {value} entries", () => {
	assert.deepEqual(detectYuyuScheme({ isLight: true }), { key: "isLight", scheme: "light" });
	assert.deepEqual(detectYuyuScheme({ dayMode: { value: false } }), { key: "dayMode", scheme: "dark" });
	assert.deepEqual(detectYuyuScheme({ brightness: false, other: true }), { key: "brightness", scheme: "dark" });
	assert.equal(detectYuyuScheme({ volume: true, color: "1 1 1" }), null);
	assert.equal(detectYuyuScheme(null), null);
});

test("resolveWallpaperScheme lets the property win and uses hysteresis otherwise", () => {
	const flagged = resolveWallpaperScheme({ id: YUYU_WALLPAPER_ID, props: { isLight: false }, previewLum: 0.9 });
	assert.equal(flagged.scheme, "dark");
	assert.equal(flagged.yuyu, true);
	assert.match(flagged.source, /^prop:isLight=false$/);

	const low = resolveWallpaperScheme({ id: "1", props: {}, previewLum: 0.45, previous: "dark" });
	assert.equal(low.scheme, "dark");
	assert.equal(low.yuyu, false);
	const keptLight = resolveWallpaperScheme({ id: "1", props: {}, previewLum: 0.45, previous: "light" });
	assert.equal(keptLight.scheme, "light");
	const bright = resolveWallpaperScheme({ id: "1", props: {}, previewLum: 0.7, previous: "dark" });
	assert.equal(bright.scheme, "light");
	assert.equal(resolveWallpaperScheme({ id: "1" }).source, "default");
});

test("音域回响 glass pane follows its own switch, ink is the opposite polarity", () => {
	assert.equal(paneModeForScheme("light"), "light");
	assert.equal(paneModeForScheme("dark"), "dark");
	assert.equal(inkForScheme("light"), "dark");
	assert.equal(inkForScheme("dark"), "light");
});
