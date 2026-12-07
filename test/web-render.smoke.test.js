// 渲染器冒烟测试：用桩 Canvas2D 上下文跑遍所有图层/模式/视角与屏幕拾取，
// 确保浏览器实际渲染路径不存在运行时错误。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CartographyRenderer, cameraForBBox, BOOKMARKS } from '../web/render.js';
import { buildFinalProject } from '../src/core/scenario.js';
import { bboxOf } from '../src/core/geometry.js';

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
  for (const name of ['full', 'overlap', 'ramp-separation', 'bridgehead-split', 'alt-ramp', 'bus-stair', 'maintenance-deck']) {
    const b = BOOKMARKS[name];
    assert.ok(b, `缺少书签 ${name}`);
    if (b.bbox) assert.ok(b.bbox.maxX > b.bbox.minX);
    else assert.ok(Number.isFinite(b.cx) && Number.isFinite(b.cy) && b.k > 0);
  }
});
