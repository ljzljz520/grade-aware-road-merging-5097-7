// 从命令行重放「制图画布 → 联票换乘交接」：与 web/app.js 调用同一个
// executeTransferHandoff（src/core/transfer-handoff.js），保证画布与 Node 脚本同一条逻辑。
// 产物：
//   projects/transfers/handoff/handoff-replay.json            六步交接完整记录
//   projects/transfers/sheet-check/gate-connected.coordinate-swapped.json  坐标调换并重开的参照
//   projects/transfers/sheet-check/sheet-edge-report.json      干净/突变/修复三轮接边校对报告
// 全部步骤通过且查到可兑现券时退出码 0，否则 1。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProject } from '../src/core/model.js';
import { executeTransferHandoff } from '../src/core/transfer-handoff.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const P = (rel) => resolve(ROOT, rel);
const writeJson = (rel, obj) => {
  mkdirSync(dirname(P(rel)), { recursive: true });
  writeFileSync(P(rel), JSON.stringify(obj, null, 2) + '\n', 'utf8');
};

const nameDoc = JSON.parse(readFileSync(P('projects/transfers/inputs/station-name-same.input.json'), 'utf8'));
const gateDoc = JSON.parse(readFileSync(P('projects/transfers/inputs/gate-connected.input.json'), 'utf8'));
const sourceProject = parseProject(readFileSync(P('projects/road-merge-bridge-ramp.project.json'), 'utf8'));

const result = executeTransferHandoff({ nameDoc, gateDoc, sourceProject });

console.log('════════════════════════════════════════════════════════');
console.log(' 联票公交换乘 · 制图画布交接重放（Node 同构入口）');
console.log('════════════════════════════════════════════════════════');
for (const s of result.steps) {
  console.log(`${s.ok ? 'PASS' : 'FAIL'}  [${s.id}] ${s.title}`);
  console.log(`       ${s.detail}`);
}
if (result.ticket) {
  const t = result.ticket;
  console.log('────────────────────────────────────────────────────────');
  console.log(` 可兑现换乘券：${t.couponNo}（${t.id}）`);
  console.log(`   ${t.arrival.gateId}(${t.arrival.side}/${t.arrival.direction}) → ` +
    `${t.redeem.gateId}(${t.redeem.side}/${t.redeem.direction}) @ ${t.walkPath.lengthM}m`);
  console.log(`   步行链：${t.walkPath.nodeIds.join(' → ')}`);
}
console.log('════════════════════════════════════════════════════════');
console.log(result.ok ? '交接完成：查到可以兑现的换乘券，跨图幅接边复校并修复通过。'
  : '交接未完成：存在失败步骤，见 projects/transfers/handoff/handoff-replay.json');

writeJson('projects/transfers/handoff/handoff-replay.json', result);
writeJson('projects/transfers/sheet-check/gate-connected.coordinate-swapped.json', result.sheet.mutatedDoc);
writeJson('projects/transfers/sheet-check/sheet-edge-report.json', {
  schema: 'sheet-edge-recheck/1',
  handoffCompletedAt: result.completedAt,
  clean: result.sheet.cleanReport,
  mutation: result.sheet.mutation,
  afterReopen: result.sheet.mutatedReport,
  repair: result.sheet.repairReport,
});

process.exit(result.ok ? 0 : 1);
