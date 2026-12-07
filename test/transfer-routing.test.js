// 联票公交换乘寻路回归用例：两份有来源输入（站名相同 A / 闸口真连通 B）、
// 有限候选裁决、可兑现券、源件核对、跨图幅接边 mutation/repair、交接重放与产物一致性。
// 运行 npm test 前，构建链会先生成 projects/transfers 下的纸图样张/券/依据/交接记录。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

import { parseProject } from '../src/core/model.js';
import { adjudicateProject } from '../src/core/merge.js';
import {
  TRANSFER_SCHEMA, normalizeStationName, buildNameGroups, parseTransferReference,
  planTransfers, verifySourceReferences, reconcileSheetJoins, transposeFeatureCoordinate,
  repairSheetJoins,
} from '../src/core/transfer.js';
import { executeTransferHandoff } from '../src/core/transfer-handoff.js';
import { renderNameSamePaperSheet } from '../src/core/paper-sheet.js';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '..');
const P = (rel) => resolve(ROOT, rel);
const readJson = (rel) => JSON.parse(readFileSync(P(rel), 'utf8'));

const nameDoc = parseTransferReference(readFileSync(P('projects/transfers/inputs/station-name-same.input.json'), 'utf8'));
const gateDoc = parseTransferReference(readFileSync(P('projects/transfers/inputs/gate-connected.input.json'), 'utf8'));
const project = parseProject(readFileSync(P('projects/road-merge-bridge-ramp.project.json'), 'utf8'));
const namePlan = planTransfers(nameDoc);
const gatePlan = planTransfers(gateDoc);

describe('两份有来源的参照输入', () => {
  test('schema 与身份正确，且每条 sources 指向的文件都真实存在', () => {
    assert.equal(nameDoc.schema, TRANSFER_SCHEMA);
    assert.equal(gateDoc.schema, TRANSFER_SCHEMA);
    assert.equal(nameDoc.kind, 'station-name-reference');
    assert.equal(gateDoc.kind, 'gate-topology-reference');
    for (const doc of [nameDoc, gateDoc]) {
      assert.ok(doc.sources.length >= 3);
      for (const s of doc.sources) {
        assert.ok(s.path, `${doc.id} 来源 ${s.id} 缺少 path`);
        assert.ok(existsSync(P(s.path)), `来源文件不存在：${s.path}`);
      }
    }
    assert.ok(nameDoc.sources.some((s) => s.path === 'projects/road-merge-bridge-ramp.project.json'));
    assert.ok(gateDoc.sources.some((s) => s.path === 'projects/road-merge-bridge-ramp.project.json'));
    assert.ok(gateDoc.survey?.surveyId === 'SURVEY-CBQ-GATE-20261207');
  });

  test('站名归一让“中央桥公交站/中央桥站”归并为同一 nameKey', () => {
    assert.equal(normalizeStationName('中央桥公交站'), '中央桥');
    assert.equal(normalizeStationName('中央桥站'), '中央桥');
    assert.equal(normalizeStationName(' 立交西·BRT 站'), '立交西');
  });
});

describe('按站名并点的检索加速（输入 A）', () => {
  test('6 站 15 个全量对 → 3 个同名组内对，检索量下降 80%', () => {
    const groups = buildNameGroups(nameDoc);
    assert.deepEqual(groups.map((g) => g.id), ['NG-LX', 'NG-CBQ', 'NG-DQ']);
    assert.equal(namePlan.retrieval.stationCount, 6);
    assert.equal(namePlan.retrieval.allStationPairs, 15);
    assert.equal(namePlan.retrieval.nameMatchedPairs, 3);
    assert.equal(namePlan.retrieval.stationPairSavingsPct, 80);
  });

  test('A 只枚举 3 个有限候选且签发 0 张可兑现券', () => {
    assert.equal(namePlan.retrieval.evaluatedCandidates, 3);
    assert.equal(namePlan.tickets.length, 0);
    assert.equal(namePlan.ok, false);
  });

  test('中央桥旧按名配对 G-CBQ-E-S→G-CBQ-G-N 判死，阻断 SIDE_DIRECTION 与 GATE_CONNECTED', () => {
    const ev = namePlan.evaluations.find((e) => e.productId === 'JT-CBQ-B12-BT1');
    assert.equal(ev.outcome, 'NAME_SAME_DEAD_TRANSFER');
    assert.equal(ev.candidate.arrivalGateId, 'G-CBQ-E-S');
    assert.equal(ev.candidate.redeemGateId, 'G-CBQ-G-N');
    assert.ok(ev.blocked.includes('SIDE_DIRECTION'));
    assert.ok(ev.blocked.includes('GATE_CONNECTED'));
    const connectedGate = ev.gates.find((g) => g.code === 'GATE_CONNECTED');
    assert.match(connectedGate.detail, /name-inferred|无已核实/);
  });

  test('立交西/东桥因闸口目录缺失阻断 GATE_PRESENT / REDEEM_GATE_PRESENT', () => {
    for (const pid of ['JT-LX-B12-BT1', 'JT-DQ-B12-BT1']) {
      const ev = namePlan.evaluations.find((e) => e.productId === pid);
      assert.equal(ev.outcome, 'NAME_SAME_DEAD_TRANSFER');
      assert.ok(ev.blocked.includes('GATE_PRESENT'));
      assert.ok(ev.blocked.includes('REDEEM_GATE_PRESENT'));
    }
  });
});

describe('闸口真连通参照（输入 B）与可兑现换乘券', () => {
  test('B 枚举 4 个有限候选，且恰好 1 张可兑现券', () => {
    assert.equal(gatePlan.retrieval.evaluatedCandidates, 4);
    assert.equal(gatePlan.tickets.length, 1);
    assert.equal(gatePlan.ok, true);
  });

  test('胜出券 LQ-CBQ-B12-BT1 指定 G-CBQ-G-N 为兑现闸口、G-CBQ-E-N 为到达闸口', () => {
    const t = gatePlan.tickets[0];
    assert.equal(t.schema, 'joint-transfer-ticket/1');
    assert.equal(t.id, 'JT-CBQ-B12-BT1-G-CBQ-G-N');
    assert.equal(t.couponNo, 'LQ-CBQ-B12-BT1');
    assert.equal(t.redeem.gateId, 'G-CBQ-G-N');
    assert.equal(t.redeem.side, 'north');
    assert.equal(t.redeem.direction, 'in');
    assert.equal(t.arrival.gateId, 'G-CBQ-E-N');
    assert.equal(t.arrival.side, 'north');
    assert.equal(t.arrival.direction, 'out');
    assert.equal(t.redeemable, true);
    assert.ok(t.adjudication.every((g) => g.pass), `裁决门未全过：${t.adjudication.filter((g) => !g.pass).map((g) => g.code)}`);
  });

  test('步行链复用源件锁定楼梯 STAIR-01 与 PED-W1，全长 35.5m', () => {
    const p = gatePlan.tickets[0].walkPath;
    assert.deepEqual(p.nodeIds, ['G-CBQ-E-N', 'P-PB-N', 'P-ST-B', 'P-BUS-01', 'G-CBQ-G-N']);
    assert.ok(p.edgeIds.includes('STAIR-01'));
    assert.ok(p.edgeIds.includes('PED-W1'));
    assert.equal(p.lengthM, 35.5);
  });

  test('南侧到达闸 G-CBQ-E-S 虽有天桥连通，仍因授权北侧入口被 SIDE_DIRECTION 阻断', () => {
    const ev = gatePlan.evaluations.find(
      (e) => e.productId === 'JT-CBQ-B12-BT1' && e.candidate.arrivalGateId === 'G-CBQ-E-S',
    );
    assert.equal(ev.outcome, 'NAME_SAME_DEAD_TRANSFER');
    assert.deepEqual(ev.blocked, ['SIDE_DIRECTION']);
    assert.ok(ev.path, '南闸经 PED-OB 天桥在几何图上确实可达');
    assert.equal(ev.path.lengthM > 0, true);
  });

  test('name-inferred 边即使存在也不进入步行图（A 的推断边被忽略）', () => {
    // A 中唯一边 verified:false，图中除闸口节点外没有任何真实邻接
    const graphEdges = nameDoc.gateLinks.filter((e) => e.verified !== false);
    assert.equal(graphEdges.length, 0);
  });
});

describe('从闸口真连通视角核对道路并线源件', () => {
  test('11 项 sourceCrossChecks 全部与 projects/road-merge-bridge-ramp.project.json 一致', () => {
    const report = verifySourceReferences(gateDoc, project);
    assert.equal(report.ok, true);
    assert.equal(report.checks.length, 11);
    for (const c of report.checks) assert.ok(c.ok, `${c.id}(${c.kind}/${c.ref}) 核对失败：${c.detail}`);
  });

  test('道路并线先例 E-MAIN/G-MAIN 为 TOPOLOGICAL_JUNCTION 且保留 ELEVATION/CLASS/TL-BH', () => {
    const rep = adjudicateProject(project);
    const d = rep.decisions.find((x) => x.pair.includes('E-MAIN') && x.pair.includes('G-MAIN'));
    assert.ok(d);
    assert.equal(d.outcome, 'TOPOLOGICAL_JUNCTION');
    assert.ok(d.blocked.includes('ELEVATION'));
    assert.ok(d.blocked.includes('CLASS'));
    assert.ok(d.transferLinks.includes('TL-BH'));
  });
});

describe('跨图幅接边校对：调换坐标 → 重开 → 检出 → 回接修复', () => {
  test('干净参照三幅接边全部在 1.0m 容差内', () => {
    const report = reconcileSheetJoins(gateDoc);
    assert.equal(report.ok, true);
    assert.equal(report.joins.length, 3);
    assert.ok(report.joins.every((j) => j.ok));
  });

  test('transpose SF-BN-E 后重开，SJ-SEAM-BUS-N 检出约 16.97m 偏差，修复后全部一致', () => {
    const mutated = JSON.parse(JSON.stringify(gateDoc));
    const mutation = transposeFeatureCoordinate(mutated, 'SF-BN-E');
    assert.deepEqual(mutation.before, { x: 0, y: 12, z: 0 });
    assert.deepEqual(mutation.after, { x: 12, y: 0, z: 0 });
    // 模拟保存后重开画布：序列化 → 解析
    const reopened = parseTransferReference(JSON.stringify(mutated));
    const bad = reconcileSheetJoins(reopened);
    const join = bad.joins.find((j) => j.id === 'SJ-SEAM-BUS-N');
    assert.equal(join.ok, false);
    assert.ok(Math.abs(join.deltaM - Math.hypot(12, -12)) < 1e-6);
    assert.ok(join.deltaM > 10);
    const repair = repairSheetJoins(reopened);
    assert.equal(repair.report.ok, true);
    assert.ok(repair.report.joins.every((j) => j.ok));
    const f = reopened.sheetFeatures.find((x) => x.id === 'SF-BN-E');
    assert.deepEqual([f.x, f.y, f.z], [0, 12, 0]);
  });
});

describe('画布同构交接重放 executeTransferHandoff', () => {
  test('用真实输入与源工程执行交接重放（7 个节拍），ok=true 且券/接边齐备', () => {
    const result = executeTransferHandoff({ nameDoc, gateDoc, sourceProject: project });
    assert.equal(result.schema, 'transfer-handoff-replay/1');
    assert.equal(result.ok, true);
    assert.equal(result.steps.length, 7);
    for (const s of result.steps) assert.ok(s.ok, `步骤 ${s.id} 失败：${s.detail}`);
    assert.equal(result.ticket.couponNo, 'LQ-CBQ-B12-BT1');
    assert.equal(result.ticket.redeem.gateId, 'G-CBQ-G-N');
    assert.equal(result.sourceChecks.ok, true);
    assert.equal(result.roadPrecedent.outcome, 'TOPOLOGICAL_JUNCTION');
    assert.equal(result.sheet.mutatedReport.joins.find((j) => j.id === 'SJ-SEAM-BUS-N').ok, false);
    assert.equal(result.sheet.repairReport.ok, true);
  });
});

describe('生成的交付物文件与内容一致性', () => {
  const required = [
    'projects/transfers/paper/name-same-paper-sheet.svg',
    'projects/transfers/tickets/redeemable-transfer-ticket.json',
    'projects/transfers/tickets/transfer-ticket-batch.json',
    'projects/transfers/evidence/gate-connected.evidence.json',
    'projects/transfers/evidence/gate-connected.evidence.md',
    'projects/transfers/handoff/handoff-replay.json',
    'projects/transfers/sheet-check/gate-connected.coordinate-swapped.json',
    'projects/transfers/sheet-check/sheet-edge-report.json',
    'projects/transfers/MANIFEST.json',
  ];
  for (const rel of required) {
    test(`存在 ${rel}`, () => assert.ok(existsSync(P(rel)), `缺少产物 ${rel}`));
  }

  test('纸图样张 SVG 为合法矢量且含图号、死换乘裁决与验收路径关键词', () => {
    const svg = readFileSync(P('projects/transfers/paper/name-same-paper-sheet.svg'), 'utf8');
    assert.ok(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(svg.endsWith('</svg>\n'));
    for (const marker of [
      'PAPER-NAME-SAME-CBQ-01', '站名相同', '闸口真连通', 'NAME_SAME_DEAD_TRANSFER',
      'SIDE_DIRECTION', 'GATE_CONNECTED', 'NG-CBQ', 'GL-NAME-GUESS-CBQ',
      'LQ-CBQ-B12-BT1@G-CBQ-G-N', 'projects/road-merge-bridge-ramp.project.json',
      'SJ-SEAM-BUS-N', '中央桥',
    ]) {
      assert.ok(svg.includes(marker), `纸图缺少标记：${marker}`);
    }
    // 生成器直接调用也能产出同样关键内容
    const again = renderNameSamePaperSheet({ doc: nameDoc, plan: namePlan, generatedAt: '2026-12-07 08:00:00' });
    assert.ok(again.includes('成图时间 2026-12-07 08:00:00'));
  });

  test('券产物与计划一致，证据文件含哈希/11 项核对/结论与复现命令', () => {
    const ticketFile = readJson('projects/transfers/tickets/redeemable-transfer-ticket.json');
    assert.equal(ticketFile.couponNo, gatePlan.tickets[0].couponNo);
    assert.equal(ticketFile.redeem.gateId, 'G-CBQ-G-N');
    assert.equal(ticketFile.walkPath.lengthM, 35.5);

    const ev = readJson('projects/transfers/evidence/gate-connected.evidence.json');
    assert.equal(ev.evidenceId, 'EV-GATE-CONNECTED-20261207');
    assert.equal(ev.sourceCrossChecks.ok, true);
    assert.equal(ev.sourceCrossChecks.checks.length, 11);
    assert.match(ev.inputReferences.gateConnected.sha256, /^[0-9a-f]{64}$/);
    assert.match(ev.inputReferences.sourceProject.sha256, /^[0-9a-f]{64}$/);
    assert.ok(ev.conclusion.includes('G-CBQ-G-N'));
    assert.ok(ev.reproduction.commands.some((c) => c.includes('transfer-handoff.mjs')));

    const md = readFileSync(P('projects/transfers/evidence/gate-connected.evidence.md'), 'utf8');
    for (const marker of ['EV-GATE-CONNECTED-20261207', 'sha256', 'LQ-CBQ-B12-BT1', 'G-CBQ-G-N', 'STAIR-01', '复现路径']) {
      assert.ok(md.includes(marker), `依据 MD 缺少：${marker}`);
    }
  });

  test('交接记录与接边报告反映全部节拍 PASS 和 mutation 检出/修复', () => {
    const handoff = readJson('projects/transfers/handoff/handoff-replay.json');
    assert.equal(handoff.ok, true);
    assert.equal(handoff.steps.length, 7);
    assert.ok(handoff.steps.every((s) => s.ok));
    assert.equal(handoff.ticket.redeem.gateId, 'G-CBQ-G-N');
    const sheetReport = readJson('projects/transfers/sheet-check/sheet-edge-report.json');
    assert.equal(sheetReport.clean.ok, true);
    assert.equal(sheetReport.mutation.featureId, 'SF-BN-E');
    const bad = sheetReport.afterReopen.joins.find((j) => j.id === 'SJ-SEAM-BUS-N');
    assert.equal(bad.ok, false);
    assert.ok(bad.deltaM > 10);
    assert.equal(sheetReport.repair.ok, true);
    const swapped = readJson('projects/transfers/sheet-check/gate-connected.coordinate-swapped.json');
    const f = swapped.sheetFeatures.find((x) => x.id === 'SF-BN-E');
    assert.deepEqual([f.x, f.y], [12, 0]);
  });

  test('MANIFEST 记录的每个文件哈希与当前磁盘内容一致', () => {
    const manifest = readJson('projects/transfers/MANIFEST.json');
    assert.equal(manifest.schema, 'transfer-artifact-manifest/1');
    for (const f of manifest.files) {
      const buf = readFileSync(P(f.path));
      const hash = createHash('sha256').update(buf).digest('hex');
      assert.equal(hash, f.sha256, `MANIFEST 哈希过期：${f.path}`);
    }
  });
});
