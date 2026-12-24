# DSH Wallpaper Engine

**从 [DSH-Theme-Engine](https://github.com/ShuoweiFu/DSH-Theme-Engine) 提取出来的 Wallpaper Engine 壁纸引擎核心。**

把本机 Wallpaper Engine（Steam 创意工坊 app `431960`）的 **视频 / 网页 / 场景** 壁纸接进任意 Web 界面：Steam 库扫描、`scene.pkg` 按条目流式读取、WebWallGL 场景解码与 WebGL2 实时渲染、opaque-origin 网页壁纸沙箱、Range 媒体流、音频 loopback 与只读的 elysia395 兼容视图。

> 官网：<https://shuoweifu.github.io/dsh-wallpaper-engine/> · DSH Theme Engine 中的壁纸中枢实现提取为独立仓库，原仓库保持完整。
> 与 [elysia395/dsh-wallpaper-engine](https://github.com/elysia395/dsh-wallpaper-engine) 的区别见 [docs/DIFFERENCES.md](docs/DIFFERENCES.md) 与官网「对比 elysia395」页。

## 它能做什么

| 能力 | 说明 |
| --- | --- |
| **Steam / WE 库扫描** | 读注册表 `HKCU\Software\Valve\Steam` 的 `SteamPath`，合并各 Steam 库 `steamapps/libraryfolders.vdf` 的 `path`；扫描 `steamapps/workshop/content/431960/<id>/project.json`，提取标题、类型、主文件、预览图、标签；按 workshop id 与库路径去重，按标题排序。 |
| **当前壁纸与进程状态** | 解析 WE 安装目录 `config.json` 的 `selectedwallpapers`（首个可用显示器文件标记为当前壁纸），`tasklist` 检查 `wallpaper64.exe` / `wallpaper32.exe` / `steam.exe`。 |
| **三种项目类型分流** | **视频**：直接读 `project.json` 指向的媒体文件，通过 HTTP Range 流式交给渲染端，不经过 WE 重播。**网页**：宿主一次只镜像一个 workshop 文件夹，页面运行在无 `allow-same-origin` 的沙箱 iframe 里。**场景**：宿主按条目读取 `scene.pkg`（或散装场景目录），交给 WebWallGL 引擎实时渲染。 |
| **网页壁纸沙箱镜像** | 只读白名单扩展名、`realpath`/前缀检查防止路径穿越、每次只开放一个 workshop 文件夹、单文件 96 MB 上限；注入内存版 `localStorage` / `sessionStorage` 垫片与 WE 属性 / 音频运行时；把页面错误转发回宿主日志。 |
| **网页壁纸属性 schema** | 宿主从 `project.json` 的 `general.properties` 读取 `bool / slider / combo / color / text`，生成设置页 schema；属性值经 `postMessage` 调用页面自己的 `wallpaperPropertyListener.applyUserProperties`。 |
| **WebWallGL 场景引擎** | 宿主解析 `PKGV*` 包表（只读文件头与按条目定位读取，单条上限 512 MB、包表 64 MB，不整包载入）；客户端解码 LZ4 / `TEXV/TEXB`（DXT/RGBA/JPEG 等）、把 HLSL/Cg 风格着色器翻译为 GLSL ES 3.00、CPU 粒子系统、WebGL2 渲染与效果链、文本与 MSAA 多重采样解析。 |
| **媒体与本地文件** | 本地文件浏览器（从盘符根目录开始，每目录最多 400 个媒体文件）；视频 / 音频 / 动态图走 Range 206 流式响应（含后缀范围 `bytes=-N` 与越界 416）。 |
| **返回 WE 切换壁纸** | 通过 `wallpaper64.exe -control openWallpaper -file <project file>` 让正在运行的 WE 切换壁纸；文件路径只来自自身库扫描结果，不接受请求里的任意路径。 |
| **elysia395 兼容视图（只读）** | 检测同名/壁纸相关兄弟插件（profile manifest 与 `node_modules` 双路径），只读其 `config.json` 并归一化为分组快照；**从不写入** elysia 的任何文件，也不依赖它的内部模块。 |
| **音频 loopback 与 128 段频谱** | Electron 主进程 `setDisplayMediaRequestHandler` 将 `getDisplayMedia` 请求回答为系统 loopback（或屏幕源 + loopback 音频）；在插件宿主里通过 WASAPI 助手输出 128 bins，经 `text/event-stream` 推送。 |

## 音域回响适配（音频响应网页壁纸）

音域回响是带音频响应与自有明暗开关的网页壁纸（workshop id `3747222633`），完整链路在 `src/client/we-audio.js` 中提供：

1. **垫片**（`host/web-frame.js` 注入的 shim）提供 `wallpaperRegisterAudioListener(cb)` 与 WE 运行时占位；页面注册监听后向父页面发送 `{ __lg: "frame", kind: "audio" }`。
2. **父页面控制器** `createWebWallpaperBridge(iframe, { baseUrl, onState })` 收到请求后按优先级喂 **128 段频谱**（`postMessage({ __lg: "audio", bins })`）：
   - 宿主 loopback：探测 `/audio/spectrum` → 读取 `/audio/stream` SSE（宿主带 `lg-audio.exe` 时可用）；900 ms 内收不到帧自动放弃；
   - 浏览器 loopback：用户在页面手势中点击「启用系统音频」后调用 `getDisplayMedia({ video: true, audio: true })` + `AnalyserNode`（`fftSize = 256` → 128 bins，16 ms 推送）；
   - 两者都不可用时，垫片内置**合成频谱**持续驱动，壁纸不会停在静止帧。
3. **属性与明暗**：`postProps(props)` 把壁纸 `project.json` 的属性值送进 `applyUserProperties`；`detectYuyuScheme()` / `resolveWallpaperScheme({ id, props, previewLum, previous })` 读取它自带的 `light|day|bright` 布尔开关（无该属性时用预览亮度 0.42/0.5 迟滞），`paneModeForScheme()` 让玻璃跟随画面明暗，`inkForScheme()` 取反得到墨色。`YUYU_WALLPAPER_ID` 常量即 `3747222633`。

```js
import { createWebWallpaperBridge, resolveWallpaperScheme } from "./src/client/we-audio.js";

const bridge = createWebWallpaperBridge(iframe, {
  baseUrl: "http://127.0.0.1:18787/wallpaper-engine",
  onState: (s) => console.log("audio", s.state, s.detail)
});
bridge.postProps({ isLight: true });        // 壁纸自有属性
const scheme = resolveWallpaperScheme({ id: "3747222633", props: { isLight: true } });
await bridge.startAudio();                  // 从用户点击调用，可弹出系统音频授权
```

在线演示 `https://shuoweifu.github.io/dsh-wallpaper-engine/#/demo` 已按上述逻辑实现：网页壁纸选中后显示自有属性面板与「启用系统音频」按钮，未授权时使用合成谱。

## 目录结构

```text
src/
├─ host/
│  ├─ wallpaper-engine.js   Steam 库 / WE 配置扫描、项目解析、apply、媒体与目录浏览、elysia 检测
│  ├─ wallpaper.js          detectWallpaper、MIME/kind 嗅探、readWallpaperEngine、Range streamFile
│  ├─ web-frame.js          网页壁纸镜像：openWebRoot / serveWebFile / webProperties / webLogs + 注入垫片
│  ├─ webwallgl.js          场景包表解析：wwglScenes / wwglManifest / wwglEntry / wwglEntryRange
│  ├─ elysia-compat.js      只读 elysia395 配置快照与分组归一化
│  ├─ audio.js              Electron loopback + 128-bin 频谱推送（lg-audio.exe 为可选外部助手）
│  ├─ routes.js             壁纸宿主路由表 wallpaperHostRoutes() / registerWallpaperHost()
│  ├─ capture.js            WGC 实时捕获 helper（lg-capture.exe --serve，复制自 DSH host/helper.js）
│  └─ paths.js / scripts.js 缓存路径与 PowerShell 回退脚本
│  ├─ run.js / scripts.js / paths.js   进程与系统探测辅助（从 Theme Engine 原样提取）
├─ client/
│  ├─ wwgl-codec.js         LZ4、WE TEX 容器、DXT/图像解码
│  ├─ wwgl-shader.js        HLSL/Cg → GLSL ES 3.00 翻译与支持库
│  ├─ wwgl-scene.js         scene.json 加载、资源依赖、SceneScript 求值、包访问
│  ├─ wwgl-particle.js      粒子系统 CPU 模拟（sprite / spritetrail / rope 近似）
│  ├─ wwgl-render.js        WebGL2 渲染、效果链、纹理、文本、相机与 MSAA
│  ├─ wwgl-player.js        Player 生命周期、尺寸/质量调度、指针与音频钩子
│  ├─ we-audio.js          音域回响音频桥（128 bins / getDisplayMedia / 属性与明暗方案）
│  └─ we-client.js          宿主路由的轻量 fetch 客户端
examples/
└─ server.mjs               独立 Node 宿主示例（实现与 DSH webServer 相同的 register 契约）
bin/lg-capture.exe          WGC（Windows Graphics Capture）捕获器（与 DSH 插件同一份二进制）
tools/capture/lg-capture.cpp 捕获器源码（完整协议与构建参数见文件头注释）
tests/                      node:test 单元测试（库解析 / 着色器翻译 / 包读取 / 路由 / elysia 归一化）
docs/
└─ DIFFERENCES.md           与 elysia395/dsh-wallpaper-engine 的详细区别
```

## 快速开始

要求 **Node.js ≥ 20**。库本身零 npm 依赖；扫描 Steam / Wallpaper Engine 需要本机装有 Steam + Wallpaper Engine（Windows）。

### 1. 作为库引入（Node 宿主 / DSH 插件）

```js
import { registerWallpaperHost } from "./src/host/routes.js";

// DSH 插件里：ctx.webServer 提供 register({ kind, path, resource | handler })
const dispose = registerWallpaperHost(ctx.webServer, {
  basePath: "/liquid-glass" // 默认 /wallpaper-engine；DSH Theme Engine 用 /liquid-glass
});
// 插件卸载时调用 dispose()
```

也可以直接调用模块：

```js
import { weState, applyWeWallpaper, scanLibrary, steamRoots } from "./src/host/wallpaper-engine.js";

const state = await weState();
console.log(state.installed, state.current?.title, state.items.length);
```

### 浏览器直连本地宿主（CORS）

所有路由都返回 `Access-Control-Allow-Origin: *` 并应答 `OPTIONS` 预检（`POST /we/apply` 为 JSON body）。因此像 <https://shuoweifu.github.io/dsh-wallpaper-engine/#/demo> 这样的 HTTPS 页面可以直接请求 `http://127.0.0.1:18787/wallpaper-engine`：浏览器把回环地址视为潜在可信来源，允许从 HTTPS 页面访问 localhost，但需要宿主显式给出 CORS 头。

```bash
cd DSH-Wallpaper-Engine
npm run host     # http://127.0.0.1:18787/wallpaper-engine
# 然后在 demo 的「连接本机 Wallpaper Engine」里保持默认地址并点连接
```

### 2. 独立宿主示例

```bash
npm run host          # node examples/server.mjs → http://127.0.0.1:18787/wallpaper-engine
curl http://127.0.0.1:18787/wallpaper-engine/we
```

### 3. 浏览器端 WebWallGL

按顺序加载脚本（IIFE，挂载到 `window.__DSH_WWGL`）：

```html
<script src="./src/client/wwgl-codec.js"></script>
<script src="./src/client/wwgl-shader.js"></script>
<script src="./src/client/wwgl-scene.js"></script>
<script src="./src/client/wwgl-particle.js"></script>
<script src="./src/client/wwgl-render.js"></script>
<script src="./src/client/wwgl-player.js"></script>
<script>
  const player = new window.__DSH_WWGL.Player(container, { apiBase: "/wallpaper-engine" });
  await player.load(sceneId); // 场景 id 来自 /wwgl/scenes
</script>
```

宿主路由默认前缀 `/wallpaper-engine`；接入 DSH Theme Engine 时传 `basePath: "/liquid-glass"` 并把 `apiBase` 设为 `/liquid-glass`。

## 宿主路由

由 `src/host/routes.js` 导出，所有查询参数与响应形状与 DSH Theme Engine 提取前保持一致。

| 路由 | 方法 | 作用 |
| --- | --- | --- |
| `${base}/we` | GET | 库状态：`installed`、`installRoot`、`roots`、`running`、`steamRunning`、`current`、`items`、`monitors`、`recent`；`?force=1` 跳过 20 s 缓存 |
| `${base}/we/apply` | POST `{ id }` | 调用 `wallpaper64.exe -control openWallpaper -file <filePath>` 让 WE 切换壁纸 |
| `${base}/we/preview?id=` | GET | 项目预览图 / 动态图（Range 支持） |
| `${base}/elysia` | GET | 只读 elysia395 检测结果与配置快照 |
| `${base}/wwgl/scenes` | GET | 库里可交给 WebWallGL 的场景项目列表；`?force=1` |
| `${base}/wwgl/manifest?id=` | GET | `scene.json` + 包条目表（名称、大小、MIME） |
| `${base}/wwgl/entry?id=&path=` | GET | 单个包条目；支持 `offset` / `length` 局部读取 |
| `${base}/fs?path=` | GET | 媒体文件浏览器；空路径返回盘符根 |
| `${base}/media?path=` | GET | 播放/下载本地媒体文件（视频、音频、动态图 Range 流） |
| `${base}/web/open?dir=` | GET | 打开并镜像一个 workshop 网页壁纸文件夹（必须在 Steam 库内且含 `index.html`） |
| `${base}/web/props?dir=` | GET | 读取网页壁纸 `project.json` 的属性 schema |
| `${base}/web-logs` | GET | 沙箱页面转发回来的日志 |
| `${base}/web/...` | GET | 镜像目录的静态资源（HTML 注入垫片；越界返回 403） |
| `${base}/audio/loopback` | GET | 安装 Electron `getDisplayMedia` → 系统 loopback 应答 |
| `${base}/audio` | GET | loopback 状态 + 宿主环境信息 |
| `${base}/audio/spectrum` | GET | 启动 128-bin 频谱助手并返回状态 |
| `${base}/audio/stream` | GET (SSE) | 推送 128 段频谱帧（空闲时发 `event: idle` 心跳） |
| `${base}/audio/stop` | GET | 停止频谱助手 |
| `${base}/capture/state?target=` | GET | 启动 / 查询 WGC 实时桌面捕获流（`lg-capture.exe --serve`，默认 8 fps），返回流状态、帧尺寸、引擎与 target。`target` 指定「往哪个窗口下面看」：`foreground`（默认，当前前台窗口，例如显示页面的浏览器）、`auto`（前台 → DeepSeek Harness → 最大窗口）、`dsh`、`hwnd:0x...`、`title:标题子串`、`class:类名` |
| `${base}/capture/frame.jpg?behind=1&target=` | GET | 最新一帧 WGC 合成 JPEG：桌面 + 位于锚点窗口下方（Z 序更低）的所有可见普通窗口，`Cache-Control: no-store` |
| `${base}/capture/stop` | GET | 停止 WGC 捕获流 |

> `/capture/*` 提供 Windows Graphics Capture 实时帧（`host/helper.js` 与 `lg-capture.cpp` 复制自 DSH-Theme-Engine，并在 `lg-capture.cpp` 上扩展了目标窗口接口：`target` 命令 / 查询参数，合成锚点窗口下方所有可见普通窗口而不再要求与锚点重叠；流协议版本 `wgc-3`）。供 liquid-glass-js 等页面把本机桌面与后面的其他窗口透出为玻璃背景；仅 Windows 可用，失败时 `/capture/state` 会返回 `streamOk:false` 与错误原因。DSH 插件里把壁纸中枢与抓屏合成为 `/liquid-glass/wallpaper` 的路由仍留在 DSH Theme Engine；`src/host/wallpaper.js` 保留了它用到的 `detectWallpaper` / `readWallpaperEngine` / `streamFile` / `mimeOf` 辅助函数。

## 三种壁纸的处理方式

| 类型 | 处理 |
| --- | --- |
| **视频** | 从 `project.json` 解析媒体文件，`streamFile()` 支持 `Range` 与 `206 Partial Content`，渲染端可直接 seek 到任意帧；不经过 Wallpaper Engine 进程。 |
| **网页** | `openWebRoot(dir)` 校验路径位于 Steam 库 workshop 目录且含 `index.html` 后开始镜像；`serveWebFile()` 只读提供白名单 MIME（未知类型以 `application/octet-stream` + `nosniff` 返回），HTML 会注入内存存储垫片、错误转发与 WE 属性/音频运行时垫片。 |
| **场景** | `wwglManifest(id)` 返回 `scene.json` 与条目表，`wwglEntry()` 按条目读取；客户端 WebWallGL 解码纹理、翻译着色器、建立场景图、模拟粒子并在 WebGL2 中渲染。散装场景目录（`scene.json` 而非 `scene.pkg`）走同一张表，并用 `realpath` 限制在项目根目录内。 |

**WebWallGL 是精简子集**，目标是常见场景壁纸：常见图像层、文本、粒子、常用材质与效果链。puppet / 骨骼模型、完整 SceneScript 生命周期与全部效果语义不保证；不支持的图层 / 着色器会在构建场景时记录到 `unsupported` 列表并跳过，而不是静默产生错误画面。场景脚本在页面环境运行，不是安全沙箱。

## 属性面板与预设语义

壁纸属性表（与 Wallpaper Engine 右侧属性栏对齐，由渲染端消费）：

| 项 | 取值 | 作用 |
| --- | --- | --- |
| 对齐方式 `fit` | 覆盖 cover / 包含 contain / 拉伸 stretch / 逐像素 pixel | 壁纸铺满方式；逐像素只放大不插值 |
| 位置 `panX` / `panY` | 0–100 | 任意对齐方式下平移，50/50 居中 |
| 翻转 `flipX` / `flipY` | 开 / 关 | 水平、垂直镜像 |
| 播放速度 `rate` | 0.25–2.00× | 视频与动态图倍率 |
| 音量 `volume` | 0–1 | 壁纸自带音轨 |
| 静音 `muted` | 开 / 关 | 只切 `muted`，不重新加载视频 |
| 恢复默认 | — | 全部拉回初始值 |

预设：最多 24 条；导入既接受 `{ "wp": { ... } }` 也接受直接参数对象；只保存参数，不包含壁纸文件。

## 测试

```bash
npm test     # 13 项 node:test 单元测试
npm run check
```

覆盖：MIME / kind 嗅探；LZ4 字面量帧；`TEXV/TEXB` 原始 RGBA mip 解析；HLSL `mul` 矩阵语义与 shader 翻译；相机层覆盖与确定性 shake；场景 preflight 的 unsupported 报告（camera path / bloom）；粒子数量裁剪与不支持的 operator / renderer 报告；纹理超限降采样调用参数；WebGL2 MSAA renderbuffer + blit 解析；壁纸路由表；elysia 配置归一化（命名空间与旧版根对象）。

## 与 elysia395/dsh-wallpaper-engine 的关系

- **来源不同**：本仓库从 DSH Theme Engine 的内置壁纸中枢（`host/*.js`、`client/src/13-we.js`、`17-20-wwgl-*.js`）提取；[elysia395/dsh-wallpaper-engine](https://github.com/elysia395/dsh-wallpaper-engine) 是一个独立的完整 DSH 壁纸插件（MIT 许可），提供 Scene / Web / Video 实时渲染、玻璃子包、吉祥物、头像、特效、3D 视差、壁纸库筛选 / 隐藏 / 轮播、预设导入导出等。
- **形态不同**：DSH Wallpaper Engine 目前是**可嵌入的壁纸引擎核心**（宿主模块 + 路由表 + 客户端 WebWallGL + 示例宿主），不包含完整 DSH 插件壳与外观系统；elysia395 的仓库是开箱即用的 DSH 插件。
- **共存关系**：DSH Theme Engine 会把 elysia395 插件视为互斥的背景模块，并只读取其配置做兼容展示；本仓库的 `elysia-compat.js` 与其他模块都不会写入 elysia 的任何文件。

完整的逐项对比（定位、安装方式、功能矩阵、场景渲染、玻璃/外观、兼容策略、许可）见 [docs/DIFFERENCES.md](docs/DIFFERENCES.md)。

## 提取映射（与 DSH-Theme-Engine 源码对应）

| 本仓库 | DSH-Theme-Engine |
| --- | --- |
| `src/host/wallpaper-engine.js` | `host/wallpaper-engine.js` |
| `src/host/wallpaper.js` | `host/wallpaper.js` |
| `src/host/web-frame.js` | `host/web-frame.js`（默认前缀提示改为 `/wallpaper-engine`） |
| `src/host/webwallgl.js` | `host/webwallgl.js` |
| `src/host/elysia-compat.js` | `host/elysia-compat.js` |
| `src/host/audio.js` | `host/audio.js` |
| `src/host/capture.js` + `bin/lg-capture.exe` + `tools/capture/lg-capture.cpp` | `host/helper.js`、`host/paths.js`、`bin/lg-capture.exe`、`tools/capture/lg-capture.cpp`（扩展：`target` 目标窗口接口 + 合成锚点下方全部窗口；`bin/lg-capture.exe` 用 `clang++ -static` 从扩展后的源码重新编译） |
| `src/host/run.js` / `scripts.js` / `paths.js` | `host/run.js` / `scripts.js` / `paths.js` |
| `src/host/routes.js` | `index.js` 中 `/liquid-glass/we*`、`/wwgl/*`、`/fs`、`/media`、`/web*`、`/audio*` 路由块（Fetch 风格路由表 + POST 处理器） |
| `src/client/wwgl-codec.js` | `client/src/17-wwgl-codec.js` |
| `src/client/wwgl-shader.js` | `client/src/18-wwgl-shader.js` |
| `src/client/wwgl-scene.js` | `client/src/19-wwgl-scene.js`（默认 `baseUrl` 改为 `/wallpaper-engine`） |
| `src/client/wwgl-particle.js` | `client/src/20-wwgl-particle.js` |
| `src/client/wwgl-render.js` | `client/src/20-wwgl-render.js` |
| `src/client/wwgl-player.js` | `client/src/21-wwgl-player.js`（默认 `apiBase` 改为 `/wallpaper-engine`） |
| `src/client/we-client.js` | 新：封装 `13-we.js` 调用的宿主路由 |
| `examples/server.mjs` | 新：独立 Node 宿主示例 |

## 已知边界

- 库扫描、`config.json` 解析与 `wallpaper64.exe` 切换依赖 Windows + 已安装 Wallpaper Engine；没有 Steam / WE 时所有探测返回空数据而不是抛出。
- `audio.js` 的 128-bin 频谱路径需要 DSH 侧打包的 `bin/lg-audio.exe`（本仓库未包含该二进制）；缺失时 `/audio/spectrum` 返回错误状态，Electron loopback 路径仍可用（当宿主进程能加载 Electron 时）。
- `/capture/*` 的 WGC 捕获器 `bin/lg-capture.exe` 已随仓库提供，但仅支持 Windows 10 1903+ 且需要宿主进程运行在用户桌面会话中；首次捕获会短暂建立 WGC 会话。
- 本仓库未包含 DSH 插件声明文件（`cordis.patch.yml`、`package.json` 的 `dsh` 字段）与完整设置 UI；它提供的是引擎核心与路由，可嵌入 DSH Theme Engine 或你自己的插件。
- WebWallGL 场景脚本不是安全沙箱，只应加载来自可信 workshop 场景的内容。

## 许可

[Apache-2.0](LICENSE)。提取来源与第三方说明见 [NOTICE](NOTICE)。
