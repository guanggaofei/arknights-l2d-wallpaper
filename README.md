# Arknights Dynamic L2D Wallpaper

将《明日方舟》动态立绘完整还原到浏览器与 **Wallpaper Engine** 的互动网页壁纸工具集。

不止渲染 Spine 3.8 骨骼，还独立实现了 Unity 网格/着色器特效层（流光、溶解、边缘光、色彩映射、3D 倾斜）、Unity 粒子系统、Unity 3D 蒙皮网格（如《黍 · 源远流长》身后的旋转水车），以及干员三语语音与《明日方舟》原生大厅风格左下角字幕。

> 仓库内置了 **2 套可直接使用的完整成品示例**：
> - **《黍 · 源远流长》**（`wallpaper-engine/char_2025_shu_nlc_1/`）：3D 旋转水车 + 标准点击互动/静置特殊动作 + 中文普通话/方言/日语配音与大厅字幕。
> - **《阿米娅 · 于万千宇宙之中（骑乘）》**（`wallpaper-engine/char_1001_amiya2_sale_16/`）：独立入场演出动画 + 入场音效（`entrance.mp3`）与入场语音同步 + 中/日双语配音与大厅字幕。
> - **《阿米娅 · 于万千宇宙之中（站姿）》**（`wallpaper-engine/char_1001_amiya2_sale_16^sp_dyn/`）：独有的官方语音↔动作编排（`CN_002`–`CN_009` → `line_1`–`line_8`）+ 独立轨道口型与离线包络驱动（详见下方专项说明）。

---

## 快速体验内置示例

克隆仓库后无需任何构建步骤，即可直接在 Wallpaper Engine 中使用内置示例壁纸：

1. 打开 **Wallpaper Engine**；
2. 点击左下角「**打开壁纸**」→「**从文件打开**」，选择任一示例入口：
   ```
   wallpaper-engine/char_2025_shu_nlc_1/index.html
   wallpaper-engine/char_1001_amiya2_sale_16/index.html
   ```
   或者将对应示例文件夹复制到 `Wallpaper Engine/projects/myprojects/` 目录中，即可在已安装列表里看到带动态预览图的完整项目。

---

## 主要功能

- **完整动态立绘还原**：Spine 3.8 骨骼动画 + Unity 网格与 Torappu 特效着色器 + Unity 粒子系统 + 3D `SkinnedMeshRenderer`（GPU 骨骼蒙皮与正交深度自遮挡）。
- **自然桌面交互**：
  - 默认无缝循环 `Idle`；
  - 左键点击桌面触发 `Interact` 动作与随机交谈语音（洗牌袋不连续重复）；
  - 静置约 `60s ± 15s` 自动播放 `Special` 动作，播放动作期间忽略重复点击；
  - 独立的闲置语音计时器（与 `Special` 初始相位错开，避免撞车）；
  - 支持带独立入场动画时装的入场语音，以及**生日 / 周年庆典**特定日期语音。
- **游戏大厅原生风格字幕**：左下角悬浮对话框（左上叠层标题标签 + 深色磨砂底板 + 右下倒三角，生日/周年自动切换金色高亮），播放时直接展示完整台词，支持点击穿透与实时开关。
- **零 CORS 离线运行**：打包后的 Wallpaper Engine 工程支持直接 `file://` 打开，音频文件独立按需懒加载，不拖慢启动速度。

---

## 从零制作其他角色壁纸

### 1. 环境准备

- **Node.js**（推荐 v20+）：下载基础动态立绘、本地预览、导出 Wallpaper Engine 工程与视频。
- **Python 3.10+**（可选，仅在需要从官方 CDN 补全 3D 网格、提取干员语音或导出 MP4 视频时需要）：
  ```bash
  python -m venv .venv
  # Linux / macOS
  .venv/bin/pip install -r requirements.txt
  # Windows
  .venv\Scripts\pip install -r requirements.txt
  ```
- 如需导出 MP4 视频，再安装 Node 开发依赖：`npm install`。

> 说明：如在 `vendor/spine-3.8/spine-webgl.js` 放置了你自行获取的 Spine 3.8 WebGL 运行时，脚本会优先使用它；否则会自动复用示例工程中的 `spine-webgl.js`。

### 2. 查询干员编号与下载基础动态立绘

不记得干员 ID（`char_xxxx_xxx`）时，可直接用干员中文名、英文名或时装名离线瞬时查询编号、升变/异格关联及可用动态立绘：

```bash
# 按中文名 / 英文名 / 时装名查询编号与全部动态立绘（支持 --json、--dyn-only）
node scripts/lookup-operator.mjs 黍
node scripts/lookup-operator.mjs 阿米娅
node scripts/lookup-operator.mjs 源远流长

# 如游戏更新了新干员/新动态时装，刷新本地索引 data/operator-index.json
npm run update-index
```

素材源来自 [`arkpedia/arkpedia-l2d-assets`](https://github.com/arkpedia/arkpedia-l2d-assets)（自动校验 SHA-256），导出命令同样支持中文名与 ID：

```bash
# 按中文名、时装名或 ID 搜索可用模型
node scripts/export-model.mjs --list 黍

# 导出单个动态时装（支持 skinId、slug 或精确时装名）
node scripts/export-model.mjs char_2025_shu@nlc#1
node scripts/export-model.mjs 源远流长

# 一键导出某位干员的全部动态时装（自动包含升变形态）
node scripts/export-model.mjs --char 黍
node scripts/export-model.mjs --char 阿米娅
```

### 3. （可选）从官方 CDN 补全 3D 素材与干员语音

```bash
# 示例：从官方 CDN 解包并补全《黍 · 源远流长》缺失的 3D 旋转水车
.venv/bin/python scripts/extract-shu-waterwheel.py

# 为任意已导出模型提取交谈/闲置/问候/新年/生日/周年语音（自动检测普通话、日语、英语、韩语及方言/西语/意语/德语/法语/俄语等特殊语种）与台词字幕
.venv/bin/python scripts/extract-voices.py char_2025_shu_nlc_1
```

### 4. 本地网页预览与调参

可用 `npm run capture-prts -- <干员名或时装 slug> [...]` 批量获取 PRTS 看图模式截图，并按壁纸规范确定缩放。详见[取景规范与批量截图](docs/wallpaper-spec.md#3-画面取景与背景覆盖)。

```bash
npm run serve
```

在浏览器打开 `http://127.0.0.1:4173/`，可切换模型、动作、渲染图层与背景色，拖放并缩放画面检查 16:10 构图。

### 5. 导出 Wallpaper Engine 壁纸工程

```bash
# 导出指定角色壁纸（输出至 wallpaper-engine/<slug>/）
node scripts/export-wallpaper.mjs char_2025_shu_nlc_1

# 导出到独立新目录，避免覆盖已有工程
node scripts/export-wallpaper.mjs char_2025_shu_nlc_1 --out my_custom_shu --title "明日方舟｜黍 · 源远流长"

# 重建 assets/catalog.json 中全部已导出模型
npm run export-wallpaper -- --all
```

如需同时导出 60fps Idle 循环 H.264 MP4 视频（需先运行 `npm run serve`）：

```bash
node scripts/export-video.mjs char_2025_shu_nlc_1 --width 2560 --height 1440 --fps 60
```

---

## Wallpaper Engine 可调属性一览

导入 Wallpaper Engine 后，可在右侧属性栏直接自定义：

| 分类 | 属性 | 说明 |
| --- | --- | --- |
| 画面与镜头 | 背景颜色、画面缩放、水平/垂直偏移、播放速度 | 自由微调不同分辨率与屏幕比例（16:9 / 16:10 / 带鱼屏）下的构图 |
| 画质与性能 | 抗锯齿（MSAA）、内部渲染比例（50%–100%）、特效/粒子开关 | 帧率自动跟随 Wallpaper Engine 全局设置 |
| 互动动作 | 点击触发 `Interact`、静置自动 `Special`（间隔与随机浮动） | 动作播放期间自动忽略重复点击 |
| 干员语音 | 语言选择（自动列出该干员全部可用语种：普通话 / 日语 / 英语 / 韩语 / 方言及西·意·德·法·俄等特殊语种 / 关闭）、音量、左下角字幕开关 | 选「关闭语音」时自动折叠子项 |
| 问候、闲置与节日语音 | 载入/从全屏返回问候（`CN_042`）、闲置间隔与浮动、新年（默认 `01-01`）、生日（`MM-DD`）、周年（默认 `05-01`） | 首次载入（无特殊入场时）与暂停恢复时自动问候；节日当天优先问候并切换金色字幕 |

---

## 特殊立绘说明：《阿米娅 · 于万千宇宙之中（站姿）》

与常规动态立绘相比，`char_1001_amiya2_sale_16^sp_dyn` 在官方资源包中自带一套专属的语音↔动作编排与口型驱动配置，壁纸已按官方数据逐项还原：

- **官方语音与动作组编排**：点击桌面触发 `CN_002`–`CN_009` 时，严格按官方 `_voiceToActionIds` 与 `_lipSyncDatas` 映射至 `line_1`–`line_8`，串联多段 `Interact_*` 与 `Idle_2` / `Idle_3` 过渡动作及精确的 `blendIn` 融合时长（关闭语音时按 `line_1`–`line_8` 轮播；已移除旧的顺序 `Interact` 兜底列表）。
- **嘴型与动作解耦，持续至语音结束**：主动作在 Track 0 播放，口型 `Talk_1`–`Talk_6` 在 Track 1 上循环叠加。即使主动作先播完回到 `Idle`（例如日语长台词），嘴型仍会持续运行至当前对话语音结束；问候（`CN_042`）、闲置（`CN_010`）与节日语音也会独立挂载 `Talk_1` 驱动嘴型。
- **官方 `_blendAnimation` 门限与离线包络兼容**：内置中/日全部 26 条语音的 30Hz 离线 RMS 包络表（`file://`、Edge 与 Wallpaper Engine 下均零 CORS 限制，且不受其他程序/标签页声音影响）。按官方 `_minDetectVolume = 0.05` 与 `_mouthAlphaThreshold = 0.1` 在短停顿时直接归零闭嘴，并同步对 `Mouth_Scale` 骨骼施加官方缩放约束（`X: 0.9–1.1`、`Y: 0.8–1.2`）。
- **`Special` 原生嘴型与未绑定动作**：`Special` 无语音伴随播放时不会叠加 `Talk_1`，以完整保留该动作自带的专属嘴型与表情变化。官方包内的 `Interact_7` 未绑定到任何 `line_*` 编排组。

---

## 项目结构

```text
├── README.md                              # 项目说明（本文件）
├── AGENTS.md                              # 仓库通用规则与工作入口
├── docs/                                  # 专题规范（壁纸制作、CDN 解包、验收指南）
├── package.json / requirements.txt        # Node.js 与 Python 依赖声明
├── data/
│   └── operator-index.json                # 离线干员编号、升变/异格与动态立绘索引
├── presets/
│   └── <slug>.json                        # 每张壁纸独立的标题、背景色、镜头与动作配置
├── scripts/
│   ├── lib/operator-index.mjs             # 干员与动态时装统一查询与索引刷新模块
│   ├── lookup-operator.mjs                # 按中英文名/时装名查询干员编号与动态立绘 CLI
│   ├── export-model.mjs                   # 从 arkpedia-l2d-assets 下载并校验基础立绘
│   ├── extract-shu-waterwheel.py          # 从官方 CDN 解包 LZ4AK 并提取 3D 水车示例
│   ├── extract-voices.py                  # 提取干员多语种语音与台词字幕
│   ├── export-wallpaper.mjs               # 打包独立 Wallpaper Engine 网页壁纸工程
│   ├── export-video.mjs                   # 导出 60fps Idle 循环 MP4 视频
│   └── serve.mjs                          # 本地零依赖预览服务器
├── web/                                   # WebGL 渲染引擎与本地预览页
│   └── src/                               # engine / shaderManager / layer / skinned / particle / voice
└── wallpaper-engine/
    ├── char_2025_shu_nlc_1/               # 示例 1：《黍 · 源远流长》（3D 水车 + 多语种语音/字幕）
    └── char_1001_amiya2_sale_16/          # 示例 2：《阿米娅 · 于万千宇宙之中（骑乘）》（入场演出 + 双轨入场音效/语音）
```

---

## 致谢与版权说明

- 《明日方舟》角色美术、骨骼、特效与语音素材版权均归 **上海鹰角网络科技有限公司（Hypergryph）** 所有，本项目仅用于学习交流与个人桌面美化，请勿用于商业用途。
- 动态立绘基础数据格式参考 [`arkpedia/arkpedia-l2d-assets`](https://github.com/arkpedia/arkpedia-l2d-assets)（MIT）；干员台词表来自 [`Kengxxiao/ArknightsGameData`](https://github.com/Kengxxiao/ArknightsGameData)。
- Spine 3.8 WebGL 运行时受 [Spine Runtimes License](https://esotericsoftware.com/spine-runtimes-license) 约束。
- 面向开发与自动化的仓库规则请参阅 [AGENTS.md](AGENTS.md)，详细壁纸规范、CDN 解包手册与验收方法见 `docs/` 目录。
