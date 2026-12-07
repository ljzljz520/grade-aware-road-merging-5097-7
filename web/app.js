// 制图画布交互控制器：把核心领域层与 Canvas 渲染器接到 DOM。
import {
  ROAD_CLASSES, classInfo, collectExitMarkers, createSelectionStore,
  createSelectionRecord, restoreSelection, traceRoad, serializeProject, parseProject,
} from '../src/core/model.js';
import { adjudicateProject, mergeClosePairs, pickRoadsAt } from '../src/core/merge.js';
import { addAltRamp } from '../src/core/sample.js';
import { verifyPassengerNetwork, verifyMaintenanceSelection } from '../src/core/verify.js';
import { bboxOf } from '../src/core/geometry.js';
import {
  parseTransferReference, planTransfers, reconcileSheetJoins,
  transposeFeatureCoordinate, repairSheetJoins,
} from '../src/core/transfer.js';
import { executeTransferHandoff } from '../src/core/transfer-handoff.js';
import { CartographyRenderer, BOOKMARKS, cameraForBBox } from './render.js';

const $ = (sel) => document.querySelector(sel);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODE_LABEL = {
  cartography: '制图画布 · 合成',
  bus: '公交换乘图',
  transfer: '联票公交换乘寻路',
  maintenance: '道路养护图',
};

const TRANSFER_URLS = {
  name: '../projects/transfers/inputs/station-name-same.input.json',
  gate: '../projects/transfers/inputs/gate-connected.input.json',
};

const state = {
  project: null,
  mode: 'cartography',
  view: { cx: 0, cy: 0, k: 1, tilt: 0 },
  layers: { markers: true, centerlines: true, piers: true, transfers: true },
  selectedRoadId: null,
  selectedMarkerId: null,
  hoverRoadId: null,
  decisionReport: null,
  walkRunning: false,
  transfer: {
    nameDoc: null,
    gateDoc: null,
    doc: null,
    kind: null,
    namePlan: null,
    gatePlan: null,
    plan: null,
    sheetReport: null,
    sheetDemo: null,
    focusTicketId: null,
    handoff: null,
    hoverPick: null,
    loading: false,
  },
};

const store = createSelectionStore(window.localStorage);
let renderer;
let cameraAnim = null;
let toastTimer = null;

function init() {
  state.project = createInitialProject();
  renderer = new CartographyRenderer($('#canvas'));
  const box = bboxOf(state.project.roads.flatMap((r) => r.points));
  state.view = { ...cameraForBBox(renderer.w, renderer.h, box, 0.92), tilt: 0 };

  bindControls();
  bindCanvas();
  renderAll();
  renderTransferBody();
  bootRestoreSelection();

  const ro = new ResizeObserver(() => renderer.resize());
  ro.observe($('#canvas-wrap'));
  requestAnimationFrame(loop);
}

// 启动即进入开场样例（双线桥接匝道 R-NW 已在图上）
function createInitialProject() {
  // 动态导入避免循环；sample 为纯数据工厂
  return createSample();
}
import { createBaseSample as createSample } from '../src/core/sample.js';

function loop(t) {
  if (cameraAnim) {
    const p = Math.min(1, (t - cameraAnim.start) / cameraAnim.dur);
    const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
    const { from, to } = cameraAnim;
    state.view.cx = from.cx + (to.cx - from.cx) * e;
    state.view.cy = from.cy + (to.cy - from.cy) * e;
    state.view.k = Math.exp(Math.log(from.k) + (Math.log(to.k) - Math.log(from.k)) * e);
    state.view.tilt = from.tilt + ((to.tilt ?? from.tilt) - from.tilt) * e;
    if (p >= 1) cameraAnim = null;
  }
  renderer.render(state);
  updateStatus();
  requestAnimationFrame(loop);
}

function tweenCamera(target, dur = 420) {
  cameraAnim = {
    from: { ...state.view },
    to: { ...state.view, ...target },
    start: performance.now(), dur,
  };
}

function gotoBookmark(name, instant = false) {
  const b = BOOKMARKS[name];
  if (!b) return;
  let target;
  if (b.bbox) target = { ...cameraForBBox(renderer.w, renderer.h, b.bbox, 0.9), tilt: state.view.tilt };
  else target = { cx: b.cx, cy: b.cy, k: b.k, tilt: state.view.tilt };
  if (instant) { cameraAnim = null; Object.assign(state.view, target); }
  else tweenCamera(target);
}

function toast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  el.classList.remove('hidden');
}

/* ---------------- 面板渲染 ---------------- */

function renderAll() {
  renderSelection();
  renderMarkers();
  renderDecision();
  renderWalkPlaceholder();
  $('#project-title').textContent = state.project.name;
  $('#status-project').textContent = `${state.project.id} · ${state.project.roads.length} 道路 / ${state.project.exitMarkers.length} 标记`;
}

function classTag(classId) {
  const info = classInfo(classId);
  return `<span class="tag ${classId}">${info.label}</span>`;
}

function renderSelection() {
  const body = $('#selection-body');
  const badge = $('#sel-badge');
  const road = state.selectedRoadId ? state.project.roads.find((r) => r.id === state.selectedRoadId) : null;
  if (!road) {
    badge.textContent = '未选择';
    badge.classList.remove('live');
    let assetHtml = '';
    if (state.mode === 'maintenance') {
      const assets = state.project.roads.filter((r) => r.maintainId && r.kind !== 'centerline');
      assetHtml = `<div class="chain"><div class="chain-title">养护资产（点击单独选桥）</div>${assets.map((r) => `
        <div class="marker-item" data-select-road="${r.id}">
          <div class="mi-head"><span class="marker-dot" style="background:${classInfo(r.roadClass).color}"></span>${r.maintainId} ${r.name}</div>
          <div class="mi-sub">${r.assetType === 'bridge-deck' ? '桥面' : r.assetType === 'bridge-ramp' ? '桥接匝道' : '地面道路'} · ${classInfo(r.roadClass).label} · z=${r.elevation}m</div>
        </div>`).join('')}</div>`;
    }
    body.innerHTML = `<p class="muted">在画布上点击道路（重叠处会弹出候选栈），或在下方出口标记/养护资产列表中定位。</p>${assetHtml}`;
    body.querySelectorAll('[data-select-road]').forEach((el) => el.addEventListener('click', () => selectRoad(el.dataset.selectRoad)));
    return;
  }
  badge.textContent = road.id;
  badge.classList.add('live');
  const trace = traceRoad(state.project, road.id);
  const rec = store.load();
  const classSnapshot = rec && rec.roadId === road.id ? rec.classSnapshot : null;
  const drifted = classSnapshot && classSnapshot !== road.roadClass;

  const classOptions = Object.entries(ROAD_CLASSES)
    .filter(([id]) => id !== 'centerline')
    .map(([id, c]) => `<option value="${id}" ${id === road.roadClass ? 'selected' : ''}>${c.label}（rank ${c.rank}）</option>`)
    .join('');

  const endpoints = trace.endpoints.map((e) => e ? `${e.name} <small class="muted">${e.id}/z=${e.z}</small>` : '—').join('<br>');
  const junctions = trace.junctions.map((j) => `<li>${j.name} <small class="muted">${j.nodeId} · ${j.type}${j.connects.length ? ' · 接 ' + j.connects.join(',') : ''}</small></li>`).join('') || '<li class="muted">无命名交汇点</li>';
  const markers = trace.markers.map((m) => `<li>${m.id} ${m.label}</li>`).join('') || '<li class="muted">无</li>';
  const links = trace.transferLinks.map((l) => `<li>${l.id}（${l.label || '转接链'}）</li>`).join('') || '<li class="muted">无</li>';

  body.innerHTML = `
    <div><strong>${road.name}</strong></div>
    <div style="margin:6px 0">${classTag(road.roadClass)}
      <span class="tag ${road.kind}">${road.kind === 'deck' ? '高架桥面' : road.kind === 'ramp' ? '匝道' : road.kind === 'centerline' ? '示意中心线' : '地面道路'}</span>
      ${road.maintainId ? `<span class="tag deck">养护 ${road.maintainId}</span>` : ''}
    </div>
    <dl class="kv">
      <dt>道路 ID</dt><dd>${road.id}</dd>
      <dt>标高</dt><dd>${road.elevation} m${road.levels ? '（含纵断剖面 ' + road.levels.join('/') + '）' : ''}</dd>
      <dt>线宽</dt><dd>${road.width || '—'} m（双线符号）</dd>
      ${road.structure ? `<dt>结构</dt><dd>${road.structure}</dd>` : ''}
      ${road.mergedFrom ? `<dt>由并线</dt><dd>${road.mergedFrom.join(' + ')}</dd>` : ''}
    </dl>
    <div class="class-switch">
      <label style="color:var(--muted)">切换等级</label>
      <select id="class-select">${classOptions}</select>
    </div>
    ${classSnapshot ? `<div class="chain"><div class="chain-title">选择记录等级快照</div>
      选取时：${classTag(classSnapshot)} → 当前：${classTag(road.roadClass)}
      ${drifted ? '<div style="color:#9b1c2e;margin-top:4px">等级已切换，连接端与交汇链保持可追踪。</div>' : '<div style="color:#146c4c;margin-top:4px">等级与选择记录一致。</div>'}
    </div>` : ''}
    <div class="chain">
      <div class="chain-title">连接端（可逆查）</div>
      <div>${endpoints}</div>
    </div>
    <div class="chain">
      <div class="chain-title">沿线交汇 / 转接关系</div>
      <ol>${junctions}</ol>
      <div class="chain-title" style="margin-top:6px">跨层转接链</div>
      <ol>${links}</ol>
      <div class="chain-title" style="margin-top:6px">关联出口标记</div>
      <ol>${markers}</ol>
      ${trace.mergedInto ? `<div style="margin-top:6px;color:#0f3d7a">已并入中心线：${trace.mergedInto.centerlineRoadId}（${trace.mergedInto.recordId}）</div>` : ''}
    </div>
    <div class="btn-row" style="margin-top:8px">
      <button class="btn" id="btn-locate-selected">定位到该道路</button>
      <button class="btn ghost" id="btn-clear-selection">清除选择</button>
    </div>`;

  $('#class-select').addEventListener('change', (e) => {
    road.roadClass = e.target.value;
    const rec2 = store.load();
    if (rec2 && rec2.roadId === road.id) { rec2.classSnapshot = road.roadClass; store.save(rec2); }
    toast(`已切换 ${road.id} 等级为 ${classInfo(road.roadClass).label}；出口标记与连接端不变`);
    renderSelection(); renderMarkers();
  });
  $('#btn-locate-selected').addEventListener('click', () => locateRoad(road.id));
  $('#btn-clear-selection').addEventListener('click', () => {
    state.selectedRoadId = null; state.selectedMarkerId = null; renderSelection();
  });
}

function renderMarkers() {
  const list = $('#marker-list');
  const markers = collectExitMarkers(state.project);
  $('#marker-count').textContent = markers.length;
  list.innerHTML = markers.map((m) => `
    <div class="marker-item ${state.selectedMarkerId === m.markerId ? 'active' : ''}" data-marker="${m.markerId}">
      <div class="mi-head">
        <span class="marker-dot" style="background:${m.kind === 'entrance' ? '#2a9d8f' : '#e63946'}"></span>
        ${m.markerId} · ${m.label}
      </div>
      <div class="mi-sub">锚点 ${m.anchorNode ? `${m.anchorNode.id}(${m.anchorNode.x},${m.anchorNode.y},z=${m.anchorNode.z})` : '—'}</div>
      <div class="mi-trace">源道路 ${m.sourceRoad?.id} · ${m.sourceRoad?.classLabel} → ${m.mergedInto ? `并线 ${m.mergedInto.id}` : '未并线'}${m.linkedRamp ? ` · 匝道 ${m.linkedRamp}` : ''}</div>
    </div>`).join('');
  list.querySelectorAll('[data-marker]').forEach((el) => el.addEventListener('click', () => selectMarker(el.dataset.marker)));
}

function renderDecision() {
  const body = $('#decision-body');
  const report = state.decisionReport;
  if (!report) {
    body.innerHTML = `<p class="muted">点击“① 裁决近距道路对”查看按高度、等级、转接点的裁决矩阵。</p>
      <div class="chain"><div class="chain-title">当前并线记录</div>${renderMergeRecordsInline()}</div>`;
    return;
  }
  const counts = { MERGE_CENTERLINE: 0, TOPOLOGICAL_JUNCTION: 0, PROJECTION_OVERLAP_SEPARATE: 0, KEEP_SEPARATE: 0 };
  report.decisions.forEach((d) => { counts[d.outcome] = (counts[d.outcome] || 0) + 1; });
  const cls = { MERGE_CENTERLINE: 'merges', TOPOLOGICAL_JUNCTION: 'topological', PROJECTION_OVERLAP_SEPARATE: 'separate', KEEP_SEPARATE: '' };
  const title = {
    MERGE_CENTERLINE: '几何中心线并线',
    TOPOLOGICAL_JUNCTION: '拓扑合流（保留转接）',
    PROJECTION_OVERLAP_SEPARATE: '投影重合裁决分离',
    KEEP_SEPARATE: '独立',
  };
  body.innerHTML = `
    <div style="margin-bottom:8px;font-size:12px">
      <b>${counts.MERGE_CENTERLINE}</b> 并线 · <b style="color:var(--purple)">${counts.TOPOLOGICAL_JUNCTION}</b> 拓扑 ·
      <b style="color:var(--danger)">${counts.PROJECTION_OVERLAP_SEPARATE}</b> 投影分离 · 共 ${report.decisions.length} 对候选
    </div>
    ${report.decisions.map((d) => `
      <div class="decision-item ${cls[d.outcome]}">
        <h5>${d.pair.join(' ≈ ')} — ${title[d.outcome]}</h5>
        <p>${d.verdict}</p>
        <p class="muted">最小平面距 ${d.metrics.minGap}m ｜ 接触标高差 ${d.elevGap}m(${d.elevContact}) ｜ 走向 ${d.metrics.bearingDiffDeg}° ｜ 长度比 ${d.metrics.lengthRatio}
          ${d.sharedNodes.length ? '｜共享 ' + d.sharedNodes.join(',') : ''}${d.transferLinks.length ? '｜转接 ' + d.transferLinks.join(',') : ''}</p>
        <div class="gate-chips">${d.gates.map((g) => `<span class="gate ${g.pass ? '' : 'bad'}" title="${g.detail}">${g.code}${g.pass ? '✓' : '✗'}</span>`).join('')}</div>
      </div>`).join('')}
    <div class="chain"><div class="chain-title">已生成并线记录</div>${renderMergeRecordsInline()}</div>`;
}

function renderMergeRecordsInline() {
  const recs = state.project.mergeRecords || [];
  if (!recs.length) return '<span class="muted">暂无（执行“② 合并近距成对道路”后生成）</span>';
  return recs.map((r) => `<div class="decision-item merges">
    <h5>${r.id} → ${r.centerlineRoadId}</h5>
    <p>${r.sourceRoadIds.join(' + ')} 合并为示意中心线；保留节点 ${r.preservedNodeIds.length} 个、标记 ${r.retainedMarkerIds.join(',')}</p>
    <p class="muted">中心线: ${JSON.stringify(r.centerlinePoints)}</p>
  </div>`).join('');
}

/* ---------------- 选择与定位 ---------------- */

function selectRoad(roadId, opts = {}) {
  const road = state.project.roads.find((r) => r.id === roadId);
  if (!road) return;
  state.selectedRoadId = roadId;
  state.selectedMarkerId = opts.markerId || null;
  const trace = traceRoad(state.project, roadId);
  const rec = createSelectionRecord({
    projectId: state.project.id,
    roadId,
    pickedAt: opts.point || null,
    candidates: opts.candidates || [roadId],
    camera: { ...state.view },
  });
  rec.classSnapshot = road.roadClass;
  rec.endpointSnapshot = trace.endpoints.map((e) => e?.id || null);
  store.save(rec);
  renderSelection();
  renderMarkers();
  if (opts.locate) locateRoad(roadId);
  if (!opts.silent) toast(`已选 ${roadId} · ${classInfo(road.roadClass).label} · 端点 ${rec.endpointSnapshot.filter(Boolean).join('→')}`);
}

function selectMarker(markerId) {
  const m = collectExitMarkers(state.project).find((x) => x.markerId === markerId);
  if (!m) return;
  state.selectedMarkerId = markerId;
  selectRoad(m.sourceRoad.id, { markerId, silent: true });
  const n = m.anchorNode;
  tweenCamera({ cx: n.x, cy: n.y, k: Math.max(state.view.k, 2.6) });
  toast(`定位出口保留标记 ${markerId}（${m.label}）`);
}

function locateRoad(roadId) {
  const road = state.project.roads.find((r) => r.id === roadId);
  if (!road) return;
  const b = bboxOf(road.points);
  tweenCamera(cameraForBBox(renderer.w, renderer.h, b, 0.7));
}

function bootRestoreSelection() {
  const rec = store.load();
  const note = $('#status-restore');
  if (!rec || rec.projectId !== state.project.id) { note.textContent = ''; return; }
  const restored = restoreSelection(state.project, rec);
  if (!restored.ok) { note.textContent = '选择记录无法恢复：' + restored.reason; return; }
  state.selectedRoadId = rec.roadId;
  if (rec.camera && rec.camera.cx != null) {
    cameraAnim = null;
    Object.assign(state.view, { cx: rec.camera.cx, cy: rec.camera.cy, k: rec.camera.k ?? state.view.k, tilt: rec.camera.tilt ?? 0 });
  }
  renderSelection();
  renderMarkers();
  const markers = collectExitMarkers(state.project);
  note.textContent = `↺ 重开已恢复所选记录 ${rec.roadId}（${new Date(rec.savedAt).toLocaleString()}）· 再取出口标记 ${markers.length} 个`;
  toast(`重开画布：恢复选择 ${rec.roadId}，重新取到 ${markers.length} 个出口保留标记`, 'ok');
}

/* ---------------- 画布交互 ---------------- */

function bindCanvas() {
  const canvas = $('#canvas');
  let dragging = false;
  let moved = 0;
  let last = { x: 0, y: 0 };
  let downAt = null;

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    dragging = true; moved = 0;
    last = { x: e.clientX, y: e.clientY };
    downAt = { x: e.clientX, y: e.clientY };
    canvas.classList.add('dragging');
    hidePickPop();
  });

  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const ground = renderer.screenToGround(sx, sy);
    $('#status-cursor').textContent = `坐标 ${ground.x.toFixed(1)}, ${ground.y.toFixed(1)} m`;
    if (dragging) {
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      moved += Math.abs(dx) + Math.abs(dy);
      const a = renderer.angle();
      state.view.cx -= dx / state.view.k;
      state.view.cy += dy / (state.view.k * Math.cos(a || 1e-6));
      last = { x: e.clientX, y: e.clientY };
    } else {
      if (state.mode === 'transfer') {
        const thits = renderer.pickTransfer(sx, sy, state);
        state.transfer.hoverPick = thits[0]?.id || null;
        canvas.classList.toggle('pick', thits.length > 0);
      } else {
        const hits = renderer.pickScreen(sx, sy, state);
        state.hoverRoadId = hits[0]?.roadId || null;
        canvas.classList.toggle('pick', hits.length > 0);
      }
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    canvas.classList.remove('dragging');
    dragging = false;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (moved < 6 && downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 6) {
      handleCanvasClick(sx, sy);
    }
  });

  canvas.addEventListener('pointerleave', () => { state.hoverRoadId = null; });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0012));
  }, { passive: false });

  canvas.addEventListener('dblclick', (e) => {
    const rect = canvas.getBoundingClientRect();
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, 1.6);
  });
}

function zoomAt(sx, sy, factor) {
  const k0 = state.view.k;
  const k1 = Math.min(14, Math.max(0.15, k0 * factor));
  const a = renderer.angle();
  const g = renderer.screenToGround(sx, sy);
  state.view.k = k1;
  state.view.cx = g.x - (sx - renderer.w / 2) / k1;
  state.view.cy = g.y - (renderer.h / 2 - sy) / (k1 * Math.cos(a || 1e-6));
  cameraAnim = null;
}

function handleCanvasClick(sx, sy) {
  if (state.mode === 'transfer') {
    handleTransferCanvasClick(sx, sy);
    return;
  }
  const hits = renderer.pickScreen(sx, sy, state);
  if (hits.length === 0) { state.selectedRoadId = null; state.selectedMarkerId = null; renderSelection(); return; }
  const point = renderer.screenToGround(sx, sy);
  if (hits.length === 1) {
    selectRoad(hits[0].roadId, { point, candidates: hits.map((h) => h.roadId) });
    return;
  }
  showPickPop(sx, sy, hits, point);
}

function showPickPop(sx, sy, hits, point) {
  const pop = $('#pick-pop');
  const rect = $('#canvas-wrap').getBoundingClientRect();
  pop.innerHTML = `<h5>重叠投影上的候选道路（按屏幕距离）</h5>` + hits.map((h) => {
    const r = state.project.roads.find((x) => x.id === h.roadId);
    return `<button class="cand" data-pick="${h.roadId}">
      <b>${r.name}</b>
      <span>${r.id} · ${classInfo(r.roadClass).label} · z=${r.elevation}m · ${r.kind} · 命中距 ${h.distancePx}px</span>
    </button>`;
  }).join('');
  pop.classList.remove('hidden');
  const left = Math.min(sx + 12, rect.width - 290);
  const top = Math.min(sy + 12, rect.height - 220);
  pop.style.left = `${Math.max(8, left)}px`;
  pop.style.top = `${Math.max(8, top)}px`;
  pop.querySelectorAll('[data-pick]').forEach((btn) => btn.addEventListener('click', () => {
    hidePickPop();
    selectRoad(btn.dataset.pick, { point, candidates: hits.map((h) => h.roadId) });
  }));
}

function hidePickPop() { $('#pick-pop').classList.add('hidden'); }

/* ---------------- 工具栏与模式 ---------------- */

function bindControls() {
  document.querySelectorAll('.mode-tabs button').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });
  document.querySelectorAll('[data-bookmark]').forEach((btn) => {
    btn.addEventListener('click', () => gotoBookmark(btn.dataset.bookmark));
  });
  $('#btn-zoom-in').addEventListener('click', () => zoomAt(renderer.w / 2, renderer.h / 2, 1.35));
  $('#btn-zoom-out').addEventListener('click', () => zoomAt(renderer.w / 2, renderer.h / 2, 1 / 1.35));
  $('#btn-fit').addEventListener('click', () => {
    const box = bboxOf(state.project.roads.flatMap((r) => r.points));
    tweenCamera(cameraForBBox(renderer.w, renderer.h, box, 0.92));
  });
  $('#btn-tilt').addEventListener('click', () => {
    state.view.tilt = state.view.tilt > 0.5 ? 0 : 1;
    $('#btn-tilt').setAttribute('aria-pressed', String(state.view.tilt > 0.5));
    $('#btn-tilt').textContent = state.view.tilt > 0.5 ? '斜视标高：开' : '俯视/斜视标高';
    toast(state.view.tilt > 0.5 ? '切换到斜视标高观察：可核对桥面(z=9)、匝道与地面路的空间关系' : '切换回俯视二维投影');
  });
  for (const [id, key] of [['#layer-markers', 'markers'], ['#layer-centerlines', 'centerlines'], ['#layer-piers', 'piers'], ['#layer-transfers', 'transfers']]) {
    $(id).addEventListener('change', (e) => { state.layers[key] = e.target.checked; });
  }
  $('#btn-adjudicate').addEventListener('click', runAdjudication);
  $('#btn-merge').addEventListener('click', runMerge);
  $('#btn-add-alt').addEventListener('click', runAddAltRamp);
  $('#btn-refetch-markers').addEventListener('click', refetchMarkers);
  $('#btn-reset').addEventListener('click', resetSample);
  $('#btn-save-project').addEventListener('click', () => exportProject(true));
  $('#btn-load-project').addEventListener('click', loadProjectFromBundleOrPicker);
  $('#project-file-input').addEventListener('change', onProjectFileChosen);
  $('#btn-walkthrough').addEventListener('click', runWalkthrough);
  $('#btn-transfer-name').addEventListener('click', () => loadTransferRef('name'));
  $('#btn-transfer-gate').addEventListener('click', () => loadTransferRef('gate'));
  $('#btn-transfer-handoff').addEventListener('click', runTransferHandoffUi);
  $('#btn-sheet-check').addEventListener('click', runSheetCheckUi);
  $('#btn-transfer-file').addEventListener('click', () => $('#transfer-file-input').click());
  $('#transfer-file-input').addEventListener('change', onTransferFileChosen);
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('.mode-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('#status-mode').textContent = MODE_LABEL[mode];
  const hint = $('#canvas-hint');
  if (mode === 'transfer') {
    hint.textContent = '滚轮缩放 · 拖拽平移 · 点击闸口/同名站查看侧别与兑现能力';
    if (!state.transfer.doc) toast('联票换乘：先载入「站名相同」参照 A，再替换为「闸口真连通」B');
  } else {
    hint.textContent = '滚轮缩放 · 拖拽平移 · 点击重叠线段选择道路';
  }
  renderSelection();
  if (mode === 'bus') toast('公交换乘图：公交线、步行网络与跨层楼梯（乘客真走得通的连接）');
  if (mode === 'maintenance') toast('道路养护图：重叠投影上可单独选到每座桥面/匝道资产');
}

function runAdjudication() {
  state.decisionReport = adjudicateProject(state.project);
  state.project.decisionLog = state.decisionReport.decisions.map((d) => ({
    pair: d.pair, outcome: d.outcome, verdict: d.verdict, metrics: d.metrics,
    elevGap: d.elevGap, elevContact: d.elevContact, blocked: d.blocked,
    sharedNodes: d.sharedNodes, transferLinks: d.transferLinks,
  }));
  renderDecision();
  const m = state.decisionReport;
  toast(`裁决完成：${m.mergeable.length} 对可并中心线，${m.topological.length} 对拓扑合流，${m.projectionSeparate.length} 对投影分离`, 'ok');
}

function runMerge() {
  const result = mergeClosePairs(state.project);
  state.decisionReport = result.report;
  $('#layer-centerlines').checked = true;
  state.layers.centerlines = true;
  renderDecision(); renderSelection(); renderMarkers();
  if (result.created.length) {
    toast(`已生成示意中心线 ${result.created.map((r) => r.centerlineRoadId).join(',')}；路口与 ${result.created[0].retainedMarkerIds.length} 个出口标记保留`, 'ok');
    gotoBookmark('bridgehead-split');
  } else {
    toast('没有新的可并线对（分道可能已合并，操作幂等）');
  }
}

function runAddAltRamp() {
  const r = addAltRamp(state.project);
  renderSelection(); renderMarkers(); renderDecision();
  if (r.added) {
    toast('已添加异标高连接匝道 R-ALT（脊部 z=4.5m），EX-05/EX-06 保留并可追查', 'ok');
    gotoBookmark('alt-ramp');
  } else toast('R-ALT 已存在，未重复添加');
}

function refetchMarkers() {
  const markers = collectExitMarkers(state.project);
  renderMarkers();
  $('#status-restore').textContent = `再取出口保留标记：${markers.length} 个（${markers.map((m) => m.markerId).join('、')}）`;
  toast(`已重新取到 ${markers.length} 个出口保留标记`, 'ok');
  return markers;
}

function resetSample() {
  state.project = createBaseSample();
  state.selectedRoadId = null; state.selectedMarkerId = null; state.decisionReport = null;
  state.layers = { markers: true, centerlines: true, piers: true, transfers: true };
  $('#layer-markers').checked = true; $('#layer-centerlines').checked = true;
  $('#layer-piers').checked = true; $('#layer-transfers').checked = true;
  $('#pick-pop').classList.add('hidden');
  const box = bboxOf(state.project.roads.flatMap((r) => r.points));
  tweenCamera(cameraForBBox(renderer.w, renderer.h, box, 0.92));
  renderAll();
  toast('已重置为开场样例（双线桥接匝道 R-NW，未并线、无 R-ALT）');
}

function exportProject(download) {
  const json = serializeProject(state.project);
  parseProject(json); // 自检可解析
  if (download) {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'road-merge-bridge-ramp.current.project.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('工程文件已导出（含素材、裁决、并线记录与出口标记）', 'ok');
  }
  return json;
}

async function loadProjectFromBundleOrPicker() {
  try {
    const res = await fetch('../projects/road-merge-bridge-ramp.project.json');
    if (res.ok) {
      const p = parseProject(await res.text());
      loadProjectIntoApp(p, '已载入仓库保存的工程文件 projects/road-merge-bridge-ramp.project.json');
      return;
    }
  } catch { /* file:// 或服务器未提供时回退文件选择 */ }
  $('#project-file-input').click();
}

async function onProjectFileChosen(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const p = parseProject(await file.text());
    loadProjectIntoApp(p, `已载入工程文件 ${file.name}`);
  } catch (err) { toast('工程文件解析失败：' + err.message, 'err'); }
  e.target.value = '';
}

function loadProjectIntoApp(p, msg) {
  state.project = p;
  state.selectedRoadId = null; state.selectedMarkerId = null;
  state.decisionReport = p.decisionLog?.length ? { decisions: p.decisionLog } : null;
  const box = bboxOf(p.roads.flatMap((r) => r.points));
  cameraAnim = null;
  Object.assign(state.view, cameraForBBox(renderer.w, renderer.h, box, 0.92), { tilt: 0 });
  renderAll();
  toast(msg, 'ok');
}

function updateStatus() {
  const denom = Math.round(3779.5 / state.view.k);
  $('#status-zoom').textContent = `缩放 ${state.view.k.toFixed(2)} px/m · 约 1:${denom} · ${state.view.tilt > 0.5 ? '斜视' : '俯视'}`;
}

/* ---------------- 引导走查（可观看的 16 拍验收） ---------------- */

const WALK_STEPS = [
  '启动即进入制图画布，开场样例为双线桥接匝道',
  '双图素材：公交换乘图 + 道路养护图齐备',
  '核对乘客真走得通的连接（含公交站跨层楼梯）',
  '核对养护人员可单独选到重叠投影上的桥面',
  '在重叠投影点击高架 E-MAIN（候选栈裁决选择）',
  '放大到匝道分离，等级与连接端保持可追踪',
  '切换道路等级并缩小地图，出口保留标记不丢失',
  '裁决近距道路对：高度/等级/转接点',
  '将近距成对分道合并为示意中心线，路口出入口保留',
  '设定“分道在桥头岔开”，等级与交汇关系可逆查',
  '给两条分道添加不同标高匝道 R-ALT',
  '核对并线之后 EX-05/EX-06 出口仍可追查',
  '双线桥接匝道 R-NW 实际绘制（像素级验证）',
  '出口保留标记叠在成图上，切换观察位置核对空间关系',
  '把示例素材保存为工程文件',
  '重开画布恢复所选记录，再取一次出口保留标记',
];

function renderWalkPlaceholder() {
  $('#walk-body').innerHTML = WALK_STEPS.map((t, i) =>
    `<div class="walk-step pending" data-step="${i}"><span class="ico">○</span><div>${i + 1}. ${t}<span class="detail">待运行</span></div></div>`).join('');
}

function setWalkRow(i, status, detail) {
  const row = document.querySelector(`.walk-step[data-step="${i}"]`);
  if (!row) return;
  row.className = `walk-step ${status}`;
  row.querySelector('.ico').textContent = status === 'pass' ? '✓' : status === 'fail' ? '✗' : '…';
  row.querySelector('.detail').textContent = detail || '';
}

async function runWalkthrough() {
  if (state.walkRunning) return;
  state.walkRunning = true;
  $('#btn-walkthrough').disabled = true;
  renderWalkPlaceholder();
  resetSample();
  await sleep(500);
  const results = [];
  const step = async (i, fn) => {
    setWalkRow(i, 'pending', '执行中…');
    try {
      const [ok, detail] = await fn();
      results.push(ok);
      setWalkRow(i, ok ? 'pass' : 'fail', detail);
      if (!ok) toast(`走查第 ${i + 1} 拍未通过：${detail}`, 'err');
    } catch (err) {
      results.push(false);
      setWalkRow(i, 'fail', String(err.message || err));
    }
    await sleep(260);
  };

  // 1 启动画布
  await step(0, async () => {
    const ok = renderer.w > 300 && renderer.h > 200 && state.mode === 'cartography';
    return [ok, ok ? `画布 ${renderer.w}×${renderer.h}px，启动即制图台` : '画布尺寸异常'];
  });

  // 2 素材
  await step(1, async () => {
    const p = state.project;
    const ok = p.roads.length === 6 && p.busNetwork.busStops.length === 6 && p.exitMarkers.length === 4;
    return [ok, `道路 ${p.roads.length}（含 R-NW 双线桥接匝道）、公交站 6、初始标记 4`];
  });

  // 3 乘客连接
  let passenger;
  await step(2, async () => {
    passenger = verifyPassengerNetwork(state.project);
    setMode('bus');
    gotoBookmark('bus-stair');
    await sleep(520);
    return [passenger.ok, passenger.checks.map((c) => `${c.id}:${c.ok ? 'OK' : 'FAIL'}`).join('；') + `；路径 ${passenger.pathBusMetro.join('→')}`];
  });

  // 4 养护选桥
  let maintenance;
  await step(3, async () => {
    setMode('maintenance');
    gotoBookmark('overlap');
    await sleep(520);
    maintenance = verifyMaintenanceSelection(state.project, { x: 0, y: 0 }, 'M-BRG-E01');
    return [maintenance.ok, maintenance.checks[0].detail];
  });

  // 5 重叠点击高架
  await step(4, async () => {
    setMode('cartography');
    gotoBookmark('overlap');
    await sleep(520);
    const hits = pickRoadsAt(state.project, { x: 0, y: 0 });
    const eHit = hits.find((h) => h.roadId === 'E-MAIN');
    if (!eHit) return [false, `重叠点候选 ${hits.map((h) => h.roadId).join(',')} 中无 E-MAIN`];
    selectRoad('E-MAIN', { point: { x: 0, y: 0 }, candidates: hits.map((h) => h.roadId), silent: true });
    state.selectedMarkerId = null;
    renderSelection();
    return [true, `候选栈 ${hits.map((h) => `${h.roadId}[${h.maintainId}]`).join(' / ')}；已选定高架 E-MAIN`];
  });

  // 6 放大匝道分离 + 追溯
  await step(5, async () => {
    gotoBookmark('ramp-separation');
    await sleep(560);
    const ramp = state.project.roads.find((r) => r.id === 'R-NW');
    const sep = Math.abs(ramp.points[2][1]);
    const t = traceRoad(state.project, 'E-MAIN');
    const ok = sep >= 20 && t.roadClass === 'expressway' && t.endpoints[0].id === 'J-BH-EW' && t.endpoints[1].id === 'J-BH-EE';
    return [ok, `R-NW 中段横向分离 ${sep}m；E-MAIN 等级=${t.roadClass}，端点 ${t.endpoints.map((e) => e.id).join('→')}`];
  });

  // 7 切等级 + 缩小
  await step(6, async () => {
    const e = state.project.roads.find((r) => r.id === 'E-MAIN');
    e.roadClass = 'arterial';
    const rec = store.load();
    if (rec) { rec.classSnapshot = 'arterial'; store.save(rec); }
    renderSelection();
    gotoBookmark('full');
    await sleep(560);
    const markers = collectExitMarkers(state.project);
    const endpointsOk = traceRoad(state.project, 'E-MAIN').endpoints.map((x) => x.id).join() === 'J-BH-EW,J-BH-EE';
    e.roadClass = 'expressway'; // 还原样例等级，追溯链始终未变
    renderSelection();
    return [markers.length === 4 && endpointsOk, `切为主干路后缩小全图，出口标记仍 ${markers.length} 个；连接端不变；已还原快速路`];
  });

  // 8 裁决
  await step(7, async () => {
    runAdjudication();
    await sleep(120);
    const d = state.decisionReport.decisions;
    const eg = d.find((x) => x.pair.includes('E-MAIN') && x.pair.includes('G-MAIN'));
    const sp = d.find((x) => x.pair.includes('SPLIT-W-N') && x.pair.includes('SPLIT-W-S'));
    const ok = eg.outcome === 'TOPOLOGICAL_JUNCTION' && eg.blocked.includes('ELEVATION') && sp.outcome === 'MERGE_CENTERLINE';
    return [ok, `E/G=${eg.outcome}(标高${eg.elevGap}m+等级阻断, 转接 ${eg.transferLinks})；分道对=${sp.outcome}（最大间距 ${sp.metrics.maxCorrespondGap}m）`];
  });

  // 9 并线
  await step(8, async () => {
    runMerge();
    await sleep(520);
    const cl = state.project.roads.find((r) => r.id === 'CL-WEST');
    const rec = state.project.mergeRecords[0];
    const ok = !!cl && JSON.stringify(cl.points) === JSON.stringify([[-340, 0], [-300, 0], [-272, 0], [-250, 0], [-240, 0], [-200, 0]])
      && rec.preservedNodeIds.includes('J-BH-G') && rec.preservedNodeIds.includes('J-EX-WN');
    return [ok, `CL-WEST=${JSON.stringify(cl?.points)}；保留节点 ${rec?.preservedNodeIds.length} 个，标记 ${rec?.retainedMarkerIds.join(',')}`];
  });

  // 10 桥头岔开可逆查
  await step(9, async () => {
    gotoBookmark('bridgehead-split');
    await sleep(520);
    const t = traceRoad(state.project, 'SPLIT-W-N');
    const ids = t.junctions.map((j) => j.nodeId);
    const ok = t.roadClass === 'arterial' && ids.includes('J-BH-G') && ids.includes('J-CX-N') && ids.includes('J-EX-WN') && ids.includes('J-ALT-N') && t.mergedInto?.centerlineRoadId === 'CL-WEST';
    return [ok, `北分道等级=${t.roadClass}；交汇链 ${ids.join(',')}；并线归属 ${t.mergedInto?.centerlineRoadId}`];
  });

  // 11 加异标高匝道
  await step(10, async () => {
    runAddAltRamp();
    await sleep(560);
    const r = state.project.roads.find((x) => x.id === 'R-ALT');
    const ok = r?.elevation === 4.5 && r.levels[3] === 4.5 && state.project.nodes.find((n) => n.id === 'J-ALT-N').connects.includes('R-ALT');
    return [ok, `R-ALT 已绘图数据就位：脊部 z=${r?.elevation}m，剖面 ${r?.levels.join('/')}，两端接 J-ALT-N/S`];
  });

  // 12 并线后出口追查
  await step(11, async () => {
    const markers = refetchMarkers();
    const ex05 = markers.find((m) => m.markerId === 'EX-05');
    const ex06 = markers.find((m) => m.markerId === 'EX-06');
    const ok = markers.length === 6 && ex05.mergedInto?.id === 'CL-WEST' && ex06.mergedInto?.id === 'CL-WEST'
      && ex05.sourceRoad.roadClass === 'arterial';
    return [ok, `6 个标记；EX-05/EX-06 → 源 SPLIT-W-N/S(主干路) → CL-WEST；R-ALT=${ex05.linkedRamp}`];
  });

  // 13 实际绘制像素验证
  await step(12, async () => {
    setMode('cartography');
    state.layers.markers = false; // 先单独验证匝道双线绘制
    $('#layer-markers').checked = false;
    gotoBookmark('ramp-separation');
    await sleep(600);
    renderer.render(state);
    const road = state.project.roads.find((r) => r.id === 'R-NW');
    const p = renderer.worldToScreen(road.points[2][0], road.points[2][1], road.levels[2]);
    const dpr = renderer.dpr;
    const img = renderer.ctx.getImageData(0, 0, renderer.canvas.width, renderer.canvas.height).data;
    let ink = 0;
    const R = 26 * dpr;
    const cx = Math.round(p.x * dpr), cy = Math.round(p.y * dpr);
    for (let y = cy - R; y <= cy + R; y += 2) for (let x = cx - R; x <= cx + R; x += 2) {
      const i = (y * renderer.canvas.width + x) * 4;
      const r = img[i], g = img[i + 1], b = img[i + 2], a = img[i + 3];
      if (a > 0 && (Math.max(r, g, b) - Math.min(r, g, b) > 18 || r < 120)) ink++;
    }
    state.layers.markers = true; $('#layer-markers').checked = true;
    return [ink > 24, `R-NW 中段屏幕点 (${p.x.toFixed(0)},${p.y.toFixed(0)}) 附近采样到 ${ink} 个墨色/彩色像素，双线桥接匝道已实际绘制`];
  });

  // 14 标记叠加 + 切换观察位置
  await step(13, async () => {
    $('#layer-markers').checked = true; state.layers.markers = true;
    gotoBookmark('bridgehead-split');
    await sleep(520);
    state.view.tilt = 1;
    $('#btn-tilt').textContent = '斜视标高：开'; $('#btn-tilt').setAttribute('aria-pressed', 'true');
    cameraAnim = null;
    renderer.render(state);
    await sleep(120);
    const ex03 = state.project.exitMarkers.find((m) => m.id === 'EX-03');
    const n = state.project.nodes.find((x) => x.id === ex03.nodeId);
    const sp = renderer.worldToScreen(n.x, n.y, n.z);
    const ok = sp.x > 0 && sp.x < renderer.w && sp.y > 0 && sp.y < renderer.h;
    return [ok, `出口标记叠在成图上；切换斜视观察位置后 EX-03 屏幕位 (${sp.x.toFixed(0)},${sp.y.toFixed(0)})，可核对分道/中心线/匝道空间关系`];
  });

  // 15 保存工程文件
  await step(14, async () => {
    const json = exportProject(true);
    const reparsed = parseProject(json);
    const ok = reparsed.roads.length === 8 && reparsed.exitMarkers.length === 6 && reparsed.mergeRecords.length === 1;
    return [ok, `工程文件已导出：schema=${reparsed.schema}，道路 ${reparsed.roads.length}、标记 ${reparsed.exitMarkers.length}、并线记录 ${reparsed.mergeRecords.length}`];
  });

  // 16 重开恢复 + 再取标记
  await step(15, async () => {
    selectRoad('E-MAIN', { silent: true });
    const rec = store.load();
    const reopened = parseProject(serializeProject(state.project));
    const restored = restoreSelection(reopened, rec);
    const markers = collectExitMarkers(reopened);
    const note = $('#status-restore');
    note.textContent = `↺ 重开已恢复所选记录 E-MAIN（走查模拟）· 再取出口标记 ${markers.length} 个`;
    renderMarkers();
    const ok = restored.ok && restored.road.id === 'E-MAIN' && markers.length === 6;
    return [ok, `新会话解析工程 → 恢复 ${restored.road?.id}（等级 ${restored.trace?.roadClass}、端点 ${restored.trace?.endpoints.map((e) => e.id).join('→')}）→ 再取标记 ${markers.length} 个`];
  });

  const passed = results.filter(Boolean).length;
  state.walkRunning = false;
  $('#btn-walkthrough').disabled = false;
  gotoBookmark('bridgehead-split');
  toast(`走查完成：${passed}/${WALK_STEPS.length} 拍通过`, passed === WALK_STEPS.length ? 'ok' : 'err');
}

/* ---------------- 联票公交换乘寻路（道路并线新用途） ---------------- */

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function fetchTransferDoc(kind) {
  const url = new URL(TRANSFER_URLS[kind], window.location.href).href;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} @ ${url}`);
  return parseTransferReference(await res.text());
}

const TRANSFER_ARTIFACTS = {
  paper: '../projects/transfers/paper/name-same-paper-sheet.svg',
  evidenceMd: '../projects/transfers/evidence/gate-connected.evidence.md',
  evidenceJson: '../projects/transfers/evidence/gate-connected.evidence.json',
  ticket: '../projects/transfers/tickets/redeemable-transfer-ticket.json',
  handoff: '../projects/transfers/handoff/handoff-replay.json',
  manifest: '../projects/transfers/MANIFEST.json',
};

function transferArtifactUrl(key) {
  return new URL(TRANSFER_ARTIFACTS[key], window.location.href).href;
}

function transferArtifactLinks(keys) {
  const labels = {
    paper: '纸图样张 SVG（站名相同 A）',
    evidenceMd: '闸口真连通依据 Markdown',
    evidenceJson: '依据 JSON（sha256）',
    ticket: '可兑现换乘券 JSON',
    handoff: '交接重放记录 JSON',
    manifest: '产物清单 MANIFEST',
  };
  return `<div class="transfer-artifact-links">${keys.map((k) =>
    `<a href="${escHtml(transferArtifactUrl(k))}" target="_blank" rel="noopener">${escHtml(labels[k])} ↗</a>`).join('')}</div>`;
}

function fitTransferCamera(doc) {
  const pts = [];
  for (const s of doc.stations || []) pts.push([s.x, s.y]);
  for (const g of doc.gates || []) pts.push([g.x, g.y]);
  for (const n of doc.walkNodes || []) pts.push([n.x, n.y]);
  if (!pts.length) return;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const box = {
    minX: Math.min(...xs) - 70, maxX: Math.max(...xs) + 70,
    minY: Math.min(...ys) - 70, maxY: Math.max(...ys) + 70,
  };
  cameraAnim = null;
  Object.assign(state.view, cameraForBBox(renderer.w, renderer.h, box, 0.92), { tilt: state.view.tilt || 0 });
}

function activateTransferDoc(doc) {
  const plan = planTransfers(doc);
  const report = reconcileSheetJoins(doc);
  state.transfer.doc = doc;
  state.transfer.kind = doc.kind || 'custom';
  state.transfer.plan = plan;
  state.transfer.sheetReport = report;
  state.transfer.sheetDemo = null;
  state.transfer.focusTicketId = plan.tickets[0]?.id || null;
  if (doc.kind === 'station-name-reference') state.transfer.nameDoc = doc;
  if (doc.kind === 'gate-topology-reference') state.transfer.gateDoc = doc;
  setMode('transfer');
  fitTransferCamera(doc);
  renderTransferBody();
  return plan;
}

async function loadTransferRef(kind) {
  if (state.transfer.loading) return;
  state.transfer.loading = true;
  const btn = $(kind === 'name' ? '#btn-transfer-name' : '#btn-transfer-gate');
  btn.disabled = true;
  try {
    const doc = await fetchTransferDoc(kind);
    const plan = activateTransferDoc(doc);
    if (kind === 'name') state.transfer.namePlan = plan;
    else state.transfer.gatePlan = plan;
    if (kind === 'name') {
      toast(`「站名相同」A 已载入：${plan.retrieval.nameGroupCount} 同名组把 ${plan.retrieval.allStationPairs} 对缩到 ${plan.retrieval.nameMatchedPairs}；${plan.retrieval.evaluatedCandidates} 候选、0 张可兑现券`);
    } else {
      const t = plan.tickets[0];
      toast(t
        ? `参照已替换为「闸口真连通」B：查到可兑现换乘券 ${t.couponNo}，兑现闸口 ${t.redeem.gateId}（${t.walkPath.lengthM}m 真连通链）`
        : '「闸口真连通」B 已载入，但仍无全门通过的券', t ? 'ok' : 'err');
    }
  } catch (err) {
    toast('参照载入失败：' + (err.message || err) + '；可改用「载入本地参照 JSON」', 'err');
  } finally {
    state.transfer.loading = false;
    btn.disabled = false;
  }
}

async function onTransferFileChosen(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const doc = parseTransferReference(await file.text());
    const plan = activateTransferDoc(doc);
    toast(`已载入本地参照 ${file.name}：${plan.tickets.length} 张可兑现券 / ${plan.evaluations.length} 条候选裁决`, plan.tickets.length ? 'ok' : '');
  } catch (err) {
    toast('换乘参照解析失败：' + err.message, 'err');
  }
  e.target.value = '';
}

function renderTransferBody() {
  const body = $('#transfer-body');
  const badge = $('#transfer-badge');
  const t = state.transfer;
  const doc = t.doc;
  if (!doc || !t.plan) {
    badge.textContent = '未载入参照';
    badge.classList.remove('live');
    body.innerHTML = `<p class="muted">联票换乘寻路尚未载入参照。推荐顺序：</p>
      <ol class="transfer-guide">
        <li>点左侧 <b>① 载入「站名相同」参照 A</b>，看按站名并点如何省检索、旧配对为何是走不到的换乘；</li>
        <li>点 <b>② 替换参照「闸口真连通」B</b>，从源件核对过的闸口/步行链重新裁决；</li>
        <li>点 <b>▶ 从画布重放交接</b>，查到 <b>LQ-CBQ-B12-BT1 @ G-CBQ-G-N</b> 即完成；</li>
        <li>点 <b>校对跨图幅接边</b> 体验调坐标→重开→检出偏差→回接修复。</li>
      </ol>`;
    return;
  }

  badge.textContent = doc.kind === 'gate-topology-reference' ? '闸口真连通 B'
    : doc.kind === 'station-name-reference' ? '站名相同 A' : '本地参照';
  badge.classList.add('live');
  const plan = t.plan;
  const r = plan.retrieval;
  const sheet = t.sheetReport || reconcileSheetJoins(doc);
  const cbqDead = plan.evaluations.find((e) => e.productId === 'JT-CBQ-B12-BT1' && e.outcome === 'NAME_SAME_DEAD_TRANSFER');
  const sheetDemo = t.sheetDemo;

  const ticketCards = plan.tickets.map((tk) => `
    <div class="ticket-coupon ${t.focusTicketId === tk.id ? 'active' : ''}"
         data-focus-ticket="${escHtml(tk.id)}" data-coupon="${escHtml(tk.couponNo)}" role="button" tabindex="0">
      <div class="tc-head">
        <span class="tc-no">${escHtml(tk.couponNo)}</span>
        <span class="tc-redeem">兑现闸口 ${escHtml(tk.redeem.gateId)}</span>
      </div>
      <div class="tc-product">${escHtml(tk.productName)}</div>
      <div class="tc-route">
        到达 ${escHtml(tk.arrival.gateId)}（${escHtml(tk.arrival.side)}/${escHtml(tk.arrival.direction)}）
        → 兑现 <b>${escHtml(tk.redeem.gateId)}</b>（${escHtml(tk.redeem.side)}/${escHtml(tk.redeem.direction)}）
      </div>
      <div class="tc-path">${tk.walkPath.nodeIds.map(escHtml).join(' → ')}<br/>边链 ${tk.walkPath.edgeIds.map(escHtml).join('、')} · 约 ${tk.walkPath.lengthM}m</div>
      <div class="gate-chips">${tk.adjudication.map((g) =>
        `<span class="gate ${g.pass ? '' : 'bad'}" title="${escHtml(g.detail)}">${escHtml(g.code)}${g.pass ? '✓' : '✗'}</span>`).join('')}</div>
      <div class="tc-foot">券 id ${escHtml(tk.id)} ｜ 有效期 ${tk.validMinutes} 分钟 ｜ 点击卡片在画布聚焦券链</div>
    </div>`).join('');

  const verdictCards = plan.evaluations.map((e) => `
    <div class="decision-item ${e.outcome === 'REDEEMABLE_TRANSFER' ? 'merges' : e.outcome === 'NAME_SAME_DEAD_TRANSFER' ? 'separate' : ''}">
      <h5>${escHtml(e.productId)} · ${escHtml(e.candidate.arrivalGateId || '按名候选')} → ${escHtml(e.candidate.redeemGateId || '—')}
        <span class="outcome-tag ${e.outcome}">${escHtml(e.outcome)}</span>
      </h5>
      <p>${escHtml(e.verdict)}</p>
      <div class="gate-chips">${e.gates.map((g) =>
        `<span class="gate ${g.pass ? '' : 'bad'}" title="${escHtml(g.detail)}">${escHtml(g.code)}${g.pass ? '✓' : '✗'}</span>`).join('')}</div>
    </div>`).join('');

  body.innerHTML = `
    <div class="transfer-source">
      <div class="ts-title">${escHtml(doc.title)}</div>
      <div class="ts-meta">${escHtml(doc.id)} ｜ ${escHtml(doc.kind)} ｜ ${escHtml(doc.version || '')}</div>
      <ul class="ts-sources">
        ${(doc.sources || []).map((s) => `<li><b>${escHtml(s.id)}</b> ${escHtml(s.label || '')} <code>${escHtml(s.path || '')}</code></li>`).join('')}
      </ul>
      ${doc.survey ? `<div class="ts-survey">调查 ${escHtml(doc.survey.surveyedAt || '')}：${escHtml(doc.survey.conclusion || '')}</div>` : ''}
      ${transferArtifactLinks(['paper', 'evidenceMd', 'evidenceJson', 'ticket', 'handoff', 'manifest'])}
    </div>

    <div class="transfer-stats">
      <div class="ts-stat"><b>${r.stationCount}</b><span>站点实例</span></div>
      <div class="ts-stat"><b>${r.nameGroupCount}</b><span>同名并点组</span></div>
      <div class="ts-stat"><b>${r.allStationPairs}→${r.nameMatchedPairs}</b><span>站点对</span></div>
      <div class="ts-stat"><b>${r.stationPairSavingsPct}%</b><span>检索量下降</span></div>
      <div class="ts-stat"><b>${r.evaluatedCandidates}</b><span>有限候选</span></div>
      <div class="ts-stat"><b>${r.gateCount}</b><span>闸口要素</span></div>
    </div>

    <div class="transfer-sheet">
      <div class="chain-title">跨图幅接边校对（容差 ${sheet.joins[0]?.toleranceM ?? 1.0}m）</div>
      ${sheet.joins.map((j) => `
        <div class="sheet-join ${j.ok ? 'ok' : 'bad'}">
          <span class="sj-dot">${j.ok ? '✓' : '✗'}</span>
          <div>
            <b>${escHtml(j.id)}</b> ${escHtml(j.name)}
            <div class="muted">A=${escHtml(j.a.featureId || '内联')}(${j.a.x},${j.a.y}) B=${escHtml(j.b.featureId || '内联')}(${j.b.x},${j.b.y})
              ｜平面 Δ=${j.deltaM}m ｜Δz=${j.zDeltaM}m${j.ok ? '' : ' ｜超出容差，需回接'}</div>
          </div>
        </div>`).join('')}
      ${sheetDemo && !sheetDemo.repaired ? '<button type="button" class="btn success" id="btn-sheet-repair" style="width:100%;margin-top:6px">按 canonical 基准重新对齐并修复接边</button>' : ''}
    </div>

    ${plan.tickets.length === 0 ? `
      <div class="transfer-dead">
        <div class="td-title">✗ 本参照签出 0 张可兑现换乘券（${plan.blocked.length} 条候选均被裁决门阻断）</div>
        ${cbqDead ? `<p>${escHtml(cbqDead.verdict)}</p>
          <div class="muted">旧配对依据：${escHtml(cbqDead.candidate.note || nameDocLegacyBasis(doc, cbqDead))}</div>` : ''}
        <p class="muted">纸图样张（留给验收人）：<a href="${escHtml(transferArtifactUrl('paper'))}" target="_blank" rel="noopener"><code>projects/transfers/paper/name-same-paper-sheet.svg</code> ↗</a></p>
      </div>` : `
      <div class="chain-title">可以兑现的换乘券（点击卡片在画布聚焦）</div>
      ${ticketCards}`}

    <div class="transfer-candidates">
      <div class="chain-title">有限候选 → 多门裁决矩阵（按来源只重算闸口范围）</div>
      ${verdictCards}
    </div>`;

  body.querySelectorAll('[data-focus-ticket]').forEach((card) => {
    const focus = () => {
      t.focusTicketId = card.dataset.focusTicket;
      renderTransferBody();
      gotoBookmark('transfer-cbq');
      toast(`画布聚焦券链 ${card.dataset.coupon}：绿色流动链为可步行路径，绿色脉冲为兑现闸口`);
    };
    card.addEventListener('click', focus);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); focus(); } });
  });
  const repairBtn = $('#btn-sheet-repair');
  if (repairBtn) repairBtn.addEventListener('click', runSheetRepairUi);
}

function nameDocLegacyBasis(doc, ev) {
  const product = (doc.ticketProducts || []).find((p) => p.id === ev.productId);
  return product?.legacyPair?.basis || '旧打印程序按同名站最近在册闸口配对，未校验入口方向与真实步行连通';
}

function renderTransferHandoffSteps(result) {
  const body = $('#transfer-handoff-body');
  body.innerHTML = result.steps.map((s, i) => `
    <div class="walk-step ${s.ok ? 'pass' : 'fail'}" data-hstep="${escHtml(s.id)}">
      <span class="ico">${s.ok ? '✓' : '✗'}</span>
      <div><b>${i + 1}. ${escHtml(s.title)}</b><span class="detail">${escHtml(s.detail)}</span></div>
    </div>`).join('') + (result.ticket ? `
      <div class="handoff-ticket">
        <div class="ht-title">【交接完成 · 可以兑现的换乘券】</div>
        <div><b>${escHtml(result.ticket.couponNo)}</b>（${escHtml(result.ticket.id)}）</div>
        <div>${escHtml(result.ticket.arrival.gateId)} → <b>${escHtml(result.ticket.redeem.gateId)}</b> ｜ ${result.ticket.walkPath.lengthM}m ｜ ${escHtml(result.ticket.walkPath.nodeIds.join(' → '))}</div>
        <div class="muted">依据留档：<a href="${escHtml(transferArtifactUrl('evidenceMd'))}" target="_blank" rel="noopener">gate-connected.evidence.md</a> / <a href="${escHtml(transferArtifactUrl('evidenceJson'))}" target="_blank" rel="noopener">.json</a>（EV-GATE-CONNECTED-20261207，含 sha256）｜ <a href="${escHtml(transferArtifactUrl('handoff'))}" target="_blank" rel="noopener">交接重放记录 ↗</a></div>
      </div>` : '');
}

async function runTransferHandoffUi() {
  const body = $('#transfer-handoff-body');
  body.innerHTML = '<div class="walk-step pending"><span class="ico">…</span><div>交接重放执行中（与 scripts/transfer-handoff.mjs 同一编排）…</div></div>';
  try {
    let nameDoc = state.transfer.nameDoc;
    let gateDoc = state.transfer.gateDoc;
    if (!nameDoc) nameDoc = await fetchTransferDoc('name');
    if (!gateDoc) gateDoc = await fetchTransferDoc('gate');
    const result = executeTransferHandoff({ nameDoc, gateDoc, sourceProject: state.project });
    state.transfer.handoff = result;
    state.transfer.nameDoc = nameDoc;
    state.transfer.gateDoc = gateDoc;
    state.transfer.namePlan = result.fullNamePlan;
    state.transfer.gatePlan = result.fullGatePlan;
    state.transfer.doc = gateDoc;
    state.transfer.kind = gateDoc.kind;
    state.transfer.plan = result.fullGatePlan;
    state.transfer.sheetReport = result.sheet.cleanReport;
    state.transfer.sheetDemo = null;
    state.transfer.focusTicketId = result.ticket?.id || null;
    setMode('transfer');
    renderTransferBody();
    renderTransferHandoffSteps(result);
    gotoBookmark('transfer-cbq');
    if (result.ok) {
      toast(`交接完成：查到可以兑现的换乘券 ${result.ticket.couponNo} @ ${result.ticket.redeem.gateId}，接边复校/修复通过`, 'ok');
    } else {
      const failed = result.steps.filter((s) => !s.ok).map((s) => s.id).join('、');
      toast(`交接未完成，失败节拍：${failed}`, 'err');
    }
  } catch (err) {
    body.innerHTML = `<div class="walk-step fail"><span class="ico">✗</span><div>交接重放异常：${escHtml(err.message || err)}</div></div>`;
    toast('交接重放异常：' + (err.message || err), 'err');
  }
}

async function runSheetCheckUi() {
  if (!state.transfer.doc) {
    await loadTransferRef('gate');
  }
  const doc = state.transfer.doc;
  const clean = reconcileSheetJoins(doc);
  const clone = JSON.parse(JSON.stringify(doc));
  const mutation = transposeFeatureCoordinate(clone, 'SF-BN-E');
  const reopened = parseTransferReference(JSON.stringify(clone)); // 模拟保存 → 重开画布
  const after = reconcileSheetJoins(reopened);
  state.transfer.sheetDemo = { clean, mutation, after, reopened, repaired: null };
  state.transfer.sheetReport = after; // 画布立即按检出结果染红接边
  renderTransferBody();
  const bad = after.joins.filter((j) => !j.ok);
  toast(bad.length
    ? `重开后重新校对接边：${mutation.featureId} 坐标 x/y 互换 ${JSON.stringify(mutation.before)}→${JSON.stringify(mutation.after)}；检出 ${bad.map((j) => `${j.id} Δ=${j.deltaM}m`).join('；')}`
    : '接边校对全部一致', bad.length ? 'err' : 'ok');
}

function runSheetRepairUi() {
  const demo = state.transfer.sheetDemo;
  if (!demo?.reopened) return;
  const repair = repairSheetJoins(demo.reopened);
  demo.repaired = repair.report;
  state.transfer.sheetReport = repair.report;
  renderTransferBody();
  const okCount = repair.report.joins.filter((j) => j.ok).length;
  toast(`制图编辑按接边基准 canonical 回接修复：${okCount}/${repair.report.joins.length} 幅跨图幅接边重新一致`, 'ok');
}

function handleTransferCanvasClick(sx, sy) {
  const hits = renderer.pickTransfer(sx, sy, state);
  if (!hits.length) return;
  const h = hits[0];
  const doc = state.transfer.doc;
  if (h.kind === 'gate') {
    const g = doc.gates.find((x) => x.id === h.id);
    if (!g) return;
    const tk = state.transfer.plan?.tickets?.find((t) => t.redeem.gateId === g.id || t.arrival.gateId === g.id);
    toast(`闸口 ${g.id}《${g.name || ''}》｜${g.side || '?'}侧 / 方向 ${g.direction || '?'} / z=${g.z ?? 0}｜联票核销=${g.ticketRedeem === true ? '是' : '否'}｜运营=${g.operational === false ? '关闭' : '运营'}${tk ? `｜属于券 ${tk.couponNo} 链（${tk.redeem.gateId === g.id ? '兑现闸口' : '到达闸口'}）` : ''}`);
  } else if (h.kind === 'station') {
    const s = doc.stations.find((x) => x.id === h.id);
    if (!s) return;
    toast(`同名站 ${s.name} ${s.id}｜${s.layer === 'elevated' ? '高架' : '地面'} z=${s.z ?? 0}｜线路 ${(s.routeIds || []).join('/')}｜来源 ${s.sourceRef || '台账'}`);
  } else {
    const n = doc.walkNodes.find((x) => x.id === h.id);
    if (n) toast(`步行锚点 ${n.id}《${n.name || '步行节点'}》(${n.x},${n.y},z=${n.z ?? 0})${n.sourceRef ? `｜来源 ${n.sourceRef}` : ''}`);
  }
}

init();
