#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { loadOperatorIndex, lookupQuery } from './lib/operator-index.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = promisify(execFile);
const timeout = 25000;

function resolveSkins(index, query) {
  const match = lookupQuery(index, query);
  if (match.matchType === 'exact_skin' && match.skins.length === 1) {
    const [{ skin, variant }] = match.skins;
    if (variant) throw new Error('该立绘包含独立形态，请在 PRTS 手动核对对应形态。');
    return [skin];
  }
  if (match.matchType === 'exact_operator' && match.operators.length === 1) {
    const [{ skins }] = match.operators;
    if (skins.length) return skins;
    throw new Error('本地索引中没有该干员的动态立绘。');
  }
  throw new Error('请使用唯一的干员名、时装名或立绘 slug。新实装可先执行 npm run update-index。');
}

async function routeRequest(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.resourceType() === 'media' ||
      /\/(?:music|bgm|audio)\/|\.(?:mp3|ogg|wav|aac|m4a|flac|opus)(?:$|\/)/i.test(url.pathname)) {
    return route.abort();
  }

  // Use curl for the Wiki HTML and ResourceLoader, honoring the shell's proxy configuration.
  if (url.hostname !== 'prts.wiki' || !(request.isNavigationRequest() || url.pathname === '/load.php')) {
    return route.continue();
  }
  try {
    const { stdout } = await run('curl', [
      '-fsSL',
      '--max-time', '15',
      '--retry', '2',
      '--retry-all-errors',
      '--retry-delay', '1',
      url.href,
    ], {
      encoding: 'buffer',
      maxBuffer: 12 * 1024 * 1024,
    });
    const contentType = {
      document: 'text/html; charset=utf-8',
      stylesheet: 'text/css; charset=utf-8',
      script: 'application/javascript; charset=utf-8',
    }[request.resourceType()];
    await route.fulfill({ contentType, body: stdout });
  } catch (error) {
    const detail = error.stderr?.toString().trim();
    console.error(`PRTS 资源加载失败 ${url.pathname}（curl 退出状态 ${error.code ?? '未知'}${detail ? `：${detail}` : ''}）`);
    await route.abort();
  }
}

async function selectArt(page, target) {
  const { elite, skin } = target;
  if (elite !== null) {
    await page.locator(`.stage-btn[elite="${elite}"]`).click();
    return `#img-elite${elite}`;
  }

  await page.locator('.skins-btn').click();
  const outfit = page.locator('.skinswitch').filter({
    has: page.getByText(skin.name, { exact: true }),
  });
  await outfit.click();
  const key = await outfit.getAttribute('data-skin');
  if (!/^skin\d+$/.test(key ?? '')) throw new Error('PRTS 未返回有效的时装选项。');
  await page.locator('.back-btn').click();
  await page.locator('.back-btn').waitFor({ state: 'hidden' });
  return `#img-${key}`;
}

async function captureArt(page, target) {
  const selector = await selectArt(page, target);
  await page.waitForFunction((selector) => {
    const art = document.querySelector(selector);
    if (!art?.classList.contains('img-in')) return false;
    if (art instanceof HTMLImageElement) {
      return art.complete && art.naturalWidth > 0;
    }
    const src = getComputedStyle(art).backgroundImage.match(/^url\("(.*)"\)$/)?.[1];
    if (!src) return false;
    window.prtsCaptureImages ??= new Map();
    if (!window.prtsCaptureImages.has(src)) {
      const image = new Image();
      image.src = src;
      window.prtsCaptureImages.set(src, image);
    }
    return window.prtsCaptureImages.get(src).naturalWidth > 0;
  }, selector, { timeout });
  await page.locator('.watchimg-btn').click();
  await page.locator('.back-btn').waitFor({ state: 'visible' });
  await page.locator('.message-notice, .message-notice-hidden').waitFor({ state: 'detached' });
  await page.evaluate(async (selector) => {
    const art = document.querySelector(selector);
    if (art instanceof HTMLImageElement && typeof art.decode === 'function') {
      await art.decode().catch(() => {});
    }
    const wrapper = document.querySelector('#charinfo-wrapper');
    const animations = wrapper
      ? wrapper.getAnimations({ subtree: true }).filter((anim) => {
          const timing = anim.effect?.getComputedTiming?.();
          return timing && Number.isFinite(timing.endTime);
        })
      : [];
    if (animations.length) {
      await Promise.race([
        Promise.allSettled(animations.map((anim) => anim.finished)),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, selector);
  const screenshot = await page.locator('#charinfo-wrapper').screenshot();
  await page.locator('.back-btn').click();
  await page.locator('.back-btn').waitFor({ state: 'hidden' });
  return screenshot;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', default: 'assets/.prts-reference' },
      refresh: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help || !positionals.length) {
    console.log('用法：npm run capture-prts -- [--out 目录] [--refresh] <干员名|时装名|slug> [...]');
    if (!values.help) process.exitCode = 1;
    return;
  }

  const out = path.resolve(root, values.out);
  const index = await loadOperatorIndex({ autoRefresh: false });
  const seen = new Set();
  const groups = new Map();
  for (const query of positionals) {
    try {
      for (const skin of resolveSkins(index, query)) {
        if (seen.has(skin.slug)) continue;
        seen.add(skin.slug);
        const file = path.join(out, `${skin.slug}.png`);
        if (!values.refresh && existsSync(file)) {
          console.log(`复用 ${file}`);
          continue;
        }
        const operator = index.operators[skin.tmplId || skin.charId];
        if (!operator || operator.patchOf) {
          process.exitCode = 1;
          console.error(`${skin.slug} 需要在 PRTS 手动核对升变页及立绘形态。`);
          continue;
        }
        const elite = skin.skinId.match(/^char_[^@#]+#([012])$/)?.[1] ?? null;
        if (!groups.has(operator.name)) groups.set(operator.name, []);
        groups.get(operator.name).push({ skin, elite, file });
      }
    } catch (error) {
      process.exitCode = 1;
      console.error(`${query}：${error.message}`);
    }
  }
  if (!groups.size) return;

  await mkdir(out, { recursive: true });
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const bypass = process.env.NO_PROXY || process.env.no_proxy;
  const browser = await chromium.launch(
    proxy ? { proxy: { server: proxy, ...(bypass ? { bypass } : {}) } } : {},
  );
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(timeout);
    await page.route('**/*', routeRequest);
    for (const [operatorName, targets] of groups) {
      try {
        console.log(`打开 PRTS · ${operatorName}（${targets.length} 张）`);
        await page.goto(`https://prts.wiki/w/${encodeURIComponent(operatorName)}`, { waitUntil: 'domcontentloaded' });
        await page.locator('#charinfo-wrapper .stage-btn').first().waitFor();
        targets.sort((a, b) => (a.elite === null) - (b.elite === null));
        for (const target of targets) {
          const temp = `${target.file}.${process.pid}.tmp`;
          try {
            const png = await captureArt(page, target);
            await writeFile(temp, png);
            await rename(temp, target.file);
            console.log(`已截图 ${target.file}`);
          } catch (error) {
            process.exitCode = 1;
            console.error(`${target.skin.slug}：${error.message}`);
            await rm(temp, { force: true });
            const back = page.locator('.back-btn');
            if (await back.isVisible()) await back.click({ timeout: 1500 }).catch(() => {});
          }
        }
      } catch (error) {
        process.exitCode = 1;
        console.error(`${operatorName}：${error.message}`);
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
