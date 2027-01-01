# 壁纸制作、交互、语音与取景规范

> 适用场景：查询与导出干员动态立绘、提取干员语音与字幕、配置 `presets/<slug>.json` 取景与补边背景、调整壁纸互动/字幕逻辑，或打包 Wallpaper Engine 工程与视频。

---

## 1. 干员编号查询与基础导出

### 1.1 干员编号查询细节
离线索引 [`data/operator-index.json`](../data/operator-index.json) 覆盖全部可获取干员、升变形态、异格关联与游戏内动态立绘元数据：

```bash
node scripts/lookup-operator.mjs "<干员名|英文名|时装名|ID>"
# 结构化输出（供脚本或 Agent 解析）：
node scripts/lookup-operator.mjs --json "<名称>"
```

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

---

## 2. 干员语音与台词提取

运行通用提取脚本，为目标模型生成 `assets/<slug>/voices/voices.json` 及各语种 `96k` 单声道 MP3：

```bash
.venv/bin/python scripts/extract-voices.py <slug>
# 示例：
.venv/bin/python scripts/extract-voices.py char_2025_shu_nlc_1
```

- **提取规则**：
  - **语种自动检测**：自动提取该干员具备的全部语种，依次为 **中文普通话（`cn`）**、**日语（`jp`）**、**英语（`en`）**、**韩语（`kr`）** 以及统一位于 `voice_custom/` 下的全部特殊/地区语言（**中文方言 `topolect`**、**意大利语 `ita`**、**西班牙语 `spa`**、**德语 `ger`**、**法语 `fre`**、**俄语 `rus`**、**联动语音 `linkage`**，以及未来新增的任意 `voiceLangType`）。
  - **交谈语音**：仅提取全部 8 条交谈语音（`CN_002`–`CN_009`）。
  - **闲置语音**：提取 `CN_010`。
  - **问候语音**：提取 `CN_042`。
  - **入场语音**：当 `model.json` 包含独立入场场景（如 `char_1001_amiya2_sale_16`）时，自动额外提取 `CN_011`（干员报到），并在入场 `t = 0` 播放 `entrance.mp3` 音效轨、`t = voiceAt` 同步叠加播放干员入场语音与字幕；无独立入场动画的时装不强行绑定。
  - **特定日期语音**：提取新年祝福（`CN_038`）、生日（`CN_043`）与周年庆典（`CN_044`）。

---

## 3. 画面、取景与背景覆盖

1. **优先参考 PRTS**。按 [PRTS 参考截图操作](#31-prts-参考截图操作) 获取对应精英阶段或时装的「看图模式」默认截图。若参考图能突出脸部和身体主干，并保留帮助辨认人物的手持物与关键场景结构，优先参照其相对画幅的缩放尺度。在 **16:10** 画幅内重置镜头，让人物视觉重心位于画面中央附近。双人构图以两人的视觉重心为准。
2. **回退取景**。若 PRTS 无可用参考，或参考图未能突出人物，按原立绘取景。高而窄的立绘优先让原背景接近、贴住或略超出画面左右边缘，同时保证头部及角完整。若两者无法兼顾，保留头部及角并尽量缩小两侧空缺。尾尖或鞋尖允许少量出画，尽量至少保留一只脚。
3. **配置镜头与虚化补边背景**。在独立的 `presets/<slug>.json` 中为目标 `<slug>` 配置 `title`、`bg`、`camera`（`x`、`y`、`baseHeight`、`zoom`）及可选 `actions`（每张壁纸独立一份配置，不再共用单个文件）。同时基于最终 16:10 `Idle` 镜头帧生成 `assets/<slug>/wallpaper/backdrop.webp`（`640×400`、大半径高斯模糊、适度降低亮度与对比度的 WebP，导出时会自动挂载至 `#wallpaper-canvas` 作为透明清屏后的补边底图）。
4. **预览调参**。必要时启动本地预览服务，验收结束后及时关闭预览进程。
   ```bash
   npm run serve   # http://127.0.0.1:4173/
   ```
5. **待机验收**。在 **16:10** 视口下检查完整的 `Idle` 循环，确认视觉重心、头部、关键道具、背景边缘、3D 遮挡与粒子表现。按采用的取景方案判断裁切，保持镜头固定。
6. **宽屏显示**。Wallpaper Engine 以 **16:10** 为默认取景。切到 **16:9** 或更宽的屏幕时，保持基准画面的左右边界和镜头中心，通过对称裁剪上下适配宽屏。补边图按 16:10 制作，并随画面居中裁剪。

### 3.1 PRTS 参考截图操作

**批量导出**

首次使用时安装项目依赖、`curl` 和 Playwright Chromium（`npx playwright-core install chromium`）。在项目根目录一次传入多个干员名、精确时装名或 slug。

```bash
npm run capture-prts -- 归溟幽灵鲨 char_1052_kalts2_2
npm run capture-prts -- --refresh char_1023_ghost2_boc_6
```

- 命令通过离线索引确定干员和时装。输入干员名时处理其动态立绘，同一干员的多个目标共用一次页面打开。
- 默认截图保存在本地 `assets/.prts-reference/<slug>.png`，下次直接复用。需要重拍时加 `--refresh`，需要指定存放位置时加 `--out <目录>`。
- 打开生成的 PNG，确认人物、精英阶段或时装匹配，立绘与背景已经加载完整。目标截图失败时，命令会报告对应名称并继续处理其他目标。

**手动补拍**

批量导出失败，或遇到需要单独确认的升变和独立形态时，按以下步骤操作。

1. 打开 PRTS 对应干员页，找到「干员信息」下的立绘预览。
2. 选择对应的精英阶段，或从「时装」选择目标装扮。同一时装有多个版本时，通过「立绘切换」选到目标形态。
3. 进入「看图模式」，保持默认缩放和位置。等立绘、背景和切换动画加载完成，截取预览面板的完整画幅。
4. 将 PNG 保存为 `assets/.prts-reference/<slug>.png`，供后续复用。缺少可用参考时，按本节的回退规则取景。

参考截图只用于构图判断，留在本地。

---

## 4. 动作、入场与特例

- **标准动作**：默认循环 `Idle`；左键点击播放 `Interact`；静置约 `60s`（默认随机浮动 `±15s`，可在壁纸属性调整）自动播放 `Special`。播放 `Interact`、`Special` 或非闲置语音期间忽略后续点击（防止动画短于语音时点击提前打断语音），结束后回到 `Idle`；闲置语音播放期间仍可点击打断并改播 `Interact` 与交谈语音。取景以 `Idle` 为准，其他动作允许出画，镜头保持固定。
- **入场与特例**：
  - 有入场动画时，`Start` 在启动后播放一次再进 `Idle`，独立入场可使用专门镜头。
  - 阿米娅《于万千宇宙之中》骑乘版从胸部近景拉远到腰部再切入骑乘 `Start`，待机只按骑手取景，骑乘版只播入场与待机；站姿版依次循环播放 8 段点击动作。

---

## 5. 语音触发与大厅字幕规范

- **触发机制**（[`web/src/voiceManager.js`](../web/src/voiceManager.js)）：
  - **交谈语音**（`CN_002`–`CN_009`）：点击桌面触发 `Interact` 时通过洗牌袋随机抽取，不连续重复；若此时闲置语音正在播，则立即打断改播交谈语音。
  - **闲置语音**（`CN_010`）：独立随机计时器，默认 `120s ± 30s`（属性可调），初始随机相位自动错开并与 `Special` 保持 ≥14s 错峰；有语音播放时暂停倒计时避免重叠。
  - **问候语音**（`CN_042`）：① 首次载入进入待机时自动问候一次（含独立入场动画的时装跳过此项；若受自动播放策略拦截则于首次点击补播）；② 监听 Wallpaper Engine `setPaused(isPaused)` 回调，从暂停（如全屏窗口遮挡桌面）恢复为继续（暂停 ≥300ms）时自动打断旧语音并播放问候。
  - **入场语音**：仅对含独立入场场景及音频的时装在 `voiceAt` 时刻自动触发。
  - **特定日期语音**（新年祝福 `CN_038` / 生日 `CN_043` / 周年庆典 `CN_044`）：按 `MM-DD` 匹配本地系统日期（兼容 `M-D`、`M/D`、`YYYY-MM-DD` 及逗号多日），当天进入待机后自动问候一次（若受自动播放策略拦截则于首次点击优先补播），跨午夜自动检测，且当天点击桌面时按概率穿插播放。
- **左下角大厅字幕 UI**：
  - 必须设置 `pointer-events: none`（绝不阻挡点击），使用纯本地系统字体（零外网依赖），支持属性实时开关。
- **Wallpaper Engine 属性面板**：
  - 音频以独立 MP3 存于工程 `voices/` 目录按需懒加载（禁止打入 `model-pack.js` 拖慢启动）。
  - 在 `project.json` 中使用 `condition` 条件显隐：关闭语音或关闭闲置语音时自动折叠对应子属性。

---

## 6. 画质、性能与导出交付

- **画质与性能**：保留静态网格缓存；默认启用抗锯齿（可切换，切换会重建画布并回到待机）与 100% 内部渲染比例（可调 50%–100%）；帧率跟随 Wallpaper Engine 全局设置，收到设置前使用 30 FPS；WebGL 上下文始终开启 `depth: true` 以支持 3D 蒙皮自遮挡。
- **导出 Wallpaper Engine 工程**：
  ```bash
  # 重建全部发布版工程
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
- **交付物清单**：清晰的角色与时装名称、独立网页工程目录、完整 `project.json`、`index.html`、`spine-webgl.js`、`model-pack.js`、`wallpaper-app.js`、与当前取景匹配的动态 `preview.gif` 与虚化补边底图 `backdrop.webp`，以及按需附带的 `voices/` 与 `entrance.mp3`。
