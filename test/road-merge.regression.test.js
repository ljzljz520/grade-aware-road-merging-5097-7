// 道路并线回归用例：期望值全部由开场样例 projects/road-merge-bridge-ramp.project.json
// 与 scripts/walkthrough.mjs 的同一条流水线推导并锁定。
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBaseSample, addAltRamp } from '../src/core/sample.js';
import { MERGE_RULES, collectExitMarkers, restoreSelection, traceRoad, createSelectionStore, parseProject } from '../src/core/model.js';
import { adjudicateProject, mergeClosePairs, pickRoadsAt, evaluatePair } from '../src/core/merge.js';
import { verifyPassengerNetwork, verifyMaintenanceSelection } from '../src/core/verify.js';
import { buildFinalProject, MemoryStorage } from '../src/core/scenario.js';
import { pairMetrics, averagePolylines, ribbonEdges, pointToPolyline } from '../src/core/geometry.js';

const here = dirname(fileURLToPath(import.meta.url));
const projectFile = resolve(here, '../projects/road-merge-bridge-ramp.project.json');

describe('样例素材结构（期望值来自双线桥接匝道样例）', () => {
  const base = createBaseSample();

  test('基础工程含 6 条道路、18 个节点、4 个初始出口标记', () => {
    assert.equal(base.roads.length, 6);
    assert.equal(base.nodes.length, 18);
    assert.equal(base.exitMarkers.length, 4);
    assert.deepEqual(base.roads.map((r) => r.id),
      ['G-MAIN', 'E-MAIN', 'G-CROSS', 'R-NW', 'SPLIT-W-N', 'SPLIT-W-S']);
  });

  test('主角双线桥接匝道 R-NW 几何与标高剖面锁定', () => {
    const r = base.roads.find((x) => x.id === 'R-NW');
    assert.equal(r.bridgeRamp, true);
    assert.equal(r.maintainId, 'M-RMP-NW07');
    assert.deepEqual(r.points, [
      [-120, 0], [-146, 10], [-176, 28], [-206, 52], [-228, 76], [-240, 96],
    ]);
    assert.deepEqual(r.levels, [9, 7.6, 5.6, 3.6, 1.8, 0]);
    // 放大到匝道分离：中段相对主线走廊 y=0 横向分离 28m
    assert.equal(Math.abs(r.points[2][1]), 28);
  });

  test('公交换乘图：6 站 2 线 11 步行边，跨层楼梯在 BS-01 处', () => {
    const n = base.busNetwork;
    assert.equal(n.busStops.length, 6);
    assert.equal(n.busRoutes.length, 2);
    assert.equal(n.pedEdges.length, 11);
    const stair = n.pedEdges.find((e) => e.id === 'STAIR-01');
    assert.equal(stair.crossLevel, true);
    assert.equal(stair.steps, 30);
    assert.deepEqual(stair.levels, [0, 2.7, 5.4]);
  });
});

describe('几何指标推导值（阈值由样例实测推导）', () => {
  test('南北分道成对指标精确锁定', () => {
    const base = createBaseSample();
    const n = base.roads.find((r) => r.id === 'SPLIT-W-N');
    const s = base.roads.find((r) => r.id === 'SPLIT-W-S');
    const m = pairMetrics(n.points, s.points);
    assert.equal(m.orientation, 'same');
    assert.equal(m.minGap, 0);                 // 桥头共享 J-BH-G
    assert.equal(m.maxCorrespondGap, 12);      // 西端两幅中线间距 12m
    assert.equal(m.meanCorrespondGap, 9.274362);
    assert.equal(m.meanNearestGap, 9.262374);
    assert.equal(m.lengthA, 140.285786);
    assert.equal(m.lengthRatio, 1);
    assert.equal(m.bearingDiffDeg, 4.908063);
    // 据此推导的并线阈值：最大间距 13、平均 11、最近平均 10，均刚好容纳样例
    assert.ok(MERGE_RULES.centerlineMaxGapM >= m.maxCorrespondGap);
    assert.ok(MERGE_RULES.centerlineMeanGapM >= m.meanCorrespondGap);
    assert.ok(MERGE_RULES.meanNearestGapM >= m.meanNearestGap);
  });

  test('平均折线生成的示意中心线坐标为逐点均值', () => {
    const n = [[-340, 6], [-300, 6], [-272, 6], [-250, 5.2], [-240, 4], [-200, 0]];
    const s = [[-340, -6], [-300, -6], [-272, -6], [-250, -5.2], [-240, -4], [-200, 0]];
    assert.deepEqual(averagePolylines(n, s),
      [[-340, 0], [-300, 0], [-272, 0], [-250, 0], [-240, 0], [-200, 0]]);
  });

  test('双线带状物左右边线关于中心线对称偏移（世界坐标 y 向北）', () => {
    const { left, right } = ribbonEdges([[0, 0], [100, 0]], 8);
    assert.deepEqual(left[0], [0, 8]);
    assert.deepEqual(right[0], [0, -8]);
    assert.deepEqual(left[1], [100, 8]);
    assert.deepEqual(right[1], [100, -8]);
  });

  test('点到折线投影返回正确里程', () => {
    const hit = pointToPolyline(50, 3, [[0, 0], [100, 0]]);
    assert.equal(hit.distance, 3);
    assert.equal(hit.along, 50);
    assert.equal(hit.segIndex, 0);
  });
});

describe('几何合流 vs 拓扑合流裁决矩阵', () => {
  const base = createBaseSample();
  const report = adjudicateProject(base);
  const outcomeOf = (a, b) => report.decisions.find(
    (d) => d.pair.includes(a) && d.pair.includes(b),
  );

  test('E-MAIN/G-MAIN：投影重合 500m，按标高差 9m 与等级不同拦下几何并线，TL-BH 保留拓扑', () => {
    const d = outcomeOf('E-MAIN', 'G-MAIN');
    assert.equal(d.metrics.minGap, 0);
    assert.equal(d.elevGap, 9);
    assert.equal(d.elevContact, 'transfer-link');
    assert.ok(d.blocked.includes('ELEVATION'));
    assert.ok(d.blocked.includes('CLASS'));
    assert.deepEqual(d.transferLinks, ['TL-BH']);
    assert.equal(d.outcome, 'TOPOLOGICAL_JUNCTION');
  });

  test('南北分道：同标高、同等级、等长平行 → MERGE_CENTERLINE 且无阻断门槛', () => {
    const d = outcomeOf('SPLIT-W-N', 'SPLIT-W-S');
    assert.equal(d.outcome, 'MERGE_CENTERLINE');
    assert.deepEqual(d.blocked, []);
    assert.equal(d.sharedNodes.includes('J-BH-G'), true);
  });

  test('G-MAIN/G-CROSS：J-GX 同标高水平交口 → TOPOLOGICAL_JUNCTION', () => {
    const d = outcomeOf('G-MAIN', 'G-CROSS');
    assert.equal(d.outcome, 'TOPOLOGICAL_JUNCTION');
    assert.deepEqual(d.sharedNodes, ['J-GX']);
    assert.ok(d.blocked.includes('BEARING'));
    assert.ok(d.blocked.includes('CLASS'));
  });

  test('E-MAIN/R-NW 与 G-CROSS/R-NW：匝道端点共享节点 → 拓扑合流，匝道角色不并入主线', () => {
    const d1 = outcomeOf('E-MAIN', 'R-NW');
    assert.equal(d1.outcome, 'TOPOLOGICAL_JUNCTION');
    assert.deepEqual(d1.sharedNodes, ['J-ER-NW']);
    assert.ok(d1.blocked.includes('CONNECTOR_ROLE'));
    const d2 = outcomeOf('G-CROSS', 'R-NW');
    assert.equal(d2.outcome, 'TOPOLOGICAL_JUNCTION');
    assert.deepEqual(d2.sharedNodes, ['J-GR-NW']);
  });

  test('G-MAIN/R-NW：匝道分流点投影落在地面走廊且无直接转接 → PROJECTION_OVERLAP_SEPARATE', () => {
    const d = outcomeOf('G-MAIN', 'R-NW');
    assert.equal(d.outcome, 'PROJECTION_OVERLAP_SEPARATE');
    assert.equal(d.sharedNodes.length, 0);
    assert.equal(d.transferLinks.length, 0);
  });

  test('近距候选共 12 对，裁决分布符合样例设计（1 并线 / 10 拓扑合流 / 1 纯投影分离）', () => {
    assert.equal(report.decisions.length, 12);
    const count = (o) => report.decisions.filter((d) => d.outcome === o).length;
    assert.equal(count('MERGE_CENTERLINE'), 1);
    assert.equal(count('TOPOLOGICAL_JUNCTION'), 10);
    assert.equal(count('PROJECTION_OVERLAP_SEPARATE'), 1);
  });
});

describe('重叠投影拾取与养护选桥', () => {
  test('在 (0,0) 重叠点恰好命中 E-MAIN 与 G-MAIN，高架可单独选中', () => {
    const base = createBaseSample();
    const hits = pickRoadsAt(base, { x: 0, y: 0 });
    assert.deepEqual(hits.map((h) => h.roadId), ['G-MAIN', 'E-MAIN']);
    const mnt = verifyMaintenanceSelection(base, { x: 0, y: 0 }, 'M-BRG-E01');
    assert.equal(mnt.ok, true);
    assert.equal(mnt.pick.selected.roadId, 'E-MAIN');
    assert.equal(mnt.pick.selected.assetType, 'bridge-deck');
    assert.equal(mnt.pick.selected.elevation, 9);
    assert.equal(mnt.pick.selected.length, 500);
  });

  test('放大到 R-NW 中段可单独点中匝道', () => {
    const base = createBaseSample();
    const hits = pickRoadsAt(base, { x: -176, y: 28 });
    assert.deepEqual(hits.map((h) => h.roadId), ['R-NW']);
  });

  test('乘客网络全部核对通过且公交→地铁路径经过跨层楼梯', () => {
    const base = createBaseSample();
    const v = verifyPassengerNetwork(base);
    assert.equal(v.ok, true, v.checks.filter((c) => !c.ok).map((c) => c.id).join(','));
    const ids = v.pathBusMetro;
    assert.ok(ids.includes('P-ST-B') && ids.includes('P-PB-N'));
  });
});

describe('并线执行与出口保留标记追溯', () => {
  test('合并南北分道生成 CL-WEST，保留 9 个节点与 EX-03/EX-04', () => {
    const base = createBaseSample();
    const result = mergeClosePairs(base);
    assert.equal(result.created.length, 1);
    const rec = base.mergeRecords[0];
    assert.equal(rec.id, 'MR-WEST');
    assert.equal(rec.centerlineRoadId, 'CL-WEST');
    assert.deepEqual(rec.sourceRoadIds, ['SPLIT-W-N', 'SPLIT-W-S']);
    assert.deepEqual(rec.centerlinePoints,
      [[-340, 0], [-300, 0], [-272, 0], [-250, 0], [-240, 0], [-200, 0]]);
    assert.deepEqual(rec.preservedNodeIds.sort(),
      ['J-ALT-N', 'J-ALT-S', 'J-BH-G', 'J-CX-N', 'J-CX-S', 'J-EX-WN', 'J-EX-WS', 'J-WN-TIP', 'J-WS-TIP'].sort());
    assert.deepEqual(rec.retainedMarkerIds, ['EX-03', 'EX-04']);
    const cl = base.roads.find((r) => r.id === 'CL-WEST');
    assert.equal(cl.kind, 'centerline');
    assert.deepEqual(cl.mergedFrom, ['SPLIT-W-N', 'SPLIT-W-S']);
    // 源道路记录不删除，等级仍可查
    assert.equal(base.roads.find((r) => r.id === 'SPLIT-W-N').roadClass, 'arterial');
  });

  test('并线幂等：重复执行不产生第二条中心线', () => {
    const base = createBaseSample();
    mergeClosePairs(base);
    const again = mergeClosePairs(base);
    assert.equal(again.created.length, 0);
    assert.equal(base.mergeRecords.length, 1);
    assert.equal(base.roads.filter((r) => r.kind === 'centerline').length, 1);
  });

  test('并线后 4 个标记均可追溯：EX-03/04 挂到 CL-WEST 与原主干路等级/端点', () => {
    const base = createBaseSample();
    mergeClosePairs(base);
    const markers = collectExitMarkers(base);
    assert.equal(markers.length, 4);
    const ex03 = markers.find((m) => m.markerId === 'EX-03');
    assert.equal(ex03.mergedInto.id, 'CL-WEST');
    assert.equal(ex03.sourceRoad.roadClass, 'arterial');
    assert.deepEqual(ex03.sourceRoad.endpoints, ['J-WN-TIP', 'J-BH-G']);
    assert.equal(ex03.anchorNode.id, 'J-EX-WN');
    const ex01 = markers.find((m) => m.markerId === 'EX-01');
    assert.equal(ex01.mergedInto, null);
    assert.equal(ex01.sourceRoad.roadClass, 'expressway');
  });

  test('添加异标高匝道 R-ALT 后共 6 标记；先并线后加匝道，EX-05/06 仍可追查 CL-WEST', () => {
    const base = createBaseSample();
    mergeClosePairs(base);
    const add = addAltRamp(base);
    assert.equal(add.added, true);
    assert.equal(base.roads.find((r) => r.id === 'R-ALT').elevation, 4.5);
    // 节点连接关系回写
    assert.ok(base.nodes.find((n) => n.id === 'J-ALT-N').connects.includes('R-ALT'));
    assert.ok(base.nodes.find((n) => n.id === 'J-ALT-S').connects.includes('R-ALT'));
    const markers = collectExitMarkers(base);
    assert.equal(markers.length, 6);
    for (const id of ['EX-03', 'EX-04', 'EX-05', 'EX-06']) {
      const m = markers.find((x) => x.markerId === id);
      assert.equal(m.mergedInto.id, 'CL-WEST', `${id} 应追溯到 CL-WEST`);
      assert.equal(m.sourceRoad.roadClass, 'arterial');
    }
    const ex05 = markers.find((m) => m.markerId === 'EX-05');
    assert.equal(ex05.linkedRamp, 'R-ALT');
    assert.equal(ex05.kind, 'entrance');
  });

  test('先加匝道后并线：顺序互换结果一致', () => {
    const base = createBaseSample();
    addAltRamp(base);
    assert.equal(collectExitMarkers(base).length, 6);
    mergeClosePairs(base);
    const markers = collectExitMarkers(base);
    assert.equal(markers.length, 6);
    assert.ok(markers.filter((m) => ['EX-03', 'EX-04', 'EX-05', 'EX-06'].includes(m.markerId))
      .every((m) => m.mergedInto?.id === 'CL-WEST'));
    // 终态裁决新增 R-ALT 与分道的拓扑合流对
    const report = adjudicateProject(base);
    const altN = report.decisions.find((d) => d.pair.includes('R-ALT') && d.pair.includes('SPLIT-W-N'));
    assert.equal(altN.outcome, 'TOPOLOGICAL_JUNCTION');
    assert.deepEqual(altN.sharedNodes, ['J-ALT-N']);
  });

  test('切换道路等级后，选择追溯链的端点与交汇关系不变（等级漂移可对照）', () => {
    const base = createBaseSample();
    mergeClosePairs(base);
    const before = traceRoad(base, 'E-MAIN');
    assert.equal(before.roadClass, 'expressway');
    assert.deepEqual(before.endpoints.map((n) => n.id), ['J-BH-EW', 'J-BH-EE']);
    base.roads.find((r) => r.id === 'E-MAIN').roadClass = 'arterial'; // 制图员切换等级
    const after = traceRoad(base, 'E-MAIN');
    assert.equal(after.roadClass, 'arterial');
    assert.deepEqual(after.endpoints.map((n) => n.id), ['J-BH-EW', 'J-BH-EE']);
    assert.ok(after.junctions.some((j) => j.nodeId === 'J-ER-NW' && j.connects.includes('R-NW')));
    assert.ok(after.transferLinks.some((l) => l.id === 'TL-BH'));
    // 出口标记数量不受等级切换影响
    assert.equal(collectExitMarkers(base).length, 4);
  });
});

describe('重开画布：选择记录恢复 + 再次取标记', () => {
  test('流水线终态：恢复 E-MAIN 选择并重新取到 6 个标记', () => {
    const s = buildFinalProject();
    assert.equal(s.restoration.ok, true);
    assert.equal(s.restoration.road.id, 'E-MAIN');
    assert.deepEqual(s.restoration.record.candidates, ['G-MAIN', 'E-MAIN']);
    assert.equal(s.markersOnReopen.length, 6);
    assert.equal(s.markersFinal.length, 6);
    const store = createSelectionStore(new MemoryStorage());
    const loaded = store.load(); // 新仓库为空
    assert.equal(loaded, null);
  });

  test('选择记录经存储往返后可在“重开的工程”上恢复', () => {
    const s = buildFinalProject();
    const storage = new MemoryStorage();
    const store1 = createSelectionStore(storage);
    store1.save(s.selectionRecord);
    const store2 = createSelectionStore(storage); // 模拟重开画布、同一浏览器存储
    const record = store2.load();
    assert.equal(record.roadId, 'E-MAIN');
    const reopened = parseProject(JSON.stringify(s.project));
    const restored = restoreSelection(reopened, record);
    assert.equal(restored.ok, true);
    assert.equal(restored.trace.roadClass, 'expressway');
    assert.equal(collectExitMarkers(reopened).length, 6);
  });

  test('工程文件存在、可解析且与流水线终态一致', () => {
    const raw = readFileSync(projectFile, 'utf8');
    const p = parseProject(raw);
    assert.equal(p.id, 'road-merge-bridge-ramp');
    assert.equal(p.schema, 'road-merge-project/1');
    assert.equal(p.roads.length, 8);
    assert.equal(p.exitMarkers.length, 6);
    assert.equal(p.mergeRecords.length, 1);
    assert.equal(p.mergeRecords[0].centerlineRoadId, 'CL-WEST');
    assert.ok(p.roads.some((r) => r.id === 'R-ALT' && r.elevation === 4.5));
    assert.equal(p.verification.passengerOk, true);
    assert.equal(p.verification.maintenanceOk, true);
    assert.equal(p.verification.reopenSelectionRestored, true);
    // 工程文件内的裁决日志保留了关键三态结论
    const log = p.decisionLog;
    const find = (a, b) => log.find((d) => d.pair.includes(a) && d.pair.includes(b));
    assert.equal(find('SPLIT-W-N', 'SPLIT-W-S').outcome, 'MERGE_CENTERLINE');
    assert.equal(find('E-MAIN', 'G-MAIN').outcome, 'TOPOLOGICAL_JUNCTION');
  });
});
