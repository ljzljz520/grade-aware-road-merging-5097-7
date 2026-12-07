// 渲染器冒烟测试：用桩 Canvas2D 上下文跑遍所有图层/模式/视角与屏幕拾取，
// 确保浏览器实际渲染路径不存在运行时错误。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CartographyRenderer, cameraForBBox, BOOKMARKS } from '../web/render.js';
import { buildFinalProject } from '../src/core/scenario.js';
import { bboxOf } from '../src/core/geometry.js';
import { parseTransferReference, planTransfers } from '../src/core/transfer.js';

const here = dirname(fileURLToPath(import.meta.url));
const readTransfer = (name) => parseTransferReference(
  readFileSync(resolve(here, '..', 'projects/transfers/inputs', name), 'utf8'),
);

function makeGradient() { return { addColorStop() {} }; }

function makeCtx() {
  const ctx = {
    canvas: null,
    setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {},
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, arcTo() {}, ellipse() {},
    fill() {}, stroke() {},
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {}, setLineDash() {},
    createLinearGradient: makeGradient,
    measureText: () => ({ width: 42 }),
    fillText() {}, strokeText() {},
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  };
  return ctx;
}

function makeCanvas(ctx) {
  return {
    width: 1200, height: 800,
    getBoundingClientRect: () => ({ width: 1200, height: 800, left: 0, top: 0 }),
    getContext: () => ctx,
  };
}

test('渲染器在三种模式 × 俯视/斜视下均无异常，且屏幕坐标往返一致', () => {
  globalThis.window = { devicePixelRatio: 1 };
  const ctx = makeCtx();
  const canvas = makeCanvas(ctx);
  ctx.canvas = canvas;
  const renderer = new CartographyRenderer(canvas);
  assert.equal(renderer.w, 1200);
  assert.equal(renderer.h, 800);

  const s = buildFinalProject();
  const project = s.project;
  const box = bboxOf(project.roads.flatMap((r) => r.points));
  const view = { ...cameraForBBox(1200, 800, box, 0.92), tilt: 0 };
  const baseState = {
    project, view, mode: 'cartography',
    layers: { markers: true, centerlines: true, piers: true, transfers: true },
    selectedRoadId: 'E-MAIN', selectedMarkerId: 'EX-03', hoverRoadId: 'R-NW',
  };

  for (const mode of ['cartography', 'bus', 'maintenance']) {
    for (const tilt of [0, 1]) {
      const st = { ...baseState, mode, view: { ...view, tilt } };
      assert.doesNotThrow(() => renderer.render(st), `render ${mode} tilt=${tilt}`);
    }
  }

  // 关闭全部叠加层也不报错
  const stOff = { ...baseState, layers: { markers: false, centerlines: false, piers: false, transfers: false } };
  assert.doesNotThrow(() => renderer.render(stOff));

  // 坐标往返
  const p = renderer.worldToScreen(-120, 28, 7.6);
  const g = renderer.screenToGround(p.x, p.y);
  assert.ok(Math.abs(g.x - (-120)) < 1e-6);
  assert.ok(Math.abs(g.y - 28) < 1e-6);

  // 屏幕拾取：在 R-NW 控制点 [-176,28,z=5.6] 的投影位置应命中 R-NW
  const rp = renderer.worldToScreen(-176, 28, 5.6);
  const hits = renderer.pickScreen(rp.x, rp.y, { ...baseState, view: { ...view, tilt: 0 } });
  assert.ok(hits.some((h) => h.roadId === 'R-NW'), `应命中 R-NW，实际 ${hits.map((h) => h.roadId).join(',')}`);

  // 重叠点 (0,0,z=0) 的屏幕位置在俯视下应同时命中 E-MAIN 与 G-MAIN
  const op = renderer.worldToScreen(0, 0, 0);
  const ohits = renderer.pickScreen(op.x, op.y, { ...baseState, view: { ...view, tilt: 0 } });
  assert.ok(ohits.some((h) => h.roadId === 'E-MAIN'));
  assert.ok(ohits.some((h) => h.roadId === 'G-MAIN'));
});

test('书签相机参数覆盖全部引导定位点', () => {
  for (const name of ['full', 'overlap', 'ramp-separation', 'bridgehead-split', 'alt-ramp', 'bus-stair', 'transfer-cbq', 'maintenance-deck']) {
    const b = BOOKMARKS[name];
    assert.ok(b, `缺少书签 ${name}`);
    if (b.bbox) assert.ok(b.bbox.maxX > b.bbox.minX);
    else assert.ok(Number.isFinite(b.cx) && Number.isFinite(b.cy) && b.k > 0);
  }
});

test('换乘模式：A/B 参照在俯视/斜视下渲染无异常，pickTransfer 能命中兑现闸口', () => {
  globalThis.window = { devicePixelRatio: 1 };
  const ctx = makeCtx();
  const canvas = makeCanvas(ctx);
  ctx.canvas = canvas;
  const renderer = new CartographyRenderer(canvas);

  const project = buildFinalProject().project;
  const nameDoc = readTransfer('station-name-same.input.json');
  const gateDoc = readTransfer('gate-connected.input.json');
  const namePlan = planTransfers(nameDoc);
  const gatePlan = planTransfers(gateDoc);
  const view = { cx: 70, cy: -4, k: 2.5, tilt: 0 };

  // 未载入参照时的空态提示也不报错
  const emptyState = {
    project, view, mode: 'transfer',
    layers: { markers: true, centerlines: true, piers: true, transfers: true },
    transfer: { doc: null, plan: null },
  };
  assert.doesNotThrow(() => renderer.render(emptyState));

  // A：死换乘参照（含 name-inferred 红边与 ✕）
  const stateA = {
    project, view: { ...view, tilt: 0 }, mode: 'transfer',
    layers: { markers: true, centerlines: true, piers: true, transfers: true },
    transfer: { doc: nameDoc, plan: namePlan, sheetReport: null, focusTicketId: null },
  };
  assert.doesNotThrow(() => renderer.render(stateA), 'render transfer A top');
  assert.doesNotThrow(() => renderer.render({ ...stateA, view: { ...view, tilt: 1 } }), 'render transfer A tilt');

  // B：含唯一可兑现券与流动链
  const ticket = gatePlan.tickets[0];
  const stateB = {
    project, view: { ...view, tilt: 0 }, mode: 'transfer',
    layers: { markers: true, centerlines: true, piers: true, transfers: true },
    transfer: { doc: gateDoc, plan: gatePlan, sheetReport: null, focusTicketId: ticket.id, hoverPick: null },
  };
  assert.doesNotThrow(() => renderer.render(stateB), 'render transfer B top');
  assert.doesNotThrow(() => renderer.render({ ...stateB, view: { ...view, tilt: 1 } }), 'render transfer B tilt');

  // 回到俯视状态再做屏幕拾取
  renderer.render(stateB);
  // 拾取兑现闸 G-CBQ-G-N（世界 70,13.5,z=0）
  const rg = renderer.worldToScreen(70, 13.5, 0);
  const hits = renderer.pickTransfer(rg.x, rg.y, stateB);
  assert.ok(hits.some((h) => h.id === 'G-CBQ-G-N' && h.kind === 'gate'),
    `应命中兑现闸 G-CBQ-G-N，实际 ${hits.map((h) => h.id).join(',')}`);

  // 拾取高架到达闸 G-CBQ-E-N（70,6,z=9，俯视投影）
  const ag = renderer.worldToScreen(70, 6, 9);
  const ahits = renderer.pickTransfer(ag.x, ag.y, stateB);
  assert.ok(ahits.some((h) => h.id === 'G-CBQ-E-N' && h.kind === 'gate'),
    `应命中到达闸 G-CBQ-E-N，实际 ${ahits.map((h) => h.id).join(',')}`);

  // 斜视下坐标带标高，拾取仍命中
  const tilted = { ...stateB, view: { ...view, tilt: 1 } };
  renderer.render(tilted);
  const rgT = renderer.worldToScreen(70, 13.5, 0);
  const hitsT = renderer.pickTransfer(rgT.x, rgT.y, tilted);
  assert.ok(hitsT.some((h) => h.id === 'G-CBQ-G-N'));
});
