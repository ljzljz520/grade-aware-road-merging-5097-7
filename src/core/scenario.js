// 样例全流程流水线：基础素材 → 两类连接核对 → 裁决 → 并线 → 追加异标高匝道 → 标记归集 →
// 选择记录持久化/重开恢复。所有脚本与回归用例共用这一份“推导期望值”的来源。

import { createBaseSample, addAltRamp } from './sample.js';
import { MERGE_RULES, collectExitMarkers, createSelectionStore, createSelectionRecord, restoreSelection, traceRoad } from './model.js';
import { adjudicateProject, mergeClosePairs, pickRoadsAt } from './merge.js';
import { verifyPassengerNetwork, verifyMaintenanceSelection } from './verify.js';
import { serializeProject, parseProject } from './model.js';

export function buildFinalProject({ withAltRamp = true, merge = true } = {}) {
  const project = createBaseSample();
  project.rules = MERGE_RULES;

  const passenger = verifyPassengerNetwork(project);
  const maintenance = verifyMaintenanceSelection(project, { x: 0, y: 0 }, 'M-BRG-E01');

  const adjudicationBefore = adjudicateProject(project);
  const picksOverlap = pickRoadsAt(project, { x: 0, y: 0 });

  // 节拍 6：在重叠投影上点选高架 E-MAIN（候选栈中选定），记录选择快照
  const selected = picksOverlap.find((h) => h.roadId === 'E-MAIN') || picksOverlap[0];
  const store = createSelectionStore(new MemoryStorage());
  const selectionRecord = createSelectionRecord({
    projectId: project.id,
    roadId: 'E-MAIN',
    pickedAt: { x: 0, y: 0 },
    candidates: picksOverlap.map((h) => h.roadId),
    camera: { bookmark: 'ramp-separation', cx: -170, cy: 30, scale: 0.9 },
  });
  store.save(selectionRecord);

  let mergeResult = null;
  if (merge) mergeResult = mergeClosePairs(project);

  const markersAfterMerge = collectExitMarkers(project);

  let altResult = null;
  if (withAltRamp) altResult = addAltRamp(project);

  const markersFinal = collectExitMarkers(project);
  const traceE = traceRoad(project, 'E-MAIN');
  const traceSplitN = traceRoad(project, 'SPLIT-W-N');

  // 节拍 16：序列化工程文件 → 模拟重开画布（新存储后端/新解析对象）→ 恢复所选记录 → 再取标记
  const reopened = parseProject(serializeProject(project));
  const reopenStore = createSelectionStore(new MemoryStorage());
  reopenStore.save(selectionRecord); // 选择记录保存在浏览器本地，不随工程文件丢失
  const restoredRaw = reopenStore.load();
  const restoration = restoreSelection(reopened, restoredRaw);
  const markersOnReopen = collectExitMarkers(reopened);

  return {
    project,
    passenger,
    maintenance,
    adjudicationBefore,
    picksOverlap,
    selected,
    selectionRecord,
    store,
    mergeResult,
    markersAfterMerge,
    altResult,
    markersFinal,
    traceE,
    traceSplitN,
    reopened,
    restoration,
    markersOnReopen,
  };
}

class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

export { MemoryStorage };
