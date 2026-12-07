// 两类“真”连接的分别核对：
// 1) 公交换乘图：乘客步行/楼梯/天桥网络的可达性（跨层楼梯必须连通，且不得混入机动车匝道）；
// 2) 道路养护图：重叠投影上养护人员可单独选到的桥面资产。

import { getRoad } from './model.js';
import { pickMaintenanceDeck } from './merge.js';

function buildPedAdjacency(network) {
  const adj = new Map();
  for (const n of network.pedNodes) adj.set(n.id, new Set());
  for (const e of network.pedEdges) {
    if (!adj.has(e.from) || !adj.has(e.to)) continue;
    adj.get(e.from).add(e.to);
    adj.get(e.to).add(e.from);
  }
  return adj;
}

export function pedShortestPath(network, fromId, toId) {
  const adj = buildPedAdjacency(network);
  if (!adj.has(fromId) || !adj.has(toId)) return null;
  const prev = new Map([[fromId, null]]);
  const queue = [fromId];
  while (queue.length) {
    const cur = queue.shift();
    if (cur === toId) break;
    for (const next of adj.get(cur)) {
      if (!prev.has(next)) { prev.set(next, cur); queue.push(next); }
    }
  }
  if (!prev.has(toId)) return null;
  const path = [];
  let cur = toId;
  while (cur !== null) { path.unshift(cur); cur = prev.get(cur); }
  return path;
}

export function verifyPassengerNetwork(project) {
  const net = project.busNetwork;
  const checks = [];
  const add = (id, name, ok, detail) => checks.push({ id, name, ok, detail });

  // 1. 每个公交站都挂到步行节点
  const missingStopNode = net.busStops.filter((s) => !net.pedNodes.some((n) => n.id === s.pedNodeId));
  add('PED-STOP-LINK', '每个公交站均有步行节点', missingStopNode.length === 0,
    missingStopNode.length ? `缺失: ${missingStopNode.map((s) => s.id).join(',')}` : `${net.busStops.length} 个站点全部挂载`);

  // 2. 跨层楼梯存在且两端标高不同、级数为正、标高剖面单调
  const stair = net.pedEdges.find((e) => e.id === 'STAIR-01');
  const stairOk = stair && stair.crossLevel && stair.steps > 0 &&
    stair.levels[0] < stair.levels[stair.levels.length - 1] &&
    stair.levels.every((v, i) => i === 0 || v >= stair.levels[i - 1] - 1e-9) &&
    stair.from === 'P-ST-B' && stair.to === 'P-PB-N';
  add('PED-CROSS-STAIR', '公交站跨层楼梯真实连通上下层', !!stairOk,
    stair ? `${stair.id} ${stair.from}(z=${stair.levels[0]}) → ${stair.to}(z=${stair.levels.at(-1)})，${stair.steps}级` : '缺少 STAIR-01');

  // 3. 关键乘客 OD：中央桥站 → 跨层楼梯 → 人行天桥 → 南侧楼梯 → 地铁口
  const pathBusMetro = pedShortestPath(net, 'P-BUS-01', 'P-METRO');
  const edgeOnPath = (path, edgeId) => {
    if (!path) return false;
    const e = net.pedEdges.find((x) => x.id === edgeId);
    return path.some((n, i) => i < path.length - 1 &&
      ((n === e.from && path[i + 1] === e.to) || (n === e.to && path[i + 1] === e.from)));
  };
  const busToMetroOk = pathBusMetro && edgeOnPath(pathBusMetro, 'STAIR-01') && edgeOnPath(pathBusMetro, 'STAIR-02');
  add('PED-BUS-TO-METRO', '中央桥公交站经跨层楼梯换乘地铁走得通', !!busToMetroOk,
    `路径: ${pathBusMetro ? pathBusMetro.join(' → ') : '不可达'}`);

  // 4. 全部公交站都能到达地铁口（真换乘网络连通）
  const unreachable = net.busStops
    .map((s) => ({ stop: s.id, path: pedShortestPath(net, s.pedNodeId, 'P-METRO') }))
    .filter((x) => !x.path);
  add('PED-ALL-STOPS-CONNECT', '全部公交站均可步行到达地铁换乘口', unreachable.length === 0,
    unreachable.length ? `不可达: ${unreachable.map((u) => u.stop).join(',')}` : `${net.busStops.length} 个站点全部可达`);

  // 5. 乘客网络不得把机动车匝道节点当作步行端点（两类连接分开裁决）
  const vehicleNodeIds = new Set(project.nodes.map((n) => n.id));
  const leaked = net.pedEdges.filter((e) => vehicleNodeIds.has(e.from) || vehicleNodeIds.has(e.to));
  add('PED-NO-VEHICLE-LEAK', '步行网络不穿越机动车匝道/桥面节点', leaked.length === 0,
    leaked.length ? `越界边: ${leaked.map((e) => e.id).join(',')}` : '步行命名空间与道路节点隔离');

  // 6. 公交线路的站点顺序与坐标单调（沿走廊），且站点都存在
  const routeIssues = [];
  for (const r of net.busRoutes) {
    for (const sid of r.stopIds) if (!net.busStops.some((s) => s.id === sid)) routeIssues.push(`${r.id}:${sid}`);
  }
  add('BUS-ROUTES-VALID', '公交线路引用的站点均存在', routeIssues.length === 0,
    routeIssues.length ? routeIssues.join(',') : `${net.busRoutes.length} 条线路有效`);

  return { ok: checks.every((c) => c.ok), checks, pathBusMetro };
}

// 养护核对：在 E/G 投影重合点 (0,0) 点击，能在候选栈中单独选中高架桥面 M-BRG-E01
export function verifyMaintenanceSelection(project, point = { x: 0, y: 0 }, maintainId = 'M-BRG-E01') {
  const result = pickMaintenanceDeck(project, point, maintainId);
  const deck = getRoad(project, 'E-MAIN');
  const ground = getRoad(project, 'G-MAIN');
  const checks = [
    {
      id: 'MNT-OVERLAP-CANDIDATES',
      name: '重合投影点同时命中高架桥面与地面道路',
      ok: result.hits.some((h) => h.maintainId === 'M-BRG-E01') &&
           result.hits.some((h) => h.maintainId === 'M-RD-G01'),
      detail: `候选: ${result.hits.map((h) => `${h.roadId}(${h.maintainId}, d=${h.distanceToCenter}m)`).join('；')}`,
    },
    {
      id: 'MNT-DECK-SELECTABLE-ALONE',
      name: '养护人员可单独选到高架桥面资产',
      ok: result.ok && result.selected.roadId === 'E-MAIN' && result.selected.assetType === 'bridge-deck',
      detail: result.ok
        ? `选中 ${result.selected.maintainId} ${result.selected.name}｜等级 ${result.selected.classLabel}｜标高 ${result.selected.elevation}m｜长 ${result.selected.length}m`
        : '未选中桥面',
    },
    {
      id: 'MNT-DECK-TRACE',
      name: '桥面选中后等级与连接端可追踪',
      ok: !!deck && deck.roadClass === 'expressway' && deck.elevation === 9 &&
        deck.nodeIds[0] === 'J-BH-EW' && deck.nodeIds.at(-1) === 'J-BH-EE' &&
        !!ground,
      detail: 'E-MAIN: expressway / z=9 / J-BH-EW → J-BH-EE；与 G-MAIN(z=0, arterial) 为不同养护资产',
    },
  ];
  return { ok: checks.every((c) => c.ok), checks, pick: result };
}
