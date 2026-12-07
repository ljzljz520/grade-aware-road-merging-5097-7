// 道路并线裁决：先找平面近距候选，再按标高、道路等级、角色、走向、长度比与转接点裁决
// “几何重合”不等于“拓扑合流”；只有几何/高度/等级一致且为成对平行道路时才合并为示意中心线，
// 路口与出入口节点、出口保留标记全部保留并可反向追溯。

import {
  pairMetrics, polylineDistance, averagePolylines, hitRoad,
} from './geometry.js';
import { MERGE_RULES, getRoad, getNode, classInfo } from './model.js';

export function evaluatePair(project, aId, bId, rules = MERGE_RULES) {
  const a = getRoad(project, aId);
  const b = getRoad(project, bId);
  if (!a || !b || aId === bId) return null;

  const metrics = pairMetrics(a.points, b.points);
  const representativeElevGap = Math.abs((a.elevation ?? 0) - (b.elevation ?? 0));
  const aNodes = new Set((a.nodeIds || []).filter(Boolean));
  const bNodes = new Set((b.nodeIds || []).filter(Boolean));
  const sharedNodes = [...aNodes].filter((id) => bNodes.has(id));
  const transferLinks = (project.transferLinks || []).filter((l) =>
    (aNodes.has(l.a) && bNodes.has(l.b)) || (aNodes.has(l.b) && bNodes.has(l.a)));

  // 裁决用标高差：在真实转接/交汇接触点上取标高差（匝道端点与主线同标高衔接），
  // 没有接触关系时才用道路代表标高（如高架桥面 9m vs 地面道路 0m）。
  let elevGap = representativeElevGap;
  let elevContact = 'representative';
  if (sharedNodes.length > 0) {
    elevGap = 0;
    elevContact = 'shared-node';
  } else if (transferLinks.length > 0) {
    const gaps = transferLinks.map((l) => {
      const na = getNode(project, l.a);
      const nb = getNode(project, l.b);
      return na && nb ? Math.abs((na.z ?? 0) - (nb.z ?? 0)) : Infinity;
    });
    elevGap = Math.min(...gaps);
    elevContact = 'transfer-link';
  }

  const gates = [
    { code: 'GAP_MAX', pass: metrics.maxCorrespondGap <= rules.centerlineMaxGapM,
      detail: `对应最大间距 ${metrics.maxCorrespondGap}m ≤ ${rules.centerlineMaxGapM}m` },
    { code: 'GAP_MEAN', pass: metrics.meanCorrespondGap <= rules.centerlineMeanGapM,
      detail: `对应平均间距 ${metrics.meanCorrespondGap}m ≤ ${rules.centerlineMeanGapM}m` },
    { code: 'NEAREST_MEAN', pass: metrics.meanNearestGap <= rules.meanNearestGapM,
      detail: `双向最近平均 ${metrics.meanNearestGap}m ≤ ${rules.meanNearestGapM}m` },
    { code: 'BEARING', pass: metrics.bearingDiffDeg <= rules.bearingMaxDeg,
      detail: `走向夹角 ${metrics.bearingDiffDeg}° ≤ ${rules.bearingMaxDeg}°` },
    { code: 'LENGTH_RATIO', pass: metrics.lengthRatio >= rules.lengthRatioMin,
      detail: `长度比 ${metrics.lengthRatio} ≥ ${rules.lengthRatioMin}` },
    { code: 'ELEVATION', pass: elevGap <= rules.elevationGapMaxM,
      detail: `接触标高差 ${elevGap}m（${elevContact}；代表标高差 ${representativeElevGap}m）≤ ${rules.elevationGapMaxM}m` },
    { code: 'CLASS', pass: a.roadClass === b.roadClass,
      detail: `等级 ${a.roadClass}(${classInfo(a.roadClass).label}) vs ${b.roadClass}(${classInfo(b.roadClass).label})` },
    { code: 'CONNECTOR_ROLE', pass: a.kind !== 'ramp' && b.kind !== 'ramp' && a.roadClass !== 'ramp' && b.roadClass !== 'ramp',
      detail: '匝道/连接道不并入主线示意中心线' },
  ];
  const blocked = gates.filter((g) => !g.pass).map((g) => g.code);

  let outcome;
  if (blocked.length === 0) {
    outcome = 'MERGE_CENTERLINE'; // 几何/标高/等级/走向/长度全部一致：制图并线
  } else if (sharedNodes.length > 0 || transferLinks.length > 0) {
    // 存在共享转接点或跨层转接链：以拓扑合流保留交汇关系，不做中心线合并
    outcome = 'TOPOLOGICAL_JUNCTION';
  } else if (metrics.minGap <= rules.candidateMinGapM) {
    // 仅二维投影很近/重合，且无任何转接点：按标高、等级裁决为各自独立
    outcome = 'PROJECTION_OVERLAP_SEPARATE';
  } else {
    outcome = 'KEEP_SEPARATE';
  }

  return {
    pair: [aId, bId],
    names: [a.name, b.name],
    metrics,
    elevGap,
    representativeElevGap,
    elevContact,
    sharedNodes,
    transferLinks: transferLinks.map((l) => l.id),
    gates,
    blocked,
    outcome,
    verdict: verdictText(outcome),
  };
}

function verdictText(outcome) {
  switch (outcome) {
    case 'MERGE_CENTERLINE': return '几何与拓扑一致：合并为示意中心线，保留路口与出入口';
    case 'TOPOLOGICAL_JUNCTION': return '几何相近但存在转接点/共享节点：按拓扑合流保留交汇关系，不做中心线合并';
    case 'PROJECTION_OVERLAP_SEPARATE': return '二维投影重合但无转接点：按标高/等级裁决分离，各自独立成图';
    default: return '不满足并线条件：各自独立成图';
  }
}

// 枚举所有平面近距候选对（含已经生成的中心线也参与展示，但默认不把中心线当源）
export function findCandidatePairs(project, rules = MERGE_RULES) {
  const ids = project.roads.map((r) => r.id);
  const pairs = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = getRoad(project, ids[i]);
      const b = getRoad(project, ids[j]);
      if (a.kind === 'centerline' || b.kind === 'centerline') continue;
      const gap = polylineDistance(a.points, b.points);
      if (gap <= rules.candidateMinGapM) pairs.push([ids[i], ids[j], round(gap)]);
    }
  }
  return pairs;
}

function round(v) { return Math.round(v * 1e6) / 1e6; }

export function adjudicateProject(project, rules = MERGE_RULES) {
  const candidates = findCandidatePairs(project, rules);
  const decisions = candidates.map(([a, b]) => evaluatePair(project, a, b, rules));
  return {
    rules,
    decisions,
    mergeable: decisions.filter((d) => d.outcome === 'MERGE_CENTERLINE'),
    projectionSeparate: decisions.filter((d) => d.outcome === 'PROJECTION_OVERLAP_SEPARATE'),
    topological: decisions.filter((d) => d.outcome === 'TOPOLOGICAL_JUNCTION'),
  };
}

// 执行并线：对所有 MERGE_CENTERLINE 且尚未合并的对生成示意中心线与合并记录。
export function mergeClosePairs(project, options = {}) {
  const rules = options.rules || MERGE_RULES;
  const report = adjudicateProject(project, rules);
  const existingSources = new Set((project.mergeRecords || []).flatMap((r) => r.sourceRoadIds));
  const created = [];
  for (const d of report.mergeable) {
    if (d.pair.some((id) => existingSources.has(id))) continue;
    const [aId, bId] = d.pair;
    const a = getRoad(project, aId);
    const b = getRoad(project, bId);
    const group = a.mergeGroup && a.mergeGroup === b.mergeGroup ? a.mergeGroup : `${aId}+${bId}`;
    const clId = a.centerlineId && a.centerlineId === b.centerlineId ? a.centerlineId : `CL-${group}`;
    const clName = a.centerlineName && a.centerlineName === b.centerlineName
      ? a.centerlineName : `${a.name} / ${b.name} 示意中心线`;
    const centerPoints = averagePolylines(a.points, b.points);
    const preservedNodeIds = [...new Set([...(a.nodeIds || []), ...(b.nodeIds || [])].filter(Boolean))];
    const retainedMarkerIds = (project.exitMarkers || [])
      .filter((m) => m.roadId === aId || m.roadId === bId)
      .map((m) => m.id);
    const recId = `MR-${group}`;
    const record = {
      id: recId,
      at: new Date().toISOString(),
      centerlineRoadId: clId,
      sourceRoadIds: [aId, bId],
      outcome: d.outcome,
      metrics: d.metrics,
      gates: d.gates.map((g) => ({ code: g.code, pass: g.pass })),
      centerlinePoints: centerPoints,
      preservedNodeIds,
      retainedMarkerIds,
      note: '路口与出入口节点、出口保留标记均保留；源道路记录不删除，等级与交汇关系可逆查。',
    };
    const centerline = {
      id: clId, name: clName, kind: 'centerline', roadClass: 'centerline',
      elevation: 0, width: 0, mergedFrom: [aId, bId], mergeRecordId: recId,
      points: centerPoints, nodeIds: centerPoints.map(() => null),
      preservedNodeIds,
    };
    project.roads.push(centerline);
    project.mergeRecords.push(record);
    created.push(record);
  }
  project.pipeline = project.pipeline || {};
  project.pipeline.merged = created.length > 0 || project.mergeRecords.length > 0;
  return { report, created, records: project.mergeRecords };
}

// 重叠投影点击拾取：返回所有命中的道路，按中心线距离排序（重叠时由 UI 给出候选栈）
export function pickRoadsAt(project, point, options = {}) {
  const tolerance = options.tolerance ?? MERGE_RULES.pickToleranceM;
  const includeCenterline = options.includeCenterline ?? true;
  const hits = [];
  for (const road of project.roads) {
    if (road.kind === 'centerline' && !includeCenterline) continue;
    const h = hitRoad(point.x, point.y, road, tolerance);
    if (h.hit) {
      hits.push({
        roadId: road.id, name: road.name, kind: road.kind, roadClass: road.roadClass,
        elevation: road.elevation, maintainId: road.maintainId || null,
        assetType: road.assetType || null,
        distanceToCenter: h.distanceToCenter, projected: h.projected,
      });
    }
  }
  return hits.sort((x, y) => x.distanceToCenter - y.distanceToCenter);
}

// 养护视图：在重叠点单独选到指定资产类型的桥面
export function pickMaintenanceDeck(project, point, maintainId) {
  const hits = pickRoadsAt(project, point, { includeCenterline: false });
  const hit = hits.find((h) => h.maintainId === maintainId) || null;
  if (!hit) return { ok: false, hits };
  const road = getRoad(project, hit.roadId);
  return {
    ok: true,
    hits,
    selected: {
      maintainId: road.maintainId,
      roadId: road.id,
      name: road.name,
      assetType: road.assetType,
      roadClass: road.roadClass,
      classLabel: classInfo(road.roadClass).label,
      elevation: road.elevation,
      length: Math.round(road.points.reduce((s, p, i) => i ? s + Math.hypot(p[0] - road.points[i - 1][0], p[1] - road.points[i - 1][1]) : 0, 0) * 100) / 100,
    },
  };
}
