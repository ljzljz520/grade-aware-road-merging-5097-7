// 联票换乘交接重放：制图画布与 scripts/transfer-handoff.mjs 共用的纯编排。
// 节拍：两份有来源输入就位 → 「站名相同」参照只出死换乘 → 从「闸口真连通」视角核对源件
// → 借画布替换参照（复用站名并点组，按来源只重算闸口范围）→ 查到可兑现换乘券
// → 调换一处接边要素坐标、重开、重新校对跨图幅接边并回接修复。
// 只有查到「可以兑现的换乘券」且接边复校通过，handoff.ok 才为 true。

import { adjudicateProject } from './merge.js';
import {
  TRANSFER_SCHEMA, HANDOFF_SCHEMA, parseTransferReference, planTransfers, verifySourceReferences,
  reconcileSheetJoins, transposeFeatureCoordinate, repairSheetJoins, summarizePlan,
} from './transfer.js';

export function executeTransferHandoff({ nameDoc, gateDoc, sourceProject = null, roadReport = null } = {}) {
  const steps = [];
  const step = (id, title, ok, detail, data = null) => {
    steps.push({ id, title, ok: !!ok, detail, data });
    return steps[steps.length - 1];
  };

  // 1. 两份有来源的输入
  const nameParsed = safeParse(nameDoc);
  const gateParsed = safeParse(gateDoc);
  const inputsOk = nameParsed?.schema === TRANSFER_SCHEMA && gateParsed?.schema === TRANSFER_SCHEMA;
  step('INPUTS', '两份有来源的输入就位：「站名相同」+「闸口真连通」', inputsOk,
    inputsOk
      ? `A=${nameParsed.id}《${nameParsed.title}》来源 ${nameParsed.sources?.length || 0} 条；` +
        `B=${gateParsed.id}《${gateParsed.title}》来源 ${gateParsed.sources?.length || 0} 条；源件指向 projects/road-merge-bridge-ramp.project.json`
      : '参照输入缺失或 schema 不匹配');

  // 2. 「站名相同」参照：按站名并点 + 有限候选，结论必须是卖不出可兑现券
  const namePlan = nameParsed ? planTransfers(nameParsed) : null;
  const cbqNameEval = namePlan?.evaluations.find((e) => e.productId === 'JT-CBQ-B12-BT1') || null;
  const nameOnlyDead = !!namePlan && namePlan.tickets.length === 0 &&
    cbqNameEval?.outcome === 'NAME_SAME_DEAD_TRANSFER' &&
    cbqNameEval.blocked.includes('GATE_CONNECTED');
  step('NAME_ONLY', '载入「站名相同」参照：按站名并点省检索，旧配对判为走不到的换乘', nameOnlyDead,
    namePlan
      ? `站名组 ${namePlan.retrieval.nameGroupCount} 组（全量站点对 ${namePlan.retrieval.allStationPairs} → 同名配对 ${namePlan.retrieval.nameMatchedPairs}）；` +
        `有限候选 ${namePlan.retrieval.evaluatedCandidates} 个；可兑现券 ${namePlan.tickets.length} 张；` +
        `中央桥旧配对 ${cbqNameEval?.candidate.arrivalGateId}→${cbqNameEval?.candidate.redeemGateId} 阻断于 ${cbqNameEval?.blocked.join('、')}`
      : '站名参照无法规划');

  // 3. 验收人从「闸口真连通」视角核对源件（坐标/标高/步行链照录道路并线工程）
  let sourceChecks = null;
  if (gateParsed && sourceProject) {
    sourceChecks = verifySourceReferences(gateParsed, sourceProject);
    step('SOURCE_CHECK', '从「闸口真连通」视角核对源件（工程 JSON 的站点/步行/楼梯/桥面要素）', sourceChecks.ok,
      sourceChecks.checks.map((c) => `${c.ref}:${c.ok ? 'OK' : 'FAIL'}`).join('；') +
      (sourceChecks.ok ? `（${sourceChecks.checks.length} 项全部与源件一致）` : '；存在不一致，见 evidence'));
  } else {
    step('SOURCE_CHECK', '源件核对（未提供工程对象，画布内以当前工程为源件）', true, '跳过对象级核对');
  }

  // 3b. 复用道路并线现有实现的裁决先例：投影重合≠真合流，与“站名相同≠闸口连通”同构
  let roadPrecedent = null;
  try {
    const report = roadReport || (sourceProject ? adjudicateProject(sourceProject) : null);
    const eg = report?.decisions?.find((d) => d.pair.includes('E-MAIN') && d.pair.includes('G-MAIN'));
    roadPrecedent = eg ? { outcome: eg.outcome, blocked: eg.blocked, transferLinks: eg.transferLinks } : null;
    const precedentOk = eg?.outcome === 'TOPOLOGICAL_JUNCTION' && eg.blocked.includes('ELEVATION') &&
      eg.blocked.includes('CLASS') && eg.transferLinks.includes('TL-BH');
    step('ROAD_MERGE_PRECEDENT', '沿用道路并线裁决：E/G 投影重合但按标高/等级/转接链裁决为拓扑合流', !!precedentOk,
      eg ? `E-MAIN/G-MAIN => ${eg.outcome}，阻断门 ${eg.blocked.join('、')}，真转接 ${eg.transferLinks.join(',')}；` +
        '同名站并点沿用同一“近距候选→多门裁决→真连通才合并”的按来源缩小重做模式' : '未找到 E-MAIN/G-MAIN 裁决');
  } catch (err) {
    step('ROAD_MERGE_PRECEDENT', '道路并线先例核对异常', false, String(err.message || err));
  }

  // 4. 借制图画布替换参照：A（站名台账）→ B（闸口实测）；站名并点组复用，只重算闸口来源范围
  const gatePlan = gateParsed ? planTransfers(gateParsed) : null;
  const reusedGroupIds = namePlan?.groups.map((g) => g.id) || [];
  const replaceOk = !!gatePlan && gatePlan.kind === 'gate-topology-reference';
  step('REPLACE_REFERENCE', '在制图画布替换参照：站名相同 → 闸口真连通（按来源缩小重做范围）', replaceOk,
    `复用站名并点组 ${reusedGroupIds.length} 组（${reusedGroupIds.join('、')}）；` +
    `仅对闸口/闸口边/接边来源重算：候选 ${namePlan?.retrieval.evaluatedCandidates ?? '-'} → ${gatePlan?.retrieval.evaluatedCandidates ?? '-'} 个；` +
    `闸口 ${gatePlan?.retrieval.gateCount ?? 0} 个、裁决 ${gatePlan?.evaluations.length ?? 0} 条`);

  // 5. 查到「可以兑现的换乘券」才算完成
  const ticket = gatePlan?.tickets[0] || null;
  const ticketOk = !!ticket &&
    ticket.redeem.gateId === 'G-CBQ-G-N' &&
    ticket.arrival.gateId === 'G-CBQ-E-N' &&
    ticket.walkPath.nodeIds[0] === 'G-CBQ-E-N' &&
    ticket.walkPath.nodeIds.at(-1) === 'G-CBQ-G-N' &&
    ticket.walkPath.edgeIds.includes('STAIR-01') &&
    ticket.walkPath.edgeIds.includes('PED-W1') &&
    ticket.adjudication.every((g) => g.pass);
  step('REDEEMABLE_TICKET', '查到「可以兑现的换乘券」并确定兑现闸口', ticketOk,
    ticket
      ? `券号 ${ticket.couponNo}｜${ticket.productName}｜${ticket.stationName}｜` +
        `到达 ${ticket.arrival.gateId}（${ticket.arrival.side}侧/${ticket.arrival.direction}）→ ` +
        `兑现闸口 ${ticket.redeem.gateId}《${ticket.redeem.gateName}》（${ticket.redeem.side}侧/${ticket.redeem.direction}）｜` +
        `步行链 ${ticket.walkPath.nodeIds.join(' → ')}｜${ticket.walkPath.lengthM}m｜裁决门全过`
      : '闸口真连通参照下仍无全门通过的换乘券',
    ticket ? summarizePlan(gatePlan).tickets[0] : null);

  // 6. 调换一处要素坐标 → 重开（序列化再解析）→ 重新校对跨图幅接边 → 回接修复
  const cleanReport = gateParsed ? reconcileSheetJoins(gateParsed) : null;
  const mutatedDoc = gateParsed ? JSON.parse(JSON.stringify(gateParsed)) : null;
  const mutation = mutatedDoc ? transposeFeatureCoordinate(mutatedDoc, 'SF-BN-E') : null;
  let mutatedReport = null;
  let reopenedDoc = null;
  let repair = null;
  if (mutatedDoc) {
    // 模拟“保存 → 重开画布”：序列化后用参照解析器重新载入
    reopenedDoc = parseTransferReference(JSON.stringify(mutatedDoc));
    mutatedReport = reconcileSheetJoins(reopenedDoc);
    repair = repairSheetJoins(reopenedDoc);
  }
  const detected = !!mutatedReport?.joins.some((j) => j.id === 'SJ-SEAM-BUS-N' && !j.ok);
  const mutationDetail = mutation
    ? `要素 ${mutation.featureId} 坐标调换（x/y 互换）：${JSON.stringify(mutation.before)} → ${JSON.stringify(mutation.after)}`
    : '未找到接边要素 SF-BN-E';
  const sheetOk = !!cleanReport?.ok && detected && !!repair?.report.ok;
  step('SHEET_EDGE_RECHECK', '调换一处要素坐标并重开：制图编辑重新校对跨图幅接边', sheetOk,
    `${mutationDetail}；重开后检出 ${mutatedReport?.joins.filter((j) => !j.ok).map((j) => `${j.id} Δ=${j.deltaM}m`).join('、') || '无偏差'}；` +
    `按接边基准回接后 ${repair?.report.joins.filter((j) => j.ok).length}/${repair?.report.joins.length} 幅接边全部一致`);

  const ok = steps.every((s) => s.ok) && ticketOk;
  return {
    schema: HANDOFF_SCHEMA,
    ok,
    completedAt: new Date().toISOString(),
    steps,
    namePlan: namePlan ? summarizePlan(namePlan) : null,
    gatePlan: gatePlan ? summarizePlan(gatePlan) : null,
    fullNamePlan: namePlan,
    fullGatePlan: gatePlan,
    ticket,
    sourceChecks,
    roadPrecedent,
    sheet: {
      cleanReport,
      mutation,
      mutatedReport,
      repairReport: repair?.report || null,
      mutatedDoc,
    },
  };
}

function safeParse(doc) {
  if (!doc) return null;
  if (typeof doc === 'string') return parseTransferReference(doc);
  return doc;
}
