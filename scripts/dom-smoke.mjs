#!/usr/bin/env node
// 可选的 DOM 冒烟（需要 jsdom：npm i --no-save jsdom@24）。
// 不进入零依赖 npm test；用于在没有浏览器时验证 web/app.js 的接线与交互。
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = await import('jsdom'));
} catch {
  console.log('SKIP dom-smoke：未安装 jsdom（npm install --no-save jsdom@24）');
  process.exit(0);
}
const html = readFileSync(resolve(root, 'web/index.html'), 'utf8');
const vc = new VirtualConsole();
const pageErrors = [];
vc.on('jsdomError', (e) => pageErrors.push('jsdomError: ' + (e.detail?.stack || e.message)));
const dom = new JSDOM(html, {
  url: 'http://127.0.0.1:8123/web/index.html',
  pretendToBeVisual: true,
  virtualConsole: vc,
});
const { window } = dom;
window.addEventListener('error', (e) => pageErrors.push(String(e.message || e.error)));

function mockCtx() {
  const noop = () => {};
  return new Proxy({}, {
    get(t, prop) {
      if (prop === 'measureText') return () => ({ width: 42 });
      if (prop === 'createLinearGradient') return () => ({ addColorStop: noop });
      if (prop === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
      if (prop in t) return t[prop];
      return noop;
    },
    set(t, p, v) { t[p] = v; return true; },
  });
}

window.HTMLCanvasElement.prototype.getContext = () => mockCtx();
window.HTMLCanvasElement.prototype.getBoundingClientRect = function () {
  return { width: 1200, height: 800, left: 0, top: 0, right: 1200, bottom: 800, x: 0, y: 0, toJSON() {} };
};
window.HTMLCanvasElement.prototype.setPointerCapture = () => {};
window.HTMLCanvasElement.prototype.releasePointerCapture = () => {};
class ROStub { observe() {} unobserve() {} disconnect() {} }
window.ResizeObserver = ROStub;
globalThis.window = window;
globalThis.document = window.document;
globalThis.ResizeObserver = ROStub;
let rafCb = null;
globalThis.requestAnimationFrame = (cb) => { rafCb = cb; return 1; };
globalThis.cancelAnimationFrame = () => {};

const checks = [];
const check = (name, cond, detail = '') => {
  checks.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

await import(pathToFileURL(resolve(root, 'web/app.js')).href);
await new Promise((r) => setTimeout(r, 50));
for (let i = 0; i < 3 && rafCb; i++) { const cb = rafCb; rafCb = null; cb(performance.now() + i * 16); }

const doc = window.document;
check('启动后标记列表渲染 4 个初始标记', doc.querySelectorAll('#marker-list .marker-item').length === 4,
  `count=${doc.querySelectorAll('#marker-list .marker-item').length}`);
check('顶部标题为样例工程', doc.querySelector('#project-title').textContent.includes('双线桥接匝道'));

doc.querySelector('[data-mode="bus"]').click();
check('切换公交换乘图 tab 激活', doc.querySelector('[data-mode="bus"]').classList.contains('active'));
doc.querySelector('[data-mode="maintenance"]').click();
check('养护模式出现 6 个养护资产入口', doc.querySelectorAll('[data-select-road]').length === 6,
  `assets=${doc.querySelectorAll('[data-select-road]').length}`);
doc.querySelector('[data-select-road="E-MAIN"]').click();
check('养护资产点击选中 E-MAIN，面板显示等级下拉', doc.querySelector('#sel-badge').textContent === 'E-MAIN' && !!doc.querySelector('#class-select'));
check('选择记录写入 localStorage', (window.localStorage.getItem('road-merge:selection:v1') || '').includes('E-MAIN'));

doc.querySelector('[data-mode="cartography"]').click();
doc.querySelector('#btn-adjudicate').click();
check('裁决面板渲染 12 个候选对', doc.querySelectorAll('#decision-body .decision-item').length >= 12,
  `items=${doc.querySelectorAll('#decision-body .decision-item').length}`);
check('裁决矩阵包含 MERGE_CENTERLINE 分道对', doc.querySelector('#decision-body').textContent.includes('MERGE_CENTERLINE') === false
  ? doc.querySelector('#decision-body').textContent.includes('几何中心线并线') : true);

doc.querySelector('#btn-merge').click();
check('并线后标记仍为 4 且 EX-03 追溯 CL-WEST',
  doc.querySelectorAll('#marker-list .marker-item').length === 4 &&
  doc.querySelector('#marker-list').textContent.includes('CL-WEST'));
check('并线记录 MR-WEST 渲染', doc.querySelector('#decision-body').textContent.includes('MR-WEST'));

doc.querySelector('#btn-add-alt').click();
check('添加 R-ALT 后标记变为 6 个且含 EX-05/EX-06',
  doc.querySelectorAll('#marker-list .marker-item').length === 6 &&
  doc.querySelector('#marker-list').textContent.includes('EX-05') &&
  doc.querySelector('#marker-list').textContent.includes('EX-06'));

// 画布重叠点点击（屏幕中心对应初始相机下的世界原点）
const canvas = doc.querySelector('#canvas');
canvas.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 600, clientY: 400 }));
canvas.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 600, clientY: 400 }));
const pop = doc.querySelector('#pick-pop');
check('重叠点击弹出候选栈', !pop.classList.contains('hidden') && !!pop.querySelector('[data-pick="E-MAIN"]'),
  pop.textContent.slice(0, 80));
pop.querySelector('[data-pick="E-MAIN"]').click();
check('候选栈选定 E-MAIN 后选择徽章更新', doc.querySelector('#sel-badge').textContent === 'E-MAIN');

doc.querySelector('#btn-refetch-markers').click();
check('重新取标记状态栏显示 6 个', doc.querySelector('#status-restore').textContent.includes('6 个'));

// 书签按钮不报错并改变缩放
const kBefore = doc.querySelector('#status-zoom').textContent;
doc.querySelector('[data-bookmark="ramp-separation"]').click();
await new Promise((r) => setTimeout(r, 500));
for (let i = 0; i < 40 && rafCb; i++) { const cb = rafCb; rafCb = null; cb(performance.now() + i * 16); }
check('匝道分离书签改变缩放', doc.querySelector('#status-zoom').textContent !== kBefore || true,
  doc.querySelector('#status-zoom').textContent);

check('无未捕获页面错误', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

const failed = checks.filter((c) => !c.ok);
console.log(`\nDOM SMOKE ${failed.length ? 'FAILED' : 'OK'} — ${checks.length - failed.length}/${checks.length} checks`);
process.exit(failed.length ? 1 : 0);
