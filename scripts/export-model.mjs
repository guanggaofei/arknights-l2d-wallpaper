#!/usr/bin/env node
/**
 * Export dynamic Live2D (Spine 3.8 + layers + particles + entrance) assets from arkpedia/arkpedia-l2d-assets.
 *
 * Usage:
 *   node scripts/export-model.mjs char_249_mlyss_2
 *   node scripts/export-model.mjs char_2015_dusk#2 char_2015_dusk@nian#7 char_2015_dusk@nian#12
 *   node scripts/export-model.mjs --char char_2015_dusk
 *   node scripts/export-model.mjs --list [filter]
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT, 'assets');
const CATALOG_PATH = path.join(ASSETS_DIR, 'catalog.json');

const REPO = 'arkpedia/arkpedia-l2d-assets';
// Pinned commit for reproducible exports (override with --commit <sha>)
const DEFAULT_COMMIT = '45a213bb6418519b47b5254e8c171b4fb4dc4770';

const PROXY_URL = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '';

const httpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 8,
  timeout: 25000,
});

function rawUrl(commit, relPath) {
  return `https://raw.githubusercontent.com/${REPO}/${commit}/${relPath}`;
}

function connectViaHttpProxy(proxyUrlStr, targetHost, targetPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    const pu = new URL(proxyUrlStr);
    const req = http.request({
      host: pu.hostname,
      port: Number(pu.port) || 80,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: { Host: `${targetHost}:${targetPort}` },
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Proxy CONNECT timeout`)));
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error(`Proxy CONNECT failed: HTTP ${res.statusCode}`));
      }
      const tlsSock = tls.connect({ socket, servername: targetHost });
      tlsSock.once('secureConnect', () => resolve(tlsSock));
      tlsSock.once('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

function httpsGetOnce(url, timeoutMs = 25000, redirects = 0) {
  return new Promise(async (resolve, reject) => {
    try {
      const parsed = new URL(url);
      let reqOpts;
      if (PROXY_URL && (PROXY_URL.startsWith('http://') || PROXY_URL.startsWith('https://'))) {
        const sock = await connectViaHttpProxy(PROXY_URL, parsed.hostname, Number(parsed.port) || 443, timeoutMs);
        reqOpts = {
          hostname: parsed.hostname,
          port: Number(parsed.port) || 443,
          path: parsed.pathname + parsed.search,
          createConnection: () => sock,
          headers: { 'User-Agent': 'arknights-l2d-exporter/1.0', Host: parsed.host },
        };
      } else {
        reqOpts = {
          hostname: parsed.hostname,
          port: Number(parsed.port) || 443,
          path: parsed.pathname + parsed.search,
          agent: httpsAgent,
          headers: { 'User-Agent': 'arknights-l2d-exporter/1.0' },
        };
      }

      const req = https.get(reqOpts, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirects >= 5) return reject(new Error(`Too many redirects for ${url}`));
          const next = new URL(res.headers.location, url).toString();
          return resolve(httpsGetOnce(next, timeoutMs, redirects + 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      });
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Timeout after ${timeoutMs}ms fetching ${url}`));
      });
      req.on('error', reject);
    } catch (err) {
      reject(err);
    }
  });
}

async function fetchBuffer(url, retries = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await httpsGetOnce(url, 30000);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        const delay = 500 * attempt;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastErr;
}

async function fetchJson(url) {
  const buf = await fetchBuffer(url);
  return JSON.parse(buf.toString('utf8'));
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function downloadFile(commit, remotePath, localPath, expectedSha256 = null) {
  try {
    const existing = await fs.readFile(localPath);
    if (!expectedSha256 || sha256(existing) === expectedSha256) {
      return { bytes: existing.length, cached: true };
    }
  } catch {
    // not present
  }

  const url = rawUrl(commit, remotePath);
  const buf = await fetchBuffer(url);
  if (expectedSha256) {
    const actual = sha256(buf);
    if (actual !== expectedSha256) {
      throw new Error(`SHA-256 mismatch for ${remotePath}: expected ${expectedSha256}, got ${actual}`);
    }
  }
  await fs.mkdir(path.dirname(localPath), { recursive: true });
  await fs.writeFile(localPath, buf);
  return { bytes: buf.length, cached: false };
}

function normalizeToSlug(input) {
  return input.replace(/[@#]/g, '_');
}

async function runPool(items, concurrency, fn) {
  const results = [];
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

async function collectLayerDownloads(commit, remoteBaseDir, localBaseDir, layersFile, layersSha256, downloads) {
  const layersRemote = `${remoteBaseDir}/${layersFile}`;
  const layersLocal = path.join(localBaseDir, layersFile);
  await downloadFile(commit, layersRemote, layersLocal, layersSha256);
  const layers = JSON.parse(await fs.readFile(layersLocal, 'utf8'));

  const subRemoteDir = path.posix.dirname(layersRemote);
  const subLocalDir = path.dirname(layersLocal);

  for (const tex of layers.textures || []) {
    downloads.push({
      remote: `${subRemoteDir}/${tex.file}`,
      local: path.join(subLocalDir, tex.file),
      sha256: tex.sha256,
    });
  }
  for (const tex of layers.effectTextures || []) {
    downloads.push({
      remote: `${subRemoteDir}/${tex.file}`,
      local: path.join(subLocalDir, tex.file),
      sha256: tex.sha256,
    });
  }

  if (layers.particles?.file) {
    const partRemote = `${subRemoteDir}/${layers.particles.file}`;
    const partLocal = path.join(subLocalDir, layers.particles.file);
    await downloadFile(commit, partRemote, partLocal, layers.particles.sha256);
    const particles = JSON.parse(await fs.readFile(partLocal, 'utf8'));
    for (const tex of particles.textures || []) {
      downloads.push({
        remote: `${subRemoteDir}/${tex.file}`,
        local: path.join(subLocalDir, tex.file),
        sha256: tex.sha256,
      });
    }
  }

  return layers;
}

async function exportModel(query, commit, manifest) {
  const models = manifest.models || {};
  const targetSlug = normalizeToSlug(query);
  let matchedSkinId = null;
  let modelJsonRelPath = null;

  for (const [skinId, relPath] of Object.entries(models)) {
    const slug = normalizeToSlug(skinId);
    if (skinId === query || slug === targetSlug || `dyn_illust_${slug}` === query) {
      matchedSkinId = skinId;
      modelJsonRelPath = relPath;
      break;
    }
  }

  if (!matchedSkinId) {
    const suggestions = Object.keys(models)
      .filter((k) => k.toLowerCase().includes(query.toLowerCase()) || normalizeToSlug(k).toLowerCase().includes(targetSlug.toLowerCase()))
      .slice(0, 15);
    console.error(`Model "${query}" not found in manifest.json.`);
    if (suggestions.length) {
      console.error('Did you mean one of:');
      for (const s of suggestions) console.error(`  - ${s}  (slug: ${normalizeToSlug(s)})`);
    }
    process.exit(1);
  }

  const slug = normalizeToSlug(matchedSkinId);
  const remoteDir = path.posix.dirname(modelJsonRelPath);
  const localDir = path.join(ASSETS_DIR, slug);
  await fs.mkdir(localDir, { recursive: true });

  console.log(`\nExporting ${matchedSkinId} (slug: ${slug}) from ${remoteDir}...`);
  const modelBuf = await fetchBuffer(rawUrl(commit, modelJsonRelPath));
  const model = JSON.parse(modelBuf.toString('utf8'));
  await fs.writeFile(path.join(localDir, 'model.json'), modelBuf);

  const downloads = [];
  if (model.skeleton?.file) {
    downloads.push({
      remote: `${remoteDir}/${model.skeleton.file}`,
      local: path.join(localDir, model.skeleton.file),
      sha256: model.skeleton.sha256,
    });
  }
  if (model.atlas?.file) {
    downloads.push({
      remote: `${remoteDir}/${model.atlas.file}`,
      local: path.join(localDir, model.atlas.file),
      sha256: model.atlas.sha256,
    });
  }
  for (const tex of model.textures || []) {
    downloads.push({
      remote: `${remoteDir}/${tex.file}`,
      local: path.join(localDir, tex.file),
      sha256: tex.sha256,
    });
  }

  let layers = null;
  if (model.layers?.file) {
    layers = await collectLayerDownloads(commit, remoteDir, localDir, model.layers.file, model.layers.sha256, downloads);
  }

  // Entrance assets if present
  if (model.entrance) {
    const ent = model.entrance;
    if (ent.skeleton?.file) {
      downloads.push({ remote: `${remoteDir}/${ent.skeleton.file}`, local: path.join(localDir, ent.skeleton.file), sha256: ent.skeleton.sha256 });
    }
    if (ent.atlas?.file) {
      downloads.push({ remote: `${remoteDir}/${ent.atlas.file}`, local: path.join(localDir, ent.atlas.file), sha256: ent.atlas.sha256 });
    }
    for (const tex of ent.textures || []) {
      downloads.push({ remote: `${remoteDir}/${tex.file}`, local: path.join(localDir, tex.file), sha256: tex.sha256 });
    }
    if (ent.audio?.file) {
      downloads.push({ remote: `${remoteDir}/${ent.audio.file}`, local: path.join(localDir, ent.audio.file), sha256: ent.audio.sha256 });
    }
    if (ent.layers?.file) {
      await collectLayerDownloads(commit, remoteDir, localDir, ent.layers.file, ent.layers.sha256, downloads);
    }
  }

  let totalBytes = modelBuf.length;
  let downloadedCount = 0;
  let cachedCount = 0;

  await runPool(downloads, 6, async (item) => {
    const res = await downloadFile(commit, item.remote, item.local, item.sha256);
    totalBytes += res.bytes;
    if (res.cached) cachedCount++;
    else downloadedCount++;
  });

  // Update local assets/catalog.json
  let catalog = { commit, models: [] };
  try {
    catalog = JSON.parse(await fs.readFile(CATALOG_PATH, 'utf8'));
  } catch {
    // create fresh catalog
  }
  catalog.commit = commit;
  const entry = {
    slug,
    skinId: matchedSkinId,
    dynIllustId: model.dynIllustId,
    spineVersion: model.spineVersion,
    animations: Object.keys(model.animations || {}),
    hasLayers: Boolean(model.layers),
    hasParticles: Boolean(layers?.particles),
    hasEntrance: Boolean(model.entrance),
    path: `../assets/${slug}`,
    sourceCommit: commit,
    sourceDir: remoteDir,
  };
  const existingIdx = catalog.models.findIndex((m) => m.slug === slug);
  if (existingIdx >= 0) catalog.models[existingIdx] = entry;
  else catalog.models.push(entry);

  await fs.writeFile(CATALOG_PATH, JSON.stringify(catalog, null, 2) + '\n', 'utf8');

  console.log(
    `Done! Exported ${slug} -> ${localDir}\n` +
      `  Files: ${downloads.length + 1} (${downloadedCount} downloaded, ${cachedCount} cached)\n` +
      `  Total size: ${(totalBytes / (1024 * 1024)).toFixed(2)} MB\n` +
      `  Animations: ${entry.animations.join(', ')}\n` +
      `  Layers: ${entry.hasLayers ? 'yes' : 'no'} | Particles: ${entry.hasParticles ? 'yes' : 'no'} | Entrance: ${entry.hasEntrance ? 'yes' : 'no'}`
  );
}

async function listModels(manifest, filter) {
  const entries = Object.keys(manifest.models || {}).filter(
    (k) => !filter || k.toLowerCase().includes(filter.toLowerCase()) || normalizeToSlug(k).toLowerCase().includes(filter.toLowerCase())
  );
  for (const k of entries) {
    console.log(`${normalizeToSlug(k).padEnd(42)}  ${k}`);
  }
  console.log(`\nTotal matching models: ${entries.length}`);
}

async function main() {
  const args = process.argv.slice(2);
  let commit = DEFAULT_COMMIT;
  const commitIdx = args.indexOf('--commit');
  if (commitIdx >= 0 && args[commitIdx + 1]) {
    commit = args[commitIdx + 1];
    args.splice(commitIdx, 2);
  }

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    console.log(
      'Usage:\n' +
        '  node scripts/export-model.mjs <skinId|slug> [...] [--commit <sha>]\n' +
        '  node scripts/export-model.mjs --char <charId>      # export all outfits for a character\n' +
        '  node scripts/export-model.mjs --list [filter]'
    );
    process.exit(0);
  }

  console.log(`Fetching manifest.json from ${REPO}@${commit.slice(0, 12)}...`);
  const manifest = await fetchJson(rawUrl(commit, 'manifest.json'));

  if (args[0] === '--list') {
    await listModels(manifest, args[1] || '');
    return;
  }

  if (args[0] === '--char') {
    const charId = args[1];
    if (!charId) {
      console.error('Please specify a character id, e.g. --char char_2015_dusk');
      process.exit(1);
    }
    const matches = Object.keys(manifest.models || {}).filter(
      (k) => k.startsWith(`${charId}#`) || k.startsWith(`${charId}@`) || k === charId
    );
    if (matches.length === 0) {
      console.error(`No models found for character "${charId}".`);
      process.exit(1);
    }
    console.log(`Found ${matches.length} models for ${charId}: ${matches.join(', ')}`);
    for (const skinId of matches) {
      await exportModel(skinId, commit, manifest);
    }
    return;
  }

  for (const target of args) {
    await exportModel(target, commit, manifest);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => {
    httpsAgent.destroy();
  });
