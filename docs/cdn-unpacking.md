# 官方 CDN 素材解包与 3D 渲染技术手册

> 适用场景：导出基础立绘后与官方预览核对发现缺失可见元素（如 `layers.json` 的 `omitted` 字段出现 `skinned > 0`、`custom` 着色器或 `externalTexture`），需要从鹰角官方 CDN 拉取 `.dat`/`.ab` 解包补全，或维护渲染器与 3D 蒙皮管线时。

---

## 1. 缺失素材排查

1. 将渲染结果与官方立绘预览核对，并检查 `assets/<slug>/layers.json` 的 `omitted` 字段。
2. 若发现 `skinned > 0`（3D `SkinnedMeshRenderer`）、`custom` 着色器或 `externalTexture` 导致可见元素缺失（如 `char_2025_shu_nlc_1` 缺失旋转水车），按本手册从官方 CDN 补全。
3. 现成复用示例（一键拉取并补全黍《源远流长》3D 水车）：
   ```bash
   .venv/bin/python scripts/extract-shu-waterwheel.py
   ```

---

## 2. 定位与下载 `.dat` / `.ab`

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
   - **干员语音包**：`audio/sound_beta_2/voice_cn/<char>.ab`（普通话）、`voice/<char>.ab`（日语）、`voice_en/<char>.ab`（英语）、`voice_kr/<char>.ab`（韩语）、`voice_custom/<wordkey>.ab`（方言 / 意大利语 / 西班牙语 / 德语 / 法语 / 俄语 / 联动语音等全部特殊语种）；节日扩展语音在 `extra_*` 包或 `torappu.prts.wiki`。
3. **`.dat` 命名转换与解压**：
   - 去掉 `.ab` 后缀，将 `/` 替换为 `_`、`#` 替换为 `__`，再追加 `.dat`（例：`arts/dynchars/char_2025_shu_nlc#1.ab` → `arts_dynchars_char_2025_shu_nlc__1.dat`）。
   - 下载地址：`https://ak.hycdn.cn/assetbundle/official/Android/assets/{resVersion}/{dat_name}`。
   - `.dat` 本质为标准 **ZIP 压缩包**，解压后即得 `.ab`。

---

## 3. `UnityPy` + `LZ4AK` 解包要点

- 明日方舟 v2.5.04+ 对 AssetBundle 块使用自定义 **LZ4AK** 压缩（头标记为 `CompressionFlags.LZHAM`），解包前须替换 `UnityPy.helpers.CompressionHelper.DECOMPRESSION_MAP[CompressionFlags.LZHAM]`：
  - 每个序列的 token 字节：**低 4 位为 literal length、高 4 位为 match length**（互换高低 4 位还原标准 LZ4）。
  - 2 字节 match offset：**大端序**（交换高低字节还原小端序），再交由 `lz4.block.decompress`。
- **UnityPy 1.26 避坑**：连续解析多个包或解释器退出 GC 时易触发 C 扩展段错误/abort，脚本开头应调用 `gc.disable()` 并在结束前使用 `os._exit(0)` 退出。

---

## 4. 3D `SkinnedMeshRenderer` 解码与渲染约定

参考实现见 [`scripts/extract-shu-waterwheel.py`](../scripts/extract-shu-waterwheel.py) 与 [`web/src/skinnedRenderer.js`](../web/src/skinnedRenderer.js)：

- **坐标与相机**：以根 Prefab（`dyn_illust_*`）Transform 为原点，Unity 单位 × `100` = Spine 骨架单位；正交相机下 Unity 左手系 `+Z` 朝屏幕内（较小 `+Z` 更靠近相机），WebGL 线性映射至 NDC `[-1, +1]` 并启用 `DEPTH_TEST (LEQUAL)`、正面裁剪 `gl.frontFace(gl.CW)` + `gl.cullFace(gl.BACK)`，绘制结束后恢复 2D 状态。
- **网格与蒙皮**：从 `Mesh.m_VertexData`（16 字节对齐 stream）读取 `pos`（channel 0）、`uv`（channel 4，兼容 float32/float16）、`BlendIndices`（channel 13），配合 `m_BindPose` 与 `m_Bones` 计算 `boneWorld * bindPose` 进行 GPU 刚性蒙皮。贴图导出无损 WebP，Unity v-up UV 在 WebGL 采样 top-down 图片时取 `(u, 1.0 - v)`。
- **动画解码**：`m_StreamedClip` 帧头 `<fI`，关键帧 `<Iffff`；`typeID=4, attribute=4` 为 `LocalEulerAnglesRaw`（Unity `ZXY` 内旋顺序）；`typeID=137, customType=22` 材质属性按 `(kind << 28) | (crc32(propName) & 0x0FFFFFFF)` 编码（`0..3` 向量 `x/y/z/w` 如 `_MainTex_ST`，`4..7` 颜色 `r/g/b/a`，`8` float）。
- **资产挂载**：输出 `skinnedMeshes.json` 与 `.webp` 贴图，在 `layers.json` 顶层添加 `"skinnedMeshes"` 引用，并按 Unity `(sortingOrder, -z)` 顺序在 `draw` 中插入 `{"skinned": [...]}`。

---

## 5. 核心渲染技术栈

- **Spine 3.8**：`.skel` + `.atlas` + 预乘 Alpha `page*.webp`（`DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = true`），支持 `mixes`、`separators`、`extraTracks`。
- **Unity 网格与 Torappu 特效层 (`layers.json`)**：普通图层、流光扭曲 (`distort`)、单/双溶解 (`dissolve`)、边缘光 (`edge`)、色彩映射 (`ramp`)、3D 倾斜图层 (`tilted`)、`BoneFollower` 与 Mecanim 状态机。
- **Unity 3D 蒙皮网格 (`skinnedMeshes.json`)**：GPU 刚性蒙皮、正交深度自遮挡、`CW` 正面裁剪与 `_MainTex_ST` 滚动动画。
- **Unity 粒子系统 (`layerParticles.json`)**：`billboard`/`stretched`/`mesh`、形状/曲线/渐变、轨道/力场/噪声/限速、序列帧、自定义顶点流、预热与子发射器。
