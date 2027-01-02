# Arknights Dynamic L2D — 仓库规则与工作指南

从 [`arkpedia/arkpedia-l2d-assets`](https://github.com/arkpedia/arkpedia-l2d-assets) 与鹰角官方 CDN 导出、补全《明日方舟》动态立绘（Spine 3.8 + Unity 特效层 / 3D 蒙皮网格 / 粒子系统 + 干员语音与大厅字幕），并打包为本地浏览器或 Wallpaper Engine 离线互动壁纸。

《黍 · 源远流长》（`wallpaper-engine/char_2025_shu_nlc_1/`）与《阿米娅 · 于万千宇宙之中（骑乘）》（`wallpaper-engine/char_1001_amiya2_sale_16/`）作为完整发布版示例随仓库归档。

---

## 1. 全仓库通用原则

- **源码归档**：Git 仅跟踪源码、规范文档、索引数据及发布版示例；其余 `assets/`、`videos/`、本地成品工程与临时文件留在本地。按 Spine Runtimes 许可自行准备 `vendor/spine-3.8/spine-webgl.js`（未提供时打包脚本会复用示例内置版本）。
- **发布仓库定位与验证边界**：本仓库面向用户直接发布使用（Release），**不存放对仓库既有工具链代码的单元测试或回归测试**。验收仅针对**本次新生成的交付物（壁纸/视频）及新增或改动的专属代码**，不对未改动的既有代码重复测试；临时验收脚本与截图不得提交进仓库。
- **许可边界**：仅参考 `arkpedia/arkpedia-l2d-assets`（MIT）的数据规范；**严禁复制**无开源许可仓库（如 `arkpedia/arkpedia`）或 GPL 仓库（如 `Halyul/aklive2d`）的源码，所有渲染器与交互代码须独立实现。
- **工程保护**：未得到明确要求时，**不得覆盖** `wallpaper-engine/` 下已有成品工程；新特性或试验版必须使用 `--out <新目录> --title "<新标题>"` 独立导出。
- **未实现特性优先补全**：从第三方规范或官方 CDN 抓取下来的数据中，若存在当前渲染器尚未实现或被跳过的字段/模块/着色器/特效（例如 `trail`、`trail.color`、特殊 Shader 等），**优先在渲染器中实现对齐**，而不是静默忽略或不做处理。
- **干员编号查询铁律**：用户仅提供中文名、英文名/代号或时装名时，**禁止凭记忆猜测 `charId`/`skinId` 或盲目联网搜索**，必须先查离线索引：
  ```bash
  node scripts/lookup-operator.mjs [--json] "<干员名|英文名|时装名|ID>"
  ```
  仅在索引未命中或怀疑上游新增实装时执行 `node scripts/lookup-operator.mjs --refresh` 后再查。
- **运行环境与卫生**：
  - Node.js 负责索引查询、模型导出、本地预览、Wallpaper Engine 打包与 Playwright（SwiftShader WebGL2）验收；
  - Python `.venv`（`.venv/bin/python`，含 `UnityPy`、`lz4`、`Pillow`、`imageio-ffmpeg`）负责官方 CDN `.ab` 解包与语音转码；
  - 使用 `npm run serve` 预览调参后**及时关闭预览进程**。

---

## 2. 新壁纸标准流程（6 阶段速览）

1. **查号与导出基础立绘**：`node scripts/lookup-operator.mjs "<名称>"` → `node scripts/export-model.mjs <skinId|时装名>`（或 `--char <干员名>`）。
2. **排查并补全缺失素材（按需）**：核对官方立绘与 `assets/<slug>/layers.json` 的 `omitted` 字段；若有缺失，按 [docs/cdn-unpacking.md](docs/cdn-unpacking.md) 解包补全。
3. **提取语音与台词字幕（按需）**：`.venv/bin/python scripts/extract-voices.py <slug>`。
4. **配置 16:10 取景与虚化补边背景**：用 `npm run capture-prts -- <干员名或立绘 slug> [...]` 批量准备 PRTS 取景参考，具体步骤见 [PRTS 参考截图操作](docs/wallpaper-spec.md#31-prts-参考截图操作)。按同一文档的取景规则判断构图，在独立的 `presets/<slug>.json` 中配置镜头/动作，并按默认流程基于最终 `Idle` 帧生成 `assets/<slug>/wallpaper/backdrop.webp`（`640×400` 低对比度高斯模糊 WebP，作为 WebGL 透明清屏后的全屏补边底图）。
5. **打包壁纸工程（与可选视频）**：`node scripts/export-wallpaper.mjs <slug> [--out <dir> --title "<title>"]`；视频版用 `node scripts/export-video.mjs <slug>`。
6. **交付物验收**：按 [docs/verification.md](docs/verification.md) 完成本次交付物及新增代码的合规与功能验证。

---

## 3. 专题文档（按需阅读）

| 文档 | 何时阅读 |
| --- | --- |
| [docs/wallpaper-spec.md](docs/wallpaper-spec.md) | 制作新壁纸、查询/导出细节、配置 16:10 取景与补边、接入语音与大厅字幕、调整动作/入场交互或导出工程/视频时 |
| [docs/cdn-unpacking.md](docs/cdn-unpacking.md) | `layers.json` 存在 `omitted` 缺失元素，需从官方 CDN 解包 `.dat`/`.ab`（`LZ4AK`）、提取 3D `SkinnedMeshRenderer` 或维护渲染层时 |
| [docs/verification.md](docs/verification.md) | 完成新壁纸或新增专属代码后，执行合规验证、功能验证与 Playwright `file://` 实测验收时 |

---

## 4. 目录速查

- `docs/`：专题规范与技术手册（按上表按需查阅）
- `data/operator-index.json`：离线干员编号、升变/异格与动态立绘索引（`npm run update-index` 刷新）
- `presets/`：每张壁纸独立的 `presets/<slug>.json` 配置（标题、背景色、镜头、可选动作）
- `scripts/`：`lookup-operator.mjs`（查号）、`export-model.mjs`（导立绘）、`extract-shu-waterwheel.py`（CDN 3D 解包示例）、`extract-voices.py`（提语音字幕）、`export-wallpaper.mjs`（打壁纸包）、`export-video.mjs`（导视频）、`serve.mjs`（本地预览）
- `web/`：独立实现的 WebGL 渲染引擎（`engine` / `shaderManager` / `layer` / `skinned` / `particle` / `voiceManager`）与预览页
- `wallpaper-engine/`：成品 Wallpaper Engine 工程（仓库仅跟踪两个发布示例）
- `assets/`、`videos/`、`vendor/spine-3.8/`：本地工作素材、导出视频与 Spine 运行时（不入库）
