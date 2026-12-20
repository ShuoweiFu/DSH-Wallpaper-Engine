# 与 elysia395/dsh-wallpaper-engine 的区别

本仓库（`ShuoweiFu/DSH-Wallpaper-Engine`）与 [elysia395/dsh-wallpaper-engine](https://github.com/elysia395/dsh-wallpaper-engine) 解决的是同一个大方向——把本机 Wallpaper Engine 壁纸带进 DeepSeek Harness 界面——但两者来源、形态与覆盖范围不同。下面的对比基于 DSH Theme Engine 源码与 elysia395 仓库公开 README/package 信息，不臆测未公开实现。

## 一句话总结

- **DSH-Wallpaper-Engine（本仓库）**：从 DSH Theme Engine 内置「壁纸中枢」提取出来的**可嵌入壁纸引擎核心**——Steam/WE 库桥、视频/网页/场景三类项目处理、WebWallGL 精简场景引擎、宿主路由与独立示例宿主。它不包含完整 DSH 插件壳，也不带外观/吉祥物等装饰系统。
- **elysia395/dsh-wallpaper-engine**：一个**独立、开箱即用的 DSH 壁纸插件**（MIT 许可），除 Scene / Web / Video 壁纸外，还整合了液态玻璃子包、字体/光标、吉祥物、会话头像、点击/拖尾特效、3D 视差、壁纸库筛选/隐藏/轮播、外观预设导入导出等整套体验。

## 对比表

| 维度 | DSH-Wallpaper-Engine（本仓库） | elysia395/dsh-wallpaper-engine |
| --- | --- | --- |
| 来源 | 提取自 `ShuoweiFu/DSH-Theme-Engine`（Apache-2.0）的壁纸中枢：`host/*.js`、`client/src/13-we.js`、`17–21-wwgl-*.js` | 独立开发并持续维护的完整 DSH 插件仓库（MIT） |
| 形态 / 分发 | 引擎核心库 + 路由表 + 示例宿主；未带 `cordis.patch.yml` 与 DSH 插件声明，需嵌入宿主或自行打包 | 完整 DSH 插件包，发布在 npm（`dsh-plugin-wallpaper-engine`）与 GitHub Releases，通过插件安装器直接安装 |
| 默认角色 | 被 DSH Theme Engine 等宿主作为壁纸中枢调用；也可独立挂到任意 `webServer.register` 兼容宿主 | 独立插件，直接在 DSH 的对话界面后渲染壁纸并接管外观 |
| 视频壁纸 | 从 `project.json` 解析媒体文件，HTTP Range 流式交给渲染端，不经过 WE 重播 | 浏览器直接播放视频，带转码、帧率上限与暂停控制 |
| 网页壁纸 | 宿主一次只镜像一个 workshop 文件夹到 opaque-origin iframe（不带 `allow-same-origin`）；注入内存存储垫片、错误转发、`project.json` 属性 schema 与 WE 属性/音频运行时 | 网页挂载、WE API 注入与沙箱隔离；效果取决于网页与浏览器能力 |
| 场景壁纸 | 内置 **WebWallGL 精简子集**：解析 `scene.pkg`（PKGV 表按条目读取 / 散装目录），解码 LZ4/TEX/DXT/JPEG，HLSL/Cg → GLSL ES 3.00 翻译，CPU 粒子近似，WebGL2 渲染 + MSAA；**不保证** puppet/骨骼模型、完整 SceneScript 生命周期与全部效果语义，不支持的项记录到 `unsupported` 后跳过 | 内置 WebWallGL 实时渲染；README 明确支持 Scene 类型且不要求 WE 后台运行，并提供失败时的降级链回退 |
| 是否依赖 WE 进程 | 扫描库与读配置只读磁盘；切回 WE 播放时通过 `wallpaper64.exe -control openWallpaper` 让正在运行的 WE 切换；视频与 WebWallGL 场景不需要 WE 重播 | 支持库扫描、自定义图片/视频上传与 WE 项目目录；场景 / 网页在 DSH 内实时渲染，不需要 WE 在后台运行 |
| 玻璃 / 外观 | **不做**外观系统：玻璃渲染、墨色 token、FSR1/SSAA 等由宿主（如 DSH Theme Engine / liquid-glass-js）负责；本仓库只提供壁纸贴图/画布 | 自带液态玻璃：设置窗、对话区与侧栏玻璃，配色、透明度、模糊、边框、字体可调；液态玻璃是独立子包 `wallpaper-engine-glass`，可单独停用 |
| 额外装饰与互动 | 无 | 吉祥物、会话头像、点击 / 拖尾特效、3D 视差、可选桌宠联动（dsh-pet-dshwe）、自定义字体与光标 |
| 壁纸库管理 | 库状态、缩略图网格数据、搜索/类型筛选所需字段、当前壁纸、本地文件浏览器、预览图与切换 | 壁纸库筛选、隐藏/恢复、自动轮播、外观预设整套导入导出、本地图片/视频上传 |
| 预设 | 宿主层不存预设；DSH Theme Engine 面板提供最多 24 条参数预设（仅 `wp` 参数，不含壁纸） | 外观预设整套导入导出 |
| 音频 | 音频 loopback（Electron `getDisplayMedia` 应答）+ WASAPI 128-bin 频谱推送，供音频响应型网页壁纸使用 | 插件内含音频相关运行时（见其 README） |
| 与 DSH Theme Engine 的关系 | 本仓库就是 Theme Engine 壁纸中枢的提取版；Theme Engine 继续保留原实现与「elysia395 兼容」只读页签 | Theme Engine 检测到 elysia395 插件在场时，把「elysia395 壁纸引擎兼容」作为互斥背景模块展示，并**只读**其 `config.json` 做分组展示，不导入其模块、不写入任何配置 |
| 与 elysia395 的关系 | `host/elysia-compat.js` 仅做只读检测与配置快照；两个项目无代码依赖 | 独立项目，不依赖 DSH Theme Engine 或本仓库 |
| 许可 | Apache-2.0 | MIT |

## 明确不做的部分（本仓库）

- 打包 `bin/lg-capture.exe`（Windows Graphics Capture 实时捕获，复制自 DSH 插件并扩展了目标窗口接口）并新增 `/capture/state`、`/capture/frame.jpg`、`/capture/stop` 路由：支持 `?target=foreground|auto|dsh|title:...|class:...|hwnd:...`，合成桌面 + 锚点窗口（默认当前前台窗口，即浏览器）下方所有可见普通窗口，供 liquid-glass-js 演示站透出窗口下层内容；不打包 `bin/lg-audio.exe`，音频频谱助手缺失时优雅降级。DSH 插件里把壁纸中枢与抓屏合成为 `/liquid-glass/wallpaper` 的路由仍不在本仓库。
- 不包含 DSH 设置页 React UI（`13-we.js` 的库网格/属性面板逻辑仍保留在 DSH Theme Engine，本仓库提供其调用的宿主路由与 `src/client/we-client.js` 客户端封装）。
- 不试图替代 elysia395 的完整插件体验；如果你的需求是一键安装、带玻璃与吉祥物的完整 DSH 壁纸插件，elysia395/dsh-wallpaper-engine 是更直接的选择；如果你需要一个可嵌入、可审计、与 Theme Engine 同源的壁纸引擎核心，用本仓库。
