// 联票公交换乘寻路：道路并线裁决模式在“联票公交”场景的新用途。
// 与道路并线同构：先按来源归集有限候选（道路按近距对、换乘按同名站并点），
// 再逐候选过裁决门（名称一致 / 闸口在册 / 运营 / 入口方向 / 有向步行真连通 / 联票覆盖），
// 只有全部门通过才签发“可以兑现的换乘券”，并指定兑现闸口；
// “站名相同”但闸口一侧/方向不对或无已核实步行链的候选一律判死，绝不打印为可兑现券。
// 所有结论都带 sourceRef，可回到 projects/road-merge-bridge-ramp.project.json 源件核对。

import { polylineLength, pointToPolyline, round6 } from './geometry.js';

export const TRANSFER_SCHEMA = 'joint-transfer-reference/1';
export const TICKET_SCHEMA = 'joint-transfer-ticket/1';
export const HANDOFF_SCHEMA = 'transfer-handoff-replay/1';

export const TRANSFER_RULES = {
  maxArrivalGatesPerProduct: 6, // 每个联票产品的到达闸口候选上限（有限候选加速）
  maxRedeemGatesPerProduct: 6, // 兑现闸口候选上限
  candidateMaxPerProduct: 12,   // 单产品候选对硬上限
  sheetJoinToleranceM: 1.0,    // 跨图幅接边坐标容差（米）
  sourceCheckToleranceM: 0.5,   // 源件坐标核对容差（米）
};

export function parseTransferReference(text) {
  const data = typeof text === 'string' ? JSON.parse(text) : text;
  if (!data || data.schema !== TRANSFER_SCHEMA) {
    throw new Error('非法联票参照文件：schema 不匹配（应为 ' + TRANSFER_SCHEMA + '）');
  }
  if (!Array.isArray(data.stations) || !Array.isArray(data.ticketProducts)) {
    throw new Error('非法联票参照文件：缺少 stations / ticketProducts');
  }
  return data;
}

// 站名归一：去空白/标点与“公交站/地铁站/站”后缀，使“中央桥公交站”与“中央桥站”并点
export function normalizeStationName(name) {
  return String(name ?? '')
    .replace(/[\s·•・,，.。\-—_（）()\[\]【】]/g, '')
    .replace(/(公交|公共交通|地铁|轨道交通|BRT|快速公交|高架)?站$/, '');
}

// 按站名并点：优先采用输入中带来源的 nameGroups，未登记的同名站再按归一化名自动归组。
// 返回站名组与每个站点归属；这一步把 O(n²) 站点两两检索缩小为“同名组内跨层配对”。
export function buildNameGroups(doc) {
  const groups = [];
  const owner = new Map();
  for (const g of doc.nameGroups || []) {
    const ids = (g.stationInstanceIds || []).filter((id) => (doc.stations || []).some((s) => s.id === id));
    const group = {
      id: g.id,
      name: g.name,
      nameKey: normalizeStationName(g.name),
      stationInstanceIds: ids,
      mergeBasis: g.mergeBasis || 'station-name',
      source: g.source || 'name-reference',
    };
    groups.push(group);
    for (const id of ids) owner.set(id, group);
  }
  const auto = new Map();
  for (const s of doc.stations || []) {
    if (owner.has(s.id)) continue;
    const key = normalizeStationName(s.name);
    if (!auto.has(key)) auto.set(key, []);
    auto.get(key).push(s.id);
  }
  for (const [key, ids] of auto) {
    if (ids.length < 2) continue;
    const firstName = doc.stations.find((s) => s.id === ids[0])?.name || key;
    const group = {
      id: `NG-AUTO-${key}`,
      name: firstName,
      nameKey: key,
      stationInstanceIds: ids,
      mergeBasis: 'normalized-name',
      source: 'normalized-name',
    };
    groups.push(group);
    for (const id of ids) owner.set(id, group);
  }
  return groups;
}

export function getStation(doc, id) {
  return (doc.stations || []).find((s) => s.id === id) || null;
}

export function getGate(doc, id) {
  return (doc.gates || []).find((g) => g.id === id) || null;
}

// 闸口 + 步行锚点统一为有向图节点；只有 verified !== false 且 operational !== false
// 的闸口边参与连通裁决——按站名推断的 name-inferred 边永远不算“闸口真连通”。
export function buildWalkGraph(doc) {
  const nodes = new Map();
  for (const g of doc.gates || []) nodes.set(g.id, { ...g, kind: 'gate' });
  for (const n of doc.walkNodes || []) {
    if (!nodes.has(n.id)) nodes.set(n.id, { ...n, kind: 'walk' });
  }
  const adj = new Map();
  for (const id of nodes.keys()) adj.set(id, []);
  const edges = [];
  for (const e of doc.gateLinks || []) {
    if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
    if (e.verified === false || e.operational === false) continue;
    edges.push(e);
    adj.get(e.from).push({ to: e.to, edgeId: e.id });
    if (!e.directed) adj.get(e.to).push({ to: e.from, edgeId: e.id });
  }
  return { nodes, adj, edges };
}

// 有向 BFS：返回节点链、边链与折线长度；无真实路径返回 null。
export function findDirectedPath(graph, fromId, toId) {
  if (!graph.nodes.has(fromId) || !graph.nodes.has(toId)) return null;
  const prevNode = new Map([[fromId, null]]);
  const prevEdge = new Map();
  const queue = [fromId];
  while (queue.length) {
    const cur = queue.shift();
    if (cur === toId) break;
    for (const step of graph.adj.get(cur) || []) {
      if (!prevNode.has(step.to)) {
        prevNode.set(step.to, cur);
        prevEdge.set(step.to, step.edgeId);
        queue.push(step.to);
      }
    }
  }
  if (!prevNode.has(toId)) return null;
  const nodeIds = [];
  const edgeIds = [];
  let cur = toId;
  while (cur !== null) {
    nodeIds.unshift(cur);
    if (prevEdge.has(cur)) edgeIds.unshift(prevEdge.get(cur));
    cur = prevNode.get(cur);
  }
  let lengthM = 0;
  for (const eid of edgeIds) {
    const e = graph.edges.find((x) => x.id === eid);
    if (e?.points?.length > 1) lengthM += polylineLength(e.points);
    else {
      const a = graph.nodes.get(nodeIds[nodeIds.indexOf(e.from)]);
      const b = graph.nodes.get(e.to);
      if (a && b) lengthM += Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0));
    }
  }
  return { nodeIds, edgeIds, lengthM: round6(lengthM) };
}

export function pathNodeGeometry(doc, path) {
  if (!path) return [];
  return path.nodeIds.map((id) => {
    const g = getGate(doc, id);
    const w = (doc.walkNodes || []).find((n) => n.id === id);
    const n = g || w;
    return n ? { id, name: n.name || id, x: n.x, y: n.y, z: n.z ?? 0, kind: g ? 'gate' : 'walk' } : { id, x: 0, y: 0, z: 0 };
  });
}

// 有限候选枚举：联票产品的到达站闸口 × 目标站“可兑现闸口”，按侧别/距离打分并硬截断。
// 没有闸口目录的来源（纯站名台账）退化为单个站名候选，交由裁决门判 GATE_MISSING。
export function enumerateProductCandidates(doc, product, rules = TRANSFER_RULES) {
  const arrivalGates = (doc.gates || []).filter((g) => g.stationId === product.arrivalStationId && g.role !== 'redeem');
  // 兑现闸口必须是目标站具备联票核销能力的闸口（ticketRedeem 或 role=redeem）；
  // 普通进站/地铁方向闸口不参与“这张联票能在哪个闸口兑现”的候选。
  const redeemGates = (doc.gates || []).filter((g) =>
    g.stationId === product.boardingStationId && (g.ticketRedeem === true || g.role === 'redeem'));

  if (arrivalGates.length === 0 || redeemGates.length === 0) {
    return [{
      id: `CAND-${product.id}-NAME`,
      productId: product.id,
      arrivalGateId: product.legacyPair?.arrivalGateId || null,
      redeemGateId: product.legacyPair?.redeemGateId || product.redeemGateId || null,
      heuristic: 'name-group-only',
      score: 0,
      note: '站名并点候选；闸口目录不全，需闸口真连通参照补全',
    }];
  }

  const candidates = [];
  for (const ag of arrivalGates.slice(0, rules.maxArrivalGatesPerProduct)) {
    for (const rg of redeemGates.slice(0, rules.maxRedeemGatesPerProduct)) {
      const distanceM = Math.hypot((ag.x ?? 0) - (rg.x ?? 0), (ag.y ?? 0) - (rg.y ?? 0));
      const sideMatch = ag.side && rg.side && ag.side === rg.side;
      const authorizedSideMatch = product.authorizedArrivalSide ? ag.side === product.authorizedArrivalSide : true;
      const score = round6(distanceM - (sideMatch ? 20 : 0) - (authorizedSideMatch ? 40 : 0));
      candidates.push({
        id: `CAND-${product.id}-${ag.id}-${rg.id}`,
        productId: product.id,
        arrivalGateId: ag.id,
        redeemGateId: rg.id,
        heuristic: 'finite-gate-pair',
        distanceM: round6(distanceM),
        sideMatch,
        authorizedSideMatch,
        score,
      });
    }
  }
  return candidates.sort((a, b) => a.score - b.score).slice(0, rules.candidateMaxPerProduct);
}

function gateDirectionAllows(g, role) {
  if (!g.direction || g.direction === 'both') return true;
  if (role === 'arrival') return g.direction === 'out'; // 乘客从到达站台出站入步行链
  return g.direction === 'in';                          // 乘客进站到目标线路并核销联票
}

export function evaluateCandidate(doc, product, candidate, graph) {
  const gates = [];
  const add = (code, pass, detail) => gates.push({ code, pass: !!pass, detail });

  const arrivalStation = getStation(doc, product.arrivalStationId);
  const boardingStation = getStation(doc, product.boardingStationId);
  const nameSame = !!arrivalStation && !!boardingStation &&
    (normalizeStationName(arrivalStation.name) === normalizeStationName(boardingStation.name) || !!product.nameGroupId);
  add('NAME_MATCH', nameSame,
    `${arrivalStation?.name || product.arrivalStationId}（${arrivalStation?.layer || '?'} z=${arrivalStation?.z ?? '?'}）` +
    ` ↔ ${boardingStation?.name || product.boardingStationId}（${boardingStation?.layer || '?'} z=${boardingStation?.z ?? '?'}）` +
    `｜站名组 ${product.nameGroupId || '自动归组'}`);
  add('TICKET_COVERS', Array.isArray(product.routePair) && product.routePair.length === 2,
    `联票产品 ${product.id}《${product.name}》覆盖 ${(product.routePair || []).join(' ⇄ ')}`);

  const ag = candidate.arrivalGateId ? graph.nodes.get(candidate.arrivalGateId) : null;
  const rg = candidate.redeemGateId ? graph.nodes.get(candidate.redeemGateId) : null;

  if (!ag || ag.kind !== 'gate') {
    add('GATE_PRESENT', false, `到达闸口 ${candidate.arrivalGateId || '未编号'} 不在闸口目录中（站名台账没有闸口要素）`);
  } else {
    add('GATE_PRESENT', true, `到达闸口 ${ag.id}《${ag.name}》侧=${ag.side || '?'} 方向=${ag.direction || '?'} z=${ag.z ?? 0}`);
  }
  if (!rg || rg.kind !== 'gate') {
    add('REDEEM_GATE_PRESENT', false, `兑现闸口 ${candidate.redeemGateId || '未编号'} 不在闸口目录中`);
  } else {
    add('REDEEM_GATE_PRESENT', true, `兑现闸口 ${rg.id}《${rg.name}》侧=${rg.side || '?'} 方向=${rg.direction || '?'} z=${rg.z ?? 0}｜联票核销=${rg.ticketRedeem === true ? '是' : '否'}`);
  }

  if (ag && ag.kind === 'gate') {
    add('GATE_OPERATIONAL', ag.operational !== false, `到达闸口运营状态：${ag.operational === false ? '关闭/施工' : '运营'}`);
  }
  if (rg && rg.kind === 'gate') {
    add('GATE_OPERATIONAL', rg.operational !== false, `兑现闸口运营状态：${rg.operational === false ? '关闭/施工' : '运营'}`);
  }

  if (ag && rg && ag.kind === 'gate' && rg.kind === 'gate') {
    const sideOk = !product.authorizedArrivalSide || ag.side === product.authorizedArrivalSide;
    const arrivalDirOk = gateDirectionAllows(ag, 'arrival');
    const redeemDirOk = gateDirectionAllows(rg, 'redeem');
    const sideDetail = product.authorizedArrivalSide
      ? `联票授权到达入口侧=${product.authorizedArrivalSide}，实际到达闸口侧=${ag.side || '?'}（${sideOk ? '一致' : '不一致：忽略闸口一侧会把乘客引到走不到券链的入口'}）`
      : `到达侧=${ag.side || '?'} / 兑现侧=${rg.side || '?'}`;
    add('SIDE_DIRECTION', sideOk && arrivalDirOk && redeemDirOk,
      `${sideDetail}；到达闸方向 ${ag.direction || '不限'}（须可出站）${arrivalDirOk ? '✓' : '✗'}；` +
      `兑现闸方向 ${rg.direction || '不限'}（须可进站核销）${redeemDirOk ? '✓' : '✗'}`);

    const path = findDirectedPath(graph, ag.id, rg.id);
    add('GATE_CONNECTED', !!path, path
      ? `有向闸口步行图存在真连通链：${path.nodeIds.join(' → ')}（${path.edgeIds.join(',')}，约 ${path.lengthM}m）`
      : `有向闸口步行图中 ${ag.id} → ${rg.id} 无已核实（verified）步行/楼梯/天桥链；站名推断边不计入连通`);
    candidate._path = path;
  } else {
    add('SIDE_DIRECTION', false, '闸口要素缺失，入口方向无法核对');
    add('GATE_CONNECTED', false, '闸口要素缺失，无法建立步行连通');
  }

  const blocked = gates.filter((g) => !g.pass).map((g) => g.code);
  let outcome;
  if (blocked.length === 0) outcome = 'REDEEMABLE_TRANSFER';
  else if (nameSame) outcome = 'NAME_SAME_DEAD_TRANSFER';
  else outcome = 'NAME_MISMATCH';

  const path = candidate._path || null;
  delete candidate._path;
  return {
    candidate: { ...candidate },
    productId: product.id,
    productName: product.name,
    gates,
    blocked,
    outcome,
    verdict: verdictText(outcome, blocked),
    path,
    pathNodes: pathNodeGeometry(doc, path),
  };
}

function verdictText(outcome, blocked) {
  switch (outcome) {
    case 'REDEEMABLE_TRANSFER':
      return '站名相同且闸口一侧/方向/真连通全部裁决通过：签发可兑现换乘券';
    case 'NAME_SAME_DEAD_TRANSFER':
      return `站名相同但闸口裁决阻断（${blocked.join('、')}）：这是走不到的换乘，禁止打印为可兑现券`;
    default:
      return '站名不一致：不构成同名换乘候选';
  }
}

function buildTicket(doc, product, evaluation) {
  const c = evaluation.candidate;
  const ag = getGate(doc, c.arrivalGateId);
  const rg = getGate(doc, c.redeemGateId);
  const arrivalStation = getStation(doc, product.arrivalStationId);
  const boardingStation = getStation(doc, product.boardingStationId);
  const path = evaluation.path;
  const shortProduct = product.id.replace(/^JT-/, '');
  return {
    schema: TICKET_SCHEMA,
    id: `JT-${shortProduct}-${rg?.id || 'NOGATE'}`,
    couponNo: `LQ-${shortProduct}`,
    kind: 'joint-bus-transfer-coupon',
    productId: product.id,
    productName: product.name,
    routes: product.routePair,
    stationName: arrivalStation?.name || boardingStation?.name || product.nameGroupId,
    nameGroupId: product.nameGroupId,
    retrieval: { groupedByName: true, heuristic: c.heuristic, candidateId: c.id },
    arrival: {
      stationId: product.arrivalStationId,
      stationName: arrivalStation?.name,
      layer: arrivalStation?.layer,
      gateId: ag?.id || null,
      gateName: ag?.name || null,
      side: ag?.side || null,
      direction: ag?.direction || null,
      position: ag ? { x: ag.x, y: ag.y, z: ag.z ?? 0 } : null,
    },
    redeem: {
      gateId: rg?.id || null,
      gateName: rg?.name || null,
      side: rg?.side || null,
      direction: rg?.direction || null,
      position: rg ? { x: rg.x, y: rg.y, z: rg.z ?? 0 } : null,
      redemption: '联票换乘券在该闸口核销兑现（目标线路进站闸机）',
    },
    walkPath: {
      nodeIds: path?.nodeIds || [],
      edgeIds: path?.edgeIds || [],
      lengthM: path?.lengthM || 0,
      nodes: evaluation.pathNodes,
    },
    adjudication: evaluation.gates.map((g) => ({ code: g.code, pass: g.pass, detail: g.detail })),
    sourceRefs: (doc.sources || []).map((s) => ({ id: s.id, path: s.path || null, kind: s.kind || null })),
    validMinutes: product.validMinutes || 120,
    redeemable: true,
    printedAt: new Date().toISOString(),
  };
}

// 联票换乘寻路主入口：站名并点 → 每产品有限候选 → 逐候选裁决 → 择优出券。
export function planTransfers(doc, rules = TRANSFER_RULES) {
  const groups = buildNameGroups(doc);
  const graph = buildWalkGraph(doc);
  const evaluations = [];
  const tickets = [];

  for (const product of doc.ticketProducts || []) {
    const candidates = enumerateProductCandidates(doc, product, rules);
    const productEvals = candidates.map((c) => evaluateCandidate(doc, product, c, graph));
    evaluations.push(...productEvals);
    const winners = productEvals
      .filter((e) => e.outcome === 'REDEEMABLE_TRANSFER')
      .sort((a, b) => (a.path?.lengthM ?? Infinity) - (b.path?.lengthM ?? Infinity));
    if (winners.length > 0) tickets.push(buildTicket(doc, product, winners[0]));
  }

  const stationCount = (doc.stations || []).length;
  const allStationPairs = (stationCount * (stationCount - 1)) / 2;
  const nameMatchedPairs = groups.reduce((sum, g) => sum + (g.stationInstanceIds.length * (g.stationInstanceIds.length - 1)) / 2, 0);
  const gateCount = (doc.gates || []).length;

  return {
    schema: 'transfer-plan/1',
    docId: doc.id,
    kind: doc.kind,
    title: doc.title,
    plannedAt: new Date().toISOString(),
    groups,
    retrieval: {
      stationCount,
      nameGroupCount: groups.length,
      allStationPairs,
      nameMatchedPairs,
      stationPairSavingsPct: allStationPairs ? round6((1 - nameMatchedPairs / allStationPairs) * 100) : 0,
      gateCount,
      evaluatedCandidates: evaluations.length,
      candidateCapPerProduct: rules.candidateMaxPerProduct,
      accelerationNote: '按站名并点把全量站点两两检索缩小为同名组内候选；每产品闸口对再按侧别/距离有限截断',
    },
    evaluations,
    tickets,
    blocked: evaluations.filter((e) => e.outcome !== 'REDEEMABLE_TRANSFER'),
    ok: tickets.length > 0,
  };
}

/* ---------------- 跨图幅接边校对 ---------------- */

export function resolveSheetFeature(doc, ref) {
  if (!ref) return null;
  if (ref.featureId) {
    const f = (doc.sheetFeatures || []).find((x) => x.id === ref.featureId);
    if (f) return f;
  }
  return ref; // 内联坐标
}

export function reconcileSheetJoins(doc, rules = TRANSFER_RULES) {
  const tolerance = doc.sheetJoinToleranceM ?? rules.sheetJoinToleranceM;
  const joins = (doc.sheetJoins || []).map((j) => {
    const a = resolveSheetFeature(doc, j.a);
    const b = resolveSheetFeature(doc, j.b);
    const ax = a?.x ?? 0, ay = a?.y ?? 0, az = a?.z ?? 0;
    const bx = b?.x ?? 0, by = b?.y ?? 0, bz = b?.z ?? 0;
    const deltaM = round6(Math.hypot(ax - bx, ay - by));
    const zDeltaM = round6(Math.abs(az - bz));
    const canonical = j.canonical ? { x: j.canonical[0], y: j.canonical[1], z: j.canonical[2] ?? 0 } : null;
    const canonDeltaA = canonical ? round6(Math.hypot(ax - canonical.x, ay - canonical.y)) : null;
    const canonDeltaB = canonical ? round6(Math.hypot(bx - canonical.x, by - canonical.y)) : null;
    const ok = deltaM <= tolerance && zDeltaM <= tolerance &&
      (canonical === null || (canonDeltaA <= tolerance && canonDeltaB <= tolerance));
    return {
      id: j.id,
      name: j.name,
      key: j.key || null,
      sheetA: j.a?.sheetId || a?.sheetId || null,
      sheetB: j.b?.sheetId || b?.sheetId || null,
      a: { featureId: j.a?.featureId || null, x: ax, y: ay, z: az },
      b: { featureId: j.b?.featureId || null, x: bx, y: by, z: bz },
      deltaM,
      zDeltaM,
      canonical,
      canonDeltaA,
      canonDeltaB,
      toleranceM: tolerance,
      ok,
    };
  });
  return { ok: joins.every((j) => j.ok), joins, checkedAt: new Date().toISOString() };
}

// 调换（x/y 互换）一处接边要素坐标，模拟制图员误调；返回调换前后快照。
export function transposeFeatureCoordinate(doc, featureId) {
  const f = (doc.sheetFeatures || []).find((x) => x.id === featureId);
  if (!f) return null;
  const before = { x: f.x, y: f.y, z: f.z ?? 0 };
  const nx = f.y, ny = f.x;
  f.x = nx; f.y = ny;
  return { featureId, before, after: { x: f.x, y: f.y, z: f.z ?? 0 } };
}

// 按接边基准 canonical 把两幅同名接边要素回接对齐（制图编辑重新校对后的修复动作）。
export function repairSheetJoins(doc) {
  const repairedJoins = [];
  for (const j of doc.sheetJoins || []) {
    if (!j.canonical) continue;
    for (const side of ['a', 'b']) {
      const ref = j[side];
      const f = ref?.featureId ? (doc.sheetFeatures || []).find((x) => x.id === ref.featureId) : ref;
      if (f) {
        f.x = j.canonical[0];
        f.y = j.canonical[1];
        f.z = j.canonical[2] ?? 0;
      }
    }
    repairedJoins.push(j.id);
  }
  return { repairedJoins, report: reconcileSheetJoins(doc) };
}

/* ---------------- 源件核对（验收人从闸口真连通视角核对源件） ---------------- */

// 按输入自带的 sourceCrossChecks 逐项回到道路并线工程源件核对坐标/标高/引用。
export function verifySourceReferences(doc, project, rules = TRANSFER_RULES) {
  const checks = [];
  for (const c of doc.sourceCrossChecks || []) {
    const tol = c.toleranceM ?? rules.sourceCheckToleranceM;
    let ok = false;
    let actual = null;
    let detail = '';
    try {
      if (c.kind === 'busStop') {
        const s = project?.busNetwork?.busStops?.find((x) => x.id === c.ref);
        actual = s ? { id: s.id, name: s.name, x: s.x, y: s.y, side: s.side, routes: s.routes } : null;
        ok = !!s && nearly(s.x, c.expect?.x, tol) && nearly(s.y, c.expect?.y, tol) &&
          (!c.expect?.name || s.name === c.expect.name) &&
          (!c.expect?.side || s.side === c.expect.side) &&
          (!c.expect?.routes || c.expect.routes.every((r) => s.routes?.includes(r)));
        detail = s ? `${s.id} ${s.name} (${s.x},${s.y}) side=${s.side} routes=${s.routes.join('/')}` : `源件缺少站点 ${c.ref}`;
      } else if (c.kind === 'pedNode') {
        const n = project?.busNetwork?.pedNodes?.find((x) => x.id === c.ref);
        actual = n ? { id: n.id, x: n.x, y: n.y, z: n.z } : null;
        ok = !!n && nearly(n.x, c.expect?.x, tol) && nearly(n.y, c.expect?.y, tol) && nearly(n.z ?? 0, c.expect?.z ?? 0, tol);
        detail = n ? `${n.id} (${n.x},${n.y},z=${n.z})` : `源件缺少步行节点 ${c.ref}`;
      } else if (c.kind === 'pedEdge') {
        const e = project?.busNetwork?.pedEdges?.find((x) => x.id === c.ref);
        actual = e ? { id: e.id, from: e.from, to: e.to, levels: e.levels, steps: e.steps } : null;
        const endpointOk = !c.expect?.from || (e && (e.from === c.expect.from || e.to === c.expect.from));
        const endpointOk2 = !c.expect?.to || (e && (e.from === c.expect.to || e.to === c.expect.to));
        const levelsOk = !c.expect?.levels || (e?.levels?.length === c.expect.levels.length &&
          c.expect.levels.every((v, i) => nearly(e.levels[i], v, 1e-6)));
        const stepsOk = c.expect?.steps == null || e?.steps === c.expect.steps;
        ok = !!e && endpointOk && endpointOk2 && levelsOk && stepsOk;
        detail = e ? `${e.id} ${e.from}↔${e.to} levels=[${e.levels?.join(',')}] steps=${e.steps ?? '-'}` : `源件缺少步行边 ${c.ref}`;
      } else if (c.kind === 'road') {
        const r = project?.roads?.find((x) => x.id === c.ref);
        actual = r ? { id: r.id, elevation: r.elevation, points: r.points } : null;
        const near = c.expect?.pointNear ? pointToPolyline(c.expect.pointNear[0], c.expect.pointNear[1], r?.points || []) : null;
        ok = !!r && nearly(r.elevation ?? 0, c.expect?.elevation ?? 0, tol) &&
          (!near || near.distance <= (c.expect?.toleranceM ?? tol));
        detail = r ? `${r.id} elevation=${r.elevation}；核对点距折线 ${near ? round6(near.distance) : '-' }m` : `源件缺少道路 ${c.ref}`;
      } else {
        detail = `未知核对类型 ${c.kind}`;
      }
    } catch (err) {
      detail = '核对异常：' + (err.message || err);
    }
    checks.push({ id: c.id, kind: c.kind, ref: c.ref, ok, detail, expect: c.expect || null, actual });
  }
  return { ok: checks.every((c) => c.ok), checks, checkedAt: new Date().toISOString() };
}

function nearly(a, b, tol) {
  return a != null && b != null && Math.abs(a - b) <= tol;
}

// 汇总计划为可写入交接记录的精简结构（不含运行时对象）。
export function summarizePlan(plan) {
  return {
    docId: plan.docId,
    kind: plan.kind,
    title: plan.title,
    retrieval: plan.retrieval,
    ticketCount: plan.tickets.length,
    blockedCount: plan.blocked.length,
    tickets: plan.tickets.map((t) => ({
      id: t.id, couponNo: t.couponNo, productId: t.productId, stationName: t.stationName,
      redeemGateId: t.redeem.gateId, redeemGateName: t.redeem.gateName,
      pathNodeIds: t.walkPath.nodeIds, pathEdgeIds: t.walkPath.edgeIds, lengthM: t.walkPath.lengthM,
    })),
    candidateVerdicts: plan.evaluations.map((e) => ({
      productId: e.productId, candidateId: e.candidate.id,
      arrivalGateId: e.candidate.arrivalGateId, redeemGateId: e.candidate.redeemGateId,
      outcome: e.outcome, blocked: e.blocked,
      pathNodeIds: e.path?.nodeIds || null,
    })),
  };
}
