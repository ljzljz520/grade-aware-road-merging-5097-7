// 「站名相同」纸图样张生成器：把 station-name-same 参照输入与裁决结果绘成可打印 SVG 纸图。
// 这是留给验收人的纸质/矢量样张：同一站名的高架/地面两点、按站名并点虚线、
// 被闸口一侧与连通裁决否决的旧配对，以及图幅接边框架与来源图签。

const W = 1680;
const H = 1188;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderNameSamePaperSheet({ doc, plan, generatedAt }) {
  const map = { x0: 64, y0: 70, w: 1552, h: 906 };
  const world = { minX: -380, maxX: 380, minY: -280, maxY: 280 };
  const s = Math.min(map.w / (world.maxX - world.minX), map.h / (world.maxY - world.minY));
  const plotW = (world.maxX - world.minX) * s;
  const plotH = (world.maxY - world.minY) * s;
  const ox = map.x0 + (map.w - plotW) / 2;
  const oy = map.y0 + (map.h - plotH) / 2;
  const X = (x) => ox + (x - world.minX) * s;
  const Y = (y) => oy + (world.maxY - y) * s;
  const L = [];
  const text = (x, y, str, opts = {}) => {
    const { size = 13, fill = '#1c2433', weight = 'normal', anchor = 'start', family = '"PingFang SC","Microsoft YaHei",sans-serif', italic = false } = opts;
    L.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}" font-family='${family}'${italic ? ' font-style="italic"' : ''}>${esc(str)}</text>`);
  };
  const line = (x1, y1, x2, y2, stroke, width = 1, dash = '') => {
    L.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${stroke}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ''} stroke-linecap="round"/>`);
  };
  const rect = (x, y, w, h, fill, stroke = 'none', sw = 1, rx = 0) => {
    L.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`);
  };
  const circle = (cx, cy, r, fill, stroke = 'none', sw = 1) => {
    L.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`);
  };
  const polyline = (pts, stroke, width = 2, dash = '', fill = 'none') => {
    const p = pts.map(([x, y]) => `${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(' ');
    L.push(`<polyline points="${p}" fill="${fill}" stroke="${stroke}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ''} stroke-linejoin="round" stroke-linecap="round"/>`);
  };

  // —— 纸张与图框 ——
  rect(0, 0, W, H, '#ffffff');
  rect(24, 24, W - 48, H - 48, '#ffffff', '#1c2433', 2.5);
  rect(40, 40, W - 80, H - 80, 'none', '#9aa7bd', 1);
  text(64, 72, '「站名相同」参照纸图样张 · 联票公交同名站并点底稿', { size: 27, weight: '700' });
  text(64, 98, '道路并线新用途：联票公交换乘寻路（按站名并点仅作有限候选归集，闸口真连通才签发换乘券）', { size: 14, fill: '#475569' });
  text(W - 64, 72, '图号 PAPER-NAME-SAME-CBQ-01', { size: 14, weight: '700', anchor: 'end', fill: '#0f3d7a' });
  text(W - 64, 96, `成图时间 ${generatedAt || ''}`, { size: 12, anchor: 'end', fill: '#6b7689', family: 'ui-monospace, monospace' });

  // —— 地图窗口与网格 ——
  rect(ox, oy, plotW, plotH, '#f7f9fc', '#c6d0e4', 1.2);
  for (let gx = -350; gx <= 350; gx += 50) line(X(gx), Y(world.minY), X(gx), Y(world.maxY), gx % 100 === 0 ? 'rgba(90,110,140,0.18)' : 'rgba(90,110,140,0.09)', 1);
  for (let gy = -250; gy <= 250; gy += 50) line(X(world.minX), Y(gy), X(world.maxX), Y(gy), gy % 100 === 0 ? 'rgba(90,110,140,0.18)' : 'rgba(90,110,140,0.09)', 1);

  // —— 跨图幅接边缝 x=0 ——
  line(X(0), Y(world.minY), X(0), Y(world.maxY), '#7b2cbf', 2.2, '10 7');
  text(X(0) - 10, oy + 18, 'SHEET-W 西图幅', { size: 12, fill: '#7b2cbf', weight: '700', anchor: 'end' });
  text(X(0) + 10, oy + 18, 'SHEET-E 东图幅 · 接边缝 x=0', { size: 12, fill: '#7b2cbf', weight: '700' });
  for (const j of doc.sheetJoins || []) {
    const ref = j.a?.featureId ? (doc.sheetFeatures || []).find((f) => f.id === j.a.featureId) : j.a;
    if (ref) {
      circle(X(ref.x), Y(ref.y), 5, '#7b2cbf', '#fff', 1.5);
      text(X(ref.x) + 9, Y(ref.y) - 9, `${j.id} 接边 Δ≤1m`, { size: 10.5, fill: '#7b2cbf', weight: '700' });
    }
  }

  // —— 道路走廊（源件几何）——
  polyline([[-360, 0], [-240, 0], [-200, 0], [0, 0], [160, 0], [360, 0]], '#2f3540', 9);
  polyline([[-360, 0], [-240, 0], [-200, 0], [0, 0], [160, 0], [360, 0]], '#2f6fed', 5);
  polyline([[-240, -260], [-240, -60], [-240, 0], [-240, 96], [-240, 260]], '#2f3540', 7);
  polyline([[-240, -260], [-240, -60], [-240, 0], [-240, 96], [-240, 260]], '#4f86f7', 3.5);
  polyline([[-200, 0], [-120, 0], [0, 0], [120, 0], [200, 0], [300, 0]], '#5a3a22', 8);
  polyline([[-200, 0], [-120, 0], [0, 0], [120, 0], [200, 0], [300, 0]], '#e08a1e', 4.5);
  text(X(-352), Y(0) + 22, '地面主干路 G-MAIN z=0（B12 东西走廊）', { size: 12, fill: '#1f56c4', weight: '600' });
  text(X(120), Y(0) - 12, '高架主线 E-MAIN z=9（BT1 高架快线，与地面投影重合）', { size: 12, fill: '#9a5b06', weight: '600' });
  text(X(-236), Y(250), '学府路 G-CROSS', { size: 11, fill: '#2b5cb8' });

  // —— 按站名并点连线 + 站点符号 ——
  const stationById = new Map((doc.stations || []).map((s) => [s.id, s]));
  for (const g of doc.nameGroups || []) {
    const ss = g.stationInstanceIds.map((id) => stationById.get(id)).filter(Boolean);
    if (ss.length >= 2) {
      for (let i = 0; i < ss.length - 1; i++) {
        polyline([[ss[i].x, ss[i].y], [ss[i + 1].x, ss[i + 1].y]], '#6b7689', 2, '3 5');
      }
      const mid = ss.reduce((acc, s) => ({ x: acc.x + s.x / ss.length, y: acc.y + s.y / ss.length }), { x: 0, y: 0 });
      text(X(mid.x) + 8, Y(mid.y) - 8, `按站名并点 ${g.name}（${g.id}）`, { size: 11.5, fill: '#41506b', weight: '600' });
    }
  }
  for (const s of doc.stations || []) {
    const px = X(s.x), py = Y(s.y);
    const elevated = s.layer === 'elevated';
    if (s.id === 'ST-CBQ-E' || s.id === 'ST-CBQ-G') {
      circle(px, py, 17, 'rgba(255,209,102,0.35)', '#b8860b', 2);
    }
    if (elevated) {
      rect(px - 9, py - 9, 18, 18, '#e08a1e', '#7c3c15', 1.5, 3);
      text(px, py + 4, '高', { size: 11, fill: '#fff', weight: '700', anchor: 'middle' });
    } else {
      rect(px - 10, py - 8, 20, 16, '#1d4ed8', '#0b2a8a', 1.5, 3);
      text(px, py + 4, '巴', { size: 10, fill: '#fff', weight: '700', anchor: 'middle' });
    }
    const label = `${s.id} ${s.name}·${elevated ? `高架 z=${s.z}` : `地面 z=${s.z}`}`;
    const ly = elevated ? py - 16 : py + 24;
    text(px + 12, ly, label, { size: 11.5, fill: '#1c2433', weight: s.id.startsWith('ST-CBQ') ? '700' : '400' });
  }

  // —— 旧按名配对的推断边（红虚线 + 否决戳记）——
  for (const e of (doc.gateLinks || []).filter((x) => x.verified === false)) {
    const pts = e.points || [];
    if (pts.length > 1) polyline(pts, '#e63946', 3.2, '9 6');
    const mid = pts[Math.floor(pts.length / 2)] || [0, 0];
    const mx = X(mid[0]), my = Y(mid[1]);
    circle(mx, my, 13, '#e63946', '#fff', 2);
    text(mx, my + 5, '✕', { size: 16, fill: '#fff', weight: '800', anchor: 'middle' });
    text(mx + 18, my - 10, `${e.id} 站名推断边（未实测）`, { size: 12, fill: '#9b1c2e', weight: '700' });
  }
  // 旧配对闸口
  for (const g of doc.gates || []) {
    const px = X(g.x), py = Y(g.y);
    circle(px, py, 7, g.role === 'redeem' ? '#1f9d6b' : '#e8833a', '#fff', 2);
    text(px + 10, py + 4, `${g.id}（${g.side}侧/${g.direction}）`, { size: 11, fill: '#33415c', weight: '600' });
  }

  // —— 裁决结论批注框（CBQ）——
  const bx = X(20), by = Y(96);
  const bw = 470, bh = 168;
  rect(bx, by, bw, bh, 'rgba(255,248,240,0.96)', '#e0a37e', 1.6, 8);
  text(bx + 14, by + 26, '中央桥旧按名打印裁决（本参照 A 的计划结果）', { size: 14, weight: '700', fill: '#9a4d1f' });
  const cbq = plan?.evaluations?.find((e) => e.productId === 'JT-CBQ-B12-BT1');
  const chip = (y, code, ok, detail) => {
    circle(bx + 22, y - 4, 9, ok ? '#1f9d6b' : '#e63946');
    text(bx + 22, y, ok ? '✓' : '✗', { size: 12, fill: '#fff', weight: '800', anchor: 'middle' });
    text(bx + 38, y, `${code} ${ok ? '通过' : '阻断'}`, { size: 12.5, weight: '700', fill: ok ? '#146c4c' : '#9b1c2e' });
    text(bx + 150, y, detail, { size: 11.5, fill: '#44506a' });
  };
  const gateOf = (code) => cbq?.gates?.find((g) => g.code === code);
  chip(by + 52, 'NAME_MATCH', gateOf('NAME_MATCH')?.pass, '站名归一一致（仅并点候选）');
  chip(by + 78, 'SIDE_DIRECTION', gateOf('SIDE_DIRECTION')?.pass, '南闸 E-S → 北兑闸 G-N，入口方向不符');
  chip(by + 104, 'GATE_CONNECTED', gateOf('GATE_CONNECTED')?.pass, '仅有 name-inferred 边，无真连通链');
  text(bx + 14, by + 140, `结论：${cbq?.outcome === 'NAME_SAME_DEAD_TRANSFER' ? 'NAME_SAME_DEAD_TRANSFER —— 不得打印为可兑现换乘券' : cbq?.outcome || '未裁决'}`, { size: 12.5, weight: '800', fill: '#9b1c2e' });
  text(bx + 14, by + 160, '处置：以「闸口真连通」参照 B 在制图画布替换参照后重算（见交接重放）。', { size: 11.5, fill: '#44506a' });

  // —— 图例 ——
  const lx = ox + plotW - 300, ly = oy + 14;
  rect(lx, ly, 286, 118, 'rgba(255,255,255,0.92)', '#c6d0e4', 1, 6);
  text(lx + 12, ly + 22, '图例', { size: 13, weight: '700' });
  rect(lx + 12, ly + 34, 14, 14, '#e08a1e', '#7c3c15', 1); text(lx + 34, ly + 46, '高架同名站（z=9）', { size: 11.5 });
  rect(lx + 12, ly + 56, 16, 12, '#1d4ed8', '#0b2a8a', 1); text(lx + 34, ly + 67, '地面同名站（z=0，B12）', { size: 11.5 });
  line(lx + 12, ly + 86, lx + 30, ly + 86, '#6b7689', 2, '3 5'); text(lx + 38, ly + 90, '按站名并点（省检索）', { size: 11.5 });
  line(lx + 12, ly + 106, lx + 30, ly + 106, '#e63946', 3, '9 6'); text(lx + 38, ly + 110, '站名推断/走不到的配对', { size: 11.5, fill: '#9b1c2e' });

  // —— 底部图签 ——
  const ty = 1000;
  rect(64, ty, W - 128, 140, '#f6f8fc', '#1c2433', 1.4);
  line(64, ty + 44, W - 64, ty + 44, '#1c2433', 1);
  line(560, ty, 560, ty + 140, '#9aa7bd', 1);
  line(1080, ty, 1080, ty + 140, '#9aa7bd', 1);
  text(80, ty + 28, '来源输入（有来源）', { size: 13, weight: '700', fill: '#0f3d7a' });
  text(80, ty + 66, 'projects/transfers/inputs/station-name-same.input.json', { size: 12.5, family: 'ui-monospace, monospace' });
  text(80, ty + 92, '源件：projects/road-merge-bridge-ramp.project.json', { size: 12.5, family: 'ui-monospace, monospace' });
  text(80, ty + 118, '源工厂：src/core/sample.js（BS-01/BS-02/BS-04、E-MAIN、步行链）', { size: 12, fill: '#475569' });
  text(576, ty + 28, '用途与验收路径', { size: 13, weight: '700', fill: '#0f3d7a' });
  text(576, ty + 62, '① 验收人从「闸口真连通」视角打开源件核对坐标/标高/步行链；', { size: 12 });
  text(576, ty + 88, '② 在制图画布切换「联票换乘」，以 gate-connected 参照替换本参照；', { size: 12 });
  text(576, ty + 114, '③ 从画布重放交接，查到可兑现换乘券 LQ-CBQ-B12-BT1@G-CBQ-G-N 为完成。', { size: 12, weight: '600', fill: '#146c4c' });
  text(1096, ty + 28, '图签', { size: 13, weight: '700', fill: '#0f3d7a' });
  text(1096, ty + 60, '制图：道路并线制图台（联票换乘扩展）', { size: 12 });
  text(1096, ty + 86, '核对：跨图幅接边 SJ-SEAM-* 容差 1.0m', { size: 12 });
  text(1096, ty + 112, '留档：纸图样张 / 交接依据 EV-GATE-CONNECTED', { size: 12, fill: '#475569' });

  // 比例尺
  const sbM = 50;
  const sbPx = sbM * s;
  const sbx = 64, sby = 980;
  line(sbx, sby, sbx + sbPx, sby, '#1f2937', 3);
  line(sbx, sby - 6, sbx, sby + 6, '#1f2937', 2);
  line(sbx + sbPx, sby - 6, sbx + sbPx, sby + 6, '#1f2937', 2);
  text(sbx, sby - 10, `比例尺：图上 ${sbM}m 走廊长度（示意尺度 ${s.toFixed(2)} px/m）`, { size: 11, fill: '#1f2937' });

  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="站名相同参照纸图样张">\n${L.join('\n')}\n</svg>\n`;
}
