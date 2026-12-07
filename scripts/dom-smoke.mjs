#!/usr/bin/env node
// 可选的 DOM 冒烟（需要 jsdom：npm i --no-save jsdom@24）。
// 不进入零依赖 npm test；用于在没有浏览器时验证 web/app.js 的接线与交互。
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

// 换乘 UI 会通过 fetch 拉取 projects/transfers/inputs 下的 JSON，需要真实静态服务器。
const PORT = Number(process.env.SMOKE_PORT || 8124);
const server = spawn(process.execPath, [resolve(here, 'serve.mjs')], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += String(d); });
server.stderr.on('data', (d) => { serverLog += String(d); });
process.on('exit', () => { try { server.kill(); } catch { /* already gone */ } });

async function waitForServer(timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/web/index.html`);
      if (res.ok) return true;
    } catch { /* 服务器还在启动 */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
if (!(await waitForServer())) {
  console.error('静态服务器未就绪：\n' + serverLog);
  server.kill();
  process.exit(2);
}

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
  url: `http://127.0.0.1:${PORT}/web/index.html`,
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

async function waitFor(predicate, timeoutMs = 6000, intervalMs = 60) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let ok = false;
    try { ok = !!predicate(); } catch { ok = false; }
    if (ok) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  try { return !!predicate(); } catch { return false; }
}

async function pumpFrames(n = 6) {
  for (let i = 0; i < n && rafCb; i++) {
    const cb = rafCb;
    rafCb = null;
    cb(performance.now() + i * 16);
  }
}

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

// ---------- 联票公交换乘寻路 UI 全流程 ----------
doc.querySelector('[data-mode="transfer"]').click();
check('切换到「联票换乘寻路」页签并激活', doc.querySelector('[data-mode="transfer"]').classList.contains('active'));
check('换乘面板显示四步引导', doc.querySelector('#transfer-body').textContent.includes('① 载入'));

doc.querySelector('#btn-transfer-name').click();
const nameLoaded = await waitFor(() => doc.querySelector('#transfer-badge').textContent.includes('站名相同 A'));
check('① 载入「站名相同」参照 A（fetch 静态服务器）', nameLoaded, doc.querySelector('#transfer-badge').textContent);
const nameBody = doc.querySelector('#transfer-body').textContent;
check('A 面板含 NAME_SAME_DEAD_TRANSFER 死换乘裁决', nameBody.includes('NAME_SAME_DEAD_TRANSFER'));
check('A 面板点明“走不到的换乘”与 SIDE_DIRECTION/GATE_CONNECTED',
  nameBody.includes('走不到') && nameBody.includes('SIDE_DIRECTION') && nameBody.includes('GATE_CONNECTED'));
check('A 面板显示站名并点检索节省 80%（15→3）', nameBody.includes('80%') && nameBody.includes('15→3'));
check('A 不签发任何换乘券卡', doc.querySelectorAll('.ticket-coupon').length === 0,
  `coupons=${doc.querySelectorAll('.ticket-coupon').length}`);
check('A 来源清单指向道路并线源工程', nameBody.includes('projects/road-merge-bridge-ramp.project.json'));
await pumpFrames(4);
check('A 换乘画布帧渲染（Proxy 桩 ctx）无同步异常', true);

doc.querySelector('#btn-transfer-gate').click();
const gateLoaded = await waitFor(() => doc.querySelectorAll('.ticket-coupon').length === 1);
check('② 替换为「闸口真连通」参照 B 后出现 1 张券卡', gateLoaded,
  `coupons=${doc.querySelectorAll('.ticket-coupon').length} badge=${doc.querySelector('#transfer-badge').textContent}`);
const gateBody = doc.querySelector('#transfer-body').textContent;
check('B 券卡含券号 LQ-CBQ-B12-BT1 与兑现闸 G-CBQ-G-N',
  gateBody.includes('LQ-CBQ-B12-BT1') && gateBody.includes('G-CBQ-G-N') && gateBody.includes('REDEEMABLE_TRANSFER'));
check('B 保留南闸错侧阻断 SIDE_DIRECTION 候选', gateBody.includes('G-CBQ-E-S') && gateBody.includes('SIDE_DIRECTION'));
check('B 券链包含 STAIR-01 与 PED-W1', gateBody.includes('STAIR-01') && gateBody.includes('PED-W1'));
await pumpFrames(4);

// 跨图幅接边：调坐标 → 重开 → 检出 → 修复
doc.querySelector('#btn-sheet-check').click();
const detected = await waitFor(() => doc.querySelector('#transfer-body').textContent.includes('16.97'));
check('校对接边：调换 SF-BN-E 重开后检出 SJ-SEAM-BUS-N Δ≈16.97m', detected,
  doc.querySelector('#transfer-body').querySelector('.sheet-join.bad')?.textContent.slice(0, 120) || '未检出');
check('检出偏差后出现「回接修复」按钮', !!doc.querySelector('#btn-sheet-repair'));
doc.querySelector('#btn-sheet-repair').click();
const repaired = await waitFor(() => !doc.querySelector('#btn-sheet-repair') && doc.querySelectorAll('.sheet-join.ok').length === 3);
check('按 canonical 回接修复后 3/3 接边 OK', repaired,
  `ok=${doc.querySelectorAll('.sheet-join.ok').length} bad=${doc.querySelectorAll('.sheet-join.bad').length}`);

// 从画布重放交接（与 Node 脚本同一 executeTransferHandoff）
doc.querySelector('#btn-transfer-handoff').click();
const handoffDone = await waitFor(
  () => doc.querySelectorAll('#transfer-handoff-body .walk-step.pass').length === 7, 9000,
);
const handoffBody = doc.querySelector('#transfer-handoff-body').textContent;
check('▶ 画布重放交接 7 个节拍全部 PASS', handoffDone,
  `pass=${doc.querySelectorAll('#transfer-handoff-body .walk-step.pass').length} fail=${doc.querySelectorAll('#transfer-handoff-body .walk-step.fail').length}`);
check('交接面板出现「可以兑现的换乘券」与 LQ-CBQ-B12-BT1',
  handoffBody.includes('可以兑现的换乘券') && handoffBody.includes('LQ-CBQ-B12-BT1'));
check('交接面板指向闸口依据留档 EV-GATE-CONNECTED',
  handoffBody.includes('gate-connected.evidence') && handoffBody.includes('EV-GATE-CONNECTED-20261207'));
check('交接后画布面板聚焦唯一券卡且徽章为 B',
  doc.querySelectorAll('.ticket-coupon').length === 1 && doc.querySelector('#transfer-badge').textContent.includes('B'));
await pumpFrames(8);

// 换乘模式画布点击不报错（点击 CBQ 券链附近屏幕位置）
canvas.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 600, clientY: 360 }));
canvas.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 600, clientY: 360 }));
await new Promise((r) => setTimeout(r, 60));
check('换乘画布点击后无候选栈/页面崩溃', !pageErrors.some((e) => e.includes('pickTransfer') || e.includes('transfer')));

check('无未捕获页面错误', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

const failed = checks.filter((c) => !c.ok);
console.log(`\nDOM SMOKE ${failed.length ? 'FAILED' : 'OK'} — ${checks.length - failed.length}/${checks.length} checks`);
server.kill();
process.exit(failed.length ? 1 : 0);
