#!/usr/bin/env node
/**
 * Deterministic 60fps Idle MP4 video exporter using Playwright Chromium (WebGL2) + ffmpeg (H.264).
 *
 * Usage:
 *   node scripts/export-video.mjs char_249_mlyss_2 [--width 2560] [--height 1440] [--fps 60] [--loops 1] [--out videos/]
 *   node scripts/export-video.mjs char_249_mlyss_2 char_2015_dusk_nian_7 char_2015_dusk_nian_12
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { loadWallpaperPreset } from './export-wallpaper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(ROOT, 'videos');
const SERVER_URL = process.env.L2D_SERVER_URL || 'http://127.0.0.1:4173';

async function resolveFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  // Check local venv imageio-ffmpeg binary
  const venvGlob = path.join(ROOT, '.venv/lib');
  try {
    const pyDirs = await fs.readdir(venvGlob);
    for (const py of pyDirs) {
      const binDir = path.join(venvGlob, py, 'site-packages/imageio_ffmpeg/binaries');
      try {
        const bins = await fs.readdir(binDir);
        const ff = bins.find((b) => b.startsWith('ffmpeg'));
        if (ff) return path.join(binDir, ff);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return 'ffmpeg';
}

function parseArgs(argv) {
  const opts = {
    width: 2560,
    height: 1440,
    fps: 60,
    loops: 1,
    crf: 16,
    outDir: DEFAULT_OUT_DIR,
    previewDir: null,
    slugs: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--width' && argv[i + 1]) opts.width = Number(argv[++i]);
    else if (a === '--height' && argv[i + 1]) opts.height = Number(argv[++i]);
    else if (a === '--fps' && argv[i + 1]) opts.fps = Number(argv[++i]);
    else if (a === '--loops' && argv[i + 1]) opts.loops = Number(argv[++i]);
    else if (a === '--crf' && argv[i + 1]) opts.crf = Number(argv[++i]);
    else if (a === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (a === '--preview-dir' && argv[i + 1]) opts.previewDir = path.resolve(argv[++i]);
    else if (!a.startsWith('-')) opts.slugs.push(a);
  }
  return opts;
}

async function exportOneVideo(slug, opts, ffmpegBin) {
  await fs.mkdir(opts.outDir, { recursive: true });
  const outMp4 = path.join(opts.outDir, `${slug}_idle_${opts.width}x${opts.height}_${opts.fps}fps.mp4`);

  const browser = await chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'],
  });

  try {
    const page = await browser.newPage({ viewport: { width: opts.width, height: opts.height } });
    page.on('pageerror', (e) => console.error(`[${slug}] PAGE ERR:`, e.message));

    await page.goto(`${SERVER_URL}/web/render.html`, { waitUntil: 'networkidle' });

    const preset = await loadWallpaperPreset(slug);
    const info = await page.evaluate(
      ({ slug, w, h, preset }) =>
        window.__INIT_MODEL__(slug, {
          width: w,
          height: h,
          camera: preset.camera || null,
          bg: preset.bg || [0.04, 0.06, 0.10, 1.0],
          fit: preset.fit || 'cover',
          anim: 'Idle',
        }),
      { slug, w: opts.width, h: opts.height, preset }
    );

    const idleAnim = (info.animations || []).find((a) => a.name === 'Idle');
    const idleDuration = idleAnim ? idleAnim.duration : 5.0;
    const totalDuration = idleDuration * opts.loops;
    const totalFrames = Math.max(1, Math.round(totalDuration * opts.fps));

    // Align warmup to an exact integer multiple of Idle so recording starts seamlessly at phase 0
    const warmupLoops = Math.max(1, Math.ceil(6.0 / idleDuration));
    const warmupSec = warmupLoops * idleDuration;
    console.log(
      `[${slug}] Idle=${idleDuration}s | ${opts.width}x${opts.height}@${opts.fps}fps | ` +
        `frames=${totalFrames} (${totalDuration.toFixed(2)}s) | warmup=${warmupSec.toFixed(2)}s`
    );

    await page.evaluate(({ sec, fps }) => window.__WARMUP__(sec, fps), { sec: warmupSec, fps: opts.fps });

    // Optional preview.jpg capture for Wallpaper Engine project
    if (opts.previewDir) {
      const jpgPath = path.join(opts.previewDir, slug, 'preview.jpg');
      await fs.mkdir(path.dirname(jpgPath), { recursive: true });
      const thumbB64 = await page.evaluate(() => {
        const src = document.getElementById('c');
        const tmp = document.createElement('canvas');
        tmp.width = 1280;
        tmp.height = 720;
        tmp.getContext('2d').drawImage(src, 0, 0, 1280, 720);
        return tmp.toDataURL('image/jpeg', 0.92).slice(23);
      });
      await fs.writeFile(jpgPath, Buffer.from(thumbB64, 'base64'));
      console.log(`[${slug}] Saved preview thumbnail -> ${jpgPath}`);
    }

    // Spawn ffmpeg stdin pipe (mjpeg -> H.264 yuv420p)
    const ff = spawn(
      ffmpegBin,
      [
        '-y',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        '-framerate', String(opts.fps),
        '-i', '-',
        '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p',
        '-crf', String(opts.crf),
        '-preset', 'medium',
        '-movflags', '+faststart',
        outMp4,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] }
    );

    let ffStderr = '';
    ff.stderr.on('data', (d) => {
      ffStderr += d.toString();
    });

    const ffDone = new Promise((resolve, reject) => {
      ff.on('error', reject);
      ff.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}:\n${ffStderr.slice(-1000)}`));
      });
    });

    const dt = 1 / opts.fps;
    const tStart = Date.now();
    for (let f = 0; f < totalFrames; f++) {
      const b64 = await page.evaluate((stepDt) => {
        if (stepDt > 0) window.__STEP_AND_RENDER__(stepDt);
        else window.__STEP_AND_RENDER__(0);
        return document.getElementById('c').toDataURL('image/jpeg', 0.97).slice(23);
      }, f === 0 ? 0 : dt);

      const buf = Buffer.from(b64, 'base64');
      if (!ff.stdin.write(buf)) {
        await new Promise((r) => ff.stdin.once('drain', r));
      }

      if ((f + 1) % 60 === 0 || f === totalFrames - 1) {
        const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
        const pct = Math.round(((f + 1) / totalFrames) * 100);
        console.log(`[${slug}] ${pct}% (${f + 1}/${totalFrames}) — ${elapsed}s`);
      }
    }

    ff.stdin.end();
    await ffDone;
    const stat = await fs.stat(outMp4);
    console.log(`[${slug}] DONE -> ${outMp4} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`);
    return outMp4;
  } finally {
    await browser.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.slugs.length === 0) {
    console.log('Usage: node scripts/export-video.mjs <slug...> [--width 2560] [--height 1440] [--fps 60] [--loops 1] [--out videos/]');
    process.exit(0);
  }
  const ffmpegBin = await resolveFfmpeg();
  console.log(`Using ffmpeg: ${ffmpegBin}`);

  for (const slug of opts.slugs) {
    await exportOneVideo(slug, opts, ffmpegBin);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
