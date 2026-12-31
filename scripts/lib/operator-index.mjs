/**
 * Standardized Arknights operator & dynamic L2D skin index and lookup engine.
 *
 * Data sources (refreshed on demand via `node scripts/lookup-operator.mjs --refresh`):
 *   - Kengxxiao/ArknightsGameData (zh_CN):
 *       character_table.json, char_patch_table.json, char_meta_table.json, skin_table.json
 *   - arkpedia/arkpedia-l2d-assets:
 *       manifest.json (pinned commit by default)
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..', '..');
export const DATA_DIR = path.join(ROOT, 'data');
export const INDEX_PATH = path.join(DATA_DIR, 'operator-index.json');
export const ASSETS_DIR = path.join(ROOT, 'assets');

export const ARKPEDIA_REPO = 'arkpedia/arkpedia-l2d-assets';
export const DEFAULT_ARKPEDIA_COMMIT = '45a213bb6418519b47b5254e8c171b4fb4dc4770';
export const GAMEDATA_BASE =
  'https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel';

export const PROFESSION_ZH = {
  PIONEER: '先锋',
  WARRIOR: '近卫',
  SNIPER: '狙击',
  TANK: '重装',
  MEDIC: '医疗',
  SUPPORT: '辅助',
  CASTER: '术师',
  SPECIAL: '特种',
};

const PROXY_URL =
  process.env.HTTPS_PROXY ||
  process.env.https_proxy ||
  process.env.HTTP_PROXY ||
  process.env.http_proxy ||
  '';

export const httpsAgent = new https.Agent({
  keepAlive: true,
  maxSockets: 8,
  timeout: 25000,
});

export function destroyHttpAgent() {
  httpsAgent.destroy();
}

export function arkpediaRawUrl(commit, relPath) {
  return `https://raw.githubusercontent.com/${ARKPEDIA_REPO}/${commit}/${relPath}`;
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
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Proxy CONNECT timeout')));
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

function httpsGetOnce(url, timeoutMs = 30000, redirects = 0) {
  return new Promise(async (resolve, reject) => {
    try {
      const parsed = new URL(url);
      let reqOpts;
      if (PROXY_URL && (PROXY_URL.startsWith('http://') || PROXY_URL.startsWith('https://'))) {
        const sock = await connectViaHttpProxy(
          PROXY_URL,
          parsed.hostname,
          Number(parsed.port) || 443,
          timeoutMs
        );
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

export async function fetchBuffer(url, retries = 4) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await httpsGetOnce(url, 30000);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
  }
  throw lastErr;
}

export async function fetchJson(url) {
  const buf = await fetchBuffer(url);
  return JSON.parse(buf.toString('utf8'));
}

export function normalizeToSlug(input) {
  return String(input || '').replace(/[@#]/g, '_');
}

/**
 * Normalize text for forgiving comparison:
 * - NFKC full-width -> half-width, NFD diacritic stripping (e.g. Wiš'adel -> wisadel, Młynar -> mlynar)
 * - lowercase, remove spaces and common punctuation
 */
export function normalizeSearchKey(input) {
  return String(input || '')
    .normalize('NFKC')
    .replace(/[łŁ]/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s'"’`·・.\-_()（）【】[\]《》<>:：/]+/g, '');
}

function parseRarity(raw) {
  if (typeof raw === 'number') return raw + 1;
  const m = String(raw || '').match(/(\d+)/);
  return m ? Number(m[1]) : 0;
}

/**
 * Rebuild data/operator-index.json from upstream ArknightsGameData & arkpedia-l2d-assets.
 */
export async function refreshOperatorIndex({
  commit = DEFAULT_ARKPEDIA_COMMIT,
  log = console.log,
} = {}) {
  log(`Fetching operator tables from Kengxxiao/ArknightsGameData & ${ARKPEDIA_REPO}@${commit.slice(0, 12)}...`);

  const [charTable, patchTable, metaTable, skinTable, manifest] = await Promise.all([
    fetchJson(`${GAMEDATA_BASE}/character_table.json`),
    fetchJson(`${GAMEDATA_BASE}/char_patch_table.json`),
    fetchJson(`${GAMEDATA_BASE}/char_meta_table.json`),
    fetchJson(`${GAMEDATA_BASE}/skin_table.json`),
    fetchJson(arkpediaRawUrl(commit, 'manifest.json')),
  ]);

  const charSkins = skinTable.charSkins || {};
  const manifestModels = manifest.models || {};

  const skinCharIds = new Set();
  for (const skin of Object.values(charSkins)) {
    if (skin?.charId) skinCharIds.add(skin.charId);
    if (skin?.tmplId) skinCharIds.add(skin.tmplId);
  }

  // 1. Collect all obtainable playable operators
  const operators = {};
  for (const [charId, c] of Object.entries(charTable)) {
    if (!charId.startsWith('char_')) continue;
    if (c.isNotObtainable && !skinCharIds.has(charId)) continue;
    operators[charId] = {
      id: charId,
      name: c.name || charId,
      en: c.appellation || '',
      profession: c.profession || '',
      rarity: parseRarity(c.rarity),
      patches: [],
      alters: [],
    };
  }

  // 2. Collect class-change patch operators (e.g. char_1001_amiya2, char_1037_amiya3)
  const infos = patchTable.infos || {};
  const patchParentMap = new Map();
  for (const [baseId, info] of Object.entries(infos)) {
    for (const tmplId of info?.tmplIds || []) {
      if (tmplId !== baseId) patchParentMap.set(tmplId, baseId);
    }
  }
  for (const [patchId, c] of Object.entries(patchTable.patchChars || {})) {
    const patchOf = patchParentMap.get(patchId) || 'char_002_amiya';
    operators[patchId] = {
      id: patchId,
      name: c.name || patchId,
      en: c.appellation || '',
      profession: c.profession || '',
      rarity: parseRarity(c.rarity),
      patchOf,
      patches: [],
      alters: [],
    };
    if (operators[patchOf] && !operators[patchOf].patches.includes(patchId)) {
      operators[patchOf].patches.push(patchId);
    }
  }

  // 3. Link alter (异格) operator groups from char_meta_table.json
  for (const group of Object.values(metaTable.spCharGroups || {})) {
    if (!Array.isArray(group) || group.length <= 1) continue;
    const validIds = group.filter((id) => Boolean(operators[id]));
    for (const id of validIds) {
      operators[id].alters = validIds.filter((other) => other !== id).sort();
    }
  }

  // 4. Collect all dynamic L2D skins & map manifest variants (^sp_dyn etc.)
  const variantsByBase = new Map();
  for (const skinId of Object.keys(manifestModels)) {
    const caretIdx = skinId.indexOf('^');
    if (caretIdx > 0) {
      const baseId = skinId.slice(0, caretIdx);
      const label = skinId.slice(caretIdx + 1);
      const list = variantsByBase.get(baseId) || [];
      list.push({
        skinId,
        slug: normalizeToSlug(skinId),
        label,
        inArkpedia: true,
      });
      variantsByBase.set(baseId, list);
    }
  }

  const skins = [];
  const seenSkinIds = new Set();
  for (const [skinId, s] of Object.entries(charSkins)) {
    const inArkpedia = Boolean(manifestModels[skinId]);
    if (!s.dynIllustId && !inArkpedia) continue;
    seenSkinIds.add(skinId);
    const isE2 = skinId.endsWith('#2');
    const displayName = s.displaySkin?.skinName || (isE2 ? '精英二' : '默认');
    const variants = (variantsByBase.get(skinId) || []).sort((a, b) =>
      a.skinId.localeCompare(b.skinId)
    );
    const entry = {
      skinId,
      slug: normalizeToSlug(skinId),
      charId: s.charId,
      ...(s.tmplId && s.tmplId !== s.charId ? { tmplId: s.tmplId } : {}),
      name: displayName,
      group: s.displaySkin?.skinGroupName || '',
      dynIllustId: s.dynIllustId || `dyn_illust_${normalizeToSlug(skinId)}`,
      hasEntrance: Boolean(s.dynEntranceId),
      hasSkinVoice: Boolean(s.voiceId && s.voiceId !== s.charId),
      inArkpedia,
      ...(variants.length ? { variants } : {}),
    };
    skins.push(entry);
  }

  // Fallback: include any manifest model not present in skin_table.json (future-proofing)
  for (const skinId of Object.keys(manifestModels)) {
    const baseId = skinId.split('^')[0];
    if (seenSkinIds.has(baseId) || seenSkinIds.has(skinId)) continue;
    const charId = baseId.split(/[@#]/)[0];
    skins.push({
      skinId,
      slug: normalizeToSlug(skinId),
      charId,
      name: skinId.endsWith('#2') ? '精英二' : skinId,
      group: '',
      dynIllustId: `dyn_illust_${normalizeToSlug(skinId)}`,
      hasEntrance: false,
      hasSkinVoice: false,
      inArkpedia: true,
    });
  }

  // Deterministic ordering
  const sortedOperators = {};
  for (const id of Object.keys(operators).sort()) {
    const op = operators[id];
    const clean = {
      id: op.id,
      name: op.name,
      en: op.en,
      profession: op.profession,
      rarity: op.rarity,
    };
    if (op.patchOf) clean.patchOf = op.patchOf;
    if (op.patches.length) clean.patches = op.patches.sort();
    if (op.alters.length) clean.alters = op.alters.sort();
    sortedOperators[id] = clean;
  }

  skins.sort((a, b) => a.skinId.localeCompare(b.skinId));

  const index = {
    version: 1,
    generatedAt: new Date().toISOString(),
    arkpediaCommit: commit,
    sources: {
      gameData: 'Kengxxiao/ArknightsGameData@master',
      arkpedia: `${ARKPEDIA_REPO}@${commit}`,
    },
    operators: sortedOperators,
    skins,
  };

  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(INDEX_PATH, JSON.stringify(index, null, 2) + '\n', 'utf8');

  const arkpediaCount = skins.reduce(
    (sum, s) => sum + (s.inArkpedia ? 1 : 0) + (s.variants?.filter((v) => v.inArkpedia).length || 0),
    0
  );
  log(
    `Updated ${path.relative(ROOT, INDEX_PATH)}: ` +
      `${Object.keys(sortedOperators).length} operators, ` +
      `${skins.length} dynamic skins (${arkpediaCount} entries in arkpedia manifest).`
  );
  return index;
}

export async function loadOperatorIndex({
  autoRefresh = true,
  commit = DEFAULT_ARKPEDIA_COMMIT,
  log = console.error,
} = {}) {
  try {
    const raw = await fs.readFile(INDEX_PATH, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code !== 'ENOENT' || !autoRefresh) throw err;
    return refreshOperatorIndex({ commit, log });
  }
}

export async function getExportedSlugs() {
  try {
    const raw = await fs.readFile(path.join(ASSETS_DIR, 'catalog.json'), 'utf8');
    const catalog = JSON.parse(raw);
    return new Set((catalog.models || []).map((m) => m.slug));
  } catch {
    return new Set();
  }
}

export function getSkinsForOperator(index, charId, { includePatches = true } = {}) {
  const op = index.operators?.[charId];
  const ids = new Set([charId]);
  if (includePatches && op?.patches) {
    for (const pid of op.patches) ids.add(pid);
  }
  return (index.skins || []).filter((s) => {
    if (op?.patchOf) {
      // Specific patch query (e.g. char_1001_amiya2): only return skins for this patch
      return s.tmplId === charId || s.skinId.startsWith(`${charId}@`) || s.skinId.startsWith(`${charId}#`);
    }
    return ids.has(s.charId) || (s.tmplId && ids.has(s.tmplId));
  });
}

/**
 * Resolve all arkpedia skinIds (including variants) belonging to an operator or patch.
 */
export function getArkpediaSkinIdsForOperator(index, charId, { includePatches = true } = {}) {
  const skins = getSkinsForOperator(index, charId, { includePatches });
  const result = [];
  for (const s of skins) {
    if (s.inArkpedia) result.push(s.skinId);
    for (const v of s.variants || []) {
      if (v.inArkpedia) result.push(v.skinId);
    }
  }
  return result;
}

/**
 * Build a map of skinId/slug -> { skin, operator, variant? } for fast annotation.
 */
export function buildSkinLookupMap(index) {
  const map = new Map();
  for (const skin of index.skins || []) {
    const op = index.operators[skin.tmplId || skin.charId] || index.operators[skin.charId] || null;
    map.set(skin.skinId, { skin, operator: op, variant: null });
    map.set(skin.slug, { skin, operator: op, variant: null });
    for (const v of skin.variants || []) {
      map.set(v.skinId, { skin, operator: op, variant: v });
      map.set(v.slug, { skin, operator: op, variant: v });
    }
  }
  return map;
}

function buildOperatorEntry(index, op, score, matchReason) {
  const skins = getSkinsForOperator(index, op.id, { includePatches: !op.patchOf });
  const patches = (op.patches || [])
    .map((pid) => index.operators[pid])
    .filter(Boolean)
    .map((p) => ({
      id: p.id,
      name: p.name,
      profession: p.profession,
      professionZh: PROFESSION_ZH[p.profession] || p.profession,
      skinCount: getSkinsForOperator(index, p.id, { includePatches: false }).length,
    }));
  const alters = (op.alters || [])
    .map((aid) => index.operators[aid])
    .filter(Boolean)
    .map((a) => ({
      id: a.id,
      name: a.name,
      en: a.en,
      profession: a.profession,
      professionZh: PROFESSION_ZH[a.profession] || a.profession,
      rarity: a.rarity,
      skinCount: getSkinsForOperator(index, a.id).length,
      arkpediaCount: getArkpediaSkinIdsForOperator(index, a.id).length,
    }));

  return {
    operator: {
      ...op,
      professionZh: PROFESSION_ZH[op.profession] || op.profession,
    },
    score,
    matchReason,
    patches,
    alters,
    skins,
  };
}

/**
 * Standardized operator / skin query resolver.
 *
 * Priority tiers:
 *   1. Exact skinId / slug / dynIllustId (including ^sp_dyn variants)
 *   2. Exact operator charId / Chinese name / English appellation / patch+profession (e.g. "阿米娅 近卫")
 *   3. Exact dynamic skin Chinese name (non-generic, e.g. "源远流长", "于万千宇宙之中")
 *   4. Fuzzy/substring match across operator ID, Chinese name, English appellation, skin name/group/ID
 */
export function lookupQuery(index, rawQuery, { dynOnly = false } = {}) {
  const query = String(rawQuery || '').trim();
  if (!query) {
    return { query, matchType: 'none', operators: [], skins: [] };
  }

  const qLower = query.toLowerCase();
  const qSlug = normalizeToSlug(query).toLowerCase();
  const qNorm = normalizeSearchKey(query);
  const ops = Object.values(index.operators || {});
  const allSkins = index.skins || [];

  // --- Tier 1: Exact skin / variant ID, slug, or dynIllustId ---
  for (const skin of allSkins) {
    const baseOp = index.operators[skin.tmplId || skin.charId] || index.operators[skin.charId] || null;
    for (const v of skin.variants || []) {
      if (
        v.skinId.toLowerCase() === qLower ||
        v.slug.toLowerCase() === qSlug
      ) {
        return {
          query,
          matchType: 'exact_skin',
          operators: baseOp ? [buildOperatorEntry(index, baseOp, 100, 'via_exact_skin')] : [],
          skins: [{ skin, operator: baseOp, variant: v, score: 100, matchReason: 'exact_variant_id' }],
        };
      }
    }
    if (
      skin.skinId.toLowerCase() === qLower ||
      skin.slug.toLowerCase() === qSlug ||
      skin.dynIllustId.toLowerCase() === qLower ||
      normalizeToSlug(skin.dynIllustId).toLowerCase() === qSlug
    ) {
      return {
        query,
        matchType: 'exact_skin',
        operators: baseOp ? [buildOperatorEntry(index, baseOp, 100, 'via_exact_skin')] : [],
        skins: [{ skin, operator: baseOp, variant: null, score: 100, matchReason: 'exact_skin_id' }],
      };
    }
  }

  // --- Tier 2: Exact operator match (charId, name, en, or name+profession for patch chars) ---
  const exactOpMatches = [];
  for (const op of ops) {
    const idLower = op.id.toLowerCase();
    const profZh = PROFESSION_ZH[op.profession] || '';
    const nameProfNorm1 = normalizeSearchKey(`${op.name}${profZh}`);
    const nameProfNorm2 = normalizeSearchKey(`${profZh}${op.name}`);

    if (idLower === qLower) {
      exactOpMatches.push(buildOperatorEntry(index, op, 100, 'exact_id'));
      continue;
    }
    if (op.patchOf && qNorm && (qNorm === nameProfNorm1 || qNorm === nameProfNorm2)) {
      exactOpMatches.push(buildOperatorEntry(index, op, 98, 'exact_patch_profession'));
      continue;
    }
    // For shared name with patch forms (e.g. "阿米娅" / "Amiya"), prefer the primary base operator
    if (op.patchOf) continue;
    if (op.name === query || normalizeSearchKey(op.name) === qNorm) {
      exactOpMatches.push(buildOperatorEntry(index, op, 96, 'exact_name'));
    } else if (op.en && (op.en.toLowerCase() === qLower || normalizeSearchKey(op.en) === qNorm)) {
      exactOpMatches.push(buildOperatorEntry(index, op, 94, 'exact_en'));
    }
  }

  if (exactOpMatches.length > 0) {
    exactOpMatches.sort((a, b) => b.score - a.score || b.skins.length - a.skins.length || a.operator.id.localeCompare(b.operator.id));
    const filtered = dynOnly ? exactOpMatches.filter((m) => m.skins.length > 0) : exactOpMatches;
    if (filtered.length > 0) {
      return {
        query,
        matchType: 'exact_operator',
        operators: filtered,
        skins: [],
      };
    }
    // When --dyn-only filters out an exact match with 0 dynamic skins (e.g. 斯卡蒂),
    // fall through to Tier 4 so alter/substring operators with dynamic skins (e.g. 浊心斯卡蒂) surface.
  }

  // --- Tier 3: Exact dynamic skin Chinese name (excluding generic labels like "精英二") ---
  const GENERIC_SKIN_NAMES = new Set(['精英二', '默认', '默认服装']);
  if (!GENERIC_SKIN_NAMES.has(query)) {
    const exactSkinMatches = [];
    for (const skin of allSkins) {
      if (skin.name === query || (qNorm && normalizeSearchKey(skin.name) === qNorm)) {
        const baseOp = index.operators[skin.tmplId || skin.charId] || index.operators[skin.charId] || null;
        exactSkinMatches.push({ skin, operator: baseOp, variant: null, score: 92, matchReason: 'exact_skin_name' });
      }
    }
    if (exactSkinMatches.length > 0) {
      return {
        query,
        matchType: 'exact_skin',
        operators: [],
        skins: exactSkinMatches,
      };
    }
  }

  // --- Tier 4: Fuzzy / substring search across operators and skins ---
  const fuzzyOps = [];
  for (const op of ops) {
    const idLower = op.id.toLowerCase();
    const idShort = idLower.replace(/^char_\d+_/, '');
    const nameNorm = normalizeSearchKey(op.name);
    const enNorm = normalizeSearchKey(op.en);
    const profZh = PROFESSION_ZH[op.profession] || '';
    const nameProfNorm = normalizeSearchKey(`${op.name}${profZh}`);
    const profNameNorm = normalizeSearchKey(`${profZh}${op.name}`);

    let score = 0;
    let reason = '';

    if (idShort === qLower || idShort === qNorm) {
      score = 88;
      reason = 'exact_id_code';
    } else if (op.patchOf && (nameProfNorm.includes(qNorm) || profNameNorm.includes(qNorm)) && qNorm.length >= 2) {
      score = 84;
      reason = 'substring_patch';
    } else if (!op.patchOf && (op.name.includes(query) || (qNorm && nameNorm.includes(qNorm)))) {
      score = op.name.startsWith(query) ? 82 : 76;
      reason = 'substring_name';
    } else if (!op.patchOf && op.en && (op.en.toLowerCase().includes(qLower) || (qNorm && enNorm.includes(qNorm)))) {
      score = enNorm.startsWith(qNorm) ? 74 : 68;
      reason = 'substring_en';
    } else if (idLower.includes(qLower) || (qNorm && normalizeSearchKey(idLower).includes(qNorm))) {
      score = 64;
      reason = 'substring_id';
    }

    if (score > 0) {
      const entry = buildOperatorEntry(index, op, score, reason);
      if (!dynOnly || entry.skins.length > 0) {
        fuzzyOps.push(entry);
      }
    }
  }

  const matchedOpIds = new Set(fuzzyOps.map((m) => m.operator.id));
  const fuzzySkins = [];
  for (const skin of allSkins) {
    const nameMatch = skin.name.includes(query) || (qNorm && normalizeSearchKey(skin.name).includes(qNorm));
    const groupMatch = skin.group && (skin.group.includes(query) || (qNorm && normalizeSearchKey(skin.group).includes(qNorm)));
    const idMatch =
      skin.skinId.toLowerCase().includes(qLower) ||
      skin.slug.toLowerCase().includes(qSlug) ||
      (skin.variants || []).some(
        (v) => v.skinId.toLowerCase().includes(qLower) || v.slug.toLowerCase().includes(qSlug)
      );

    if (nameMatch || groupMatch || (idMatch && !matchedOpIds.has(skin.charId) && !matchedOpIds.has(skin.tmplId))) {
      const baseOp = index.operators[skin.tmplId || skin.charId] || index.operators[skin.charId] || null;
      fuzzySkins.push({
        skin,
        operator: baseOp,
        variant: null,
        score: nameMatch ? 80 : groupMatch ? 65 : 60,
        matchReason: nameMatch ? 'substring_skin_name' : groupMatch ? 'substring_skin_group' : 'substring_skin_id',
      });
    }
  }

  fuzzyOps.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aHasDyn = a.skins.length > 0 ? 1 : 0;
    const bHasDyn = b.skins.length > 0 ? 1 : 0;
    if (bHasDyn !== aHasDyn) return bHasDyn - aHasDyn;
    if (b.operator.rarity !== a.operator.rarity) return b.operator.rarity - a.operator.rarity;
    return a.operator.id.localeCompare(b.operator.id);
  });

  fuzzySkins.sort((a, b) => b.score - a.score || a.skin.skinId.localeCompare(b.skin.skinId));

  return {
    query,
    matchType: fuzzyOps.length > 0 || fuzzySkins.length > 0 ? 'fuzzy' : 'none',
    operators: fuzzyOps,
    skins: fuzzySkins,
  };
}
