# DSH Wallpaper Engine

**Wallpaper Engine core extracted from [DSH-Theme-Engine](https://github.com/ShuoweiFu/DSH-Theme-Engine).**

Brings local Wallpaper Engine desktop wallpapers (Steam app `431960`) into any web UI: Steam / WE library scanning, **video / web / scene** project handling, a read-only `scene.pkg` reader, the WebWallGL WebGL2 scene subset, an opaque-origin web-wallpaper sandbox mirror, Range media streaming, audio loopback with 128-bin spectrum push, and a read-only elysia395 compatibility view.

- Site: <https://shuoweifu.github.io/dsh-wallpaper-engine/>
- Detailed comparison with [elysia395/dsh-wallpaper-engine](https://github.com/elysia395/dsh-wallpaper-engine): [docs/DIFFERENCES.md](docs/DIFFERENCES.md)

## Highlights

- **Library bridge** (`src/host/wallpaper-engine.js`): registry + `libraryfolders.vdf` Steam roots, `workshop/content/431960/*/project.json` scan, `config.json` selected wallpapers, process checks, dedupe and title sort, `applyWeWallpaper()` via `wallpaper64.exe -control openWallpaper`.
- **Web wallpaper sandbox** (`src/host/web-frame.js`): mirrors one workshop folder at a time, path containment, MIME allow-list, 96 MB cap, injects memory storage + WE property/audio runtime shims, forwards page errors.
- **WebWallGL subset** (`src/host/webwallgl.js`, `src/client/wwgl-*.js`): positional package-table reads, LZ4 / TEX / DXT / JPEG decode, HLSL/Cg → GLSL ES 3.00 translation, CPU particle simulation, WebGL2 effects/text/camera/MSAA, Player lifecycle and quality budget.
- **Routes** (`src/host/routes.js`): `wallpaperHostRoutes()` / `registerWallpaperHost(webServer, { basePath })`; a standalone Node host lives in `examples/server.mjs` (`npm run host`).
- **elysia395 compatibility** (`src/host/elysia-compat.js`): detects sibling wallpaper plugins and normalizes their `config.json` read-only; never writes to elysia's files.

## Quick start

```js
import { registerWallpaperHost } from "./src/host/routes.js";
const dispose = registerWallpaperHost(ctx.webServer, { basePath: "/wallpaper-engine" });
```

```bash
npm test        # 13 node:test unit tests
npm run host    # standalone host: http://127.0.0.1:18787/wallpaper-engine/we
```

## Relationship with elysia395/dsh-wallpaper-engine

This repository is a **composable engine core** extracted from DSH Theme Engine's built-in wallpaper hub (host modules, route table, WebWallGL client, example host). [elysia395/dsh-wallpaper-engine](https://github.com/elysia395/dsh-wallpaper-engine) (MIT) is a complete, ready-to-install DSH plugin with its own glass subpackage, mascots, avatars, effects, 3D parallax and preset system. The two are different lineages; DSH Theme Engine treats elysia's plugin as a mutually exclusive background module and only reads its configuration. See [docs/DIFFERENCES.md](docs/DIFFERENCES.md) for the full table.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
