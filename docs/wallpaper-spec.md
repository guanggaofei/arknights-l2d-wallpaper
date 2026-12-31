# 壁纸制作、交互、语音与取景规范

> 适用场景：查询与导出干员动态立绘、提取干员语音与字幕、配置 `WALLPAPER_PRESETS` 取景与补边背景、调整壁纸互动/字幕逻辑，或打包 Wallpaper Engine 工程与视频。

---

## 1. 干员编号查询与基础导出

### 1.1 干员编号查询细节
离线索引 [`data/operator-index.json`](../data/operator-index.json) 覆盖全部可获取干员、升变形态、异格关联与游戏内动态立绘元数据：

```bash
node scripts/lookup-operator.mjs "<干员名|英文名|时装名|ID>"
# 结构化输出（供脚本或 Agent 解析）：
node scripts/lookup-operator.mjs --json "<名称>"
```

- **4 级匹配优先级**：
  1. 精确 `skinId` / `slug` / `dynIllustId`
  2. 精确 `charId` / 干员中文名 / 英文名（忽略重音与撇号，如 `wisadel` → `Wiš'adel`、`mlynar` → `Młynar`）及「干员名+职业」升变查询（如 `阿米娅 近卫`）
  3. 精确动态时装名（如 `源远流长`）
  4. 模糊子串匹配
- **升变形态自动聚合**：查基础干员（如 `阿米娅` / `char_002_amiya`）时，自动归集 `char_1001_amiya2`（近卫）、`char_1037_amiya3`（医疗）的动态时装；仅查单一形态时使用 `阿米娅 近卫` 或对应 `tmplId`。
- **异格干员联动提示**：查本体干员（如 `W`、`斯卡蒂`、`陈`）时自动提示关联异格（如 `维什戴尔`、`浊心斯卡蒂`、`假日威龙陈`）及其动态立绘数量；若仅本体无动态立绘而异格有，向用户确认或明确区分。
- **新实装回退**：本地索引未命中或怀疑上游新增了动态时装时，先执行 `node scripts/lookup-operator.mjs --refresh`（从 `Kengxxiao/ArknightsGameData` 与 `arkpedia-l2d-assets` 重建 `data/operator-index.json`）后再查。
- **收录状态判别**：`[arkpedia]` 表示可直接用 `export-model.mjs` 导出；`[仅官方CDN]` 表示游戏内已有动态立绘但尚未收录进当前 `arkpedia-l2d-assets` commit。

### 1.2 导出基础动态立绘
```bash
# 按中文名、英文名、时装名或 ID 筛选可用模型
node scripts/export-model.mjs --list [关键词]

# 导出单个时装或某干员全部动态时装（自动校验 SHA-256 并登记 assets/catalog.json）
node scripts/export-model.mjs char_249_mlyss@ambienceSynesthesia#6
node scripts/export-model.mjs 源远流长
node scripts/export-model.mjs --char 黍
node scripts/export-model.mjs --char char_2025_shu
```
- 跳过已知素材存在上游缺陷的皮肤（如 `char_2015_dusk_2`《墨龙出卷》）。

---

## 2. 干员语音与台词提取

运行通用提取脚本，为目标模型生成 `assets/<slug>/voices/voices.json` 及各语种 `96k` 单声道 MP3：

```bash
.venv/bin/python scripts/extract-voices.py <slug>
# 示例：
.venv/bin/python scripts/extract-voices.py char_2025_shu_nlc_1
```

- **提取规则**：
  - **语种自动检测**：提取 **中文普通话（`cn`）**、**中文方言（`topolect`，若角色具备）**、**日语（`jp`）**。
  - **交谈语音**：仅提取全部 8 条交谈语音（`CN_002`–`CN_009`）。
  - **闲置语音**：提取 `CN_010`。
  - **入场语音**：当 `model.json` 包含独立入场场景（如 `char_1001_amiya2_sale_16`）时，自动额外提取 `CN_011`（干员报到），并在入场 `t = 0` 播放 `entrance.mp3` 音效轨、`t = voiceAt` 同步叠加播放干员入场语音与字幕；无独立入场动画的时装不强行绑定。
  - **特定日期语音**：提取生日（`CN_043`）与周年庆典（`CN_044`）。
- **音频与文本来源**：
  - 常规语音（`CN_002`–`CN_010`）从官方 CDN `audio/sound_beta_2/voice*/*.ab` 经 `UnityPy` + `LZ4AK` 解包后用 `.venv` `ffmpeg` 转码；
  - 节日扩展语音（`CN_043`/`CN_044`）及回退源使用 `torappu.prts.wiki`；
  - 台词文本来自 `Kengxxiao/ArknightsGameData` 的 `charword_table.json` 与 `character_table.json`，自动将 `{@nickname}` 替换为 `博士`。

---

## 3. 画面、取景与背景覆盖

1. 在 [`scripts/export-wallpaper.mjs`](../scripts/export-wallpaper.mjs) 的 `WALLPAPER_PRESETS` 中为目标 `<slug>` 配置 `title`、`bg`、`camera`（`x`、`y`、`baseHeight`、`zoom`）及可选 `actions`。
2. 必要时启动本地预览服务调参，验收结束后**及时关闭预览进程**：
   ```bash
   npm run serve   # http://127.0.0.1:4173/
   ```
3. **取景原则**：按完整的 `Idle` 循环在 **16:10** 视口下检查人物构图、背景边缘、3D 遮挡与粒子效果。主体包括人物和手持物，通常接近居中；主体原本偏在一侧或旁边有重要场景元素时可偏置镜头。
4. **背景覆盖原则**：高而窄的立绘优先让原背景接近、贴住或略超出两侧边缘，同时尽量完整保留人物。头部和角必须完整，尾尖或鞋尖允许少量出画，尽量保留每只脚。无法兼顾时优先保证人物完整，再减少两侧空缺；剩余空缺在 `assets/<slug>/wallpaper/backdrop.webp` 准备低对比度模糊背景补齐。《源远流长》正式版采用方案 C。

---

## 4. 动作、入场与特例

- **标准动作**：默认循环 `Idle`；左键点击播放 `Interact`；静置约 `60s`（默认随机浮动 `±15s`，可在壁纸属性调整）自动播放 `Special`。播放 `Interact` 或 `Special` 期间忽略后续点击，结束后回到 `Idle`。取景以 `Idle` 为准，其他动作允许出画，镜头保持固定。
- **入场与特例**：
  - 有入场动画时，`Start` 在启动后播放一次再进 `Idle`，独立入场可使用专门镜头。
  - 阿米娅《于万千宇宙之中》骑乘版从胸部近景拉远到腰部再切入骑乘 `Start`，待机只按骑手取景，骑乘版只播入场与待机；站姿版依次循环播放 8 段点击动作。
  - 《寰宇独奏》使用标准互动动作；`char_2015_dusk_2` 跳过导出。

---

## 5. 语音触发与大厅字幕规范

- **触发机制**（[`web/src/voiceManager.js`](../web/src/voiceManager.js)）：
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

---

## 6. 画质、性能与导出交付

- **画质与性能**：保留静态网格缓存；默认启用抗锯齿（可切换，切换会重建画布并回到待机）与 100% 内部渲染比例（可调 50%–100%）；帧率跟随 Wallpaper Engine 全局设置，收到设置前使用 30 FPS；WebGL 上下文始终开启 `depth: true` 以支持 3D 蒙皮自遮挡。
- **导出 Wallpaper Engine 工程**：
  ```bash
  # 重建全部发布版工程（自动跳过 char_2015_dusk_2）
  npm run export-wallpaper -- --all

  # 导出指定模型到默认目录 wallpaper-engine/<slug>/
  node scripts/export-wallpaper.mjs char_2025_shu_2 char_2025_shu_nian_11 char_2025_shu_nlc_1

  # 导出到独立副本目录（不覆盖原工程，且保留已有自定义 preview.gif）
  node scripts/export-wallpaper.mjs char_2025_shu_nlc_1 --out char_2025_shu_nlc_1_waterwheel --title "明日方舟｜黍 · 源远流长（含水车）"
  ```
  - 导入方式：在 Wallpaper Engine 中「打开壁纸」→「从文件打开」选择 `index.html`，或复制到 `Wallpaper Engine/projects/myprojects/`。
- **导出纯视频版（可选）**：需先运行 `npm run serve`，导出 60fps Idle 循环 H.264 MP4 至 `videos/`：
  ```bash
  node scripts/export-video.mjs <slug> [--width 3840 --height 2160 --fps 60 --loops 1]
  ```
- **交付物清单**：清晰的角色与时装名称、独立网页工程目录、完整 `project.json`、`index.html`、`spine-webgl.js`、`model-pack.js`、`wallpaper-app.js`、与当前取景匹配的动态 `preview.gif`，以及按需附带的 `backdrop.webp`、`voices/` 与 `entrance.mp3`。
