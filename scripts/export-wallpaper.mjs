#!/usr/bin/env node
/**
 * Export an Arknights dynamic illustration as a standalone Wallpaper Engine Web Wallpaper project.
 *
 * Output folder: wallpaper-engine/<slug>/
 *   - project.json        (Wallpaper Engine manifest + user properties)
 *   - preview.gif         (animated thumbnail)
 *   - index.html          (frameless WebGL wallpaper, classic scripts — 100% file:// safe)
 *   - spine-webgl.js      (Spine 3.8 WebGL runtime)
 *   - model-pack.js       (embedded model JSON, atlas, skeleton binary & lossless WebP textures)
 *   - wallpaper-app.js    (self-contained WebGL L2D engine + Wallpaper Engine interaction state machine)
 *
 * Start plays once at launch, after any separate entrance scene.
 * Interaction rules for models with matching clips:
 *   1. Clicking desktop triggers `Interact`
 *   2. Idle loops `Idle`
 *   3. Staying idle for ~60s (randomized ±15s, configurable in Wallpaper Engine) triggers `Special`
 *   4. While `Interact`, `Special`, or a non-idle voice line is playing, further clicks are ignored until completion
 *
 * Usage:
 *   node scripts/export-wallpaper.mjs char_249_mlyss_2 char_2015_dusk_nian_7 char_2015_dusk_nian_12
 *   node scripts/export-wallpaper.mjs --all
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT, 'assets');
const PRESETS_DIR = path.join(ROOT, 'presets');
const OUT_ROOT = path.join(ROOT, 'wallpaper-engine');

// Each wallpaper keeps its own preset file at presets/<slug>.json.
export async function loadWallpaperPreset(slug) {
  const presetPath = path.join(PRESETS_DIR, `${slug}.json`);
  try {
    return JSON.parse(await fs.readFile(presetPath, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

export async function listWallpaperPresets() {
  try {
    const entries = await fs.readdir(PRESETS_DIR);
    return entries.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function stripModuleSyntax(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '');
}

async function buildWallpaperAppJS() {
  const files = [
    path.join(ROOT, 'web/src/shaderManager.js'),
    path.join(ROOT, 'web/src/layerRenderer.js'),
    path.join(ROOT, 'web/src/skinnedRenderer.js'),
    path.join(ROOT, 'web/src/particleSim.js'),
    path.join(ROOT, 'web/src/particleRenderer.js'),
    path.join(ROOT, 'web/src/voiceManager.js'),
    path.join(ROOT, 'web/src/engine.js'),
  ];

  const parts = [];
  for (const f of files) {
    const raw = await fs.readFile(f, 'utf8');
    parts.push(`// ===== ${path.basename(f)} =====\n${stripModuleSyntax(raw)}`);
  }

  const bootstrap = `
// ===== Embedded Pack Loader & Wallpaper Engine Controller =====

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function decodeEmbeddedWebP(b64) {
  const bytes = base64ToUint8Array(b64);
  const blob = new Blob([bytes], { type: 'image/webp' });
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
    } catch (_) {}
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

L2DEngine.prototype.loadFromPack = async function (pack, opening = false) {
  this._unloadModel();
  const model = pack.model;
  this.modelMeta = model;

  // 1. Decode Spine atlas pages from embedded base64 WebP
  const pageBitmaps = new Map();
  await Promise.all(
    (model.textures || []).map(async (tex) => {
      const b64 = pack.textures[tex.file];
      if (!b64) throw new Error('Missing embedded page texture: ' + tex.file);
      pageBitmaps.set(tex.file, await decodeEmbeddedWebP(b64));
    })
  );

  const spine = window.spine;
  const gl = this.gl;
  this.atlasTextures = [];
  this.atlas = new spine.TextureAtlas(pack.atlasText, (pageName) => {
    const img = pageBitmaps.get(pageName);
    if (!img) throw new Error('Missing atlas page: ' + pageName);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const glTex = new spine.webgl.GLTexture(this.spineCtx, img, false);
    glTex.setFilters(spine.TextureFilter.Linear, spine.TextureFilter.Linear);
    glTex.setWraps(spine.TextureWrap.ClampToEdge, spine.TextureWrap.ClampToEdge);
    this.atlasTextures.push(glTex);
    return glTex;
  });

  // 2. Parse Spine 3.8 skeleton
  const attachmentLoader = new spine.AtlasAttachmentLoader(this.atlas);
  let skeletonData;
  if (model.skeleton.format === 'binary') {
    const bytes = base64ToUint8Array(pack.skeletonBase64);
    const binary = new spine.SkeletonBinary(attachmentLoader);
    skeletonData = binary.readSkeletonData(bytes);
  } else {
    const jsonLoader = new spine.SkeletonJson(attachmentLoader);
    skeletonData = jsonLoader.readSkeletonData(pack.skeletonJsonText);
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
      if (entry.trackIndex === 0 && !entry.loop && !this._lipSyncSeq) {
        const finishedName = entry.animation.name;
        this.setAnimation('Idle', true);
        if (this.onAnimComplete) this.onAnimComplete(finishedName);
      }
    },
  });

  this.skeletonRenderer.premultipliedAlpha = model.premultipliedAlpha !== false;

  if (model.playback && Array.isArray(model.playback.extraTracks)) {
    for (const et of model.playback.extraTracks) {
      if (skeletonData.findAnimation(et.name)) {
        this.animState.setAnimation(et.track, et.name, true);
      }
    }
  }

  // 3. Layers, 3D Skinned Meshes & Particles
  this.layersData = pack.layers || null;
  this.skinnedData = pack.skinnedMeshes || null;
  this.skinnedTextures = [];
  this.particleWorld = null;
  this.layerTextures = [];

  if (this.layersData) {
    const particlesDoc = pack.particles || null;
    const allTexDefs = [
      ...(this.layersData.textures || []),
      ...(this.layersData.effectTextures || []),
      ...(particlesDoc ? particlesDoc.textures || [] : []),
    ];

    const texArray = new Array(allTexDefs.length);
    await Promise.all(
      allTexDefs.map(async (td, idx) => {
        const b64 = pack.textures[td.file];
        if (!b64) return;
        const img = await decodeEmbeddedWebP(b64);
        texArray[idx] = createLayerTexture(gl, img, td.wrap || ['repeat', 'repeat']);
        if (typeof img.close === 'function') img.close();
      })
    );
    this.layerTextures = texArray;

    if (this.skinnedData && this.skinnedData.textures && this.skinnedData.textures.length) {
      const skinnedTexArray = new Array(this.skinnedData.textures.length);
      await Promise.all(
        this.skinnedData.textures.map(async (td, idx) => {
          const b64 = pack.textures[td.file];
          if (!b64) return;
          const img = await decodeEmbeddedWebP(b64);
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

  for (const img of pageBitmaps.values()) {
    if (typeof img.close === 'function') img.close();
  }

  const b = (this.layersData && (this.layersData.bounds || this.layersData.effectBounds)) || model.bounds || { x: -500, y: 0, width: 1000, height: 1400 };
  this.bounds = b;
  this.resetCamera();

  this.globalTime = 0;
  this.animTime = 0;
  this.setAnimation(opening ? 'Start' : 'Idle', !opening, true);
  this.animState.update(0);
  this.animState.apply(this.skeleton);
  this.skeleton.updateWorldTransform();
  if (this.particleWorld) {
    this.particleWorld.update(0, this._frameCtx(null));
  }
};

(function initWallpaper() {
  let canvas = document.getElementById('wallpaper-canvas');
  const pack = window.__ARKNIGHTS_MODEL_PACK__;
  if (!canvas || !pack) return;

  let engine = new L2DEngine(canvas, { wallpaper: true });

  // User-configurable settings (synced via Wallpaper Engine project.json properties)
  const settings = {
    baseCamera: pack.camera || null,
    bgColor: pack.bg || [0.04, 0.06, 0.10, 1.0],
    zoom: 1.0,
    offsetX: 0,
    offsetY: 0,
    speed: 1.0,
    clickInteract: true,
    specialEnabled: true,
    specialInterval: 60, // seconds
    specialJitter: 15,   // +/- seconds random jitter
    showEffects: true,
    showParticles: true,
    fpsLimit: 0,         // Wallpaper Engine global limit
    antialias: true,
    renderScale: 1,
    paused: false,
  };

  // Entrance and Start run once before ordinary idle playback.
  //   - 'Idle': loops Idle, counts idleElapsed, accepts desktop clicks -> 'Interact'
  //   - 'Interact' / 'Special': locks out ALL clicks until animation AND non-idle voice complete -> returns to 'Idle'
  let ready = false;
  let entrance = null;
  let state = pack.entrance ? 'Entrance' : pack.model.animations.Start ? 'Start' : 'Idle';
  let idleElapsed = 0;
  let nextSpecialDelay = rollSpecialDelay();
  const voiceMgr = pack.voices ? new VoiceManager(pack.voices, { specialDelay: nextSpecialDelay }) : null;
  if (voiceMgr) {
    if (pack.lipSync && pack.lipSync.envelopes) {
      voiceMgr.setLipSyncEnvelopes(pack.lipSync.envelopes, pack.lipSync.envelopeFps || 30);
    }
    voiceMgr.onPlaybackStart = (category) => {
      if (category !== 'entrance' && pack.lipSync && pack.lipSync.blendAnimation && !engine._lipSyncSeq && engine.startStandaloneMouth) {
        engine.startStandaloneMouth(pack.lipSync.blendAnimation, () => voiceMgr.getAudioLevel(), 'Talk_1');
      }
    };
    voiceMgr.onPlaybackEnd = (category) => {
      if (category !== 'idle' && engine.endLipSyncVoice) engine.endLipSyncVoice();
      if (engine.stopStandaloneMouth) engine.stopStandaloneMouth();
    };
  }

  function rollSpecialDelay() {
    if (!pack.actions.Special.length) return null;
    const jitter = (Math.random() * 2 - 1) * settings.specialJitter;
    return Math.max(5, settings.specialInterval + jitter);
  }

  function applyCamera() {
    const frames = entrance?.modelMeta.camera?.frames;
    if (frames?.length > 1) {
      const t = entrance.animTime;
      let i = 1;
      while (i < frames.length - 1 && frames[i][0] < t) i++;
      const a = frames[i - 1], b = frames[i];
      const u = Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0])));
      const sample = k => a[k] + (b[k] - a[k]) * u;
      Object.assign(entrance.camera, {
        x: sample(1), y: sample(2), baseHeight: sample(3), zoom: 1,
      });
    }
    if (settings.baseCamera) {
      engine.camera.x = settings.baseCamera.x + settings.offsetX;
      engine.camera.y = settings.baseCamera.y + settings.offsetY;
      engine.camera.baseHeight = settings.baseCamera.baseHeight;
      engine.camera.zoom = (settings.baseCamera.zoom || 1.0) * settings.zoom;
    } else {
      const aspect = Math.max(canvas.clientWidth, 1) / Math.max(canvas.clientHeight, 1);
      const lb = (engine.layersData && engine.layersData.bounds) || engine.bounds;
      engine.camera.x = lb.x + lb.width * 0.5 + settings.offsetX;
      engine.camera.y = lb.y + lb.height * 0.5 + settings.offsetY;
      engine.camera.baseHeight = Math.min(lb.height, lb.width / Math.min(aspect, WALLPAPER_REFERENCE_ASPECT));
      engine.camera.zoom = settings.zoom;
    }
  }

  function applyAllSettings() {
    canvas.style.backgroundColor = 'rgb(' + settings.bgColor.slice(0, 3).map(v => Math.round(v * 255)).join(',') + ')';
    for (const scene of entrance ? [engine, entrance] : [engine]) {
      scene.setBackground([0, 0, 0, 0]);
      scene.renderScale = settings.renderScale;
      scene.showEffects = settings.showEffects;
      scene.showParticles = settings.showParticles;
    }
    applyCamera();
  }

  function parseWEColor(str) {
    if (!str || typeof str !== 'string') return null;
    const nums = str.trim().split(/\\s+/).map(Number);
    if (nums.length >= 3 && nums.every(Number.isFinite)) {
      return [nums[0], nums[1], nums[2], 1.0];
    }
    return null;
  }

  // WebGL fixes MSAA at context creation. Keep the old canvas visible while loading.
  let activeAA = true;
  let switching = false;
  async function syncAntialias() {
    if (state === 'Entrance' || state === 'Start') return;
    if (!ready || switching || activeAA === settings.antialias) return;
    switching = true;
    const requested = settings.antialias;
    const nextCanvas = canvas.cloneNode(false);
    let next;
    try {
      next = new L2DEngine(nextCanvas, { wallpaper: true, antialias: requested });
      await next.loadFromPack(pack);
      if (settings.antialias !== requested) return;
      const previous = engine;
      next.onAnimComplete = previous.onAnimComplete;
      canvas.replaceWith(nextCanvas);
      canvas = nextCanvas;
      engine = next;
      activeAA = requested;
      state = 'Idle';
      idleElapsed = 0;
      nextSpecialDelay = rollSpecialDelay();
      applyAllSettings();
      engine.render();
      previous.dispose();
      previous.gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch (error) {
      console.error('Antialias switch failed', error);
    } finally {
      if (next && next !== engine) next.dispose();
      switching = false;
    }
  }

  // Wallpaper Engine property & pause listener
  window.wallpaperPropertyListener = {
    applyUserProperties(props) {
      if (props.bgcolor) {
        const c = parseWEColor(props.bgcolor.value);
        if (c) settings.bgColor = c;
      }
      if (props.antialias) settings.antialias = Boolean(props.antialias.value);
      if (props.renderscale) settings.renderScale = Math.max(0.5, Math.min(1, Number(props.renderscale.value) / 100 || 1));
      if (props.zoom) settings.zoom = Number(props.zoom.value) || 1.0;
      if (props.offsetx) settings.offsetX = Number(props.offsetx.value) || 0;
      if (props.offsety) settings.offsetY = Number(props.offsety.value) || 0;
      if (props.speed) settings.speed = Number(props.speed.value) || 1.0;
      if (props.clickinteract) settings.clickInteract = Boolean(props.clickinteract.value);
      if (props.specialenabled) settings.specialEnabled = Boolean(props.specialenabled.value);
      if (props.specialinterval) {
        settings.specialInterval = Math.max(5, Number(props.specialinterval.value) || 60);
        nextSpecialDelay = rollSpecialDelay();
      }
      if (props.specialjitter) {
        settings.specialJitter = Math.max(0, Number(props.specialjitter.value) || 0);
        nextSpecialDelay = rollSpecialDelay();
      }
      if (props.showeffects) settings.showEffects = Boolean(props.showeffects.value);
      if (props.showparticles) settings.showParticles = Boolean(props.showparticles.value);
      if (voiceMgr) {
        const vp = {};
        if (props.voicelang) vp.lang = props.voicelang.value;
        if (props.voicevolume) vp.volume = Number(props.voicevolume.value) / 100;
        if (props.showsubtitle) vp.showSubtitle = Boolean(props.showsubtitle.value);
        if (props.idlevoiceenabled) vp.idleEnabled = Boolean(props.idlevoiceenabled.value);
        if (props.idlevoiceinterval) vp.idleInterval = Number(props.idlevoiceinterval.value);
        if (props.idlevoicejitter) vp.idleJitter = Number(props.idlevoicejitter.value);
        if (props.birthday !== undefined) vp.birthday = props.birthday.value;
        if (props.anniversary !== undefined) vp.anniversary = props.anniversary.value;
        if (props.newyear !== undefined) vp.newyear = props.newyear.value;
        if (Object.keys(vp).length) voiceMgr.updateSettings(vp);
      }
      applyAllSettings();
      syncAntialias();
    },
    applyGeneralProperties(props) {
      if (props.fps != null) {
        settings.fpsLimit = Math.max(0, Number(props.fps) || 0);
      }
    },
    setPaused(isPaused) {
      settings.paused = Boolean(isPaused);
      if (voiceMgr) voiceMgr.setPaused(settings.paused);
    },
  };

  engine.onAnimComplete = function () {
    const finishedStart = state === 'Start';
    state = 'Idle';
    idleElapsed = 0;
    nextSpecialDelay = rollSpecialDelay();
    if (finishedStart) syncAntialias();
  };

  // Keep the interaction lock independent of each costume's clip names.
  const actionIndex = { Interact: 0, Special: 0 };
  const lipSync = pack.lipSync || null;
  const lipSyncIds = lipSync && lipSync.voiceToActionIds ? Object.values(lipSync.voiceToActionIds) : [];
  let lipSyncFallbackIdx = 0;

  function triggerLipSyncAction(actionId, kind = 'Interact') {
    if (!lipSync || !lipSync.actions || !actionId) return false;
    const seq = lipSync.actions[actionId];
    if (!seq || !engine.startLipSyncSequence) return false;
    const started = engine.startLipSyncSequence(actionId, seq, {
      blendAnimation: lipSync.blendAnimation || null,
      isVoiceActive: () => Boolean(voiceMgr && voiceMgr.isPlaying && voiceMgr.currentCategory !== 'idle'),
      getAudioLevel: () => (voiceMgr && voiceMgr.getAudioLevel ? voiceMgr.getAudioLevel() : -1),
    });
    if (started) {
      state = kind;
      idleElapsed = 0;
    }
    return started;
  }

  function triggerAction(kind) {
    if (!ready || settings.paused || state !== 'Idle') return;
    if (kind === 'Special' && lipSync && lipSync.actions && lipSync.actions.line_sp) {
      if (triggerLipSyncAction('line_sp', 'Special')) return;
    }
    const clips = pack.actions[kind];
    if (!clips.length) return;
    const clip = clips[actionIndex[kind]];
    if (!engine.skeleton || !engine.skeleton.data.findAnimation(clip)) return;
    actionIndex[kind] = (actionIndex[kind] + 1) % clips.length;
    state = kind;
    idleElapsed = 0;
    engine.setAnimation(clip, false);
  }

  if (pack.actions.Interact.length || lipSyncIds.length || voiceMgr) {
    window.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !ready || settings.paused) return;
      if (voiceMgr && voiceMgr.unlockBlockedAudio()) return;
      const voiceBusy = Boolean(voiceMgr && voiceMgr.isPlaying && voiceMgr.currentCategory !== 'idle');
      if (pack.actions.Interact.length || lipSyncIds.length) {
        if (state !== 'Idle' || voiceBusy) return;
        if (settings.clickInteract) {
          if (lipSync && lipSync.voiceToActionIds) {
            const line = voiceMgr ? voiceMgr.onClickInteract() : null;
            const mapped = line && line.id ? lipSync.voiceToActionIds[line.id] : null;
            if (mapped && triggerLipSyncAction(mapped, 'Interact')) return;
            if (!line && lipSyncIds.length) {
              const fallbackId = lipSyncIds[lipSyncFallbackIdx % lipSyncIds.length];
              lipSyncFallbackIdx = (lipSyncFallbackIdx + 1) % lipSyncIds.length;
              if (triggerLipSyncAction(fallbackId, 'Interact')) return;
            }
            triggerAction('Interact');
          } else {
            triggerAction('Interact');
            if (voiceMgr) voiceMgr.onClickInteract();
          }
        } else if (voiceMgr) {
          voiceMgr.onClickInteract();
        }
      } else if (voiceMgr && state !== 'Entrance' && !voiceBusy) {
        voiceMgr.onClickInteract();
      }
    });
    if (voiceMgr) {
      window.addEventListener('keydown', () => {
        if (ready && !settings.paused) voiceMgr.unlockBlockedAudio();
      });
    }
  }

  window.addEventListener('resize', () => {
    applyCamera();
  });

  // Load pack and run custom frame loop with idle->Special timer & FPS limiter
  async function loadScenes() {
    await engine.loadFromPack(pack, Boolean(pack.model.animations.Start));
    if (pack.entrance) {
      // Preload both skeletons on the same WebGL context for a gapless cut.
      entrance = new L2DEngine(canvas, { wallpaper: true });
      await entrance.loadFromPack(pack.entrance, true);
      delete pack.entrance;
    }
  }

  loadScenes().then(() => {
    applyAllSettings();
    // Pre-warm particles smoothly across 1 Idle cycle so wallpaper starts lush immediately
    const idleDur = (pack.model.animations && pack.model.animations.Idle) || 4;
    const warmSec = Math.min(Math.max(idleDur, 4), 10);
    const warmSteps = Math.round(warmSec * 30);
    if (state === 'Idle') {
      for (let i = 0; i < warmSteps; i++) engine.step(1 / 30);
    }
    (entrance || engine).render();

    ready = true;
    syncAntialias();
    let lastTs = performance.now();
    let deadline = lastTs;
    let previousFps = 0;

    function tick(ts) {
      requestAnimationFrame(tick);
      if (settings.paused || document.hidden) {
        deadline = lastTs = ts;
        return;
      }

      const fps = settings.fpsLimit || 30;
      const interval = 1000 / fps;
      if (fps !== previousFps) {
        deadline = lastTs + interval;
        previousFps = fps;
      }
      if (ts + 0.5 < deadline) return;
      // Carry fractional frame time across refreshes without replaying missed frames.
      deadline += interval;
      if (deadline <= ts + 0.5) deadline = ts + interval;
      const elapsed = Math.max(0, (ts - lastTs) / 1000);
      lastTs = ts;
      advanceFrame(Math.min(elapsed, Math.max(0.1, 1 / fps)));
    }

    function advanceFrame(dt) {
      let step = dt * settings.speed;
      if (entrance) {
        // Cut at the authored white transition, before the entrance clip's tail.
        const cut = entrance.modelMeta.end ?? entrance.modelMeta.animations.Start;
        const remaining = cut - entrance.animTime;
        if (step < remaining) {
          entrance.step(step);
          if (voiceMgr) voiceMgr.tickEntrance(entrance.animTime);
          applyCamera();
          entrance.render();
          return;
        }
        step -= remaining;
        entrance.dispose();
        entrance.spineBatcher.dispose();
        entrance.spineShader.dispose();
        entrance = null;
        state = pack.model.animations.Start ? 'Start' : 'Idle';
        if (state === 'Idle') syncAntialias();
      }
      if (state === 'Idle' && pack.actions.Special.length && settings.specialEnabled) {
        idleElapsed += dt;
        if (idleElapsed >= nextSpecialDelay) {
          triggerAction('Special');
        }
      }
      if (voiceMgr) {
        voiceMgr.tickIdle(dt, state === 'Idle');
      }
      engine.step(step);
      engine.render();
    }

    requestAnimationFrame(tick);
  }).catch((err) => {
    console.error('Failed to load Wallpaper Engine L2D pack:', err);
  });
})();
`;

  return `(function () {\n'use strict';\n\n${parts.join('\n\n')}\n\n${bootstrap}\n})();\n`;
}

async function readScene(srcDir, model) {
  const atlasText = await fs.readFile(path.join(srcDir, model.atlas.file), 'utf8');

  let skeletonBase64 = null;
  let skeletonJsonText = null;
  if (model.skeleton.format === 'binary') {
    const buf = await fs.readFile(path.join(srcDir, model.skeleton.file));
    skeletonBase64 = buf.toString('base64');
  } else {
    skeletonJsonText = await fs.readFile(path.join(srcDir, model.skeleton.file), 'utf8');
  }

  const layerDir = path.join(srcDir, path.dirname(model.layers?.file || '.'));
  let layers = null;
  let skinnedMeshes = null;
  let particles = null;
  if (model.layers?.file) {
    layers = JSON.parse(await fs.readFile(path.join(srcDir, model.layers.file), 'utf8'));
    if (layers.skinnedMeshes?.file) {
      skinnedMeshes = JSON.parse(await fs.readFile(path.join(layerDir, layers.skinnedMeshes.file), 'utf8'));
    }
    if (layers.particles?.file) {
      particles = JSON.parse(await fs.readFile(path.join(layerDir, layers.particles.file), 'utf8'));
    }
  }

  // Atlas pages are relative to the model, effect textures to layers.json.
  const textures = {};
  async function embed(dir, defs = []) {
    for (const { file } of defs) {
      textures[file] = (await fs.readFile(path.join(dir, file))).toString('base64');
    }
  }
  await embed(srcDir, model.textures);
  await embed(layerDir, layers?.textures);
  await embed(layerDir, layers?.effectTextures);
  await embed(layerDir, skinnedMeshes?.textures);
  await embed(layerDir, particles?.textures);
  return { model, atlasText, skeletonBase64, skeletonJsonText, layers, skinnedMeshes, particles, textures };
}

function availableActions(model, preset) {
  return {
    Interact: preset.actions?.Interact || (model.animations.Interact ? ['Interact'] : []),
    Special: model.animations.Special ? ['Special'] : [],
  };
}

async function readVoices(srcDir) {
  const voiceJsonPath = path.join(srcDir, 'voices', 'voices.json');
  try {
    return JSON.parse(await fs.readFile(voiceJsonPath, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function copyVoicesDir(srcDir, outDir, voicesDoc) {
  if (!voicesDoc) return;
  const srcVoices = path.join(srcDir, 'voices');
  const dstVoices = path.join(outDir, 'voices');
  await fs.rm(dstVoices, { recursive: true, force: true });
  await fs.cp(srcVoices, dstVoices, { recursive: true });
  const entSfx = voicesDoc.entrance?.sfx || voicesDoc.entrance?.file;
  if (entSfx) {
    const entSrc = path.join(srcDir, entSfx);
    const entDst = path.join(outDir, entSfx);
    await fs.copyFile(entSrc, entDst).catch(() => {});
  }
}

async function buildModelPackJS(slug, srcDir, model, voices = null, preset = {}) {
  const pack = {
    slug,
    ...await readScene(srcDir, model),
    entrance: model.entrance?.animations?.Start ? await readScene(srcDir, model.entrance) : undefined,
    voices: voices || undefined,
    lipSync: preset.lipSync || undefined,
    actions: availableActions(model, preset),
    camera: preset.camera || null,
    bg: preset.bg || [0.04, 0.06, 0.10, 1.0],
  };

  return `window.__ARKNIGHTS_MODEL_PACK__ = ${JSON.stringify(pack)};\n`;
}

function buildProjectJson(slug, model, voices = null, preset = {}) {
  const bg = preset.bg || [0.04, 0.06, 0.10, 1.0];
  const bgStr = `${bg[0].toFixed(3)} ${bg[1].toFixed(3)} ${bg[2].toFixed(3)}`;

  const actions = availableActions(model, preset);
  const project = {
    contentrating: 'Everyone',
    description: preset.description || `Arknights Dynamic Illustration (${model.skinId}) — Spine 3.8 + Unity Effects & Particles. Click desktop for Interact; auto-plays Special after ~60s idle.`,
    file: 'index.html',
    general: {
      properties: {
        antialias: {
          order: 12, text: '抗锯齿（切换后返回待机） / MSAA',
          type: 'bool', value: true,
        },
        renderscale: {
          order: 13, text: '内部渲染比例（%） / Render scale',
          type: 'slider', min: 50, max: 100, step: 5, value: 100,
        },
        schemecolor: {
          order: 0,
          text: 'ui_browse_properties_scheme_color',
          type: 'color',
          value: bgStr,
        },
        bgcolor: {
          order: 1,
          text: '背景颜色 / Background Color',
          type: 'color',
          value: bgStr,
        },
        zoom: {
          order: 2,
          text: '画面缩放 / Camera Zoom',
          type: 'slider',
          min: 0.4,
          max: 2.5,
          step: 0.05,
          value: 1.0,
          fraction: true,
          precision: 2,
        },
        offsetx: {
          order: 3,
          text: '水平偏移 / Offset X',
          type: 'slider',
          min: -600,
          max: 600,
          step: 10,
          value: 0,
        },
        offsety: {
          order: 4,
          text: '垂直偏移 / Offset Y',
          type: 'slider',
          min: -600,
          max: 600,
          step: 10,
          value: 0,
        },
        speed: {
          order: 5,
          text: '播放速度 / Animation Speed',
          type: 'slider',
          min: 0.2,
          max: 2.0,
          step: 0.05,
          value: 1.0,
          fraction: true,
          precision: 2,
        },
        clickinteract: {
          order: 6,
          text: '点击桌面触发 Interact',
          type: 'bool',
          value: true,
        },
        specialenabled: {
          order: 7,
          text: '静置自动触发 Special',
          type: 'bool',
          value: true,
        },
        specialinterval: {
          order: 8,
          text: '静置触发间隔(秒) / Special Delay',
          type: 'slider',
          min: 15,
          max: 180,
          step: 5,
          value: 60,
        },
        specialjitter: {
          order: 9,
          text: '随机浮动范围(±秒) / Random Jitter',
          type: 'slider',
          min: 0,
          max: 30,
          step: 5,
          value: 15,
        },
        showeffects: {
          order: 10,
          text: '启用着色器特效 / Effect Shaders',
          type: 'bool',
          value: true,
        },
        showparticles: {
          order: 11,
          text: '启用粒子系统 / Particle Systems',
          type: 'bool',
          value: true,
        },
      },
    },

    tags: ['Anime', 'Game'],
    title: preset.title || `Arknights L2D - ${slug}`,
    type: 'web',
    version: 1,
  };
  const properties = project.general.properties;
  properties.info_repo = {
    order: -3,
    text: 'https://github.com/guanggaofei/arknights-l2d-wallpaper',
    type: 'text',
  };
  properties.info_usage = {
    order: -2,
    text: '可调整尺寸与位置，可点击互动，可切换语言',
    type: 'text',
  };
  if (project.description) {
    properties.info_desc = {
      order: -1,
      text: project.description.replace(/\r?\n/g, '<br>'),
      type: 'text',
    };
  }
  if (!actions.Interact.length) delete properties.clickinteract;
  if (!actions.Special.length) {
    delete properties.specialenabled;
    delete properties.specialinterval;
    delete properties.specialjitter;
  }
  if (voices && Array.isArray(voices.languages) && voices.languages.length) {
    properties.voicelang = {
      order: 20,
      text: '干员语音语言 / Voice Language',
      type: 'combo',
      value: voices.defaultLang || voices.languages[0].code,
      options: [
        ...voices.languages.map((l) => ({ label: l.cv ? `${l.label} (CV: ${l.cv})` : l.label, value: l.code })),
        { label: '关闭语音 / Off', value: 'off' },
      ],
    };
    properties.voicevolume = {
      order: 21,
      condition: 'voicelang.value != "off"',
      text: '语音音量（%） / Voice Volume',
      type: 'slider',
      min: 0,
      max: 100,
      step: 5,
      value: 80,
    };
    properties.showsubtitle = {
      order: 22,
      condition: 'voicelang.value != "off"',
      text: '显示左下角语音字幕 / Show Subtitle',
      type: 'bool',
      value: true,
    };
    properties.idlevoiceenabled = {
      order: 23,
      condition: 'voicelang.value != "off"',
      text: '闲置自动播放语音 / Idle Voice',
      type: 'bool',
      value: true,
    };
    properties.idlevoiceinterval = {
      order: 24,
      condition: 'voicelang.value != "off" && idlevoiceenabled.value == true',
      text: '闲置语音间隔(秒) / Idle Voice Delay',
      type: 'slider',
      min: 15,
      max: 180,
      step: 5,
      value: 120,
    };
    properties.idlevoicejitter = {
      order: 25,
      condition: 'voicelang.value != "off" && idlevoiceenabled.value == true',
      text: '闲置语音随机浮动(±秒) / Idle Voice Jitter',
      type: 'slider',
      min: 0,
      max: 30,
      step: 5,
      value: 30,
    };
    properties.birthday = {
      order: 26,
      condition: 'voicelang.value != "off"',
      text: '生日日期 (MM-DD，留空关闭) / Birthday',
      type: 'textinput',
      value: '',
    };
    properties.anniversary = {
      order: 27,
      condition: 'voicelang.value != "off"',
      text: '周年庆典日期 (MM-DD) / Anniversary',
      type: 'textinput',
      value: '05-01',
    };
    properties.newyear = {
      order: 28,
      condition: 'voicelang.value != "off"',
      text: '新年祝福日期 (MM-DD，留空关闭) / New Year',
      type: 'textinput',
      value: '01-01',
    };
  }
  return project;
}

function buildIndexHtml(title, hasBackdrop) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: 100%; height: 100%; overflow: hidden; background: #000; user-select: none; }
    #wallpaper-canvas { display: block; width: 100vw; height: 100vh; ${hasBackdrop ? 'background: url("backdrop.webp") center / cover no-repeat;' : ''} }
  </style>
</head>
<body>
  <canvas id="wallpaper-canvas"></canvas>
  <script src="spine-webgl.js"></script>
  <script src="model-pack.js"></script>
  <script src="wallpaper-app.js"></script>
</body>
</html>
`;
}

async function resolveSpineRuntime() {
  const candidates = [
    path.join(ROOT, 'vendor/spine-3.8/spine-webgl.js'),
    path.join(OUT_ROOT, 'char_2025_shu_nlc_1/spine-webgl.js'),
  ];
  for (const p of candidates) {
    try {
      return await fs.readFile(p);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  throw new Error(
    'Missing Spine 3.8 WebGL runtime. Place spine-webgl.js at vendor/spine-3.8/spine-webgl.js before exporting.'
  );
}

let _skinTableCache = null;

async function loadSkinTable() {
  if (_skinTableCache) return _skinTableCache;
  const cachePath = path.join(ASSETS_DIR, '.skin-table-cache.json');
  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    _skinTableCache = JSON.parse(raw).charSkins || {};
    return _skinTableCache;
  } catch (err) {
    if (err.code !== 'ENOENT') return {};
  }
  try {
    const res = await fetch('https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel/skin_table.json');
    if (!res.ok) return {};
    const text = await res.text();
    const doc = JSON.parse(text);
    _skinTableCache = doc.charSkins || {};
    await fs.mkdir(ASSETS_DIR, { recursive: true });
    await fs.writeFile(cachePath, text).catch(() => {});
    return _skinTableCache;
  } catch {
    return {};
  }
}

async function lookupOfficialSkinDescription(skinId) {
  if (!skinId) return null;
  const skins = await loadSkinTable();
  const baseId = String(skinId).split('^')[0];
  const ds = skins[baseId]?.displaySkin;
  if (!ds) return null;
  const clean = (s) => (s ? String(s).replace(/<[^>]+>/g, '').trim() : '');
  return clean(ds.dialog) || clean(ds.content) || null;
}

export async function exportWallpaperProject(slug, appJS = null, opts = {}) {
  const srcDir = path.join(ASSETS_DIR, slug);
  const model = JSON.parse(await fs.readFile(path.join(srcDir, 'model.json'), 'utf8'));
  const outName = opts.outName || slug;
  const outDir = path.join(OUT_ROOT, outName);
  await fs.mkdir(outDir, { recursive: true });

  const bundledApp = appJS || (await buildWallpaperAppJS());
  const preset = await loadWallpaperPreset(slug);
  if (!preset.description) {
    const officialDesc = await lookupOfficialSkinDescription(model.skinId);
    if (officialDesc) preset.description = officialDesc;
  }
  const voices = await readVoices(srcDir);
  const modelPackJS = await buildModelPackJS(slug, srcDir, model, voices, preset);
  const projectJson = buildProjectJson(slug, model, voices, preset);
  if (opts.title) projectJson.title = opts.title;
  // Only curated models include camera-matched previews and blurred backgrounds.
  const mediaDir = path.join(srcDir, 'wallpaper');
  const media = new Set(await fs.readdir(mediaDir).catch(err => {
    if (err.code === 'ENOENT') return [];
    throw err;
  }));
  for (const file of ['preview.gif', 'backdrop.webp']) {
    const dst = path.join(outDir, file);
    if (media.has(file)) {
      // Preserve an existing custom preview.gif when re-exporting to a custom --out folder
      if (file === 'preview.gif' && opts.outName) {
        const exists = await fs.access(dst).then(() => true, () => false);
        if (exists) continue;
      }
      await fs.copyFile(path.join(mediaDir, file), dst);
    } else if (!(file === 'preview.gif' && opts.outName)) {
      await fs.rm(dst, { force: true });
    }
  }
  await copyVoicesDir(srcDir, outDir, voices);
  if (media.has('preview.gif')) projectJson.preview = 'preview.gif';
  const spineSrc = await resolveSpineRuntime();

  await Promise.all([
    fs.writeFile(path.join(outDir, 'project.json'), JSON.stringify(projectJson, null, 2) + '\n', 'utf8'),
    fs.writeFile(path.join(outDir, 'index.html'), buildIndexHtml(projectJson.title, media.has('backdrop.webp')), 'utf8'),
    fs.writeFile(path.join(outDir, 'spine-webgl.js'), spineSrc),
    fs.writeFile(path.join(outDir, 'model-pack.js'), modelPackJS, 'utf8'),
    fs.writeFile(path.join(outDir, 'wallpaper-app.js'), bundledApp, 'utf8'),
  ]);

  const packSizeMB = (Buffer.byteLength(modelPackJS, 'utf8') / (1024 * 1024)).toFixed(2);
  console.log(`Exported Wallpaper Engine project -> ${outDir} (model-pack.js: ${packSizeMB} MB)`);
  return outDir;
}

// CLI entry
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let outName = null;
  let title = null;
  const slugs = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) {
      outName = args[++i];
    } else if (args[i] === '--title' && args[i + 1]) {
      title = args[++i];
    } else {
      slugs.push(args[i]);
    }
  }
  let targets = slugs;
  if (targets.length === 0 || targets[0] === '--all') {
    const cat = JSON.parse(await fs.readFile(path.join(ASSETS_DIR, 'catalog.json'), 'utf8'));
    targets = cat.models.map((m) => m.slug);
  }
  const appJS = await buildWallpaperAppJS();
  for (const slug of targets) {
    await exportWallpaperProject(slug, appJS, {
      outName: targets.length === 1 ? outName : null,
      title: targets.length === 1 ? title : null,
    });
  }
}
