import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, "..", "src", "client");

// The engine ships as browser IIFEs. They only touch `window.__DSH_WWGL`, so a
// tiny window shim is enough to exercise the parsers and math in Node.
function load(files) {
  const source = files.map((name) => readFileSync(join(srcDir, name), "utf8")).join("\n");
  const window = {};
  const fn = new Function("window", "console", source + "\nreturn window.__DSH_WWGL;");
  return fn(window, console);
}

const codec = load(["wwgl-codec.js"]);
const shader = load(["wwgl-shader.js"]);
const scene = load(["wwgl-scene.js"]);
const particle = load(["wwgl-particle.js"]);
const renderer = load(["wwgl-render.js"]);

test("LZ4 literal frames decode to the requested size", () => {
  const out = codec.lz4(new Uint8Array([0x40, 1, 2, 3, 4]), 4);
  assert.deepEqual(Array.from(out), [1, 2, 3, 4]);
  assert.throws(() => codec.lz4(new Uint8Array([0x40, 1]), 4), /out of bounds/);
});

test("TEXV0005/TEXB0001 raw RGBA mip parses", () => {
  const bytes = new Uint8Array(75 + 16);
  const put = (offset, text) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
  };
  const i32 = (offset, value) => {
    bytes[offset] = value & 255;
    bytes[offset + 1] = (value >>> 8) & 255;
    bytes[offset + 2] = (value >>> 16) & 255;
    bytes[offset + 3] = (value >>> 24) & 255;
  };
  put(0, "TEXV0005");
  put(9, "TEXI0001");
  i32(18, 0); // RGBA8
  i32(26, 2);
  i32(30, 2);
  i32(34, 2);
  i32(38, 2);
  put(46, "TEXB");
  put(50, "0001");
  i32(55, 0);
  i32(59, 0);
  i32(63, 2);
  i32(67, 2);
  i32(71, 16);
  for (let i = 0; i < 16; i++) bytes[75 + i] = i * 16;

  const tex = codec.parseTex(bytes);
  assert.equal(tex.format, "rgba");
  assert.equal(tex.width, 2);
  assert.equal(tex.height, 2);
  assert.equal(tex.mips.length, 1);
  assert.equal(tex.mips[0].storedSize, 16);
  assert.deepEqual(Array.from(tex.mips[0].data), Array.from(bytes.subarray(75)));
});

test("HLSL mul keeps column-vector matrix semantics", () => {
  const out = shader.translateShader(
    '#include "common.h"\nvoid main() { gl_Position = mul(vec4(a_Position, 1.0), g_ModelViewProjectionMatrix); }',
    "vertex",
    {},
    { combos: {}, uniforms: {} }
  );
  assert.match(out, /#define mul\(a,b\) \(\(b\) \* \(a\)\)/);
  assert.doesNotMatch(out, /#include/);
  assert.match(out, /CAST3X3/);
});

test("camera layer overrides centre/zoom and shake is deterministic", () => {
  const base = {
    width: 1920,
    height: 1080,
    zoom: 1.5,
    camera: { center: "0 0 0" },
    cameraLayer: { origin: [100, 50, 0], zoom: 2, scripted: Object.create(null) },
    general: {
      orthogonalprojection: { width: 1920, height: 1080 },
      camerashake: false
    }
  };
  const fake = { cameraShakeTime: 0, cameraShakeOffset: [0, 0], updateScriptedFields() {} };
  const camera = renderer.Renderer.prototype.updateCamera.call(fake, base, 1 / 60);
  assert.deepEqual(camera, [100, 50, 3]);

  const shaken = Object.assign({}, base, {
    general: Object.assign({}, base.general, {
      camerashake: true,
      camerashakeamplitude: 0.5,
      camerashakespeed: 3,
      camerashakeroughness: 1
    })
  });
  const one = renderer.Renderer.prototype.updateCamera.call(fake, shaken, 1 / 60);
  const two = renderer.Renderer.prototype.updateCamera.call(fake, shaken, 0);
  assert.notDeepEqual(one, [100, 50, 3]);
  assert.deepEqual(one, two);
  assert.equal(fake.cameraShakeTime > 0, true);
});

test("scene build exposes camera path/bloom as unsupported preflight", async () => {
  const built = await scene.buildScene({
    title: "test",
    scene: {
      general: {
        orthogonalprojection: { width: 1920, height: 1080 },
        bloom: true
      },
      camera: { center: "0 0 0" },
      objects: [
        { id: 1, name: "camera", camera: "default", origin: "10 20 0", zoom: 2, path: "scripts/cam.json", fov: 50 }
      ]
    }
  });
  assert.equal(built.cameraLayer.id, 1);
  assert.equal(built.cameraLayer.cameraPath, "scripts/cam.json");
  assert.equal(built.cameraLayer.fov, 50);
  assert.equal(built.perspective, false);
  assert.equal(built.unsupported.some((item) => /camera path/.test(item.message)), true);
  assert.equal(built.unsupported.some((item) => /bloom/.test(item.message)), true);
});

test("particle preflight reports clipped counts and unsupported operators", () => {
  const system = new particle.ParticleSystem({
    json: {
      maxcount: 9999,
      starttime: 1,
      emitter: [],
      initializer: [],
      operator: [{ name: "remapvalue" }],
      renderer: [{ name: "spritetrail", maxlength: 2 }]
    }
  });
  assert.equal(system.maxCount, 4000);
  assert.equal(system.unsupported.some((item) => /maxcount 9999/.test(item)), true);
  assert.equal(system.unsupported.some((item) => /operator remapvalue/.test(item)), true);
  assert.equal(system.unsupported.some((item) => /spritetrail/.test(item)), true);
});

test("oversized decoded textures are downscaled before upload", async () => {
  const calls = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  globalThis.createImageBitmap = async (source, options) => {
    calls.push(options || null);
    if (options) return { width: options.resizeWidth, height: options.resizeHeight, close() {} };
    return { width: 8192, height: 8192, close() {} };
  };
  try {
    const bitmap = await renderer.Renderer.prototype.createTextureBitmap.call(
      { maxTextureSide: 4096 },
      new Blob([new Uint8Array(4)])
    );
    assert.equal(bitmap.width, 4096);
    assert.equal(bitmap.height, 4096);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].resizeWidth, 4096);
  } finally {
    if (previous) Object.defineProperty(globalThis, "createImageBitmap", previous);
    else delete globalThis.createImageBitmap;
  }
});

test("WebGL2 MSAA uses multisampled renderbuffers and a blit resolve", () => {
  const renderSrc = readFileSync(join(srcDir, "wwgl-render.js"), "utf8");
  assert.match(renderSrc, /renderbufferStorageMultisample/);
  assert.match(renderSrc, /MAX_SAMPLES/);
  assert.match(renderSrc, /blitFramebuffer/);
  assert.match(renderSrc, /msaaRequested/);
  const playerSrc = readFileSync(join(srcDir, "wwgl-player.js"), "utf8");
  assert.match(playerSrc, /msaa:\s*1/);
});

