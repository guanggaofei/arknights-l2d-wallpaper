#!/usr/bin/env node
/**
 * Export dynamic Live2D (Spine 3.8 + layers + particles + entrance) assets from arkpedia/arkpedia-l2d-assets.
 *
 * Usage:
 *   node scripts/export-model.mjs char_249_mlyss_2
 *   node scripts/export-model.mjs char_2015_dusk#2 char_2015_dusk@nian#7 char_2015_dusk@nian#12
 *   node scripts/export-model.mjs 源远流长
 *   node scripts/export-model.mjs --char 黍
 *   node scripts/export-model.mjs --char char_2015_dusk
 *   node scripts/export-model.mjs --list [干员名|时装名|ID]
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ARKPEDIA_REPO,
  ASSETS_DIR,
  DEFAULT_ARKPEDIA_COMMIT,
  PROFESSION_ZH,
  arkpediaRawUrl,
  buildSkinLookupMap,
  destroyHttpAgent,
  fetchBuffer,
  fetchJson,
  getArkpediaSkinIdsForOperator,
  getExportedSlugs,
  loadOperatorIndex,
  lookupQuery,
  normalizeSearchKey,
  normalizeToSlug,
} from './lib/operator-index.mjs';

const CATALOG_PATH = path.join(ASSETS_DIR, 'catalog.json');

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

  const url = arkpediaRawUrl(commit, remotePath);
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

function formatModelLabel(skinId, skinMap) {
  const meta = skinMap?.get(skinId);
  if (!meta) return '';
  const op = meta.operator;
  const profSuffix = op?.patchOf ? `(${PROFESSION_ZH[op.profession] || op.profession})` : '';
  const opName = op ? `${op.name}${profSuffix}` : meta.skin.charId;
  const varSuffix = meta.variant ? ` [${meta.variant.label}]` : '';
  return `${opName} · ${meta.skin.name}${varSuffix}`;
}

function resolveModelTarget(query, manifest, index) {
  const models = manifest.models || {};
  const targetSlug = normalizeToSlug(query);

  for (const [skinId, relPath] of Object.entries(models)) {
    const slug = normalizeToSlug(skinId);
    if (skinId === query || slug === targetSlug || `dyn_illust_${slug}` === query) {
      return { matchedSkinId: skinId, modelJsonRelPath: relPath };
    }
  }

  if (index) {
    const res = lookupQuery(index, query);
    if (res.matchType === 'exact_skin') {
      const candidates = res.skins
        .map((item) => (item.variant ? item.variant.skinId : item.skin.skinId))
        .filter((sid) => Boolean(models[sid]));
      if (candidates.length === 1) {
        const sid = candidates[0];
        console.log(`Resolved "${query}" -> ${sid}`);
        return { matchedSkinId: sid, modelJsonRelPath: models[sid] };
      }
    }
  }

  return { matchedSkinId: null, modelJsonRelPath: null };
}

async function exportModel(query, commit, manifest, index = null) {
  const models = manifest.models || {};
  const skinMap = index ? buildSkinLookupMap(index) : null;
  const { matchedSkinId, modelJsonRelPath } = resolveModelTarget(query, manifest, index);

  if (!matchedSkinId) {
    console.error(`Model "${query}" not found in manifest.json.`);
    if (index) {
      const res = lookupQuery(index, query);
      if (res.operators.length > 0) {
        console.error('Matched operator(s) — use `--char <名称或ID>` or specify a skinId below:');
        for (const entry of res.operators.slice(0, 6)) {
          const op = entry.operator;
          const avail = getArkpediaSkinIdsForOperator(index, op.id, { includePatches: !op.patchOf }).filter(
            (sid) => Boolean(models[sid])
          );
          console.error(`  ● ${op.name} [${op.id}] (${avail.length} available in arkpedia)`);
          for (const sid of avail) {
            console.error(`      - ${sid}  (${formatModelLabel(sid, skinMap)})`);
          }
          if (avail.length === 0 && entry.alters.length > 0) {
            for (const a of entry.alters) {
              console.error(`      ↳ 关联异格: ${a.name} [${a.id}] (${a.arkpediaCount} available)`);
            }
          }
        }
        process.exit(1);
      }
    }

    const targetSlug = normalizeToSlug(query).toLowerCase();
    const qLower = query.toLowerCase();
    const suggestions = Object.keys(models)
      .filter((k) => {
        const label = formatModelLabel(k, skinMap).toLowerCase();
        return (
          k.toLowerCase().includes(qLower) ||
          normalizeToSlug(k).toLowerCase().includes(targetSlug) ||
          label.includes(qLower)
        );
      })
      .slice(0, 15);
    if (suggestions.length) {
      console.error('Did you mean one of:');
      for (const s of suggestions) {
        const label = formatModelLabel(s, skinMap);
        console.error(`  - ${s}  (slug: ${normalizeToSlug(s)})${label ? `  ${label}` : ''}`);
      }
    }
    process.exit(1);
  }

  const slug = normalizeToSlug(matchedSkinId);
  const remoteDir = path.posix.dirname(modelJsonRelPath);
  const localDir = path.join(ASSETS_DIR, slug);
  await fs.mkdir(localDir, { recursive: true });

  console.log(`\nExporting ${matchedSkinId} (slug: ${slug}) from ${remoteDir}...`);
  const modelBuf = await fetchBuffer(arkpediaRawUrl(commit, modelJsonRelPath));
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

async function listModels(manifest, filter, index) {
  const skinMap = index ? buildSkinLookupMap(index) : null;
  const exportedSlugs = await getExportedSlugs();
  const qLower = (filter || '').trim().toLowerCase();
  const qNorm = normalizeSearchKey(filter || '');
  const qSlug = normalizeToSlug(filter || '').toLowerCase();

  let matchedSkinIds = null;
  if (filter && index) {
    const res = lookupQuery(index, filter);
    if (res.matchType === 'exact_operator' || res.matchType === 'exact_skin') {
      matchedSkinIds = new Set();
      for (const entry of res.operators) {
        for (const sid of getArkpediaSkinIdsForOperator(index, entry.operator.id, {
          includePatches: !entry.operator.patchOf,
        })) {
          matchedSkinIds.add(sid);
        }
      }
      for (const item of res.skins) {
        if (item.variant) matchedSkinIds.add(item.variant.skinId);
        else {
          matchedSkinIds.add(item.skin.skinId);
          for (const v of item.skin.variants || []) matchedSkinIds.add(v.skinId);
        }
      }
    }
  }

  const entries = Object.keys(manifest.models || {}).filter((k) => {
    if (!filter) return true;
    if (matchedSkinIds && matchedSkinIds.has(k)) return true;
    const slug = normalizeToSlug(k).toLowerCase();
    if (k.toLowerCase().includes(qLower) || slug.includes(qSlug)) return true;
    const meta = skinMap?.get(k);
    if (!meta) return false;
    const haystack = [
      meta.operator?.id,
      meta.operator?.name,
      meta.operator?.en,
      meta.skin.name,
      meta.skin.group,
    ]
      .filter(Boolean)
      .join(' ');
    return haystack.toLowerCase().includes(qLower) || (qNorm && normalizeSearchKey(haystack).includes(qNorm));
  });

  for (const k of entries) {
    const slug = normalizeToSlug(k);
    const label = formatModelLabel(k, skinMap);
    const meta = skinMap?.get(k);
    const flags = [];
    if (exportedSlugs.has(slug)) flags.push('已导出');
    if (meta?.skin.hasEntrance && !meta?.variant) flags.push('入场');
    const flagStr = flags.length ? `  [${flags.join('/')}]` : '';
    console.log(`${slug.padEnd(40)}  ${k.padEnd(36)}  ${label}${flagStr}`);
  }
  console.log(`\nTotal matching models: ${entries.length}`);

  if (entries.length === 0 && filter && index) {
    const res = lookupQuery(index, filter);
    if (res.operators.length > 0) {
      for (const entry of res.operators.slice(0, 5)) {
        const op = entry.operator;
        console.log(`提示: 干员 ${op.name} [${op.id}] 在当前 arkpedia 清单中暂无动态立绘。`);
        if (entry.alters.some((a) => a.arkpediaCount > 0)) {
          const alts = entry.alters
            .filter((a) => a.arkpediaCount > 0)
            .map((a) => `${a.name} (${a.id}, ${a.arkpediaCount}套)`)
            .join('、');
          console.log(`  关联异格有动态立绘: ${alts}`);
        }
      }
    }
  }
}

function resolveCharMatches(rawQuery, manifest, index) {
  const allManifestKeys = Object.keys(manifest.models || {});
  const directPrefix = allManifestKeys.filter(
    (k) => k.startsWith(`${rawQuery}#`) || k.startsWith(`${rawQuery}@`) || k === rawQuery
  );

  if (index) {
    const res = lookupQuery(index, rawQuery);
    if (res.matchType === 'exact_operator' && res.operators.length === 1) {
      const entry = res.operators[0];
      const op = entry.operator;
      const fromIndex = getArkpediaSkinIdsForOperator(index, op.id, {
        includePatches: !op.patchOf,
      }).filter((sid) => Boolean(manifest.models[sid]));
      const merged = [...new Set([...fromIndex, ...directPrefix])];
      return { resolvedOp: entry, matches: merged, ambiguous: null };
    }
    if (res.matchType === 'fuzzy' && res.operators.length === 1) {
      const entry = res.operators[0];
      const op = entry.operator;
      const fromIndex = getArkpediaSkinIdsForOperator(index, op.id, {
        includePatches: !op.patchOf,
      }).filter((sid) => Boolean(manifest.models[sid]));
      const merged = [...new Set([...fromIndex, ...directPrefix])];
      return { resolvedOp: entry, matches: merged, ambiguous: null };
    }
    if (res.operators.length > 1) {
      return { resolvedOp: null, matches: [], ambiguous: res.operators };
    }
  }

  return { resolvedOp: null, matches: directPrefix, ambiguous: null };
}

async function main() {
  const args = process.argv.slice(2);
  let commit = DEFAULT_ARKPEDIA_COMMIT;
  const commitIdx = args.indexOf('--commit');
  if (commitIdx >= 0 && args[commitIdx + 1]) {
    commit = args[commitIdx + 1];
    args.splice(commitIdx, 2);
  }

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    console.log(
      'Usage:\n' +
        '  node scripts/export-model.mjs <skinId|slug|时装名> [...] [--commit <sha>]\n' +
        '  node scripts/export-model.mjs --char <干员名|charId>   # export all outfits for a character\n' +
        '  node scripts/export-model.mjs --list [干员名|时装名|ID]'
    );
    process.exit(0);
  }

  let index = null;
  try {
    index = await loadOperatorIndex({ autoRefresh: false });
  } catch {
    // Non-fatal: works even without local index
  }

  console.log(`Fetching manifest.json from ${ARKPEDIA_REPO}@${commit.slice(0, 12)}...`);
  const manifest = await fetchJson(arkpediaRawUrl(commit, 'manifest.json'));

  if (args[0] === '--list') {
    await listModels(manifest, args.slice(1).join(' ').trim(), index);
    return;
  }

  if (args[0] === '--char') {
    const charQuery = args.slice(1).join(' ').trim();
    if (!charQuery) {
      console.error('Please specify a character name or id, e.g. --char 黍 or --char char_2015_dusk');
      process.exit(1);
    }
    const { resolvedOp, matches, ambiguous } = resolveCharMatches(charQuery, manifest, index);
    if (ambiguous) {
      console.error(`Query "${charQuery}" matched multiple operators. Please specify an exact name or charId:`);
      for (const entry of ambiguous.slice(0, 10)) {
        const op = entry.operator;
        const count = getArkpediaSkinIdsForOperator(index, op.id, { includePatches: !op.patchOf }).filter(
          (sid) => Boolean(manifest.models[sid])
        ).length;
        console.error(`  - ${op.name} (${op.en || op.id})  [${op.id}]  ${op.professionZh}  (${count} models in arkpedia)`);
      }
      process.exit(1);
    }
    if (matches.length === 0) {
      if (resolvedOp) {
        const op = resolvedOp.operator;
        console.error(`No dynamic L2D models found in arkpedia manifest for ${op.name} [${op.id}].`);
        if (resolvedOp.alters.length > 0) {
          console.error('Related alter operator(s):');
          for (const a of resolvedOp.alters) {
            console.error(`  - ${a.name} [${a.id}] (${a.arkpediaCount} models in arkpedia)`);
          }
        }
      } else {
        console.error(`No models found for character "${charQuery}". Run \`node scripts/lookup-operator.mjs "${charQuery}"\` to verify.`);
      }
      process.exit(1);
    }
    const opLabel = resolvedOp ? `${resolvedOp.operator.name} (${resolvedOp.operator.id})` : charQuery;
    console.log(`Found ${matches.length} models for ${opLabel}: ${matches.join(', ')}`);
    for (const skinId of matches) {
      await exportModel(skinId, commit, manifest, index);
    }
    return;
  }

  for (const target of args) {
    await exportModel(target, commit, manifest, index);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => {
    destroyHttpAgent();
  });
