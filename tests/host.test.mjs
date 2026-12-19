import test from "node:test";
import assert from "node:assert/strict";

import { wallpaperHostRoutes, DEFAULT_BASE_PATH } from "../src/host/routes.js";
import { normalizeElysiaConfig, elysiaConfigCandidates } from "../src/host/elysia-compat.js";
import { kindOf, mimeOf } from "../src/host/wallpaper.js";

test("wallpaper host route table covers the extracted wallpaper endpoints", () => {
  const routes = wallpaperHostRoutes();
  const paths = routes.map((route) => `${route.kind} ${route.path}`);
  for (const expected of [
    "exact /wallpaper-engine/we",
    "exact /wallpaper-engine/we/apply",
    "exact /wallpaper-engine/we/preview",
    "exact /wallpaper-engine/wwgl/scenes",
    "exact /wallpaper-engine/wwgl/manifest",
    "exact /wallpaper-engine/wwgl/entry",
    "exact /wallpaper-engine/fs",
    "exact /wallpaper-engine/media",
    "exact /wallpaper-engine/web/open",
    "exact /wallpaper-engine/web/props",
    "exact /wallpaper-engine/web-logs",
    "prefix /wallpaper-engine/web",
    "exact /wallpaper-engine/audio",
    "exact /wallpaper-engine/audio/loopback",
    "exact /wallpaper-engine/audio/spectrum",
    "exact /wallpaper-engine/audio/stream",
    "exact /wallpaper-engine/audio/stop",
    "exact /wallpaper-engine/elysia",
  ]) {
    assert.ok(paths.includes(expected), `missing route ${expected}`);
  }
  assert.ok(routes.every((route) => typeof route.resource === "function" || typeof route.handler === "function"));
  const custom = wallpaperHostRoutes({ basePath: "/liquid-glass/" });
  assert.equal(custom[0].path, "/liquid-glass/we");
  assert.equal(DEFAULT_BASE_PATH, "/wallpaper-engine");
});

test("elysia config normalizer reads namespaced and legacy configs without writing", () => {
  const namespaced = normalizeElysiaConfig({
    settingsVersion: 2,
    settings: { id: "123", blur: 12, pauseOnBlur: true, glassColor: { light: "#ffffff", dark: "#000000" }, hiddenIds: [1, 2, 3] },
  });
  assert.ok(namespaced);
  assert.equal(namespaced.wallpaperId, "123");
  const blur = namespaced.items.find((item) => item.key === "blur");
  assert.equal(blur.group, "look");
  assert.equal(blur.value, 12);
  const color = namespaced.items.find((item) => item.key === "glassColor");
  assert.equal(color.value, "#ffffff / #000000");
  const hidden = namespaced.items.find((item) => item.key === "hiddenIds");
  assert.equal(hidden.kind, "count");
  assert.equal(hidden.value, 3);

  const legacy = normalizeElysiaConfig({ blur: 4, scrim: 0.2 });
  assert.ok(legacy);
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.items.length, 2);
  assert.equal(normalizeElysiaConfig({ unrelated: true }), null);

  const candidates = elysiaConfigCandidates({ DSH_WE_DATA_DIR: "D:/we-data" });
  assert.ok(candidates.some((path) => path.replace(/\\/g, "/").endsWith("D:/we-data/config.json")));
});

test("web and media helpers share the same MIME/kind rules", () => {
  assert.equal(kindOf("loop.MP4"), "video");
  assert.equal(kindOf("anim.gif"), "animation");
  assert.equal(kindOf("still.webp"), "image");
  assert.equal(mimeOf(null, "x.webm"), "video/webm");
  assert.equal(mimeOf(null, "x.heic"), "image/heic");
});
