# 交付物合规与功能验收指南

> 适用场景：完成新壁纸工程导出、视频导出或新增/改动角色专属代码（如 CDN 解包脚本、取景/动作预设）后的验收阶段。

---

## 1. 验收边界

- 本仓库面向用户直接发布使用（Release），**不存放对仓库既有工具链代码的单元测试或回归测试**。
- 仅对**本次新生成的交付物（如新建的壁纸工程/视频）**及**为该交付物新增或改动的专属代码**执行合规验证与功能验证；对仓库中已实现且未改动的既有代码无需重复测试。
- 验收过程产生的临时脚本与截图放在会话临时目录，**不要提交至仓库**。

---

## 2. 合规验证清单

- **许可与离线合规**：新增代码完全独立实现（未复制无许可或 GPL 仓库源码）；交付工程内零外网请求（无在线字体/CDN 依赖），可直接通过 `file://` 离线运行。
- **交付结构与工程保护**：未误覆盖已有成品工程；目录完整包含 `project.json`、`index.html`、`spine-webgl.js`、`model-pack.js`、`wallpaper-app.js`、`preview.gif`（以及按需的 `backdrop.webp`、`voices/`、`entrance.mp3`）；语音音频以独立 MP3 存于 `voices/` 懒加载，未打入 `model-pack.js`；`project.json` 合法 JSON 且语音子项已配置 `condition` 条件显隐。
- **交互与字幕规范**：播放 `Interact`/`Special` 期间无视后续点击；字幕一次性展示完整台词（禁止逐字打字机效果）、播完停留 3.5s 淡出且 `pointer-events: none`；无独立入场动画的时装不强行绑定入场语音。

---

## 3. 功能验证清单

- **新增生成代码验证（如有）**：若为该皮肤新写了 CDN 补全脚本（如 3D 网格/材质提取）或自定义预设，确认脚本可独立跑通、产物正确写入 `assets/<slug>/` 并挂载进 `layers.json`，且已随 `export-wallpaper.mjs` 正确打包。
- **零报错**：`file://` 打开 `index.html` 全程 `console.error` 与 `pageerror` 为 `0`，无贴图/音频/CORS 加载异常。
- **构图与渲染**：16:10 视口下人物主体、背景覆盖、3D 蒙皮自遮挡与图层前后顺序与官方参考图一致。
- **动作与入场状态机**：点击画布触发 `Interact`（动作期间忽略二次点击，结束后回 `Idle`）；有入场动画的时装验证 `Entrance` → `Start` → `Idle` 及浏览器自动播放策略拦截后的首次点击解锁。
- **语音与字幕（若已接入）**：点击立即触发交谈语音与完整字幕；验证语种切换（含方言）、字幕开关、生日/周年当天金色主题问候及闲置语音错峰触发。
- **动态预览图**：`preview.gif` 与当前取景及补全后画面一致（如 184×184、40 帧覆盖完整 `Idle` 循环）。

---

## 4. 标准验收方法（怎么测）

1. **静态与资产完整性检查**：
   - 核对导出目录必需文件列表、`JSON.parse(project.json)`、`voices/voices.json` 中每条音频路径在 `voices/` 下实际存在；
   - 确认未在仓库工作区残留临时测试文件或截图。
2. **Playwright 无头 Chromium `file://` 实测**：
   - 使用项目已安装的 `playwright-core` 启动 Chromium（SwiftShader WebGL2），启动参数：
     ```text
     --use-gl=angle --use-angle=swiftshader --enable-webgl --ignore-gpu-blocklist --allow-file-access-from-files
     ```
     （测 Wallpaper Engine 无限制自动播放时可附加 `--autoplay-policy=no-user-gesture-required`；测普通浏览器拦截解锁时保持默认策略。）
   - 视口设为 `1280×800`（16:10），直接 `page.goto('file://<绝对路径>/index.html')`，监听 `page.on('console')`、`page.on('pageerror')`、`page.on('requestfailed')` 断言零错误。
   - **视觉核对**：在 `Idle` 关键帧调用 `page.screenshot(...)` 存入临时目录，与官方立绘对比构图、背景补边及 3D/特效层叠关系。
   - **交互与属性实测**：用 `page.mouse.click(640, 400)` 触发点击互动与语音，检查左下角字幕 DOM 内容一次性完整呈现且 `pointer-events === 'none'`；通过 `page.evaluate(() => window.wallpaperPropertyListener.applyUserProperties(...))` 实时切换语种、开关字幕、将 `voice_birthday` 设为当天 `MM-DD` 验证金色主题与自动问候。
3. **预览图核对**：
   - 用 `.venv/bin/python`（Pillow）读取 `preview.gif`，检查尺寸、帧数与首/中/末帧画面是否匹配当前取景。
