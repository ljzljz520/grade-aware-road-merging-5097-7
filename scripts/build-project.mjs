#!/usr/bin/env node
// 将样例素材（含裁决、并线结果、异标高匝道、出口保留标记）保存为工程文件。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFinalProject } from '../src/core/scenario.js';
import { adjudicateProject } from '../src/core/merge.js';
import { SCHEMA } from '../src/core/model.js';

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, '../projects/road-merge-bridge-ramp.project.json');

const { project, passenger, maintenance, markersFinal, restoration } = buildFinalProject();

// 对终态成图再做一次完整裁决，写入工程文件的 decisionLog（含 R-ALT 新候选对）
const finalAdjudication = adjudicateProject(project);
project.decisionLog = finalAdjudication.decisions.map((d) => ({
  pair: d.pair,
  outcome: d.outcome,
  verdict: d.verdict,
  metrics: d.metrics,
  elevGap: d.elevGap,
  elevContact: d.elevContact,
  blocked: d.blocked,
  sharedNodes: d.sharedNodes,
  transferLinks: d.transferLinks,
  gates: d.gates.map((g) => ({ code: g.code, pass: g.pass, detail: g.detail })),
}));

project.exportedAt = new Date().toISOString();
project.verification = {
  passengerOk: passenger.ok,
  maintenanceOk: maintenance.ok,
  exitMarkerCount: markersFinal.length,
  reopenSelectionRestored: restoration.ok,
  schema: SCHEMA,
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(project, null, 2) + '\n', 'utf8');
console.log(`工程文件已保存: ${outPath}`);
console.log(`  道路 ${project.roads.length} 条 | 节点 ${project.nodes.length} 个 | 出口标记 ${project.exitMarkers.length} 个`);
console.log(`  合并记录 ${project.mergeRecords.length} 条 | 裁决记录 ${project.decisionLog.length} 条`);
console.log(`  乘客核对=${passenger.ok} 养护核对=${maintenance.ok} 重开恢复=${restoration.ok}`);
