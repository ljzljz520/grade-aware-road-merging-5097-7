#!/usr/bin/env node
// 端到端走查：按需求叙事顺序核对每一拍，打印推导值；任一关键断言失败则退出码 1。
import { buildFinalProject } from '../src/core/scenario.js';
import { MERGE_RULES, collectExitMarkers } from '../src/core/model.js';
import { createBaseSample, addAltRamp } from '../src/core/sample.js';
import { mergeClosePairs } from '../src/core/merge.js';

const lines = [];
const ok = (name, cond, detail = '') => {
  lines.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  if (!cond) process.exitCode = 1;
};
const section = (t) => lines.push(`\n=== ${t} ===`);

const s = buildFinalProject();
const p = s.project;

section('1. 双图素材：公交换乘图 + 道路养护图');
const baseCount = createBaseSample().roads.length;
ok('基础素材包含 6 条道路（含双线桥接匝道 R-NW）', baseCount === 6, `roads=${createBaseSample().roads.map((r) => r.id).join(',')}`);
ok('终态工程含中心线 CL-WEST 与异标高匝道 R-ALT（共 8 条）', p.roads.length === 8, `roads=${p.roads.map((r) => r.id).join(',')}`);
ok('公交网络含 6 站 / 2 线 / 11 步行边', p.busNetwork.busStops.length === 6 && p.busNetwork.busRoutes.length === 2 && p.busNetwork.pedEdges.length === 11);
ok('养护资产含 3 个桥面/匝道编号', ['E-MAIN', 'R-NW', 'R-ALT'].every((id) => p.roads.find((r) => r.id === id)?.maintainId));

section('2. 乘客真走得通的连接');
for (const c of s.passenger.checks) ok(c.id, c.ok, c.detail);

section('3. 养护人员单独选到桥面');
for (const c of s.maintenance.checks) ok(c.id, c.ok, c.detail);
lines.push(`   重合点候选: ${s.picksOverlap.map((h) => `${h.roadId}[${h.maintainId}] d=${h.distanceToCenter}`).join(' | ')}`);

section('4. 几何/拓扑裁决（阈值）');
lines.push(`   rules=${JSON.stringify(MERGE_RULES)}`);
for (const d of s.adjudicationBefore.decisions) {
  lines.push(`   ${d.pair.join(' ~ ')} => ${d.outcome} | metrics=${JSON.stringify(d.metrics)} | blocked=${d.blocked.join(',') || '无'} | shared=${d.sharedNodes.join(',') || '-'} links=${d.transferLinks.join(',') || '-'}`);
}
const eg = s.adjudicationBefore.decisions.find((d) => d.pair.includes('E-MAIN') && d.pair.includes('G-MAIN'));
ok('E-MAIN/G-MAIN 投影重合：按标高(9m/0m)+等级裁决不做几何并线，经 TL-BH 保持拓扑合流',
  eg?.outcome === 'TOPOLOGICAL_JUNCTION' && eg.blocked.includes('ELEVATION') && eg.blocked.includes('CLASS') &&
  eg.transferLinks.includes('TL-BH'), `${eg?.outcome} blocked=${eg?.blocked.join(',')}`);
const pureOverlap = s.adjudicationBefore.decisions.find((d) => d.pair.includes('G-MAIN') && d.pair.includes('R-NW'));
ok('R-NW 起点投影落在 G-MAIN 上且无直接转接 → 纯投影分离', pureOverlap?.outcome === 'PROJECTION_OVERLAP_SEPARATE', pureOverlap?.outcome);
const gx = s.adjudicationBefore.decisions.find((d) => d.pair.includes('G-MAIN') && d.pair.includes('G-CROSS'));
ok('G-MAIN/G-CROSS 在 J-GX 平面交口 → 拓扑合流保留', gx?.outcome === 'TOPOLOGICAL_JUNCTION' && gx.sharedNodes.includes('J-GX'), gx?.outcome);
const split = s.adjudicationBefore.decisions.find((d) => d.pair.sort().join('+') === ['SPLIT-W-N', 'SPLIT-W-S'].sort().join('+'));
ok('南北分道裁决为中心线并线', split?.outcome === 'MERGE_CENTERLINE', split?.outcome);

section('5. 点击高架 + 放大匝道分离 + 等级/端点可追踪');
ok('重叠点候选含 E-MAIN 与 G-MAIN', s.picksOverlap.some((h) => h.roadId === 'E-MAIN') && s.picksOverlap.some((h) => h.roadId === 'G-MAIN'));
ok('选择记录保存 E-MAIN 快照', s.selectionRecord.roadId === 'E-MAIN' && s.selectionRecord.candidates.includes('G-MAIN'));
ok('追溯 E-MAIN 等级=expressway 且端点 J-BH-EW/J-BH-EE',
  s.traceE.roadClass === 'expressway' && s.traceE.endpoints[0].id === 'J-BH-EW' && s.traceE.endpoints[1].id === 'J-BH-EE');
const rampSep = p.roads.find((r) => r.id === 'R-NW');
const sepAt = rampSep.points[2];
lines.push(`   R-NW 中段控制点 ${JSON.stringify(sepAt)}（相对 E-MAIN 走廊 y=0 的横向分离 ${Math.abs(sepAt[1])}m）`);
ok('放大到匝道分离：R-NW 中段偏离主线走廊 ≥ 20m', Math.abs(sepAt[1]) >= 20);

section('6. 并线：近距成对道路 → 示意中心线，路口/出入口保留');
ok('生成 1 条合并记录 MR-WEST 与中心线 CL-WEST',
  p.mergeRecords.length === 1 && p.roads.some((r) => r.id === 'CL-WEST'));
const cl = p.roads.find((r) => r.id === 'CL-WEST');
lines.push(`   CL-WEST points=${JSON.stringify(cl.points)}`);
ok('中心线坐标为两画幅均值（首点 [-340,0]，末点 [-200,0]）',
  cl.points[0][0] === -340 && cl.points[0][1] === 0 && cl.points.at(-1)[0] === -200 && cl.points.at(-1)[1] === 0);
const mr = p.mergeRecords[0];
ok('保留节点含桥头 J-BH-G 与四个出口/接入点',
  ['J-BH-G', 'J-EX-WN', 'J-EX-WS', 'J-ALT-N', 'J-ALT-S'].every((id) => mr.preservedNodeIds.includes(id)));

section('7. 追加异标高匝道 R-ALT（z 脊部 4.5m）后出口仍可追查');
const alt = p.roads.find((r) => r.id === 'R-ALT');
ok('R-ALT 已加入且标高 4.5 ≠ 分道 0 / 高架 9', alt && alt.elevation === 4.5);
ok('出口标记最终为 6 个', s.markersFinal.length === 6, `count=${s.markersFinal.length}`);
for (const m of s.markersFinal) {
  lines.push(`   ${m.markerId} ${m.label} -> road=${m.sourceRoad?.id} class=${m.sourceRoad?.classLabel} node=${m.anchorNode?.id} mergedInto=${m.mergedInto?.id || '-'}`);
}
const ex05 = s.markersFinal.find((m) => m.markerId === 'EX-05');
const ex06 = s.markersFinal.find((m) => m.markerId === 'EX-06');
ok('EX-05/EX-06 并线后仍追溯到 CL-WEST 与原分道等级 arterial',
  ex05?.mergedInto?.id === 'CL-WEST' && ex05.sourceRoad.roadClass === 'arterial' &&
  ex06?.mergedInto?.id === 'CL-WEST' && ex06.sourceRoad.roadClass === 'arterial');
ok('R-ALT 两端节点仍在工程中且连接 SPLIT 分道',
  p.nodes.find((n) => n.id === 'J-ALT-N').connects.includes('R-ALT') &&
  p.nodes.find((n) => n.id === 'J-ALT-S').connects.includes('R-ALT'));

section('8. 重开画布：恢复所选记录，再取一次出口标记');
ok('重开后恢复 E-MAIN 选择成功', s.restoration.ok && s.restoration.road.id === 'E-MAIN',
  `restored=${s.restoration.ok}`);
ok('重开后再次取到 6 个出口保留标记', s.markersOnReopen.length === 6, `count=${s.markersOnReopen.length}`);
ok('重开工程与原工程道路数一致', s.reopened.roads.length === p.roads.length);

section('9. 分步顺序补充验证：先加匝道后并线，标记同样可追溯');
const base2 = createBaseSample();
addAltRamp(base2);
const before = collectExitMarkers(base2);
mergeClosePairs(base2);
const after = collectExitMarkers(base2);
ok('先加匝道：并线前 6 标记、并线后仍 6 标记且全部挂 CL-WEST 链',
  before.length === 6 && after.length === 6 &&
  after.filter((m) => ['EX-03', 'EX-04', 'EX-05', 'EX-06'].includes(m.markerId)).every((m) => m.mergedInto?.id === 'CL-WEST'));

console.log(lines.join('\n'));
console.log(`\n${process.exitCode ? 'WALKTHROUGH FAILED' : 'WALKTHROUGH OK'} — ${lines.filter((l) => l.startsWith('PASS')).length} checks passed`);
