#!/usr/bin/env node
/**
 * Standardized Arknights operator & dynamic L2D skin lookup CLI.
 *
 * Usage:
 *   node scripts/lookup-operator.mjs 黍
 *   node scripts/lookup-operator.mjs 阿米娅
 *   node scripts/lookup-operator.mjs "阿米娅 近卫"
 *   node scripts/lookup-operator.mjs 源远流长
 *   node scripts/lookup-operator.mjs W --json
 *   node scripts/lookup-operator.mjs --dyn-only 斯卡蒂
 *   node scripts/lookup-operator.mjs --refresh [--commit <sha>]
 */

import {
  DEFAULT_ARKPEDIA_COMMIT,
  PROFESSION_ZH,
  destroyHttpAgent,
  getExportedSlugs,
  loadOperatorIndex,
  lookupQuery,
  refreshOperatorIndex,
} from './lib/operator-index.mjs';

function formatTags(skin, exportedSlugs, variant = null) {
  const tags = [];
  const slug = variant ? variant.slug : skin.slug;
  const inArkpedia = variant ? variant.inArkpedia : skin.inArkpedia;
  if (exportedSlugs.has(slug)) tags.push('已本地导出');
  if (inArkpedia) tags.push('arkpedia');
  else tags.push('仅官方CDN');
  if (skin.hasEntrance && !variant) tags.push('含入场');
  if (skin.hasSkinVoice && !variant) tags.push('专属语音');
  if (variant) tags.push(`形态:${variant.label}`);
  return tags.length ? `[${tags.join(' | ')}]` : '';
}

function printSkinLine(skin, exportedSlugs, indent = '  ') {
  const tmplNote = skin.tmplId ? ` (${skin.tmplId})` : '';
  const groupNote = skin.group ? ` · ${skin.group}` : '';
  console.log(
    `${indent}- ${skin.skinId}  (slug: ${skin.slug})\n` +
      `${indent}  时装: 《${skin.name}》${groupNote}${tmplNote}  ${formatTags(skin, exportedSlugs)}`
  );
  for (const v of skin.variants || []) {
    console.log(
      `${indent}  └─ ${v.skinId}  (slug: ${v.slug})  ${formatTags(skin, exportedSlugs, v)}`
    );
  }
}

function printHumanResult(result, exportedSlugs, index) {
  if (result.matchType === 'none') {
    console.log(`未找到与 "${result.query}" 匹配的干员或动态时装。`);
    console.log('提示：如为近期新实装干员/时装，请先执行 `node scripts/lookup-operator.mjs --refresh` 刷新本地索引。');
    return;
  }

  if (result.matchType === 'exact_skin') {
    console.log(`=== 精确命中动态时装（查询: "${result.query}"）===`);
    for (const item of result.skins) {
      const op = item.operator;
      const opLabel = op
        ? `${op.name} (${op.en || op.id}) [${op.id}, ${PROFESSION_ZH[op.profession] || op.profession}, ${op.rarity}★]`
        : item.skin.charId;
      console.log(`干员: ${opLabel}`);
      if (item.variant) {
        console.log(
          `  - ${item.variant.skinId}  (slug: ${item.variant.slug})\n` +
            `    基础时装: 《${item.skin.name}》(${item.skin.skinId})  ${formatTags(item.skin, exportedSlugs, item.variant)}`
        );
        if (item.variant.inArkpedia) {
          console.log(`  导出命令: node scripts/export-model.mjs "${item.variant.skinId}"`);
        }
      } else {
        printSkinLine(item.skin, exportedSlugs, '  ');
        if (item.skin.inArkpedia) {
          console.log(`  导出命令: node scripts/export-model.mjs "${item.skin.skinId}"`);
        }
      }
    }
    return;
  }

  const maxOps = result.matchType === 'exact_operator' ? result.operators.length : 12;
  const shownOps = result.operators.slice(0, maxOps);
  if (shownOps.length > 0) {
    const header =
      result.matchType === 'exact_operator'
        ? `=== 精确命中干员（查询: "${result.query}"）===`
        : `=== 匹配干员（查询: "${result.query}"，共 ${result.operators.length} 位）===`;
    console.log(header);

    for (const entry of shownOps) {
      const op = entry.operator;
      const patchNote = op.patchOf
        ? `（升变形态，本体: ${op.patchOf}）`
        : '';
      console.log(
        `\n● ${op.name}${op.en ? ` / ${op.en}` : ''}  [${op.id}]  ${op.professionZh} · ${op.rarity}★${patchNote}`
      );
      if (entry.patches.length > 0) {
        const patchStr = entry.patches
          .map((p) => `${p.id}(${p.professionZh}, ${p.skinCount}套动态)`)
          .join('、');
        console.log(`  升变形态: ${patchStr}`);
      }
      if (entry.alters.length > 0) {
        const alterStr = entry.alters
          .map((a) => `${a.name} [${a.id}, ${a.professionZh}, ${a.skinCount}套动态]`)
          .join('、');
        console.log(`  关联异格: ${alterStr}`);
      }

      if (entry.skins.length === 0) {
        console.log('  动态立绘: 暂无动态立绘（L2D）时装');
      } else {
        console.log(`  动态立绘 (${entry.skins.length} 套):`);
        for (const skin of entry.skins) {
          printSkinLine(skin, exportedSlugs, '    ');
        }
        const arkpediaIds = [];
        for (const skin of entry.skins) {
          if (skin.inArkpedia) arkpediaIds.push(skin.skinId);
          for (const v of skin.variants || []) {
            if (v.inArkpedia) arkpediaIds.push(v.skinId);
          }
        }
        if (arkpediaIds.length > 0) {
          console.log(`  一键导出全部: node scripts/export-model.mjs --char ${op.id}`);
        }
      }
    }

    if (result.operators.length > maxOps) {
      console.log(`\n... 还有 ${result.operators.length - maxOps} 位匹配干员，请输入更精确的名称。`);
    }
  }

  if (result.skins.length > 0) {
    const maxSkins = 12;
    console.log(`\n=== 匹配动态时装（共 ${result.skins.length} 套）===`);
    for (const item of result.skins.slice(0, maxSkins)) {
      const op = item.operator || index.operators[item.skin.charId];
      const opLabel = op ? `${op.name} [${item.skin.tmplId || op.id}]` : item.skin.charId;
      console.log(`  ● ${opLabel}`);
      printSkinLine(item.skin, exportedSlugs, '    ');
    }
    if (result.skins.length > maxSkins) {
      console.log(`  ... 还有 ${result.skins.length - maxSkins} 套匹配时装。`);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  let jsonMode = false;
  let dynOnly = false;
  let doRefresh = false;
  let commit = DEFAULT_ARKPEDIA_COMMIT;
  const queries = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') jsonMode = true;
    else if (a === '--dyn-only') dynOnly = true;
    else if (a === '--refresh') doRefresh = true;
    else if (a === '--commit' && args[i + 1]) {
      commit = args[++i];
    } else if (a === '--help' || a === '-h') {
      console.log(
        'Usage:\n' +
          '  node scripts/lookup-operator.mjs <干员名|英文名|时装名|charId|skinId> [...]\n' +
          '  node scripts/lookup-operator.mjs --json <查询词>          # 输出结构化 JSON\n' +
          '  node scripts/lookup-operator.mjs --dyn-only <查询词>      # 仅显示含动态立绘的干员\n' +
          '  node scripts/lookup-operator.mjs --refresh [--commit SHA] # 从上游刷新本地干员索引'
      );
      process.exit(0);
    } else {
      queries.push(a);
    }
  }

  let index;
  if (doRefresh) {
    index = await refreshOperatorIndex({
      commit,
      log: jsonMode ? console.error : console.log,
    });
    if (queries.length === 0) return;
  } else {
    index = await loadOperatorIndex({ autoRefresh: true, commit });
  }

  if (queries.length === 0) {
    console.error('请提供查询词（例如：node scripts/lookup-operator.mjs 黍），或使用 --refresh 刷新索引。');
    process.exit(1);
  }

  const exportedSlugs = await getExportedSlugs();
  const fullQuery = queries.join(' ').trim();
  const result = lookupQuery(index, fullQuery, { dynOnly });

  if (jsonMode) {
    const enriched = {
      ...result,
      indexGeneratedAt: index.generatedAt,
      arkpediaCommit: index.arkpediaCommit,
      operators: result.operators.map((o) => ({
        ...o,
        skins: o.skins.map((s) => ({
          ...s,
          exported: exportedSlugs.has(s.slug),
          variants: s.variants?.map((v) => ({ ...v, exported: exportedSlugs.has(v.slug) })),
        })),
      })),
      skins: result.skins.map((item) => ({
        ...item,
        exported: exportedSlugs.has(item.variant ? item.variant.slug : item.skin.slug),
      })),
    };
    console.log(JSON.stringify(enriched, null, 2));
    return;
  }

  printHumanResult(result, exportedSlugs, index);
  if (result.matchType === 'none') process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => {
    destroyHttpAgent();
  });
