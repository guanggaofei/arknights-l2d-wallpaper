# Arknights Dynamic L2D — 制作规范与全流程指南

从 [`arkpedia/arkpedia-l2d-assets`](https://github.com/arkpedia/arkpedia-l2d-assets) 与鹰角官方 CDN 导出、补全《明日方舟》动态立绘（Spine 3.8 骨骼 + Unity 网格/着色器特效层 + Unity 3D 蒙皮网格 + Unity 粒子系统 + 干员语音与大厅字幕），并在本地浏览器或 Wallpaper Engine 中完整还原动态互动效果。

目前已导出 10 套核心壁纸工程（涵盖阿米娅、夕、缪尔赛思、遥、黍），其中《黍 · 源远流长》（`wallpaper-engine/char_2025_shu_nlc_1/`，含 3D 水车与三语语音/大厅字幕）与《阿米娅 · 于万千宇宙之中（骑乘）》（`wallpaper-engine/char_1001_amiya2_sale_16/`，含独立入场动画、双轨入场音效/语音与中日语语音/大厅字幕）作为完整发布版示例随仓库归档。

---

## 1. 原则与约束

- **源码归档**：Git 跟踪源码、制作规范及发布版示例（`wallpaper-engine/char_2025_shu_nlc_1/`、`wallpaper-engine/char_1001_amiya2_sale_16/`）；其余游戏素材（`assets/`）、视频（`videos/`）、本地成品工程与 ZIP 留在本地。克隆源码后按需填充 `assets/`，并按 Spine Runtimes 许可准备 `vendor/spine-3.8/spine-webgl.js`。
- **发布仓库定位与验证边界**：本仓库本质上面向用户直接发布使用（Release），**不存放对仓库既有工具链代码的单元测试或回归测试**。验证工作仅面向**本次新生成的交付物（如新建的壁纸工程/视频）及为该交付物新编写的代码（如角色专属 CDN 解包脚本、新增取景/动作配置）**；对仓库中已实现且未改动的既有代码无需重复测试。验收过程产生的临时脚本与截图不要提交至仓库。
- **许可边界**：仅参考 `arkpedia/arkpedia-l2d-assets`（MIT）的数据规范与公开设计思路；**严禁复制**无开源许可仓库（如 `arkpedia/arkpedia`）或 GPL 仓库（如 `Halyul/aklive2d`）的源码，所有渲染器与交互代码均须独立实现。
- **工程保护**：未得到明确要求时，**不要覆盖** `wallpaper-engine/` 下已有成品工程；新特性或试验版应使用 `--out <新目录> --title "<新标题>"` 独立导出。
- **环境与依赖**：
  - Node.js：负责模型下载、本地预览、Wallpaper Engine 打包与 Playwright 无头 Chromium（SwiftShader WebGL2）渲染验证。
  - Python `.venv`（`.venv/bin/python`）：已安装 `UnityPy`、`lz4`、`Pillow`、`imageio-ffmpeg`（含原生 H.264/MP3 编解码 `ffmpeg`），用于官方 CDN `.ab` 解包与语音转码。

---

## 2. 标准制作全流程（SOP）

制作一套完整的新壁纸（含缺失素材补全、语音字幕、取景验收与打包交付），按以下 **6 个阶段**依次执行：

### 阶段一：干员编号查询与导出基础动态立绘

#### 干员编号标准查询规范
当用户仅提供干员中文名、英文名/代号或时装名（未给出 `charId`/`skinId`）时，**必须按以下固定流程查询，禁止凭记忆猜测编号或盲目联网检索**：
1. **离线瞬时查询本地索引**（[`data/operator-index.json`](data/operator-index.json)，覆盖全部可获取干员、升变形态、异格关联与游戏内动态立绘元数据）：
   ```bash
   node scripts/lookup-operator.mjs "<干员名|英文名|时装名|ID>"
   # 需要结构化结果供脚本或 Agent 解析时加 --json：
   node scripts/lookup-operator.mjs --json "<名称>"
   ```
   - **匹配优先级**：① 精确 `skinId`/`slug`/`dynIllustId` → ② 精确 `charId`/干员中文名/英文名（忽略重音与撇号，如 `wisadel`→`Wiš'adel`、`mlynar`→`Młynar`）及「干员名+职业」升变查询（如 `阿米娅 近卫`）→ ③ 精确动态时装名（如 `源远流长`）→ ④ 模糊子串匹配。
   - **升变形态自动聚合**：查基础干员（如 `阿米娅` / `char_002_amiya`）时，自动列出并归集 `char_1001_amiya2`（近卫）、`char_1037_amiya3`（医疗）的动态时装；若需仅查单一形态，使用 `阿米娅 近卫` 或对应 `tmplId`。
   - **异格干员联动提示**：查本体干员（如 `W`、`斯卡蒂`、`陈`）时自动提示关联异格（如 `维什戴尔`、`浊心斯卡蒂`、`假日威龙陈`）及其动态立绘数量；若仅本体无动态立绘而异格有，向用户确认或明确区分。
   - **新实装回退**：若本地索引未命中或怀疑上游新增了动态时装，先执行 `node scripts/lookup-operator.mjs --refresh`（从 `Kengxxiao/ArknightsGameData` 与 `arkpedia-l2d-assets` 重建 `data/operator-index.json`）后再查。
   - **收录状态判别**：输出标记 `[arkpedia]` 表示可直接用 `export-model.mjs` 导出；标记 `[仅官方CDN]` 表示游戏内已有动态立绘但尚未收录进当前 `arkpedia-l2d-assets` commit。

#### 导出基础动态立绘
1. 列出或按中文名/英文名/时装名/ID 筛选可用模型：
   ```bash
   node scripts/export-model.mjs --list [关键词]
   ```
2. 导出单个时装或某干员全部动态时装（支持直接传干员名、时装名或 `charId`/`skinId`，自动校验 SHA-256 并登记 `assets/catalog.json`）：
   ```bash
   node scripts/export-model.mjs char_249_mlyss@ambienceSynesthesia#6
   node scripts/export-model.mjs 源远流长
   node scripts/export-model.mjs --char 黍
   node scripts/export-model.mjs --char char_2025_shu
   ```
3. 跳过已知素材存在上游缺陷的皮肤（如 `char_2015_dusk_2`《墨龙出卷》）。

### 阶段二：排查缺失素材并从官方 CDN 补全（按需）
导出后，将渲染结果与官方立绘预览核对，并检查 `assets/<slug>/layers.json` 的 `omitted` 字段。若发现 `skinned > 0`（3D `SkinnedMeshRenderer`）、`custom` 着色器或 `externalTexture` 导致可见元素缺失（如 `char_2025_shu_nlc_1` 缺失旋转水车），按 **[第 4 节：官方 CDN 解包手册](#4-官方-cdn-素材查找与解包手册)** 补全。

- 现成复用示例（一键拉取并补全黍《源远流长》3D 水车）：
  ```bash
  .venv/bin/python scripts/extract-shu-waterwheel.py
  ```

### 阶段三：提取干员语音与台词字幕（按需）
运行通用提取脚本，为目标模型生成 `assets/<slug>/voices/voices.json` 及各语种 `96k` 单声道 MP3：
```bash
.venv/bin/python scripts/extract-voices.py <slug>
# 例如：
.venv/bin/python scripts/extract-voices.py char_2025_shu_nlc_1
```
- **提取规则**：
  - 语音语种自动检测并提取 **中文普通话（`cn`）**、**中文方言（`topolect`，若角色具备）**、**日语（`jp`）**。
  - **交谈语音**：仅提取全部 8 条交谈语音（`CN_002`–`CN_009`）。
  - **闲置语音**：提取 `CN_010`。
  - **入场语音**：当 `model.json` 包含独立入场场景（如 `char_1001_amiya2_sale_16`）时，自动额外提取 `CN_011`（干员报到）并在入场 `t = 0` 播放 `entrance.mp3` 音效轨、`t = voiceAt` 同步叠加播放干员入场语音与字幕；无独立入场动画的时装不强行绑定。
  - **特定日期语音**：提取生日（`CN_043`）与周年庆典（`CN_044`）。
  - **音频与文本来源**：常规语音（`CN_002`–`CN_010`）从官方 CDN `audio/sound_beta_2/voice*/*.ab` 经 `UnityPy` + `LZ4AK` 解包后用 `.venv` `ffmpeg` 转码；节日扩展语音（`CN_043`/`CN_044`）及回退源使用 `torappu.prts.wiki`；台词文本来自 `Kengxxiao/ArknightsGameData` 的 `charword_table.json` 与 `character_table.json`，自动将 `{@nickname}` 替换为 `博士`。

### 阶段四：配置取景与背景覆盖（16:10 验收）
1. 在 `scripts/export-wallpaper.mjs` 的 `WALLPAPER_PRESETS` 中为目标 `<slug>` 配置 `title`、`bg`、`camera`（`x`、`y`、`baseHeight`、`zoom`）及可选 `actions`。
2. 必要时启动本地预览服务调参，验收结束后**及时关闭预览进程**：
   ```bash
   npm run serve   # http://127.0.0.1:4173/
   ```
3. 按完整 `Idle` 循环在 **16:10** 视口下检查人物构图、背景边缘、3D 遮挡与粒子效果；高窄立绘如有两侧留空，在 `assets/<slug>/wallpaper/backdrop.webp` 准备低对比度模糊补边背景。

### 阶段五：导出 Wallpaper Engine 壁纸工程与动态预览图
```bash
# 重建全部发布版工程（自动跳过 char_2015_dusk_2）
npm run export-wallpaper -- --all

# 导出指定模型到默认目录 wallpaper-engine/<slug>/
node scripts/export-wallpaper.mjs char_2025_shu_2 char_2025_shu_nian_11 char_2025_shu_nlc_1

# 导出到独立副本目录（不覆盖原工程，且保留已有自定义 preview.gif）
node scripts/export-wallpaper.mjs char_2025_shu_nlc_1 --out char_2025_shu_nlc_1_waterwheel --title "明日方舟｜黍 · 源远流长（含水车）"
```
- 工程导入方式：在 Wallpaper Engine 中「打开壁纸」→「从文件打开」选择 `index.html`，或复制到 `Wallpaper Engine/projects/myprojects/`。
- 如同时需要纯视频版壁纸，可导出 60fps Idle 循环 H.264 MP4（位于 `videos/`，导出前需先运行 `npm run serve`）：
  ```bash
  node scripts/export-video.mjs <slug> [--width 3840 --height 2160 --fps 60 --loops 1]
  ```

### 阶段六：交付物与生成代码的合规验证与功能验证
仅对**本次新生成的壁纸交付物**及**为该壁纸新增/改动的专属代码**执行以下两类验证（不对仓库已有的未改动代码重复测试；临时验证脚本与截图放在会话临时目录，不提交进仓库）：

#### 1. 合规验证
- **许可与离线合规**：新增代码完全独立实现（未复制无许可或 GPL 仓库源码）；交付工程内零外网请求（无在线字体/CDN 依赖），可直接通过 `file://` 离线运行。
- **交付结构与工程保护**：未误覆盖已有成品工程；目录完整包含 `project.json`、`index.html`、`spine-webgl.js`、`model-pack.js`、`wallpaper-app.js`、`preview.gif`（以及按需的 `backdrop.webp`、`voices/`、`entrance.mp3`）；语音音频以独立 MP3 存于 `voices/` 懒加载，未打入 `model-pack.js`；`project.json` 合法 JSON 且语音子项已配置 `condition` 条件显隐。
- **交互与字幕规范**：播放 `Interact`/`Special` 期间无视后续点击；字幕一次性展示完整台词（禁止逐字打字机效果）、播完停留 3.5s 淡出且 `pointer-events: none`；无独立入场动画的时装不强行绑定入场语音。

#### 2. 功能验证
- **新增生成代码验证（如有）**：若为该皮肤新写了 CDN 补全脚本（如 3D 网格/材质提取）或自定义预设，确认脚本可独立跑通、产物正确写入 `assets/<slug>/` 并挂载进 `layers.json`，且已随 `export-wallpaper.mjs` 正确打包。
- **零报错**：`file://` 打开 `index.html` 全程 `console.error` 与 `pageerror` 为 `0`，无贴图/音频/CORS 加载异常。
- **构图与渲染**：16:10 视口下人物主体、背景覆盖、3D 蒙皮自遮挡与图层前后顺序与官方参考图一致。
- **动作与入场状态机**：点击画布触发 `Interact`（动作期间忽略二次点击，结束后回 `Idle`）；有入场动画的时装验证 `Entrance` → `Start` → `Idle` 及浏览器自动播放策略拦截后的首次点击解锁。
- **语音与字幕（若已接入）**：点击立即触发交谈语音与完整字幕；验证语种切换（含方言）、字幕开关、生日/周年当天金色主题问候及闲置语音错峰触发。
- **动态预览图**：`preview.gif` 与当前取景及补全后画面一致（如 184×184、40 帧覆盖完整 `Idle` 循环）。

#### 3. 怎么测（标准验收方法）
1. **静态与资产完整性检查**：核对导出目录必需文件列表、`JSON.parse(project.json)`、`voices/voices.json` 中每条音频路径在 `voices/` 下实际存在，确认未在仓库中残留临时文件。
2. **Playwright 无头 Chromium `file://` 实测**：使用项目已安装的 `playwright-core` 启动 Chromium（SwiftShader WebGL2）：
   - 启动参数：`--use-gl=angle --use-angle=swiftshader --enable-webgl --ignore-gpu-blocklist --allow-file-access-from-files`（测 Wallpaper Engine 无限制自动播放时可附加 `--autoplay-policy=no-user-gesture-required`；测普通浏览器拦截解锁时保持默认策略）。
   - 视口设为 `1280×800`（16:10），直接 `page.goto('file://<绝对路径>/index.html')`，监听 `page.on('console')`、`page.on('pageerror')`、`page.on('requestfailed')` 断言零错误。
   - **视觉核对**：在 `Idle` 关键帧调用 `page.screenshot(...)` 存入临时目录，与官方立绘对比构图、背景补边及 3D/特效层叠关系。
   - **交互与属性实测**：用 `page.mouse.click(640, 400)` 触发点击互动与语音，检查左下角字幕 DOM 内容一次性完整呈现且 `pointer-events === 'none'`；通过 `page.evaluate(() => window.wallpaperPropertyListener.applyUserProperties(...))` 实时切换语种、开关字幕、将 `voice_birthday` 设为当天 `MM-DD` 验证金色主题与自动问候。
   - **预览图核对**：用 `.venv/bin/python`（Pillow）读取 `preview.gif` 检查尺寸、帧数与首/中/末帧画面是否匹配当前取景。

---

## 3. 壁纸制作与交互规范

### 3.1 画面与取景
- **取景**：按完整的 `Idle` 循环检查 **16:10** 画面。主体包括人物和手持物，通常接近居中；主体原本偏在一侧或旁边有重要场景元素时可偏置镜头。
- **背景覆盖**：高而窄的立绘优先让原背景接近、贴住或略超出两侧边缘，同时尽量完整保留人物。头部和角必须完整，尾尖或鞋尖允许少量出画，尽量保留每只脚。无法兼顾时优先保证人物完整，再减少两侧空缺；剩余空缺用低对比度模糊背景 `backdrop.webp` 补齐。《源远流长》正式版采用方案 C。

### 3.2 动作、入场与特例
- **标准动作**：默认循环 `Idle`；左键点击播放 `Interact`；静置约 `60s`（默认随机浮动 `±15s`，可在壁纸属性调整）自动播放 `Special`。播放 `Interact` 或 `Special` 期间忽略后续点击，结束后回到 `Idle`。取景以 `Idle` 为准，其他动作允许出画，镜头保持固定。
- **入场与特例**：有入场动画时，`Start` 在启动后播放一次再进 `Idle`，独立入场可使用专门镜头。阿米娅《于万千宇宙之中》骑乘版从胸部近景拉远到腰部再切入骑乘 `Start`，待机只按骑手取景，骑乘版只播入场与待机；站姿版依次循环播放 8 段点击动作；《寰宇独奏》使用标准互动动作；`char_2015_dusk_2` 跳过导出。

### 3.3 语音与大厅字幕
- **触发机制**（[web/src/voiceManager.js](web/src/voiceManager.js)）：
  - **交谈语音**（`CN_002`–`CN_009`）：点击桌面触发 `Interact` 时通过洗牌袋随机抽取，不连续重复；若此时闲置语音正在播，则立即打断改播交谈语音。
  - **闲置语音**（`CN_010`）：独立随机计时器，默认频率与 `Special` 同量级（`60s ± 15s`，属性可调），初始随机相位自动错开并与 `Special` 保持 ≥14s 错峰；有语音播放时暂停倒计时避免重叠。
  - **入场语音**：仅对含独立入场场景及音频的时装在 `voiceAt` 时刻自动触发。
  - **特定日期语音**（生日 `CN_043` / 周年庆典 `CN_044`）：按 `MM-DD` 匹配本地系统日期（兼容 `M-D`、`M/D`、`YYYY-MM-DD` 及逗号多日），当天进入待机后自动问候一次（若受自动播放策略拦截则于首次点击优先补播），跨午夜自动检测，且当天点击桌面时按概率穿插播放。
- **左下角大厅字幕 UI**：
  - 还原《明日方舟》主界面原生助理对话框：左上叠层灰底黑字语音标题卡（带动态三柱声波）+ `rgba(0,0,0,0.68)` 磨砂深色对话框 + 右下角白色倒三角指示标；生日/周年语音自动切换为金色高亮主题。
  - **直接展示完整字幕**（禁止逐字打字机跳字效果）；语音播完后停留 **3.5 秒** 再平滑淡出，通过单调递增播放令牌避免旧定时误隐藏新台词。
  - 必须设置 `pointer-events: none`（绝不阻挡点击），使用纯本地系统字体（零外网依赖），支持属性实时开关。
- **Wallpaper Engine 属性面板**：
  - 音频以独立 MP3 存于工程 `voices/` 目录按需懒加载（禁止打入 `model-pack.js` 拖慢启动）。
  - 在 `project.json` 中使用 `condition` 条件显隐：关闭语音或关闭闲置语音时自动折叠对应子属性。

### 3.4 画质、性能与交付
- **画质与性能**：保留静态网格缓存；默认启用抗锯齿（可切换，切换会重建画布并回到待机）与 100% 内部渲染比例（可调 50%–100%）；帧率跟随 Wallpaper Engine 全局设置，收到设置前使用 30 FPS；WebGL 上下文始终开启 `depth: true` 以支持 3D 蒙皮自遮挡。
- **交付物**：清晰的角色与时装名称、独立网页工程目录、完整 `project.json`、`index.html`、`spine-webgl.js`、`model-pack.js`、`wallpaper-app.js`、与当前取景匹配的动态 `preview.gif`，以及按需附带的 `backdrop.webp` 和 `voices/`。

---

## 4. 官方 CDN 素材查找与解包手册

### 4.1 定位与下载 `.dat` / `.ab`
1. **获取最新 `resVersion`**：
   ```bash
   curl -sS "https://ak-conf.hypergryph.com/config/prod/official/Android/version"
   ```
2. **拉取热更新清单**：
   ```
   https://ak.hycdn.cn/assetbundle/official/Android/assets/{resVersion}/hot_update_list.json
   ```
   在 `abInfos` 中按 `name` 查找：
   - **动态立绘主包**：`arts/dynchars/<skin_bundle>.ab`（对照 `model.json` 的 `source.bundle`，如 `arts/dynchars/char_2025_shu_nlc#1.ab`）。
   - **共享着色器依赖包**：`[uc]shaders.<hash>.ab`（通过 `m_Shader.m_PathID` 反查真实着色器名、渲染队列、`Blend`/`Cull`/`ZWrite`/`ZTest`）。
   - **共享特效贴图/材质包**：`refs/fx/texture/*.ab`、`refs/fx/material.ab`（`CAB-*` 映射表可参考 `arkpedia-l2d-assets/shared-bundles.json`）。
   - **干员语音包**：`audio/sound_beta_2/voice_cn/<char>.ab`（普通话）、`voice_custom/<char>_cn_topolect.ab`（方言）、`voice/<char>.ab`（日语）；节日扩展语音在 `extra_*` 包或 `torappu.prts.wiki`。
3. **`.dat` 命名转换与解压**：
   - 去掉 `.ab` 后缀，将 `/` 替换为 `_`、`#` 替换为 `__`，再追加 `.dat`（例：`arts/dynchars/char_2025_shu_nlc#1.ab` → `arts_dynchars_char_2025_shu_nlc__1.dat`）。
   - 下载地址：`https://ak.hycdn.cn/assetbundle/official/Android/assets/{resVersion}/{dat_name}`。
   - `.dat` 本质为标准 **ZIP 压缩包**，解压后即得 `.ab`。

### 4.2 `UnityPy` + `LZ4AK` 解包要点
- 明日方舟 v2.5.04+ 对 AssetBundle 块使用自定义 **LZ4AK** 压缩（头标记为 `CompressionFlags.LZHAM`），解包前须替换 `UnityPy.helpers.CompressionHelper.DECOMPRESSION_MAP[CompressionFlags.LZHAM]`：
  - 每个序列的 token 字节：**低 4 位为 literal length、高 4 位为 match length**（互换高低 4 位还原标准 LZ4）。
  - 2 字节 match offset：**大端序**（交换高低字节还原小端序），再交由 `lz4.block.decompress`。
- **UnityPy 1.26 避坑**：连续解析多个包或解释器退出 GC 时易触发 C 扩展段错误/abort，脚本开头应调用 `gc.disable()` 并在结束前使用 `os._exit(0)` 退出。

### 4.3 3D `SkinnedMeshRenderer` 解码与渲染约定
参考实现见 [scripts/extract-shu-waterwheel.py](scripts/extract-shu-waterwheel.py) 与 [web/src/skinnedRenderer.js](web/src/skinnedRenderer.js)：
- **坐标与相机**：以根 Prefab（`dyn_illust_*`）Transform 为原点，Unity 单位 × `100` = Spine 骨架单位；正交相机下 Unity 左手系 `+Z` 朝屏幕内（较小 `+Z` 更靠近相机），WebGL 线性映射至 NDC `[-1, +1]` 并启用 `DEPTH_TEST (LEQUAL)`、正面裁剪 `gl.frontFace(gl.CW)` + `gl.cullFace(gl.BACK)`，绘制结束后恢复 2D 状态。
- **网格与蒙皮**：从 `Mesh.m_VertexData`（16 字节对齐 stream）读取 `pos`（channel 0）、`uv`（channel 4，兼容 float32/float16）、`BlendIndices`（channel 13），配合 `m_BindPose` 与 `m_Bones` 计算 `boneWorld * bindPose` 进行 GPU 刚性蒙皮。贴图导出无损 WebP，Unity v-up UV 在 WebGL 采样 top-down 图片时取 `(u, 1.0 - v)`。
- **动画解码**：`m_StreamedClip` 帧头 `<fI`，关键帧 `<Iffff`；`typeID=4, attribute=4` 为 `LocalEulerAnglesRaw`（Unity `ZXY` 内旋顺序）；`typeID=137, customType=22` 材质属性按 `(kind << 28) | (crc32(propName) & 0x0FFFFFFF)` 编码（`0..3` 向量 `x/y/z/w` 如 `_MainTex_ST`，`4..7` 颜色 `r/g/b/a`，`8` float）。
- **资产挂载**：输出 `skinnedMeshes.json` 与 `.webp` 贴图，在 `layers.json` 顶层添加 `"skinnedMeshes"` 引用，并按 Unity `(sortingOrder, -z)` 顺序在 `draw` 中插入 `{"skinned": [...]}`。

### 4.4 核心渲染技术栈
- **Spine 3.8**：`.skel` + `.atlas` + 预乘 Alpha `page*.webp`（`DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = true`），支持 `mixes`、`separators`、`extraTracks`。
- **Unity 网格与 Torappu 特效层 (`layers.json`)**：普通图层、流光扭曲 (`distort`)、单/双溶解 (`dissolve`)、边缘光 (`edge`)、色彩映射 (`ramp`)、3D 倾斜图层 (`tilted`)、`BoneFollower` 与 Mecanim 状态机。
- **Unity 3D 蒙皮网格 (`skinnedMeshes.json`)**：GPU 刚性蒙皮、正交深度自遮挡、`CW` 正面裁剪与 `_MainTex_ST` 滚动动画。
- **Unity 粒子系统 (`layerParticles.json`)**：`billboard`/`stretched`/`mesh`、形状/曲线/渐变、轨道/力场/噪声/限速、序列帧、自定义顶点流、预热与子发射器。

---

## 5. 目录结构

- `AGENTS.md`：项目全流程规范、壁纸制作标准与官方 CDN 解包复用手册
- `data/operator-index.json`：离线干员编号、升变/异格关系与动态立绘元数据索引（可通过 `npm run update-index` 刷新）
- `scripts/lib/operator-index.mjs`：干员与动态时装统一索引构建与分级查询核心模块
- `scripts/lookup-operator.mjs`：干员编号与动态时装查询 CLI（支持中英文名/时装名/ID、`--json`、`--dyn-only`、`--refresh`）
- `scripts/export-model.mjs`：从 `arkpedia-l2d-assets` 下载、校验并导出基础模型资源的 CLI（已接入中文名/时装名解析）
- `scripts/extract-shu-waterwheel.py`：从官方 CDN 下载、LZ4AK 解包并补全 `char_2025_shu_nlc_1` 3D 水车的脚本
- `scripts/extract-voices.py`：干员语音（中文普通话/方言/日语）与台词字幕提取脚本
- `scripts/export-video.mjs`：无头 Chromium WebGL2 + ffmpeg 60fps Idle MP4 视频导出工具
- `scripts/export-wallpaper.mjs`：Wallpaper Engine 独立网页壁纸工程打包工具（零 CORS，支持 `--all` / `--out` / `--title`）
- `scripts/serve.mjs`：零依赖本地 HTTP 静态预览服务器
- `web/`：前端 WebGL 渲染引擎（`engine.js`、`shaderManager.js`、`layerRenderer.js`、`skinnedRenderer.js`、`particleSim.js`、`particleRenderer.js`、`voiceManager.js`）与交互预览页
- `vendor/spine-3.8/`：官方 EsotericSoftware Spine 3.8 WebGL 运行时
- `assets/`：本地导出的模型、补全的 3D 网格、语音与 `catalog.json`
- `videos/`：导出的 60fps Idle MP4 动态壁纸视频
- `wallpaper-engine/`：按角色时装独立打包的 Wallpaper Engine 成品工程目录
