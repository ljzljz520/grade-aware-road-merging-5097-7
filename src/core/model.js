// 领域模型：道路等级、工程文件结构、出口保留标记、选择记录与可逆追溯。

export const SCHEMA = 'road-merge-project/1';
export const PROJECT_ID = 'road-merge-bridge-ramp';
export const PROJECT_NAME = '双线桥接匝道 · 道路并线样例工程';

// 道路等级：rank 用于等级高低追溯；color/width 为制图符号默认值。
export const ROAD_CLASSES = {
  local:      { rank: 1, label: '支路',     color: '#9aa7bd', width: 7  },
  collector:  { rank: 2, label: '次干路',   color: '#4f86f7', width: 10 },
  arterial:   { rank: 3, label: '主干路',   color: '#2f6fed', width: 15 },
  expressway: { rank: 4, label: '快速路',   color: '#e08a1e', width: 17 },
  highway:    { rank: 5, label: '高速公路', color: '#d24b3a', width: 20 },
  ramp:       { rank: 0, label: '匝道',     color: '#d97b3f', width: 9  },
  centerline: { rank: 0, label: '示意中心线', color: '#0f3d7a', width: 0 },
};

export const ROAD_KINDS = {
  ground: '地面道路',
  deck: '高架桥面',
  ramp: '匝道',
  centerline: '示意中心线',
};

// 并线裁决阈值（由样例几何推导并锁定到回归用例）
export const MERGE_RULES = {
  candidateMinGapM: 16,      // 进入候选的最小平面距离
  centerlineMaxGapM: 13,     // 对应采样最大间距上限（样例分道实测最大 12m）
  centerlineMeanGapM: 11,    // 对应采样平均间距上限（样例实测 9.27m）
  meanNearestGapM: 10,       // 双向最近平均间距上限（样例实测 9.26m）
  elevationGapMaxM: 1.0,     // 可并线允许的标高差
  bearingMaxDeg: 24,         // 走向夹角上限
  lengthRatioMin: 0.6,       // 长度比下限，排除短支道并入长主线
  pickToleranceM: 6,         // 重叠投影点击拾取容差
  overlapScaleMeterPerPixel: 2.2, // 当前缩尺下重合的判定尺度（米/像素，约 1:2200）
};

export function classInfo(classId) {
  return ROAD_CLASSES[classId] || { rank: 0, label: classId, color: '#888', width: 8 };
}

export function getRoad(project, roadId) {
  return project.roads.find((r) => r.id === roadId) || null;
}

export function getNode(project, nodeId) {
  return project.nodes.find((n) => n.id === nodeId) || null;
}

// 道路两端的节点（nodeIds 与 points 平行，首尾非空）
export function roadEndpointNodes(project, road) {
  const ids = road.nodeIds ? [road.nodeIds[0], road.nodeIds[road.nodeIds.length - 1]] : [null, null];
  return ids.map((id) => (id ? getNode(project, id) : null));
}

// 道路上挂载的全部命名转接点（含中间顶点）
export function roadJunctionNodes(project, road) {
  if (!road.nodeIds) return [];
  return road.nodeIds
    .map((id, index) => (id ? { node: getNode(project, id), pointIndex: index } : null))
    .filter((x) => x && x.node);
}

// 归集出口保留标记，并为每个标记解析可追查链：标记 -> 锚点节点 -> 源道路 -> （若已并线）中心线
export function collectExitMarkers(project) {
  const mergeBySource = new Map();
  for (const rec of project.mergeRecords || []) {
    for (const src of rec.sourceRoadIds) mergeBySource.set(src, rec);
  }
  return (project.exitMarkers || []).map((m) => {
    const node = m.nodeId ? getNode(project, m.nodeId) : null;
    const road = getRoad(project, m.roadId);
    const mergeRec = road ? mergeBySource.get(road.id) : null;
    const centerline = mergeRec ? getRoad(project, mergeRec.centerlineRoadId) : null;
    const trace = {
      markerId: m.id,
      label: m.label,
      kind: m.kind,
      position: m.position || (node ? [node.x, node.y] : null),
      anchorNode: node ? { id: node.id, name: node.name, x: node.x, y: node.y, z: node.z } : null,
      sourceRoad: road ? {
        id: road.id, name: road.name, roadClass: road.roadClass,
        classLabel: classInfo(road.roadClass).label, elevation: road.elevation,
        endpoints: roadEndpointNodes(project, road).map((n) => (n ? n.id : null)),
      } : null,
      mergedInto: centerline ? { id: centerline.id, name: centerline.name, mergeRecordId: mergeRec.id } : null,
      linkedRamp: m.linkedRampId || null,
      retained: true,
    };
    return trace;
  });
}

// 选中记录：保存点击瞬间的等级与连接端快照，重开后可核对漂移、可逆查交汇关系
export function createSelectionRecord({ projectId, roadId, pickedAt, candidates, camera }) {
  return {
    schema: 'road-merge-selection/1',
    projectId,
    roadId,
    pickedAt: pickedAt || null,
    candidates: candidates || [roadId],
    camera: camera || null,
    savedAt: new Date().toISOString(),
  };
}

// 用当前工程恢复选择并做追溯核对
export function restoreSelection(project, record) {
  if (!record || record.projectId !== project.id) {
    return { ok: false, reason: 'PROJECT_MISMATCH', record: null, trace: null };
  }
  const road = getRoad(project, record.roadId);
  if (!road) return { ok: false, reason: 'ROAD_NOT_FOUND', record, trace: null };
  const endpoints = roadEndpointNodes(project, road).map((n) => (n ? n.id : null));
  const trace = traceRoad(project, road.id);
  return {
    ok: true,
    record,
    road,
    trace,
    snapshot: {
      roadClass: road.roadClass, // 选择记录本身不固化等级；等级以追溯链当前值为准并与历史日志对照
      endpoints,
    },
  };
}

// 可逆查：道路等级 + 两端连接端 + 沿线交汇节点 + 关联出口/匝道 + 并线归属
export function traceRoad(project, roadId) {
  const road = getRoad(project, roadId);
  if (!road) return null;
  const endpoints = roadEndpointNodes(project, road);
  const junctions = roadJunctionNodes(project, road).map(({ node, pointIndex }) => ({
    nodeId: node.id, name: node.name, type: node.type, x: node.x, y: node.y, z: node.z, pointIndex,
    connects: (node.connects || []).filter((id) => id !== road.id),
  }));
  const markers = (project.exitMarkers || []).filter((m) => m.roadId === roadId || m.linkedRampId === roadId)
    .map((m) => ({ id: m.id, label: m.label, kind: m.kind, nodeId: m.nodeId }));
  const transferLinks = (project.transferLinks || [])
    .filter((l) => endpoints.some((n) => n && (n.id === l.a || n.id === l.b)) ||
      junctions.some((j) => j.nodeId === l.a || j.nodeId === l.b));
  const mergeRec = (project.mergeRecords || []).find((r) => r.sourceRoadIds.includes(roadId));
  return {
    roadId,
    name: road.name,
    roadClass: road.roadClass,
    classRank: classInfo(road.roadClass).rank,
    elevation: road.elevation,
    endpoints: endpoints.map((n) => (n ? { id: n.id, name: n.name, z: n.z } : null)),
    junctions,
    markers,
    transferLinks,
    mergedInto: mergeRec ? { recordId: mergeRec.id, centerlineRoadId: mergeRec.centerlineRoadId } : null,
    reversible: true,
  };
}

// 可注入存储的选择记录仓库（浏览器用 localStorage，测试用内存 Map）
export function createSelectionStore(storage) {
  const key = 'road-merge:selection:v1';
  const mem = new Map();
  const backend = storage || {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  };
  return {
    save(record) { backend.setItem(key, JSON.stringify(record)); return record; },
    load() {
      const raw = backend.getItem(key);
      return raw ? JSON.parse(raw) : null;
    },
    clear() { backend.removeItem(key); },
    key,
  };
}

export function serializeProject(project) {
  return JSON.stringify(project, null, 2);
}

export function parseProject(text) {
  const data = typeof text === 'string' ? JSON.parse(text) : text;
  if (!data || data.schema !== SCHEMA) throw new Error('非法工程文件：schema 不匹配');
  if (!Array.isArray(data.roads) || !Array.isArray(data.nodes)) throw new Error('非法工程文件：缺少 roads/nodes');
  return data;
}
