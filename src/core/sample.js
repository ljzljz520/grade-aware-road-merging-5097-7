// 开场样例素材：双线桥接匝道（R-NW）+ 重叠立交（E-MAIN / G-MAIN）
// + 桥头岔开的南北分道（SPLIT-W-N/S）+ 公交站跨层楼梯 + 公交/步行网络。
// 坐标单位米；x 向东、y 向北；节点 z 为标高（米）。

import { SCHEMA, PROJECT_ID, PROJECT_NAME } from './model.js';

function node(id, name, x, y, z, type, connects = []) {
  return { id, name, x, y, z, type, connects };
}

export function createBaseSample() {
  const nodes = [
    // —— 地面主干路 G-MAIN（y=0 东西走廊）——
    node('J-G-W', '地面主干路西端', -360, 0, 0, 'road-end', ['G-MAIN']),
    node('J-GX', '学府路交叉口', -240, 0, 0, 'intersection', ['G-MAIN', 'G-CROSS']),
    node('J-BH-G', '桥头地面节点', -200, 0, 0, 'bridgehead', ['G-MAIN', 'SPLIT-W-N', 'SPLIT-W-S']),
    node('J-G-E', '地面主干路东端', 360, 0, 0, 'road-end', ['G-MAIN']),

    // —— 高架快速路 E-MAIN（与 G-MAIN 投影重合 500m，标高 9m）——
    node('J-BH-EW', '高架西桥头', -200, 0, 9, 'bridgehead', ['E-MAIN']),
    node('J-ER-NW', '高架西匝道分流点', -120, 0, 9, 'ramp-terminal', ['E-MAIN', 'R-NW']),
    node('J-BH-EE', '高架东端', 300, 0, 9, 'road-end', ['E-MAIN']),

    // —— 地面次干路 G-CROSS（x=-240 南北走廊）——
    node('J-X-S', '学府路南端', -240, -260, 0, 'road-end', ['G-CROSS']),
    node('J-CX-S', '南分道与学府路交口', -240, -4, 0, 'intersection', ['G-CROSS', 'SPLIT-W-S']),
    node('J-CX-N', '北分道与学府路交口', -240, 4, 0, 'intersection', ['G-CROSS', 'SPLIT-W-N']),
    node('J-GR-NW', 'NW匝道落地端', -240, 96, 0, 'ramp-terminal', ['R-NW', 'G-CROSS']),
    node('J-X-N', '学府路北端', -240, 260, 0, 'road-end', ['G-CROSS']),

    // —— 桥头岔开的两条分道（成对、同标高、同等级）——
    node('J-WN-TIP', '北分道西端', -340, 6, 0, 'road-end', ['SPLIT-W-N']),
    node('J-EX-WN', '北分道出口保留点', -272, 6, 0, 'exit', ['SPLIT-W-N']),
    node('J-ALT-N', '北分道异标高匝道接入点', -250, 5.2, 0, 'ramp-terminal', ['SPLIT-W-N']),
    node('J-WS-TIP', '南分道西端', -340, -6, 0, 'road-end', ['SPLIT-W-S']),
    node('J-EX-WS', '南分道出口保留点', -272, -6, 0, 'exit', ['SPLIT-W-S']),
    node('J-ALT-S', '南分道异标高匝道接入点', -250, -5.2, 0, 'ramp-terminal', ['SPLIT-W-S']),
  ];

  const roads = [
    {
      id: 'G-MAIN', name: '地面主干路（中央桥段）', kind: 'ground', roadClass: 'arterial',
      elevation: 0, width: 15, maintainId: 'M-RD-G01', assetType: 'road',
      points: [[-360, 0], [-240, 0], [-200, 0], [-160, 0], [0, 0], [160, 0], [360, 0]],
      nodeIds: ['J-G-W', 'J-GX', 'J-BH-G', null, null, null, 'J-G-E'],
    },
    {
      id: 'E-MAIN', name: '中央桥高架主线（桥面）', kind: 'deck', roadClass: 'expressway',
      elevation: 9, width: 17, maintainId: 'M-BRG-E01', assetType: 'bridge-deck',
      structure: '连续梁桥 · 双向六车道',
      points: [[-200, 0], [-120, 0], [0, 0], [120, 0], [200, 0], [300, 0]],
      nodeIds: ['J-BH-EW', 'J-ER-NW', null, null, null, 'J-BH-EE'],
    },
    {
      id: 'G-CROSS', name: '学府路（地面次干路）', kind: 'ground', roadClass: 'collector',
      elevation: 0, width: 10, maintainId: 'M-RD-XF02', assetType: 'road',
      points: [[-240, -260], [-240, -60], [-240, -4], [-240, 0], [-240, 4], [-240, 96], [-240, 260]],
      nodeIds: ['J-X-S', null, 'J-CX-S', 'J-GX', 'J-CX-N', 'J-GR-NW', 'J-X-N'],
    },
    {
      // 开场样例主角：双线桥接匝道，双线符号 + 桥跨墩位
      id: 'R-NW', name: 'NW双线桥接匝道', kind: 'ramp', roadClass: 'ramp',
      elevation: 4.5, width: 9, maintainId: 'M-RMP-NW07', assetType: 'bridge-ramp',
      bridgeRamp: true, piers: [1, 2, 3, 4],
      points: [[-120, 0], [-146, 10], [-176, 28], [-206, 52], [-228, 76], [-240, 96]],
      levels: [9, 7.6, 5.6, 3.6, 1.8, 0],
      nodeIds: ['J-ER-NW', null, null, null, null, 'J-GR-NW'],
    },
    {
      id: 'SPLIT-W-N', name: '桥头北分道', kind: 'ground', roadClass: 'arterial',
      elevation: 0, width: 7, maintainId: 'M-RD-SPN03', assetType: 'road',
      splitOf: 'J-BH-G', mergeGroup: 'WEST', centerlineId: 'CL-WEST',
      centerlineName: '西桥头分道示意中心线',
      points: [[-340, 6], [-300, 6], [-272, 6], [-250, 5.2], [-240, 4], [-200, 0]],
      nodeIds: ['J-WN-TIP', null, 'J-EX-WN', 'J-ALT-N', 'J-CX-N', 'J-BH-G'],
    },
    {
      id: 'SPLIT-W-S', name: '桥头南分道', kind: 'ground', roadClass: 'arterial',
      elevation: 0, width: 7, maintainId: 'M-RD-SPS04', assetType: 'road',
      splitOf: 'J-BH-G', mergeGroup: 'WEST', centerlineId: 'CL-WEST',
      centerlineName: '西桥头分道示意中心线',
      points: [[-340, -6], [-300, -6], [-272, -6], [-250, -5.2], [-240, -4], [-200, 0]],
      nodeIds: ['J-WS-TIP', null, 'J-EX-WS', 'J-ALT-S', 'J-CX-S', 'J-BH-G'],
    },
  ];

  const transferLinks = [
    {
      id: 'TL-BH', a: 'J-BH-EW', b: 'J-BH-G', type: 'bridgehead-transition',
      label: '西桥头接地过渡（同投影不同标高，拓扑转接而非几何并线）',
    },
  ];

  // 出口保留标记：成图叠加层的稳定对象，合并前后 id 不变、可反向追查
  const exitMarkers = [
    { id: 'EX-01', label: '高架西出口（接NW匝道）', kind: 'exit', nodeId: 'J-ER-NW', roadId: 'E-MAIN' },
    { id: 'EX-02', label: 'NW匝道落地口（接学府路）', kind: 'exit', nodeId: 'J-GR-NW', roadId: 'R-NW' },
    { id: 'EX-03', label: '北分道出口保留标记', kind: 'exit', nodeId: 'J-EX-WN', roadId: 'SPLIT-W-N' },
    { id: 'EX-04', label: '南分道出口保留标记', kind: 'exit', nodeId: 'J-EX-WS', roadId: 'SPLIT-W-S' },
  ];

  const busNetwork = buildBusNetwork();

  return {
    schema: SCHEMA,
    id: PROJECT_ID,
    name: PROJECT_NAME,
    coordinateUnit: 'm',
    createdAt: new Date('2026-12-06T09:00:00+08:00').toISOString(),
    rules: null, // 由 merge 模块注入当前裁决阈值
    nodes,
    roads,
    transferLinks,
    exitMarkers,
    busNetwork,
    mergeRecords: [],
    decisionLog: [],
    pipeline: { altRampAdded: false, merged: false },
  };
}

function buildBusNetwork() {
  const busStops = [
    { id: 'BS-01', name: '中央桥公交站', x: 70, y: 12, roadId: 'G-MAIN', side: 'north', pedNodeId: 'P-BUS-01', routes: ['B12'] },
    { id: 'BS-02', name: '立交西站', x: -120, y: 12, roadId: 'G-MAIN', side: 'north', pedNodeId: 'P-BUS-02', routes: ['B12'] },
    { id: 'BS-03', name: '学府路口站', x: -214, y: 12, roadId: 'G-MAIN', side: 'north', pedNodeId: 'P-BUS-03', routes: ['B12', 'B88'] },
    { id: 'BS-04', name: '东桥站', x: 220, y: 12, roadId: 'G-MAIN', side: 'north', pedNodeId: 'P-BUS-04', routes: ['B12'] },
    { id: 'BS-XN', name: '学府北路站', x: -240, y: 60, roadId: 'G-CROSS', side: 'west', pedNodeId: 'P-BUS-XN', routes: ['B88'] },
    { id: 'BS-XS', name: '学府南路站', x: -240, y: -60, roadId: 'G-CROSS', side: 'west', pedNodeId: 'P-BUS-XS', routes: ['B88'] },
  ];

  const busRoutes = [
    { id: 'B12', name: '12路 东西干线', stopIds: ['BS-03', 'BS-02', 'BS-01', 'BS-04'], color: '#1f9d6b' },
    { id: 'B88', name: '88路 学府支线', stopIds: ['BS-XS', 'BS-XN', 'BS-03'], color: '#8e44ad' },
  ];

  // 步行/乘客网络：与机动车道路完全分命名空间；跨层楼梯是 BS-01 的换乘关键
  const pedNodes = [
    { id: 'P-BUS-01', name: '中央桥站站台', x: 70, y: 12, z: 0 },
    { id: 'P-BUS-02', name: '立交西站站台', x: -120, y: 12, z: 0 },
    { id: 'P-BUS-03', name: '学府路口站站台', x: -214, y: 12, z: 0 },
    { id: 'P-BUS-04', name: '东桥站站台', x: 220, y: 12, z: 0 },
    { id: 'P-BUS-XN', name: '学府北路站站台', x: -240, y: 60, z: 0 },
    { id: 'P-BUS-XS', name: '学府南路站站台', x: -240, y: -60, z: 0 },
    { id: 'P-ST-B', name: '跨层楼梯下口', x: 70, y: 16, z: 0 },
    { id: 'P-PB-N', name: '人行天桥北台', x: 70, y: 26, z: 5.4 },
    { id: 'P-PB-S', name: '人行天桥南台', x: 70, y: -26, z: 5.4 },
    { id: 'P-ST2-B', name: '南侧楼梯下口', x: 70, y: -30, z: 0 },
    { id: 'P-METRO', name: '地铁中央桥站2号口', x: 98, y: -34, z: 0 },
    { id: 'P-GX', name: '学府路口步行节点', x: -240, y: 12, z: 0 },
  ];

  const pedEdges = [
    { id: 'PED-W-N1', type: 'walk', from: 'P-BUS-03', to: 'P-BUS-02', points: [[-214, 12], [-120, 12]], levels: [0, 0] },
    { id: 'PED-W-N2', type: 'walk', from: 'P-BUS-02', to: 'P-BUS-01', points: [[-120, 12], [70, 12]], levels: [0, 0] },
    { id: 'PED-W-N3', type: 'walk', from: 'P-BUS-01', to: 'P-BUS-04', points: [[70, 12], [220, 12]], levels: [0, 0] },
    { id: 'PED-W1', type: 'walk', from: 'P-BUS-01', to: 'P-ST-B', points: [[70, 12], [70, 16]], levels: [0, 0] },
    {
      id: 'STAIR-01', type: 'stair', crossLevel: true, steps: 30,
      name: '公交站跨层楼梯（0m→5.4m）',
      from: 'P-ST-B', to: 'P-PB-N',
      points: [[70, 16], [70, 20], [70, 26]], levels: [0, 2.7, 5.4],
    },
    {
      id: 'PED-OB', type: 'overpass', name: '中央桥人行天桥',
      from: 'P-PB-N', to: 'P-PB-S',
      points: [[70, 26], [70, 0], [70, -26]], levels: [5.4, 5.4, 5.4],
    },
    {
      id: 'STAIR-02', type: 'stair', steps: 30,
      from: 'P-PB-S', to: 'P-ST2-B',
      points: [[70, -26], [70, -28], [70, -30]], levels: [5.4, 2.7, 0],
    },
    { id: 'PED-E2', type: 'walk', from: 'P-ST2-B', to: 'P-METRO', points: [[70, -30], [84, -32], [98, -34]], levels: [0, 0, 0] },
    { id: 'PED-W-X1', type: 'walk', from: 'P-BUS-XS', to: 'P-GX', points: [[-240, -60], [-240, 12]], levels: [0, 0] },
    { id: 'PED-W-X2', type: 'walk', from: 'P-GX', to: 'P-BUS-XN', points: [[-240, 12], [-240, 60]], levels: [0, 0] },
    { id: 'PED-W-GX', type: 'walk', from: 'P-GX', to: 'P-BUS-03', points: [[-240, 12], [-214, 12]], levels: [0, 0] },
  ];

  return { busStops, busRoutes, pedNodes, pedEdges };
}

// 需求第 11 步：给两条分道加一条不同标高（脊部 4.5m）的 U 型连接匝道。幂等。
export function addAltRamp(project) {
  if (project.roads.some((r) => r.id === 'R-ALT')) return { added: false, road: project.roads.find((r) => r.id === 'R-ALT') };
  const road = {
    id: 'R-ALT', name: '分道间异标高连接匝道（z=4.5）', kind: 'ramp', roadClass: 'ramp',
    elevation: 4.5, width: 8, maintainId: 'M-RMP-ALT11', assetType: 'bridge-ramp',
    bridgeRamp: true, piers: [1, 2, 3, 4, 5], altElevation: true,
    points: [[-250, -5.2], [-282, -16], [-318, -15], [-336, 0], [-318, 15], [-282, 16], [-250, 5.2]],
    levels: [0, 2.2, 4.2, 4.5, 4.2, 2.2, 0],
    nodeIds: ['J-ALT-S', null, null, null, null, null, 'J-ALT-N'],
  };
  project.roads.push(road);
  for (const nid of ['J-ALT-N', 'J-ALT-S']) {
    const n = project.nodes.find((x) => x.id === nid);
    if (n && !n.connects.includes('R-ALT')) n.connects.push('R-ALT');
  }
  project.exitMarkers.push(
    { id: 'EX-05', label: '北分道→异标高匝道 接入标记', kind: 'entrance', nodeId: 'J-ALT-N', roadId: 'SPLIT-W-N', linkedRampId: 'R-ALT' },
    { id: 'EX-06', label: '南分道←异标高匝道 出口标记', kind: 'exit', nodeId: 'J-ALT-S', roadId: 'SPLIT-W-S', linkedRampId: 'R-ALT' },
  );
  for (const rec of project.mergeRecords || []) {
    if (rec.sourceRoadIds.includes('SPLIT-W-N') || rec.sourceRoadIds.includes('SPLIT-W-S')) {
      for (const id of ['EX-05', 'EX-06']) if (!rec.retainedMarkerIds.includes(id)) rec.retainedMarkerIds.push(id);
    }
  }
  project.pipeline.altRampAdded = true;
  return { added: true, road };
}

export function createSampleProject() {
  return createBaseSample();
}
