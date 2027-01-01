/**
 * Arknights Operator Voice & In-Game Lobby Subtitle Manager.
 *
 * Features:
 *   - Talk lines (CN_002..CN_009) via no-repeat shuffle bag on desktop click
 *   - Idle line (CN_010) on an independent random timer with staggered initial phase
 *   - Entrance audio (entrance.mp3 + voiceAt) for costumes with an entrance scene
 *   - Special-date lines: New Year (CN_038), Birthday (CN_043) & Anniversary (CN_044) matched by MM-DD
 *   - Bottom-left Arknights PRTS lobby-style subtitle overlay with typewriter & progress bar
 */

function normalizeMMDD(token) {
  const s = String(token || '').trim();
  if (!s) return null;
  // Accept MM-DD, M-D, M/D, MM/DD, YYYY-MM-DD, YYYY/M/D, or Chinese M月D日
  let m = s.match(/^(?:\d{4}[-/])?(\d{1,2})[-/.](\d{1,2})$/);
  if (!m) m = s.match(/^(\d{1,2})月(\d{1,2})日?$/);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getTodayMMDD() {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

function matchesDateList(todayMMDD, rawStr) {
  if (!rawStr || typeof rawStr !== 'string') return false;
  const parts = rawStr.split(/[,，;\s]+/).filter(Boolean);
  for (const part of parts) {
    if (normalizeMMDD(part) === todayMMDD) return true;
  }
  return false;
}

const SUBTITLE_STYLE_ID = 'ak-lobby-subtitle-style';

function ensureSubtitleStyles() {
  if (typeof document === 'undefined' || document.getElementById(SUBTITLE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = SUBTITLE_STYLE_ID;
  style.textContent = `
.ak-sub-root {
  position: fixed;
  left: clamp(24px, 3.2vw, 56px);
  bottom: clamp(24px, 4.4vh, 56px);
  width: clamp(340px, 34vw, 540px);
  max-width: calc(100vw - 48px);
  pointer-events: none;
  z-index: 30;
  opacity: 0;
  transition: opacity 420ms cubic-bezier(0.4, 0, 0.2, 1);
  font-family: "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif;
  -webkit-font-smoothing: antialiased;
}
.ak-sub-root.is-visible {
  opacity: 1;
}
.ak-sub-wrap {
  position: relative;
  padding-top: 12px;
}
.ak-sub-tab {
  position: absolute;
  top: 0;
  left: -8px;
  z-index: 2;
  min-width: 112px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 3px 12px 3px 10px;
  background: #a4a6aa;
  color: #111317;
  font-size: clamp(12px, 0.86vw, 14px);
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 1.3;
  box-shadow: 0 3px 8px rgba(0, 0, 0, 0.48);
}
.ak-sub-root.is-special .ak-sub-tab {
  background: #ecc454;
  color: #171308;
}
.ak-sub-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 10px;
  width: 10px;
  flex-shrink: 0;
}
.ak-sub-bars span {
  display: block;
  width: 2px;
  background: currentColor;
  height: 3px;
}
.ak-sub-root.is-playing .ak-sub-bars span:nth-child(1) {
  animation: akSubBar 0.72s ease-in-out infinite;
}
.ak-sub-root.is-playing .ak-sub-bars span:nth-child(2) {
  animation: akSubBar 0.54s ease-in-out 0.16s infinite;
}
.ak-sub-root.is-playing .ak-sub-bars span:nth-child(3) {
  animation: akSubBar 0.66s ease-in-out 0.30s infinite;
}
@keyframes akSubBar {
  0%, 100% { height: 3px; }
  50% { height: 10px; }
}
.ak-sub-box {
  position: relative;
  background: rgba(0, 0, 0, 0.68);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  padding: 20px 22px 18px 18px;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.5);
}
.ak-sub-text {
  color: #f6f7f9;
  font-size: clamp(14px, 1.05vw, 17px);
  font-weight: 400;
  line-height: 1.68;
  letter-spacing: 0.02em;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.65);
  word-break: break-word;
}
.ak-sub-caret {
  position: absolute;
  right: 9px;
  bottom: 7px;
  width: 0;
  height: 0;
  border-style: solid;
  border-width: 7px 5px 0 5px;
  border-color: rgba(255, 255, 255, 0.92) transparent transparent transparent;
}
.ak-sub-root.is-special .ak-sub-caret {
  border-color: #ecc454 transparent transparent transparent;
}
.ak-sub-root.is-playing .ak-sub-caret {
  animation: akSubCaret 1.2s ease-in-out infinite;
}
@keyframes akSubCaret {
  0%, 100% { opacity: 0.95; transform: translateY(0); }
  50% { opacity: 0.35; transform: translateY(2px); }
}
.ak-audio-hint {
  position: fixed;
  left: clamp(24px, 3.2vw, 56px);
  top: clamp(20px, 3.2vh, 40px);
  z-index: 35;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 7px 14px;
  background: rgba(0, 0, 0, 0.72);
  border-left: 3px solid #ecc454;
  color: #f6f7f9;
  font-family: "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif;
  font-size: 13px;
  letter-spacing: 0.04em;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
  pointer-events: none;
  opacity: 0;
  transition: opacity 260ms ease;
}
.ak-audio-hint.is-visible {
  opacity: 1;
}
`;
  document.head.appendChild(style);
}

export class VoiceManager {
  constructor(voicesDoc, opts = {}) {
    this.doc = voicesDoc || null;
    this.baseUrl = opts.baseUrl || '';

    this.settings = {
      lang: (voicesDoc && voicesDoc.defaultLang) || 'cn',
      volume: 0.8,
      showSubtitle: true,
      idleEnabled: true,
      idleInterval: 120,
      idleJitter: 30,
      birthday: '',
      anniversary: '05-01',
      newyear: '01-01',
    };

    this.paused = false;
    this.audio = null;
    this.sfxAudio = null;
    this.currentLine = null;
    this.currentCategory = null;
    this.isPlaying = false;
    this.onPlaybackStart = null;
    this.onPlaybackEnd = null;
    this._envelopes = null;
    this._envelopeFps = 30;
    this._audioCtx = null;
    this._analyser = null;
    this._analyserBuf = null;
    this._mediaSource = null;

    // Shuffle bag for talk lines (CN_002..CN_009)
    this._talkBag = [];
    this._lastTalkId = null;

    // Independent idle voice timer (staggered initial phase away from Special animation)
    this.idleElapsed = 0;
    this.nextIdleDelay = this._rollInitialIdleDelay(opts.specialDelay || 60);

    // Entrance, greeting & special-date state
    this._entranceSfxTriggered = false;
    this._entranceTriggered = false;
    this._blockedSfx = null;
    this._blockedEntranceVoice = null;
    this._hintEl = null;
    this._specialDateGreeted = {}; // { 'YYYY-MM-DD:birthday': true }
    this._pendingSpecialDate = null;
    this._startupGreetTimer = 1.2; // seconds after entering Idle to try greeting / special-date greeting
    this._startupGreetChecked = false;
    this._startupGreetingDone = Boolean(voicesDoc && voicesDoc.entrance);
    this._pendingGreeting = false;
    this._pendingGreetingBlocked = false;
    this._pausedAt = 0;

    // Subtitle hide timer & monotonic playback token
    this._hideTimer = null;
    this._playToken = 0;
    this._subtitleEl = null;

    if (this.doc && typeof document !== 'undefined') {
      this._mountSubtitleDOM();
    }
  }

  _mountSubtitleDOM() {
    ensureSubtitleStyles();
    const root = document.createElement('div');
    root.className = 'ak-sub-root';
    root.innerHTML = `
      <div class="ak-sub-wrap">
        <div class="ak-sub-tab">
          <span class="ak-sub-bars"><span></span><span></span><span></span></span>
          <span class="ak-sub-title"></span>
        </div>
        <div class="ak-sub-box">
          <div class="ak-sub-text"></div>
          <span class="ak-sub-caret"></span>
        </div>
      </div>
    `;
    document.body.appendChild(root);
    this._subtitleEl = {
      root,
      title: root.querySelector('.ak-sub-title'),
      text: root.querySelector('.ak-sub-text'),
    };
    const hint = document.createElement('div');
    hint.className = 'ak-audio-hint';
    hint.textContent = '浏览器限制了自动播放音频 — 点击画面任意位置开启入场音效与语音';
    document.body.appendChild(hint);
    this._hintEl = hint;
  }

  _setAudioHint(visible) {
    if (this._hintEl) {
      this._hintEl.classList.toggle('is-visible', Boolean(visible));
    }
  }

  _rollIdleDelay() {
    const jitter = (Math.random() * 2 - 1) * this.settings.idleJitter;
    return Math.max(12, this.settings.idleInterval + jitter);
  }

  _rollInitialIdleDelay(specialDelay) {
    const base = this._rollIdleDelay();
    // Stagger initial phase (25%..80% of normal interval) so idle voice and Special feel organic and uncoupled
    let phase = Math.max(10, base * (0.25 + Math.random() * 0.55));
    if (specialDelay && Math.abs(phase - specialDelay) < 14) {
      phase = phase < specialDelay ? Math.max(8, specialDelay - 18) : specialDelay + 18;
    }
    return phase;
  }

  updateSettings(patch) {
    if (!this.doc) return;
    const prevLang = this.settings.lang;
    const prevBirthday = this.settings.birthday;
    const prevAnniversary = this.settings.anniversary;
    const prevNewyear = this.settings.newyear;

    if (patch.lang !== undefined) this.settings.lang = String(patch.lang || 'off');
    if (patch.volume !== undefined) {
      this.settings.volume = Math.max(0, Math.min(1, Number(patch.volume)));
      if (this.audio) this.audio.volume = this.settings.volume;
      if (this.sfxAudio) this.sfxAudio.volume = this.settings.volume * 0.72;
    }
    if (patch.showSubtitle !== undefined) {
      this.settings.showSubtitle = Boolean(patch.showSubtitle);
      if (!this.settings.showSubtitle) {
        this._hideSubtitleImmediate();
      } else if (this.isPlaying && this.currentLine) {
        this._showSubtitle(this.currentLine, this.currentCategory);
      }
    }
    if (patch.idleEnabled !== undefined) this.settings.idleEnabled = Boolean(patch.idleEnabled);
    if (patch.idleInterval !== undefined) {
      this.settings.idleInterval = Math.max(10, Number(patch.idleInterval) || 120);
      this.nextIdleDelay = this._rollInitialIdleDelay(null);
      this.idleElapsed = 0;
    }
    if (patch.idleJitter !== undefined) {
      this.settings.idleJitter = Math.max(0, Number(patch.idleJitter) || 0);
      this.nextIdleDelay = this._rollInitialIdleDelay(null);
      this.idleElapsed = 0;
    }
    if (patch.birthday !== undefined) this.settings.birthday = String(patch.birthday || '').trim();
    if (patch.anniversary !== undefined) this.settings.anniversary = String(patch.anniversary || '').trim();
    if (patch.newyear !== undefined) this.settings.newyear = String(patch.newyear || '').trim();

    if (this.settings.lang !== prevLang) {
      this.stop();
      if (this.settings.lang === 'off') {
        this._stopSfx();
        this._pendingSpecialDate = null;
        this._pendingGreeting = false;
        this._pendingGreetingBlocked = false;
      }
      this._talkBag = [];
    }

    // If user changed birthday/anniversary/newyear to match today while wallpaper is running, greet right away
    if (
      (this.settings.birthday !== prevBirthday ||
        this.settings.anniversary !== prevAnniversary ||
        this.settings.newyear !== prevNewyear) &&
      (this._startupGreetChecked || this.idleElapsed > 0)
    ) {
      const specialCat = this.getActiveSpecialDateCategory();
      if (specialCat) {
        const key = `${this._todayKey()}:${specialCat}`;
        if (!this._specialDateGreeted[key]) {
          this._trySpecialDateGreeting(specialCat, true);
        }
      }
    }
  }

  _todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${getTodayMMDD()}`;
  }

  getActiveSpecialDateCategory() {
    if (!this.doc) return null;
    const today = getTodayMMDD();
    if (matchesDateList(today, this.settings.birthday) && this._getLines('birthday').length) {
      return 'birthday';
    }
    if (matchesDateList(today, this.settings.anniversary) && this._getLines('anniversary').length) {
      return 'anniversary';
    }
    if (matchesDateList(today, this.settings.newyear) && this._getLines('newyear').length) {
      return 'newyear';
    }
    return null;
  }

  _getLines(category) {
    if (!this.doc || !this.doc.lines) return [];
    const langMap = this.doc.lines[this.settings.lang];
    if (!langMap) return [];
    return langMap[category] || [];
  }

  _nextTalkLine() {
    const lines = this._getLines('talk');
    if (!lines.length) return null;
    if (this._talkBag.length === 0) {
      const indices = lines.map((_, i) => i);
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
      }
      // Avoid immediate back-to-back repeat across bag boundary
      if (indices.length > 1 && lines[indices[0]].id === this._lastTalkId) {
        const swap = indices[0];
        indices[0] = indices[indices.length - 1];
        indices[indices.length - 1] = swap;
      }
      this._talkBag = indices;
    }
    const line = lines[this._talkBag.shift()];
    this._lastTalkId = line.id;
    return line;
  }

  _trySpecialDateGreeting(cat, fromLiveEdit = false) {
    if (this.settings.lang === 'off' || this.paused) return false;
    const lines = this._getLines(cat);
    if (!lines.length) return false;
    const key = `${this._todayKey()}:${cat}`;
    this._specialDateGreeted[key] = true;
    this.playLine(lines[0], cat, (blocked) => {
      if (blocked && !fromLiveEdit) {
        // Autoplay blocked before user gesture: replay automatically on first click
        delete this._specialDateGreeted[key];
        this._pendingSpecialDate = cat;
      } else if (!blocked) {
        this._pendingSpecialDate = null;
      }
    });
    return true;
  }

  onClickInteract() {
    if (!this.doc || this.paused || this.settings.lang === 'off') return null;

    // 1. If a special-date greeting or load/resume greeting was deferred by autoplay policy, play it on first click
    if (this._pendingSpecialDate) {
      const cat = this._pendingSpecialDate;
      this._pendingSpecialDate = null;
      this._pendingGreeting = false;
      const lines = this._getLines(cat);
      if (lines.length) {
        this._specialDateGreeted[`${this._todayKey()}:${cat}`] = true;
        this.playLine(lines[0], cat);
        this.idleElapsed = 0;
        return lines[0];
      }
    }
    if (this._pendingGreeting) {
      this._pendingGreeting = false;
      this._pendingGreetingBlocked = false;
      const greetLines = this._getLines('greeting');
      if (greetLines.length) {
        this.playLine(greetLines[0], 'greeting');
        this.idleElapsed = 0;
        return greetLines[0];
      }
    }

    // 2. On birthday/anniversary, occasionally (25%) play the special-date voice on click too
    const specialCat = this.getActiveSpecialDateCategory();
    if (specialCat) {
      const key = `${this._todayKey()}:${specialCat}`;
      if (!this._specialDateGreeted[key] || Math.random() < 0.25) {
        const lines = this._getLines(specialCat);
        if (lines.length) {
          this._specialDateGreeted[key] = true;
          this.playLine(lines[0], specialCat);
          this.idleElapsed = 0;
          return lines[0];
        }
      }
    }

    // 3. Otherwise play next talk line from shuffle bag
    const line = this._nextTalkLine();
    if (!line) return null;
    this.playLine(line, 'talk');
    this.idleElapsed = 0;
    return line;
  }

  tickEntrance(entranceTime) {
    if (!this.doc || !this.doc.entrance) return;
    if (this.paused || this.settings.lang === 'off') return;
    const ent = this.doc.entrance;

    // 1. Start ambient entrance soundtrack (entrance.mp3) immediately at t = 0
    const sfxFile = ent.sfx || ent.file;
    if (sfxFile && !this._entranceSfxTriggered) {
      this._entranceSfxTriggered = true;
      this._playSfx(sfxFile);
    }

    // 2. Start operator's entrance voice line (CN_011 干员报到) + subtitle at voiceAt offset
    if (!this._entranceTriggered && entranceTime >= (ent.voiceAt || 0)) {
      this._entranceTriggered = true;
      const entLines = this._getLines('entrance');
      if (entLines.length) {
        const line = entLines[0];
        this.playLine(line, 'entrance', (blocked) => {
          if (blocked) {
            this._blockedEntranceVoice = { line, startedAt: performance.now() };
            this._setAudioHint(true);
            // Keep subtitle visible during browser preview even if autoplay was blocked
            if (this.settings.showSubtitle && line.text) {
              this._showSubtitle(line, 'entrance');
              if (this._subtitleEl) this._subtitleEl.root.classList.remove('is-playing');
            }
          }
        });
      }
    }
  }

  unlockBlockedAudio() {
    const hasBlocked = Boolean(this._blockedSfx || this._blockedEntranceVoice);
    if (!hasBlocked || this.paused || this.settings.lang === 'off') return false;
    this._setAudioHint(false);

    if (this._blockedSfx) {
      const { file, startedAt } = this._blockedSfx;
      this._blockedSfx = null;
      const elapsed = Math.max(0, (performance.now() - startedAt) / 1000);
      const maxDur = (this.doc?.entrance?.duration || 20) - 0.5;
      if (elapsed < maxDur) {
        this._playSfx(file, elapsed);
      }
    }

    if (this._blockedEntranceVoice) {
      const { line } = this._blockedEntranceVoice;
      this._blockedEntranceVoice = null;
      this.playLine(line, 'entrance');
    }
    return true;
  }

  _playSfx(file, seekSeconds = 0) {
    this._stopSfx();
    const src = this.baseUrl ? `${this.baseUrl}/${file}` : file;
    const sfx = new Audio(src);
    sfx.volume = this.settings.volume * 0.72;
    sfx.preload = 'auto';
    if (seekSeconds > 0.15) {
      const applySeek = () => {
        try {
          if (!Number.isFinite(sfx.duration) || seekSeconds < sfx.duration - 0.2) {
            sfx.currentTime = seekSeconds;
          }
        } catch (_) {}
      };
      if (sfx.readyState >= 1) applySeek();
      else sfx.addEventListener('loadedmetadata', applySeek, { once: true });
    }
    this.sfxAudio = sfx;
    sfx.addEventListener('ended', () => {
      if (this.sfxAudio === sfx) this.sfxAudio = null;
    });
    sfx.addEventListener('error', () => {
      if (this.sfxAudio === sfx) this.sfxAudio = null;
    });
    const p = sfx.play();
    if (p && typeof p.then === 'function') {
      p.then(
        () => {
          this._blockedSfx = null;
        },
        () => {
          if (this.sfxAudio === sfx) this.sfxAudio = null;
          if (seekSeconds === 0) {
            this._blockedSfx = { file, startedAt: performance.now() };
            this._setAudioHint(true);
          }
        }
      );
    }
  }

  _stopSfx() {
    if (this.sfxAudio) {
      try {
        this.sfxAudio.pause();
        this.sfxAudio.src = '';
      } catch (_) {}
      this.sfxAudio = null;
    }
  }

  tickIdle(dt, isIdleState) {
    if (!this.doc || this.paused || this.settings.lang === 'off') return;
    if (isIdleState && (this._blockedSfx || this._blockedEntranceVoice)) {
      this._blockedSfx = null;
      this._blockedEntranceVoice = null;
      this._setAudioHint(false);
    }

    // Wait brief startup grace period, then automatically greet once on Birthday / Anniversary (including across midnight)
    if (isIdleState) {
      if (!this._startupGreetChecked) {
        this._startupGreetTimer -= dt;
        if (this._startupGreetTimer <= 0) {
          this._startupGreetChecked = true;
        }
      }
      if (this._startupGreetChecked && !this.isPlaying) {
        const specialCat = this.getActiveSpecialDateCategory();
        if (this._pendingSpecialDate && this._pendingSpecialDate !== specialCat) {
          this._pendingSpecialDate = null;
        }
        if (
          specialCat &&
          this._pendingSpecialDate !== specialCat &&
          !this._specialDateGreeted[`${this._todayKey()}:${specialCat}`]
        ) {
          this._startupGreetingDone = true;
          this._pendingGreeting = false;
          this._trySpecialDateGreeting(specialCat, false);
          return;
        }
        // Trigger greeting (CN_042) once on initial load (skipped when model has a dedicated entrance scene)
        if (!this._startupGreetingDone) {
          this._startupGreetingDone = true;
          this._tryGreeting();
          return;
        }
        // Trigger greeting when resuming from paused (e.g. returning from fullscreen window)
        if (this._pendingGreeting && !this._pendingGreetingBlocked) {
          this._pendingGreeting = false;
          this._tryGreeting();
          return;
        }
      }
    }

    if (!this.settings.idleEnabled || !isIdleState) return;
    // Pause idle countdown while any voice is currently playing
    if (this.isPlaying) return;

    this.idleElapsed += dt;
    if (this.idleElapsed >= this.nextIdleDelay) {
      this.idleElapsed = 0;
      this.nextIdleDelay = this._rollIdleDelay();
      const idleLines = this._getLines('idle');
      if (idleLines.length) {
        const line = idleLines[Math.floor(Math.random() * idleLines.length)];
        this.playLine(line, 'idle');
      }
    }
  }

  _attachAnalyser(audio) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this._audioCtx) this._audioCtx = new AC();
      if (this._audioCtx.state === 'suspended') {
        this._audioCtx.resume().catch(() => {});
      }
      if (!this._analyser) {
        this._analyser = this._audioCtx.createAnalyser();
        this._analyser.fftSize = 256;
        this._analyserBuf = new Float32Array(this._analyser.fftSize);
        this._analyser.connect(this._audioCtx.destination);
      }
      const src = this._audioCtx.createMediaElementSource(audio);
      src.connect(this._analyser);
      this._mediaSource = src;
    } catch (_) {
      this._mediaSource = null;
    }
  }

  setLipSyncEnvelopes(envelopes, fps = 30) {
    if (!envelopes || typeof envelopes !== 'object') {
      this._envelopes = null;
      return;
    }
    this._envelopeFps = Math.max(1, Number(fps) || 30);
    const decoded = {};
    for (const [lang, map] of Object.entries(envelopes)) {
      decoded[lang] = {};
      for (const [id, b64] of Object.entries(map || {})) {
        try {
          const bin = atob(b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          decoded[lang][id] = arr;
        } catch (_) {}
      }
    }
    this._envelopes = decoded;
  }

  getAudioLevel() {
    if (!this.isPlaying || !this.audio) return -1;
    // 1. Prefer offline precomputed 30Hz RMS envelope (works 100% on file://, Edge & Wallpaper Engine)
    const env = this._envelopes?.[this.settings.lang]?.[this.currentLine?.id];
    if (env && env.length) {
      const idx = Math.floor((this.audio.currentTime || 0) * this._envelopeFps);
      if (idx >= 0 && idx < env.length) return env[idx] / 255.0;
      return 0;
    }
    // 2. Fallback to live Web Audio analyser
    if (!this._analyser || !this._analyserBuf || !this._mediaSource) return -1;
    try {
      this._analyser.getFloatTimeDomainData(this._analyserBuf);
      let sum = 0;
      for (let i = 0; i < this._analyserBuf.length; i++) {
        const v = this._analyserBuf[i];
        sum += v * v;
      }
      return Math.sqrt(sum / this._analyserBuf.length);
    } catch (_) {
      return -1;
    }
  }

  playLine(line, category, onResult = null) {
    if (!line || !line.file || this.settings.lang === 'off') return;
    this.stop();
    const token = ++this._playToken;

    const src = this.baseUrl ? `${this.baseUrl}/${line.file}` : line.file;
    const audio = new Audio(src);
    audio.volume = this.settings.volume;
    audio.preload = 'auto';
    const hasOfflineEnv = Boolean(this._envelopes?.[this.settings.lang]?.[line.id]);
    if (!hasOfflineEnv && !src.startsWith('file://')) {
      this._attachAnalyser(audio);
    }

    this.audio = audio;
    this.currentLine = line;
    this.currentCategory = category;
    this.isPlaying = true;
    if (this.onPlaybackStart) this.onPlaybackStart(category, line);

    audio.addEventListener('ended', () => {
      if (this._playToken !== token) return;
      this.isPlaying = false;
      this._mediaSource = null;
      this._onPlaybackFinished(token);
      if (this.onPlaybackEnd) this.onPlaybackEnd(category, line);
    });
    audio.addEventListener('error', () => {
      if (this._playToken !== token) return;
      this.isPlaying = false;
      this._mediaSource = null;
      this._hideSubtitleImmediate();
      if (this.onPlaybackEnd) this.onPlaybackEnd(category, line);
    });

    if (this.settings.showSubtitle && line.text) {
      this._showSubtitle(line, category);
    }

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.then(
        () => {
          if (onResult) onResult(false);
        },
        () => {
          if (this._playToken === token) {
            this.isPlaying = false;
            this._hideSubtitleImmediate();
          }
          if (onResult) onResult(true);
        }
      );
    } else if (onResult) {
      onResult(false);
    }
  }

  _showSubtitle(line, category) {
    if (!this._subtitleEl) return;
    if (this._hideTimer) {
      clearTimeout(this._hideTimer);
      this._hideTimer = null;
    }

    const el = this._subtitleEl;
    const isSpecial = category === 'birthday' || category === 'anniversary' || category === 'newyear';
    el.root.classList.toggle('is-special', isSpecial);
    el.root.classList.add('is-visible', 'is-playing');
    el.title.textContent = line.title || '';
    el.text.textContent = line.text || '';
  }

  _onPlaybackFinished(token) {
    if (!this._subtitleEl) return;
    this._subtitleEl.root.classList.remove('is-playing');
    this._hideTimer = setTimeout(() => {
      if (this._playToken !== token) return;
      if (this._subtitleEl) this._subtitleEl.root.classList.remove('is-visible');
      this._hideTimer = null;
    }, 3500);
  }

  _hideSubtitleImmediate() {
    if (this._hideTimer) {
      clearTimeout(this._hideTimer);
      this._hideTimer = null;
    }
    if (this._subtitleEl) {
      this._subtitleEl.root.classList.remove('is-visible', 'is-playing');
    }
  }

  _tryGreeting() {
    if (this.settings.lang === 'off' || this.paused) return false;
    const lines = this._getLines('greeting');
    if (!lines.length) return false;
    this.idleElapsed = 0;
    this.playLine(lines[0], 'greeting', (blocked) => {
      if (blocked) {
        this._pendingGreeting = true;
        this._pendingGreetingBlocked = true;
      } else {
        this._pendingGreeting = false;
        this._pendingGreetingBlocked = false;
      }
    });
    return true;
  }

  setPaused(isPaused) {
    const nextPaused = Boolean(isPaused);
    const wasPaused = this.paused;
    this.paused = nextPaused;

    if (nextPaused && !wasPaused) {
      this._pausedAt = performance.now();
    }

    if (this.sfxAudio) {
      if (this.paused) this.sfxAudio.pause();
      else this.sfxAudio.play().catch(() => {});
    }

    if (!wasPaused && nextPaused) {
      if (!this.audio) return;
      this.audio.pause();
      if (this._subtitleEl) this._subtitleEl.root.classList.remove('is-playing');
      return;
    }

    if (wasPaused && !nextPaused) {
      const pauseDurationMs = this._pausedAt ? performance.now() - this._pausedAt : 0;
      this._pausedAt = 0;
      const canGreet =
        this.settings.lang !== 'off' &&
        this._getLines('greeting').length > 0 &&
        pauseDurationMs >= 300 &&
        (!this.doc?.entrance || this._entranceTriggered);

      if (canGreet) {
        // Stop any stale line paused before going fullscreen and play greeting (CN_042)
        this.stop();
        this._pendingGreeting = true;
        this._pendingGreetingBlocked = false;
        this._startupGreetingDone = true;
        this._startupGreetChecked = true;
        return;
      }

      if (!this.audio) return;
      if (this.isPlaying) {
        this.audio.play().catch(() => {});
        if (this._subtitleEl && this.settings.showSubtitle) {
          this._subtitleEl.root.classList.add('is-playing');
        }
      }
    }
  }

  stop() {
    this._playToken++;
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.src = '';
      } catch (_) {}
      this.audio = null;
    }
    this.currentLine = null;
    this.currentCategory = null;
    this.isPlaying = false;
    this._hideSubtitleImmediate();
  }
}
