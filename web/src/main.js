import { L2DEngine } from './engine.js';
import { VoiceManager } from './voiceManager.js';

const canvas = document.getElementById('l2d-canvas');
const stageWrap = document.getElementById('stage-wrap');
const loadingOverlay = document.getElementById('loading-overlay');
const loadingFill = document.getElementById('loading-fill');
const loadingMsg = document.getElementById('loading-msg');

const hudSkinId = document.getElementById('hud-skin-id');
const hudSpineVer = document.getElementById('hud-spine-ver');
const hudStats = document.getElementById('hud-stats');

const modelSelect = document.getElementById('model-select');
const modelMeta = document.getElementById('model-meta');
const animButtonsEl = document.getElementById('anim-buttons');
const chkLoop = document.getElementById('chk-loop');
const btnPlayPause = document.getElementById('btn-play-pause');
const btnRestart = document.getElementById('btn-restart');
const btnScreenshot = document.getElementById('btn-screenshot');
const speedSlider = document.getElementById('speed-slider');
const speedValue = document.getElementById('speed-value');

const chkSkeleton = document.getElementById('chk-skeleton');
const chkLayers = document.getElementById('chk-layers');
const chkEffects = document.getElementById('chk-effects');
const chkParticles = document.getElementById('chk-particles');

const btnZoomIn = document.getElementById('btn-zoom-in');
const btnZoomOut = document.getElementById('btn-zoom-out');
const btnResetCam = document.getElementById('btn-reset-cam');
const panel = document.getElementById('panel');
const btnTogglePanel = document.getElementById('btn-toggle-panel');

const voiceSection = document.getElementById('voice-section');
const voiceLangSelect = document.getElementById('voice-lang-select');
const chkSubtitle = document.getElementById('chk-subtitle');
const btnVoiceTalk = document.getElementById('btn-voice-talk');
const btnVoiceEntrance = document.getElementById('btn-voice-entrance');

let voiceMgr = null;
let entranceVoiceTimer = null;

const BG_PRESETS = {
  midnight: [0, 0, 0, 0], // lets CSS radial gradient show through cleanly
  black: [0, 0, 0, 1],
  slate: [0.118, 0.161, 0.231, 1],
  transparent: [0, 0, 0, 0],
  light: [0.886, 0.91, 0.941, 1],
};

let engine;
try {
  engine = new L2DEngine(canvas);
  engine.setBackground(BG_PRESETS.midnight);
  window.__L2D_ENGINE__ = engine;
} catch (err) {
  console.error(err);
  loadingMsg.textContent = `初始化失败: ${err.message}`;
  throw err;
}

engine.onStats = ({ fps, particles, anim, animTime }) => {
  hudStats.textContent = `FPS: ${fps} · Particles: ${particles} · Anim: ${anim} (${animTime.toFixed(1)}s)`;
};

engine.onAnimComplete = () => {
  highlightAnimButton(engine.currentAnim);
};

function highlightAnimButton(name) {
  for (const btn of animButtonsEl.querySelectorAll('button')) {
    btn.classList.toggle('active', btn.dataset.anim === name);
  }
}

function setLoading(visible, msg = '', pct = 0) {
  loadingOverlay.classList.toggle('hidden', !visible);
  if (msg) loadingMsg.textContent = msg;
  loadingFill.style.width = `${pct}%`;
}

async function loadSelectedModel(slug) {
  setLoading(true, `Loading ${slug}...`, 5);
  try {
    const info = await engine.loadModel(`/assets/${slug}`, (msg, pct) => {
      setLoading(true, msg, pct);
    });

    hudSkinId.textContent = info.skinId;
    hudSpineVer.textContent = `Spine ${info.spineVersion}`;
    modelMeta.textContent =
      `${info.dynIllustId}\nDraw entries: ${info.layerCount} · Particle systems: ${info.particleSystemCount}`;

    // Build animation buttons
    animButtonsEl.innerHTML = '';
    for (const anim of info.animations) {
      const btn = document.createElement('button');
      btn.className = 'btn anim-btn';
      btn.dataset.anim = anim.name;
      btn.innerHTML = `<span>${anim.name}</span><span class="anim-dur">${anim.duration.toFixed(2)}s</span>`;
      btn.addEventListener('click', () => {
        const forceLoop = anim.name === 'Idle' || chkLoop.checked;
        engine.setAnimation(anim.name, forceLoop);
        highlightAnimButton(anim.name);
      });
      animButtonsEl.appendChild(btn);
    }
    highlightAnimButton(engine.currentAnim);
    await loadVoicesForModel(slug);
    setLoading(false, 'Ready', 100);
  } catch (err) {
    console.error(err);
    loadingMsg.textContent = `加载失败: ${err.message}`;
  }
}

function disposeVoiceManager() {
  if (entranceVoiceTimer) {
    clearTimeout(entranceVoiceTimer);
    entranceVoiceTimer = null;
  }
  if (voiceMgr) {
    voiceMgr.stop();
    voiceMgr._stopSfx?.();
    if (voiceMgr._subtitleEl?.root) voiceMgr._subtitleEl.root.remove();
    if (voiceMgr._hintEl) voiceMgr._hintEl.remove();
    voiceMgr = null;
  }
  voiceSection.style.display = 'none';
  btnVoiceEntrance.style.display = 'none';
}

async function loadVoicesForModel(slug) {
  disposeVoiceManager();
  try {
    const res = await fetch(`/assets/${slug}/voices/voices.json`);
    if (!res.ok) return;
    const doc = await res.json();
    voiceMgr = new VoiceManager(doc, { baseUrl: `/assets/${slug}` });
    voiceMgr.updateSettings({ showSubtitle: chkSubtitle.checked });
    window.__PREVIEW_VOICE__ = voiceMgr;

    voiceLangSelect.innerHTML = '';
    for (const lang of doc.languages || []) {
      const opt = document.createElement('option');
      opt.value = lang.code;
      opt.textContent = lang.cv ? `${lang.label} (CV: ${lang.cv})` : lang.label;
      voiceLangSelect.appendChild(opt);
    }
    const offOpt = document.createElement('option');
    offOpt.value = 'off';
    offOpt.textContent = '关闭语音';
    voiceLangSelect.appendChild(offOpt);
    voiceLangSelect.value = doc.defaultLang || 'cn';

    voiceSection.style.display = '';
    btnVoiceEntrance.style.display = doc.entrance ? '' : 'none';
  } catch {
    // Model has no extracted voices
  }
}

function triggerPreviewEntranceVoice() {
  if (!voiceMgr || !voiceMgr.doc?.entrance) return;
  if (entranceVoiceTimer) {
    clearTimeout(entranceVoiceTimer);
    entranceVoiceTimer = null;
  }
  voiceMgr.stop();
  voiceMgr._stopSfx();
  voiceMgr._entranceSfxTriggered = false;
  voiceMgr._entranceTriggered = false;
  voiceMgr.tickEntrance(0);
  const voiceAtMs = Math.max(0, (voiceMgr.doc.entrance.voiceAt || 0) * 1000);
  entranceVoiceTimer = setTimeout(() => {
    entranceVoiceTimer = null;
    if (voiceMgr) voiceMgr.tickEntrance((voiceMgr.doc.entrance.voiceAt || 0) + 0.01);
  }, voiceAtMs);
}

// Camera pointer interactions (pan, zoom, click-to-interact, double-click reset)
let dragging = false;
let dragMoved = false;
let lastX = 0;
let lastY = 0;

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  dragging = true;
  dragMoved = false;
  lastX = e.clientX;
  lastY = e.clientY;
  canvas.setPointerCapture(e.pointerId);
});

canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const dx = e.clientX - lastX;
  const dy = e.clientY - lastY;
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragMoved = true;
  lastX = e.clientX;
  lastY = e.clientY;
  engine.panByPixels(dx, dy);
});

canvas.addEventListener('pointerup', (e) => {
  if (!dragging) return;
  dragging = false;
  canvas.releasePointerCapture(e.pointerId);
  if (!dragMoved) {
    if (engine.skeleton?.data?.findAnimation('Interact')) {
      engine.setAnimation('Interact', chkLoop.checked);
      highlightAnimButton('Interact');
    }
    if (voiceMgr) {
      voiceMgr.onClickInteract();
    }
  }
});

voiceLangSelect.addEventListener('change', () => {
  if (voiceMgr) voiceMgr.updateSettings({ lang: voiceLangSelect.value });
});
chkSubtitle.addEventListener('change', () => {
  if (voiceMgr) voiceMgr.updateSettings({ showSubtitle: chkSubtitle.checked });
});
btnVoiceTalk.addEventListener('click', () => {
  if (voiceMgr) voiceMgr.onClickInteract();
});
btnVoiceEntrance.addEventListener('click', () => {
  triggerPreviewEntranceVoice();
});

canvas.addEventListener('dblclick', () => {
  engine.resetCamera();
});

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
  engine.zoomAtFactor(factor);
}, { passive: false });

// Panel controls
btnPlayPause.addEventListener('click', () => {
  engine.playing = !engine.playing;
  btnPlayPause.textContent = engine.playing ? '暂停' : '继续';
  btnPlayPause.classList.toggle('primary', engine.playing);
});

btnRestart.addEventListener('click', () => {
  const cur = engine.currentAnim;
  if (engine.particleWorld) engine.particleWorld.reset();
  engine.globalTime = 0;
  engine.setAnimation(cur, cur === 'Idle' || chkLoop.checked, true);
  highlightAnimButton(cur);
});

btnScreenshot.addEventListener('click', () => {
  engine.render();
  const link = document.createElement('a');
  link.download = `${modelSelect.value || 'arknights-l2d'}_${engine.currentAnim}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
});

speedSlider.addEventListener('input', () => {
  engine.speed = parseFloat(speedSlider.value);
  speedValue.textContent = `${engine.speed.toFixed(2)}×`;
});

chkSkeleton.addEventListener('change', () => { engine.showSkeleton = chkSkeleton.checked; });
chkLayers.addEventListener('change', () => { engine.showLayers = chkLayers.checked; });
chkEffects.addEventListener('change', () => { engine.showEffects = chkEffects.checked; });
chkParticles.addEventListener('change', () => { engine.showParticles = chkParticles.checked; });

btnZoomIn.addEventListener('click', () => engine.zoomAtFactor(1.2));
btnZoomOut.addEventListener('click', () => engine.zoomAtFactor(1 / 1.2));
btnResetCam.addEventListener('click', () => engine.resetCamera());

btnTogglePanel.addEventListener('click', () => {
  panel.classList.toggle('collapsed');
});

for (const sw of document.querySelectorAll('.swatch')) {
  sw.addEventListener('click', () => {
    const key = sw.dataset.bg;
    document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s === sw));
    stageWrap.className = `bg-${key}`;
    engine.setBackground(BG_PRESETS[key] || BG_PRESETS.midnight);
  });
}

modelSelect.addEventListener('change', () => {
  loadSelectedModel(modelSelect.value);
});

// Boot: load catalog.json and default model
async function boot() {
  engine.start();
  let models = [{ slug: 'char_249_mlyss_2', skinId: 'char_249_mlyss#2' }];
  try {
    const res = await fetch('/assets/catalog.json');
    if (res.ok) {
      const cat = await res.json();
      if (Array.isArray(cat.models) && cat.models.length > 0) {
        models = cat.models;
      }
    }
  } catch {
    // fallback
  }

  modelSelect.innerHTML = '';
  for (const m of models) {
    const opt = document.createElement('option');
    opt.value = m.slug;
    opt.textContent = `${m.slug} (${m.skinId})`;
    modelSelect.appendChild(opt);
  }

  const params = new URLSearchParams(window.location.search);
  const requested = params.get('model');
  const initialSlug = models.some((m) => m.slug === requested) ? requested : models[0].slug;
  modelSelect.value = initialSlug;

  await loadSelectedModel(initialSlug);
}

boot();
