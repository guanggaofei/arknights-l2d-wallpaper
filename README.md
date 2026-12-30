# Arknights Dynamic L2D Exporter & Web Previewer

从 [`arkpedia/arkpedia-l2d-assets`](https://github.com/arkpedia/arkpedia-l2d-assets) 导出《明日方舟》动态立绘（Spine 3.8 骨骼 + Unity 网格/着色器特效层 + Unity 粒子系统），并在本地浏览器中完整还原动态效果。

目前已导出 10 套动态壁纸，涵盖阿米娅、夕、缪尔赛思、遥和黍。发布版默认启用静态网格缓存、抗锯齿和 100% 渲染比例，帧率跟随 Wallpaper Engine 全局设置。

## 源码归档

Git 跟踪项目根目录中的源码和制作说明。游戏素材、预览图、视频、成品工程与 ZIP 均留在本地。克隆源码后，使用自己有权使用的素材填充 `assets/`，并按 Spine Runtimes 许可准备 `vendor/spine-3.8/spine-webgl.js`。

## 快速开始

### 1. 启动网页预览服务
```bash
npm run serve
```
然后在浏览器打开：`http://127.0.0.1:4173/`

### 2. 导出其他角色动态立绘
查看仓库中所有可用角色：
```bash
node scripts/export-model.mjs --list
# 按关键词筛选（例如 mlyss）：
node scripts/export-model.mjs --list mlyss
```

导出任意角色（支持 `skinId`、`slug` 或按角色 ID 一键导出全部时装）：
```bash
# 导出单个皮肤
node scripts/export-model.mjs char_249_mlyss@ambienceSynesthesia#6
# 一键导出某个角色的全部动态立绘时装
node scripts/export-model.mjs --char char_2015_dusk
```
导出完成后会自动校验 SHA-256 并更新 `assets/catalog.json`，刷新网页即可在右上角下拉框中切换预览。

## 技术特性
- **Spine 3.8 WebGL 渲染**：完整加载 `.skel` 二进制骨骼、`.atlas` 图集与预乘 Alpha (`premultipliedAlpha: true`) 的 `page*.webp` 贴图，支持动画交叉融合 (`mixes`) 与渲染分割器 (`separators`)。
- **Unity 网格与 Torappu 特效着色器 (`layers.json`)**：支持普通图层、流光扭曲 (`distort`)、单/双溶解 (`dissolve`)、边缘光 (`edge`)、色彩映射 (`ramp`)、3D 倾斜图层 (`tilted`)、骨骼跟随 (`BoneFollower`) 与 Mecanim 动画状态机 (`Idle` / `Interact` / `Special`)。
- **Unity 粒子系统 (`layerParticles.json`)**：完整还原 `billboard`、`stretched`、`mesh` 渲染模式，发射器形状、曲线/渐变、轨道/力场/噪声/限速、序列帧、自定义顶点流 (`_HGCUSTOMVERTEXSTREAM_ON`)、预热 (`prewarm`) 与子发射器 (`sub-emitters`)。

## 3. 导出 Idle 循环 MP4 视频
```bash
# 默认导出 2560x1440 60fps 的 Idle 无缝循环 H.264 MP4（位于 videos/）
node scripts/export-video.mjs char_249_mlyss_2 char_2015_dusk_nian_7 char_2015_dusk_nian_12

# 可自定义分辨率（例如 4K 3840x2160）或循环圈数
node scripts/export-video.mjs char_249_mlyss_2 --width 3840 --height 2160 --fps 60 --loops 1
```

## 4. 导出 Wallpaper Engine 互动网页壁纸工程
```bash
# 重建全部发布版工程（素材有问题的 char_2015_dusk_2 会自动跳过）
npm run export-wallpaper -- --all

# 为指定模型生成独立工程文件夹（位于 wallpaper-engine/<slug>/）
node scripts/export-wallpaper.mjs char_249_mlyss_2 char_2015_dusk_nian_7 char_2015_dusk_nian_12

# 重建黍的精二立绘、《春日宴》和《源远流长》
node scripts/export-wallpaper.mjs char_2025_shu_2 char_2025_shu_nian_11 char_2025_shu_nlc_1

```
每个工程文件夹可直接导入 Wallpaper Engine。通过「打开壁纸」→「从文件打开」选择 `index.html`，也可复制到 `Wallpaper Engine/projects/myprojects/` 后在编辑器中打开。

### 壁纸制作要求

- **取景**按完整的 `Idle` 循环检查 16:10 画面。主体包括人物和手持物，通常接近居中。主体原本偏在一侧，或旁边有重要场景元素时，可以偏置镜头。
- **背景覆盖**对于高而窄的立绘，优先尝试让原背景接近、贴住或略超出两侧边缘，同时尽量完整保留人物。头部和角必须完整，尾尖或鞋尖允许少量出画，尽量保留每只脚。两者无法兼顾时，优先保证人物达到上述可见范围，再尽量减少两侧空缺。剩余空缺可用低对比度的模糊背景补齐。《源远流长》正式版采用方案 C。
- **动作**按素材支持的动画配置。默认循环 `Idle`，点击播放 `Interact`，静置约 60 秒后自动播放 `Special`，默认随机浮动 ±15 秒，可在壁纸属性中调整。两个动作播放期间忽略后续点击，结束后回到 `Idle`。取景要求以 `Idle` 为准，其他动作可以出画，镜头保持固定。
- **入场与特例**有入场动画时，`Start` 在启动后播放一次，随后进入 `Idle`，独立入场可以使用专门的镜头。阿米娅《于万千宇宙之中》骑乘版从胸部近景拉远到腰部，再切入骑乘 `Start`。待机只按骑手取景，骑乘版只播放入场和待机。站姿版依次播放 8 段点击动作，《寰宇独奏》使用标准互动动作。
- **画质与性能**保留静态网格缓存。默认启用抗锯齿和 100% 内部渲染比例，抗锯齿可切换，内部渲染比例可调至 50%–100%。帧率跟随 Wallpaper Engine 的全局设置，收到设置前使用 30 FPS。切换抗锯齿会重建画布并回到待机。
- **交付**使用清楚的角色和时装名称，每套提供独立网页工程、`project.json`、`index.html` 和与当前取景匹配的动态 `preview.gif`。合集收录已确认的发布工程。素材有问题的 `char_2015_dusk_2`（墨龙出卷）跳过导出。

## 目录结构
- `scripts/export-model.mjs`：从 `arkpedia-l2d-assets` 下载、校验并导出模型资源的 CLI 工具
- `scripts/export-video.mjs`：无头 Chromium WebGL2 + ffmpeg 60fps Idle MP4 视频导出工具
- `scripts/export-wallpaper.mjs`：Wallpaper Engine 网页型互动壁纸工程导出工具（全内嵌零 CORS）
- `scripts/serve.mjs`：零依赖本地 HTTP 静态预览服务器
- `assets/`：本地导出的模型文件与目录索引 `catalog.json`
- `videos/`：导出的 60fps Idle MP4 动态壁纸视频
- `wallpaper-engine/`：按角色时装独立打包的 Wallpaper Engine 工程文件夹
- `vendor/spine-3.8/`：官方 EsotericSoftware Spine 3.8 WebGL 运行时
- `web/`：前端 WebGL 渲染引擎与交互式预览页面
