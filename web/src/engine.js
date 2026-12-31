/**
 * Core WebGL Live2D (Spine 3.8 + Unity Mesh/Effect Layers + Unity Particle Systems) Engine
 * for arkpedia-l2d-assets exported models.
 */

import { ShaderManager, createLayerTexture } from './shaderManager.js';
import { LayerRenderer } from './layerRenderer.js';
import { SkinnedMeshRenderer } from './skinnedRenderer.js';
import { ParticleWorld } from './particleSim.js';
import { ParticleRenderer } from './particleRenderer.js';

const WALLPAPER_REFERENCE_ASPECT = 16 / 10;

/**
 * Decode an image URL with premultiplyAlpha: 'none' so premultiplied Spine atlas pages
 * and straight-alpha layer textures retain exact channel values.
 */
async function loadImageExact(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch image ${url}: ${res.status}`);
  const blob = await res.blob();
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
    } catch {
      // fallback to HTMLImageElement
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      resolve(img);
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(objUrl);
      reject(e);
    };
    img.src = objUrl;
  });
}

function createOrthoMatrix(left, right, bottom, top) {
  const m = new Float32Array(16);
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  m[0] = -2 * lr;
  m[5] = -2 * bt;
  m[10] = -1;
  m[12] = (left + right) * lr;
  m[13] = (top + bottom) * bt;
  m[15] = 1;
  return m;
}

export class L2DEngine {
  constructor(canvas, { wallpaper = false, antialias = true } = {}) {
    this.canvas = canvas;
    this.wallpaper = wallpaper;
    const opts = { alpha: true, premultipliedAlpha: true, antialias, preserveDrawingBuffer: !wallpaper, depth: true };
    const gl = canvas.getContext('webgl2', opts) || canvas.getContext('webgl', opts);
    if (!gl) throw new Error('WebGL is not supported in this browser.');
    this.gl = gl;

    // Spine 3.8 WebGL setup
    const spine = window.spine;
    if (!spine || !spine.webgl) {
      throw new Error('Spine 3.8 WebGL runtime (vendor/spine-3.8/spine-webgl.js) is not loaded.');
    }
    spine.webgl.GLTexture.DISABLE_UNPACK_PREMULTIPLIED_ALPHA_WEBGL = true;

    this.spineCtx = new spine.webgl.ManagedWebGLRenderingContext(gl);
    this.spineShader = spine.webgl.Shader.newTwoColoredTextured(this.spineCtx);
    this.spineBatcher = new spine.webgl.PolygonBatcher(this.spineCtx, true);
    this.skeletonRenderer = new spine.webgl.SkeletonRenderer(this.spineCtx, true);
    this.skeletonRenderer.premultipliedAlpha = true;

    this.shaderManager = new ShaderManager(gl);
    this.layerRenderer = new LayerRenderer(gl, this.shaderManager);
    this.skinnedRenderer = new SkinnedMeshRenderer(gl, this.shaderManager);
    this.particleRenderer = new ParticleRenderer(gl, this.shaderManager);

    // Loaded model state
    this.modelMeta = null;
    this.skeleton = null;
    this.animState = null;
    this.atlas = null;
    this.atlasTextures = [];
    this.layersData = null;
    this.layerTextures = [];
    this.skinnedData = null;
    this.skinnedTextures = [];
    this.particleWorld = null;

    // Playback & camera state
    this.currentAnim = 'Idle';
    this.globalTime = 0;
    this.animTime = 0;
    this.playing = true;
    this.speed = 1.0;

    // Visibility toggles
    this.showSkeleton = true;
    this.showLayers = true;
    this.showEffects = true;
    this.showParticles = true;

    // Camera (center x, y in skeleton units, zoom multiplier)
    this.bounds = { x: -500, y: 0, width: 1000, height: 1400 };
    this.camera = { x: 0, y: 700, zoom: 1.0, baseHeight: 1500 };
    this.bgColor = [0.055, 0.07, 0.105, 1.0];

    // Loop
    this._rafId = null;
    this._lastTs = 0;
    this._fpsFrames = 0;
    this._fpsAccum = 0;
    this.fps = 60;
    this.onStats = null;
    this.onAnimComplete = null;
  }

  async loadModel(basePath, onProgress = null) {
    this._unloadModel();
    const report = (msg, pct) => {
      if (onProgress) onProgress(msg, pct);
    };

    report('Loading model.json...', 5);
    const model = await (await fetch(`${basePath}/model.json`)).json();
    this.modelMeta = model;

    // 1. Load Spine atlas & page textures
    report('Loading Spine atlas & textures...', 15);
    const atlasText = await (await fetch(`${basePath}/${model.atlas.file}`)).text();
    const pageBitmaps = new Map();
    await Promise.all(
      (model.textures || []).map(async (tex) => {
        const img = await loadImageExact(`${basePath}/${tex.file}`);
        pageBitmaps.set(tex.file, img);
      })
    );

    const spine = window.spine;
    const gl = this.gl;
    this.atlasTextures = [];
    this.atlas = new spine.TextureAtlas(atlasText, (pageName) => {
      const img = pageBitmaps.get(pageName);
      if (!img) throw new Error(`Missing atlas page texture: ${pageName}`);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      const glTex = new spine.webgl.GLTexture(this.spineCtx, img, false);
      glTex.setFilters(spine.TextureFilter.Linear, spine.TextureFilter.Linear);
      glTex.setWraps(spine.TextureWrap.ClampToEdge, spine.TextureWrap.ClampToEdge);
      this.atlasTextures.push(glTex);
      return glTex;
    });

    // 2. Load Spine skeleton (.skel or .json)
    report('Parsing Spine 3.8 skeleton...', 35);
    const attachmentLoader = new spine.AtlasAttachmentLoader(this.atlas);
    let skeletonData;
    if (model.skeleton.format === 'binary') {
      const buf = await (await fetch(`${basePath}/${model.skeleton.file}`)).arrayBuffer();
      const binary = new spine.SkeletonBinary(attachmentLoader);
      skeletonData = binary.readSkeletonData(new Uint8Array(buf));
    } else {
      const jsonText = await (await fetch(`${basePath}/${model.skeleton.file}`)).text();
      const jsonLoader = new spine.SkeletonJson(attachmentLoader);
      skeletonData = jsonLoader.readSkeletonData(jsonText);
    }

    this.skeleton = new spine.Skeleton(skeletonData);
    this.skeleton.setToSetupPose();

    const stateData = new spine.AnimationStateData(skeletonData);
    stateData.defaultMix = 0.25;
    for (const mix of model.mixes || []) {
      if (skeletonData.findAnimation(mix.from) && skeletonData.findAnimation(mix.to)) {
        stateData.setMix(mix.from, mix.to, mix.duration);
      }
    }
    this.animState = new spine.AnimationState(stateData);
    this.animState.addListener({
      complete: (entry) => {
        if (entry.trackIndex === 0 && !entry.loop) {
          // Return smoothly to Idle after Interact / Special / Start finishes
          this.setAnimation('Idle', true);
          if (this.onAnimComplete) this.onAnimComplete(entry.animation.name);
        }
      },
    });

    this.skeletonRenderer.premultipliedAlpha = model.premultipliedAlpha !== false;

    // Extra playback tracks if defined
    if (model.playback && Array.isArray(model.playback.extraTracks)) {
      for (const et of model.playback.extraTracks) {
        if (skeletonData.findAnimation(et.name)) {
          this.animState.setAnimation(et.track, et.name, true);
        }
      }
    }

    // 3. Load layers.json, skinnedMeshes.json & layerParticles.json + all layer textures
    this.layersData = null;
    this.skinnedData = null;
    this.skinnedTextures = [];
    this.particleWorld = null;
    this.layerTextures = [];

    if (model.layers?.file) {
      report('Loading mesh & effect layers...', 50);
      const layers = await (await fetch(`${basePath}/${model.layers.file}`)).json();
      this.layersData = layers;

      let skinnedDoc = null;
      if (layers.skinnedMeshes?.file) {
        report('Loading 3D skinned meshes...', 55);
        skinnedDoc = await (await fetch(`${basePath}/${layers.skinnedMeshes.file}`)).json();
        this.skinnedData = skinnedDoc;
      }

      let particlesDoc = null;
      if (layers.particles?.file) {
        report('Loading particle systems...', 60);
        particlesDoc = await (await fetch(`${basePath}/${layers.particles.file}`)).json();
      }

      const allTexDefs = [
        ...(layers.textures || []),
        ...(layers.effectTextures || []),
        ...(particlesDoc?.textures || []),
      ];

      report(`Loading ${allTexDefs.length} effect & particle textures...`, 70);
      let loaded = 0;
      const texArray = new Array(allTexDefs.length);
      await Promise.all(
        allTexDefs.map(async (td, idx) => {
          const img = await loadImageExact(`${basePath}/${td.file}`);
          texArray[idx] = createLayerTexture(gl, img, td.wrap || ['repeat', 'repeat']);
          if (typeof img.close === 'function') img.close();
          loaded++;
          if (loaded % 6 === 0 || loaded === allTexDefs.length) {
            report(`Loaded textures (${loaded}/${allTexDefs.length})...`, 70 + Math.round((loaded / allTexDefs.length) * 25));
          }
        })
      );
      this.layerTextures = texArray;

      if (skinnedDoc?.textures?.length) {
        const skinnedTexArray = new Array(skinnedDoc.textures.length);
        await Promise.all(
          skinnedDoc.textures.map(async (td, idx) => {
            const img = await loadImageExact(`${basePath}/${td.file}`);
            skinnedTexArray[idx] = createLayerTexture(gl, img, td.wrap || ['repeat', 'repeat']);
            if (typeof img.close === 'function') img.close();
          })
        );
        this.skinnedTextures = skinnedTexArray;
      }

      if (particlesDoc) {
        this.particleWorld = new ParticleWorld(particlesDoc, 249);
      }
    }

    // Clean up atlas ImageBitmaps
    for (const img of pageBitmaps.values()) {
      if (typeof img.close === 'function') img.close();
    }

    // 4. Frame camera from bounds (prefer effectBounds / layers.bounds / model.bounds)
    const b = this.layersData?.effectBounds || this.layersData?.bounds || model.bounds || { x: -500, y: 0, width: 1000, height: 1400 };
    this.bounds = b;
    this.resetCamera();

    // 5. Start Idle animation & step 0 to pose skeleton + prewarm particles
    this.globalTime = 0;
    this.animTime = 0;
    this.setAnimation('Idle', true, true);
    this.animState.update(0);
    this.animState.apply(this.skeleton);
    this.skeleton.updateWorldTransform();
    if (this.particleWorld) {
      this.particleWorld.update(0, this._frameCtx(null));
    }

    report('Ready', 100);
    return {
      skinId: model.skinId,
      dynIllustId: model.dynIllustId,
      spineVersion: model.spineVersion,
      animations: Object.entries(model.animations || {}).map(([name, duration]) => ({ name, duration })),
      layerCount: this.layersData ? this.layersData.draw.length : 0,
      particleSystemCount: this.particleWorld ? this.particleWorld.systems.length : 0,
    };
  }

  _unloadModel() {
    this.layerRenderer.clearCache();
    this.skinnedRenderer.clearCache();
    const gl = this.gl;
    for (const t of this.atlasTextures) {
      if (t && typeof t.dispose === 'function') t.dispose();
    }
    this.atlasTextures = [];
    for (const t of this.layerTextures) {
      if (t) gl.deleteTexture(t);
    }
    this.layerTextures = [];
    for (const t of this.skinnedTextures) {
      if (t) gl.deleteTexture(t);
    }
    this.skinnedTextures = [];
    this.skeleton = null;
    this.animState = null;
    this.atlas = null;
    this.layersData = null;
    this.skinnedData = null;
    this.particleWorld = null;
  }

  resetCamera() {
    const b = this.bounds;
    // Frame slightly tighter around the character + key effects so Muelsyse fills the viewport nicely
    const charB = this.modelMeta?.bounds || b;
    const cx = charB.x + charB.width * 0.5;
    const cy = charB.y + charB.height * 0.5;
    const h = Math.max(charB.height * 1.28, b.height * 0.92);
    this.camera.x = cx;
    this.camera.y = cy;
    this.camera.baseHeight = h;
    this.camera.zoom = 1.0;
  }

  setAnimation(name, loop = null, instant = false) {
    if (!this.animState || !this.skeleton) return;
    if (!this.skeleton.data.findAnimation(name)) return;
    const shouldLoop = loop !== null ? loop : name === 'Idle';
    this.currentAnim = name;
    this.animTime = 0;
    const entry = this.animState.setAnimation(0, name, shouldLoop);
    if (instant) {
      entry.mixDuration = 0;
    }
  }

  setBackground(rgba) {
    this.bgColor = rgba;
  }

  start() {
    if (this._rafId != null) return;
    this._lastTs = performance.now();
    const tick = (ts) => {
      this._rafId = requestAnimationFrame(tick);
      const rawDt = Math.min((ts - this._lastTs) / 1000, 0.1);
      this._lastTs = ts;

      this._fpsFrames++;
      this._fpsAccum += rawDt;
      if (this._fpsAccum >= 0.5) {
        this.fps = Math.round(this._fpsFrames / this._fpsAccum);
        this._fpsFrames = 0;
        this._fpsAccum = 0;
        if (this.onStats) {
          this.onStats({
            fps: this.fps,
            particles: this.particleWorld ? this.particleWorld.getTotalAlive() : 0,
            anim: this.currentAnim,
            animTime: this.animTime,
          });
        }
      }

      const dt = this.playing ? rawDt * this.speed : 0;
      this.step(dt);
      this.render();
    };
    this._rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (this._rafId != null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  step(dt) {
    if (!this.skeleton || !this.animState) return;
    if (dt > 0) {
      this.globalTime += dt;
      this.animTime += dt;
      this.animState.update(dt);
      this.animState.apply(this.skeleton);
      this.skeleton.updateWorldTransform();
      if (this.particleWorld) {
        this.particleWorld.update(dt, this._frameCtx(null));
      }
    }
  }

  _resizeCanvas() {
    const { clientWidth, clientHeight } = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const scale = this.renderScale ? dpr * this.renderScale : Math.min(dpr, 2);
    const w = Math.max(1, Math.floor(clientWidth * scale));
    const h = Math.max(1, Math.floor(clientHeight * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return { w, h };
  }

  _computeMVP(w, h) {
    const aspect = w / Math.max(h, 1);
    const frameAspect = this.wallpaper ? Math.min(aspect, WALLPAPER_REFERENCE_ASPECT) : aspect;
    const visW = (this.camera.baseHeight / this.camera.zoom) * frameAspect;
    const visH = visW / aspect;
    const left = this.camera.x - visW * 0.5;
    const right = this.camera.x + visW * 0.5;
    const bottom = this.camera.y - visH * 0.5;
    const top = this.camera.y + visH * 0.5;
    return createOrthoMatrix(left, right, bottom, top);
  }

  _frameCtx(mvp) {
    return {
      skeleton: this.skeleton,
      textures: this.layerTextures,
      mvp,
      currentAnim: this.currentAnim,
      globalTime: this.globalTime,
      animTime: this.animTime,
      showEffects: this.showEffects,
    };
  }

  _computeSeparatorRanges() {
    const seps = this.layersData?.separators || [];
    if (seps.length === 0 || !this.skeleton) {
      return [[-1, -1]];
    }
    const sepSet = new Set(seps);
    const order = this.skeleton.drawOrder;
    const cutIndices = [];
    for (let i = 0; i < order.length; i++) {
      if (sepSet.has(order[i].data.name)) {
        cutIndices.push(i);
      }
    }
    const ranges = [];
    let start = 0;
    for (const cut of cutIndices) {
      ranges.push([start, cut - 1]);
      start = cut;
    }
    ranges.push([start, order.length - 1]);
    return ranges;
  }

  _drawSkeletonPart(partIndex, ranges, mvp) {
    if (!this.showSkeleton || !this.skeleton) return;
    const range = ranges[partIndex];
    if (!range) return;
    const [startSlot, endSlot] = range;
    if (startSlot >= 0 && endSlot < startSlot) return;

    const gl = this.gl;
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);

    this.spineShader.bind();
    this.spineShader.setUniformi(window.spine.webgl.Shader.SAMPLER, 0);
    this.spineShader.setUniform4x4f(window.spine.webgl.Shader.MVP_MATRIX, mvp);

    this.spineBatcher.begin(this.spineShader);
    this.skeletonRenderer.draw(this.spineBatcher, this.skeleton, startSlot, endSlot);
    this.spineBatcher.end();
    this.spineShader.unbind();
  }

  render() {
    const gl = this.gl;
    const { w, h } = this._resizeCanvas();
    gl.viewport(0, 0, w, h);
    gl.clearColor(this.bgColor[0], this.bgColor[1], this.bgColor[2], this.bgColor[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (!this.skeleton) return;

    const mvp = this._computeMVP(w, h);
    const ctx = this._frameCtx(mvp);

    if (!this.layersData || !this.layersData.draw) {
      this._drawSkeletonPart(0, [[-1, -1]], mvp);
      return;
    }

    const ranges = this._computeSeparatorRanges();
    const drawList = this.layersData.draw;

    for (let i = 0; i < drawList.length; i++) {
      const entry = drawList[i];
      if (entry.part !== undefined) {
        this._drawSkeletonPart(entry.part, ranges, mvp);
      } else if (entry.layer !== undefined) {
        if (this.showLayers) {
          this.layerRenderer.draw('layer', entry.layer, ctx);
        }
      } else if (entry.effect !== undefined) {
        if (this.showLayers && this.showEffects) {
          this.layerRenderer.draw('effect', entry.effect, ctx);
        }
      } else if (entry.tilted !== undefined) {
        if (this.showLayers && this.showEffects) {
          this.layerRenderer.draw('tilted', entry.tilted, ctx);
        }
      } else if (entry.skinned !== undefined) {
        if (this.showLayers && this.skinnedData) {
          this.skinnedRenderer.drawRun(entry.skinned, this.skinnedData, this.skinnedTextures, ctx);
        }
      } else if (entry.particles !== undefined) {
        if (this.showParticles && this.particleWorld) {
          this.particleRenderer.drawRun(entry.particles, this.particleWorld, ctx);
        }
      }
    }
  }

  panByPixels(dx, dy) {
    const visH = this.camera.baseHeight / this.camera.zoom;
    const scale = visH / Math.max(this.canvas.clientHeight, 1);
    this.camera.x -= dx * scale;
    this.camera.y += dy * scale;
  }

  zoomAtFactor(factor) {
    this.camera.zoom = Math.min(Math.max(this.camera.zoom * factor, 0.25), 5.0);
  }

  dispose() {
    this.stop();
    this._unloadModel();
    this.layerRenderer.dispose();
    this.skinnedRenderer.dispose();
    this.particleRenderer.dispose();
    this.shaderManager.dispose();
  }
}
