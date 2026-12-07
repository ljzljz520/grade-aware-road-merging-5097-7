// 构建联票换乘交付物：
//   projects/transfers/paper/name-same-paper-sheet.svg   「站名相同」纸图样张
//   projects/transfers/tickets/redeemable-transfer-ticket.json  可兑现换乘券
//   projects/transfers/tickets/transfer-ticket-batch.json       本批计划与全部候选裁决
//   projects/transfers/evidence/gate-connected.evidence.json/.md  「闸口真连通」当时依据（含哈希）
//   projects/transfers/MANIFEST.json  全部输入/源件/产物的 sha256 清单
// 任何与叙事预期不符的裁决都会让本脚本非零退出（CI / npm test 链会拦住）。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseProject } from '../src/core/model.js';
import { adjudicateProject } from '../src/core/merge.js';
import {
  parseTransferReference, planTransfers, verifySourceReferences, summarizePlan,
} from '../src/core/transfer.js';
import { renderNameSamePaperSheet } from '../src/core/paper-sheet.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const P = (rel) => resolve(ROOT, rel);
const OUT = {
  paper: 'projects/transfers/paper',
  tickets: 'projects/transfers/tickets',
  evidence: 'projects/transfers/evidence',
  handoff: 'projects/transfers/handoff',
  sheet: 'projects/transfers/sheet-check',
};
for (const d of Object.values(OUT)) mkdirSync(P(d), { recursive: true });

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const hashFile = (rel) => sha256(readFileSync(P(rel)));
const writeJson = (rel, obj) => writeFileSync(P(rel), JSON.stringify(obj, null, 2) + '\n', 'utf8');
const cnTime = (d = new Date()) => new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
}).format(d).replace(/\//g, '-');

const now = new Date();
const generatedAt = now.toISOString();
const generatedAtCn = `${cnTime(now)} (Asia/Shanghai)`;

// —— 载入两份有来源的输入与道路并线源工程 ——
const nameRel = 'projects/transfers/inputs/station-name-same.input.json';
const gateRel = 'projects/transfers/inputs/gate-connected.input.json';
const projectRel = 'projects/road-merge-bridge-ramp.project.json';
const nameRaw = readFileSync(P(nameRel), 'utf8');
const gateRaw = readFileSync(P(gateRel), 'utf8');
const projectRaw = readFileSync(P(projectRel), 'utf8');
const nameDoc = parseTransferReference(nameRaw);
const gateDoc = parseTransferReference(gateRaw);
const sourceProject = parseProject(projectRaw);

const namePlan = planTransfers(nameDoc);
const gatePlan = planTransfers(gateDoc);
const sourceChecks = verifySourceReferences(gateDoc, sourceProject);
const roadReport = adjudicateProject(sourceProject);
const roadDecision = roadReport.decisions.find((d) => d.pair.includes('E-MAIN') && d.pair.includes('G-MAIN'));

// —— 硬预期：叙事的关键裁决必须成立 ——
const assert = (cond, msg) => { if (!cond) { console.error('✗ 产物构建断言失败：' + msg); process.exitCode = 1; throw new Error(msg); } };
const cbqName = namePlan.evaluations.find((e) => e.productId === 'JT-CBQ-B12-BT1');
const cbqGateWinner = gatePlan.tickets.find((t) => t.productId === 'JT-CBQ-B12-BT1');
const cbqGateWrongSide = gatePlan.evaluations.find(
  (e) => e.productId === 'JT-CBQ-B12-BT1' && e.candidate.arrivalGateId === 'G-CBQ-E-S',
);
assert(nameDoc.kind === 'station-name-reference', 'A 应为 station-name-reference');
assert(gateDoc.kind === 'gate-topology-reference', 'B 应为 gate-topology-reference');
assert(namePlan.tickets.length === 0, '站名相同参照不得签发任何可兑现券');
assert(cbqName?.outcome === 'NAME_SAME_DEAD_TRANSFER', 'A 中央桥必须判 NAME_SAME_DEAD_TRANSFER');
assert(cbqName.blocked.includes('SIDE_DIRECTION') && cbqName.blocked.includes('GATE_CONNECTED'),
  'A 旧配对必须阻断于 SIDE_DIRECTION + GATE_CONNECTED');
assert(namePlan.retrieval.stationPairSavingsPct === 80, '6 站全量 15 对 → 同名 3 对，节省 80%');
assert(gatePlan.retrieval.evaluatedCandidates === 4, `B 应有 4 个有限候选，实际 ${gatePlan.retrieval.evaluatedCandidates}`);
assert(gatePlan.tickets.length === 1, `B 应恰好 1 张可兑现券，实际 ${gatePlan.tickets.length}`);
assert(cbqGateWinner?.couponNo === 'LQ-CBQ-B12-BT1', '券号应为 LQ-CBQ-B12-BT1');
assert(cbqGateWinner?.redeem.gateId === 'G-CBQ-G-N', '兑现闸口必须是 G-CBQ-G-N');
assert(cbqGateWinner?.arrival.gateId === 'G-CBQ-E-N', '到达闸口必须是授权北侧 G-CBQ-E-N');
assert(cbqGateWinner.walkPath.edgeIds.includes('STAIR-01') && cbqGateWinner.walkPath.edgeIds.includes('PED-W1'),
  '胜出步行链必须复用源件 STAIR-01 / PED-W1');
assert(Math.abs(cbqGateWinner.walkPath.lengthM - 35.5) < 1e-6, `步行链长度应为 35.5m，实际 ${cbqGateWinner.walkPath.lengthM}`);
assert(cbqGateWrongSide?.blocked.includes('SIDE_DIRECTION'), 'B 中南闸 E-S→北兑闸仍须被 SIDE_DIRECTION 阻断');
assert(sourceChecks.ok && sourceChecks.checks.length === 11, `源件 11 项核对必须全过（${sourceChecks.checks.filter((c) => !c.ok).map((c) => c.id).join(',')}）`);
assert(roadDecision?.outcome === 'TOPOLOGICAL_JUNCTION', '道路并线先例 E/G 必须为 TOPOLOGICAL_JUNCTION');
assert(roadDecision.blocked.includes('ELEVATION') && roadDecision.blocked.includes('CLASS'), '道路先例阻断门须含 ELEVATION/CLASS');
assert(roadDecision.transferLinks.includes('TL-BH'), '道路先例真转接链须含 TL-BH');

// —— 1. 纸图样张（A 的 PDF 前矢量样张）——
const paperSvg = renderNameSamePaperSheet({ doc: nameDoc, plan: namePlan, generatedAtCn: generatedAtCn || generatedAt });
writeFileSync(P(`${OUT.paper}/name-same-paper-sheet.svg`), paperSvg, 'utf8');

// —— 2. 换乘券与批次 ——
const ticket = cbqGateWinner;
writeJson(`${OUT.tickets}/redeemable-transfer-ticket.json`, ticket);
writeJson(`${OUT.tickets}/transfer-ticket-batch.json`, {
  schema: 'transfer-ticket-batch/1',
  generatedAt,
  generatedAtCn,
  referenceId: gateDoc.id,
  referenceKind: gateDoc.kind,
  couponCount: gatePlan.tickets.length,
  tickets: gatePlan.tickets,
  candidateVerdicts: summarizePlan(gatePlan).candidateVerdicts,
});

// —— 3. 「闸口真连通」依据（JSON + 人读 MD）——
const evidenceId = 'EV-GATE-CONNECTED-20261207';
const evidence = {
  schema: 'transfer-evidence/1',
  evidenceId,
  title: '「闸口真连通」结论依据 · 中央桥联票换乘 LQ-CBQ-B12-BT1',
  conclusion: 'G-CBQ-E-N（高架中央桥北侧出站闸）→ 经实测北楼梯 GL-CBQ-EV-N、源件锁定楼梯 STAIR-01、'
    + '公交站步行段 PED-W1 → P-BUS-01 → G-CBQ-G-N（地面中央桥北侧联票兑现闸）存在已核实有向步行链，'
    + '全长 35.5m；七个裁决门全部通过，联票券 LQ-CBQ-B12-BT1 可在 G-CBQ-G-N 兑现。'
    + '旧按站名配对 G-CBQ-E-S→G-CBQ-G-N 虽有跨层几何，却因授权入口侧为 north 而被 SIDE_DIRECTION 阻断，'
    + '且 A 参照中仅有 verified:false 的 name-inferred 边，不得出票。',
  establishedAt: generatedAt,
  establishedAtCn: generatedAtCn,
  survey: gateDoc.survey || null,
  inputReferences: {
    nameSame: { path: nameRel, sha256: sha256(nameRaw) },
    gateConnected: { path: gateRel, sha256: sha256(gateRaw) },
    sourceProject: { path: projectRel, sha256: sha256(projectRaw) },
    sourceFactory: { path: 'src/core/sample.js', sha256: hashFile('src/core/sample.js') },
    engine: { path: 'src/core/transfer.js', sha256: hashFile('src/core/transfer.js') },
    paperGenerator: { path: 'src/core/paper-sheet.js', sha256: hashFile('src/core/paper-sheet.js') },
  },
  sourceCrossChecks: sourceChecks,
  roadMergePrecedent: {
    pair: roadDecision.pair,
    outcome: roadDecision.outcome,
    gates: roadDecision.gates,
    blocked: roadDecision.blocked,
    transferLinks: roadDecision.transferLinks,
    note: '道路并线对 E-MAIN/G-MAIN 的裁决与本次同构：投影重合不等于真连通，须过标高/等级/转接链多门裁决',
  },
  ticket: {
    id: ticket.id, couponNo: ticket.couponNo, productId: ticket.productId,
    productName: ticket.productName, stationName: ticket.stationName,
    arrival: ticket.arrival, redeem: ticket.redeem,
    walkPath: ticket.walkPath, adjudication: ticket.adjudication,
    validMinutes: ticket.validMinutes, redeemable: ticket.redeemable, printedAt: ticket.printedAt,
  },
  candidateMatrix: summarizePlan(gatePlan).candidateVerdicts,
  nameSameReferenceVerdict: {
    planDocId: namePlan.docId,
    evaluatedCandidates: namePlan.retrieval.evaluatedCandidates,
    ticketCount: namePlan.tickets.length,
    cbq: {
      candidate: cbqName.candidate, outcome: cbqName.outcome, blocked: cbqName.blocked,
      verdict: cbqName.verdict,
    },
  },
  reproduction: {
    commands: [
      'npm run build:project',
      'node scripts/build-transfer-artifacts.mjs',
      'node scripts/transfer-handoff.mjs',
      'npm test',
      'npm run smoke:dom',
    ],
    handoff: 'node scripts/transfer-handoff.mjs',
    ui: 'npm run serve 后打开 http://127.0.0.1:8123/web/index.html ，切到「联票换乘」页签依次载入 A/B 并重放交接',
  },
};
writeJson(`${OUT.evidence}/gate-connected.evidence.json`, evidence);

const md = [];
md.push(`# 依据 ${evidenceId}：「闸口真连通」结论的当时留档`);
md.push('');
md.push(`- 留档时间：${generatedAtCn}（构建脚本运行时刻；参照内 Survey 记录调查时刻 ${gateDoc.survey?.surveyedAt || '—'}）`);
md.push(`- 结论：**${evidence.conclusion}**`);
md.push('');
md.push('## 1. 来源文件与哈希（sha256）');
md.push('');
md.push('| 角色 | 路径 | sha256 |');
md.push('| --- | --- | --- |');
for (const [key, ref] of Object.entries(evidence.inputReferences)) {
  md.push(`| ${key} | \`${ref.path}\` | \`${ref.sha256}\` |`);
}
md.push('');
md.push('## 2. 从「闸口真连通」视角核对道路并线源件');
md.push('');
md.push(`共 ${sourceChecks.checks.length} 项，全部一致：`);
md.push('');
md.push('| 核对 id | 类型 | 源件定位 | 结果 | 明细 |');
md.push('| --- | --- | --- | --- | --- |');
for (const c of sourceChecks.checks) {
  md.push(`| ${c.id} | ${c.kind} | \`${c.ref}\` | ${c.ok ? '✅ OK' : '❌ FAIL'} | ${c.detail.replace(/\|/g, '／')} |`);
}
md.push('');
md.push('## 3. 可兑现换乘券');
md.push('');
md.push(`- 券号：**${ticket.couponNo}**（票据 id \`${ticket.id}\`）`);
md.push(`- 产品：${ticket.productName}（${ticket.routes.join(' ⇄ ')}）`);
md.push(`- 到达闸口：\`${ticket.arrival.gateId}\` 《${ticket.arrival.gateName}》（${ticket.arrival.side}侧 / ${ticket.arrival.direction} / z=${ticket.arrival.position?.z}）`);
md.push(`- **兑现闸口：\`${ticket.redeem.gateId}\` 《${ticket.redeem.gateName}》（${ticket.redeem.side}侧 / ${ticket.redeem.direction}）**`);
md.push(`- 步行链（约 ${ticket.walkPath.lengthM} m）：${ticket.walkPath.nodeIds.join(' → ')}`);
md.push(`- 边链：${ticket.walkPath.edgeIds.join(' → ')}`);
md.push('');
md.push('| 裁决门 | 结果 | 依据 |');
md.push('| --- | --- | --- |');
for (const g of ticket.adjudication) md.push(`| ${g.code} | ${g.pass ? '✅' : '❌'} | ${g.detail.replace(/\|/g, '／')} |`);
md.push('');
md.push('## 4. 候选矩阵（有限候选加速）');
md.push('');
md.push('| 产品 | 到达闸 | 兑现闸 | 裁决 | 阻断门 |');
md.push('| --- | --- | --- | --- | --- |');
for (const v of summarizePlan(gatePlan).candidateVerdicts) {
  md.push(`| ${v.productId} | ${v.arrivalGateId || '—'} | ${v.redeemGateId || '—'} | ${v.outcome} | ${v.blocked.join('、') || '—'} |`);
}
md.push('');
md.push('## 5. 「站名相同」参照 A 的对照（纸图样张）');
md.push('');
md.push(`- 6 个站点按 3 个同名组并点：全量站点对 ${namePlan.retrieval.allStationPairs} → 同名配对 ${namePlan.retrieval.nameMatchedPairs}，检索量下降 ${namePlan.retrieval.stationPairSavingsPct}%。`);
md.push(`- A 共枚举 ${namePlan.retrieval.evaluatedCandidates} 个有限候选，签发可兑现券 ${namePlan.tickets.length} 张。`);
md.push(`- 中央桥旧配对 ${cbqName.candidate.arrivalGateId} → ${cbqName.candidate.redeemGateId}：${cbqName.outcome}，阻断 ${cbqName.blocked.join('、')}。`);
md.push('- 纸图样张：`projects/transfers/paper/name-same-paper-sheet.svg`（图号 PAPER-NAME-SAME-CBQ-01）。');
md.push('');
md.push('## 6. 道路并线先例（按来源缩小重做范围的依据）');
md.push('');
md.push(`- \`${roadDecision.pair.join(' / ')}\` => **${roadDecision.outcome}**；阻断门 ${roadDecision.blocked.join('、')}；真转接链 ${roadDecision.transferLinks.join(',')}。`);
md.push('- 同构关系：道路场景中“投影重合的两条路”不等于可并线，须候选近距 + 标高/等级/转接多门裁决；');
md.push('  换乘场景中“站名相同的两个站”不等于可换乘，须同名并点归集候选 + 闸口侧别/方向/已核实步行连通多门裁决。');
md.push('- 重做范围按来源缩小：替换参照时复用 A 的站名并点组与站点/图幅帧，只对 B 新增的闸口、步行节点/边与接边来源重算。');
md.push('');
md.push('## 7. 验收人复现路径');
md.push('');
for (const cmd of evidence.reproduction.commands) md.push('```bash\n' + cmd + '\n```');
md.push('');
md.push('1. 打开 `projects/road-merge-bridge-ramp.project.json`，按本表第 2 节定位 BS-01、P-BUS-01、P-ST-B、P-PB-N、STAIR-01、PED-W1、E-MAIN。');
md.push('2. 运行 `node scripts/transfer-handoff.mjs`，交接七个节拍（含道路并线先例核对）全部 PASS，退出码 0。');
md.push('3. `npm run serve` 后访问 `/web/index.html`，进入「联票换乘」：先载入「站名相同」看到死换乘，再替换为「闸口真连通」，点击「从画布重放交接」，出现 LQ-CBQ-B12-BT1 @ G-CBQ-G-N 即完成。');
md.push('');
writeFileSync(`${P(OUT.evidence)}/gate-connected.evidence.md`, md.join('\n') + '\n', 'utf8');

// —— 4. 清单（产物写完后计算产物哈希）——
const manifestFiles = [
  nameRel, gateRel, projectRel, 'src/core/sample.js', 'src/core/transfer.js', 'src/core/paper-sheet.js',
  `${OUT.paper}/name-same-paper-sheet.svg`,
  `${OUT.tickets}/redeemable-transfer-ticket.json`,
  `${OUT.tickets}/transfer-ticket-batch.json`,
  `${OUT.evidence}/gate-connected.evidence.json`,
  `${OUT.evidence}/gate-connected.evidence.md`,
];
const manifest = {
  schema: 'transfer-artifact-manifest/1',
  builtAt: generatedAt,
  builtAtCn: generatedAtCn,
  root: '.',
  files: manifestFiles.map((rel) => ({ path: rel, sha256: hashFile(rel), bytes: readFileSync(P(rel)).length })),
};
writeJson('projects/transfers/MANIFEST.json', manifest);

console.log('✓ 联票换乘产物构建完成');
console.log(`  纸图样张  ${OUT.paper}/name-same-paper-sheet.svg`);
console.log(`  换乘券    ${OUT.tickets}/redeemable-transfer-ticket.json  (${ticket.couponNo} → ${ticket.redeem.gateId}, ${ticket.walkPath.lengthM}m)`);
console.log(`  依据      ${OUT.evidence}/gate-connected.evidence.{json,md}  (${evidenceId}, 源件核对 ${sourceChecks.checks.length}/${sourceChecks.checks.length} OK)`);
console.log(`  候选矩阵  A=${namePlan.retrieval.evaluatedCandidates} 候选/0 券；B=${gatePlan.retrieval.evaluatedCandidates} 候选/${gatePlan.tickets.length} 券；站名检索节省 ${namePlan.retrieval.stationPairSavingsPct}%`);
if (process.exitCode) process.exit(process.exitCode);
