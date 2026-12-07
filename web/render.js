// Canvas 2D 制图渲染器：世界坐标（米，x 东 y 北 z 高）→ 屏幕。
// 支持俯视/斜视标高、双线道路符号、桥墩、出口保留标记、公交步行网与养护图层，
// 并提供屏幕空间拾取（斜视下按带标高的投影折线命中）。

import { ribbonEdges, pointToPolyline, bboxOf, clamp } from '../src/core/geometry.js';
import { classInfo } from '../src/core/model.js';
import { buildNameGroups, reconcileSheetJoins } from '../src/core/transfer.js';

const DEG = Math.PI / 180;

export function cameraForBBox(w, h, bbox, pad = 0.86) {
  const spanX = Math.max(bbox.maxX - bbox.minX, 1);
  const spanY = Math.max(bbox.maxY - bbox.minY, 1);
  const k = Math.min((w * pad) / spanX, (h * pad) / spanY);
  return { cx: (bbox.minX + bbox.maxX) / 2, cy: (bbox.minY + bbox.maxY) / 2, k: clamp(k, 0.15, 12) };
}

export const BOOKMARKS = {
  full: { bbox: { minX: -380, maxX: 380, minY: -280, maxY: 280 } },
  overlap: { cx: 40, cy: 0, k: 1.7 },
  'ramp-separation': { cx: -178, cy: 38, k: 3.1 },
  'bridgehead-split': { cx: -268, cy: 0, k: 3.5 },
  'alt-ramp': { cx: -292, cy: 0, k: 4.4 },
  'bus-stair': { cx: 70, cy: -2, k: 3.0 },
  'transfer-cbq': { cx: 70, cy: -4, k: 2.5 },
  'maintenance-deck': { cx: 40, cy: 0, k: 1.7 },
};

export class CartographyRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = 0; this.h = 0;
    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.w = Math.max(320, rect.width);
    this.h = Math.max(240, rect.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  // tilt 0=俯视；1=斜视标高（倾角约 62°）
  angle() { return (this.state?.view?.tilt ?? 0) * 62 * DEG; }

  worldToScreen(x, y, z = 0) {
    const v = this.state.view;
    const a = this.angle();
    const sx = this.w / 2 + (x - v.cx) * v.k;
    const sy = this.h / 2 - ((y - v.cy) * Math.cos(a) - z * Math.sin(a)) * v.k;
    return { x: sx, y: sy };
  }

  screenToGround(sx, sy) {
    const v = this.state.view;
    const a = this.angle();
    const x = v.cx + (sx - this.w / 2) / v.k;
    const y = v.cy + (this.h / 2 - sy) / (v.k * Math.cos(a || 1e-6));
    return { x, y };
  }

  roadLevel(road, i) {
    if (road.levels && road.levels[i] != null) return road.levels[i];
    return road.elevation ?? 0;
  }

  roadScreenCenter(road) {
    return road.points.map((p, i) => this.worldToScreen(p[0], p[1], this.roadLevel(road, i)));
  }

  render(state) {
    this.state = state;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);
    this.drawBackground();
    this.drawGrid();

    const mode = state.mode;
    if (mode === 'bus') this.drawBusMap(state);
    else if (mode === 'transfer') this.drawTransferMap(state);
    else if (mode === 'maintenance') this.drawMaintenanceMap(state);
    else this.drawCartography(state);

    this.drawScaleBar();
    this.drawCompass();
  }

  drawBackground() {
    const ctx = this.ctx;
    const g = ctx.createLinearGradient(0, 0, 0, this.h);
    g.addColorStop(0, '#f4f6fa');
    g.addColorStop(1, '#e9edf4');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, this.w, this.h);
  }

  drawGrid() {
    const { view } = this.state;
    const ctx = this.ctx;
    const step = view.k > 2 ? 25 : 50;
    const tl = this.screenToGround(0, 0);
    const br = this.screenToGround(this.w, this.h);
    const minX = Math.floor(Math.min(tl.x, br.x) / step) * step;
    const maxX = Math.max(tl.x, br.x);
    const minY = Math.floor(Math.min(tl.y, br.y) / step) * step;
    const maxY = Math.max(tl.y, br.y);
    ctx.lineWidth = 1;
    ctx.font = '9px ui-monospace, monospace';
    for (let x = minX; x <= maxX; x += step) {
      const p1 = this.worldToScreen(x, minY, 0);
      const p2 = this.worldToScreen(x, maxY, 0);
      ctx.strokeStyle = x % 100 === 0 ? 'rgba(90,110,140,0.16)' : 'rgba(90,110,140,0.08)';
      ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
    }
    for (let y = minY; y <= maxY; y += step) {
      const p1 = this.worldToScreen(minX, y, 0);
      const p2 = this.worldToScreen(maxX, y, 0);
      ctx.strokeStyle = y % 100 === 0 ? 'rgba(90,110,140,0.16)' : 'rgba(90,110,140,0.08)';
      ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
    }
  }

  tracePath(screenPts) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(screenPts[0].x, screenPts[0].y);
    for (let i = 1; i < screenPts.length; i++) ctx.lineTo(screenPts[i].x, screenPts[i].y);
  }

  strokePath(screenPts, color, width, dash = []) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.setLineDash(dash);
    this.tracePath(screenPts); ctx.stroke();
    ctx.restore();
  }

  // 双线道路主体：深色 casing 宽带 + 等级色路面 + 两条边界线 + 中线
  drawDoubleLineRoad(road, opts = {}) {
    const ctx = this.ctx;
    const k = this.state.view.k;
    const screen = this.roadScreenCenter(road);
    const surfacePx = Math.max(3, road.width * k);
    const cls = classInfo(road.roadClass);
    const color = opts.color || cls.color;
    const alpha = opts.alpha ?? 1;

    if (opts.selected || opts.hover) {
      this.strokePath(screen, opts.selected ? 'rgba(255,196,0,0.55)' : 'rgba(255,255,255,0.8)',
        surfacePx + (opts.selected ? 16 : 10));
    }

    // 桥/匝道阴影与墩位
    if ((road.kind === 'deck' || road.kind === 'ramp') && this.state.layers.piers !== false) {
      this.drawPiers(road, screen);
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    // casing
    this.strokePath(screen, road.kind === 'ramp' ? '#5a3a22' : '#2f3540', surfacePx + 4.5);
    // 路面
    this.strokePath(screen, color, surfacePx);
    // 路面高光
    this.strokePath(screen, 'rgba(255,255,255,0.18)', Math.max(1, surfacePx * 0.45));
    ctx.restore();

    // 两条边界线（真正的“双线”）
    if (road.width > 0) {
      const edges = ribbonEdges(road.points, road.width / 2);
      const zAt = (i) => this.roadLevel(road, i);
      const left = edges.left.map((p, i) => this.worldToScreen(p[0], p[1], zAt(i)));
      const right = edges.right.map((p, i) => this.worldToScreen(p[0], p[1], zAt(i)));
      this.strokePath(left, 'rgba(18,22,30,0.9)', Math.max(1, Math.min(2.2, k * 0.9)));
      this.strokePath(right, 'rgba(18,22,30,0.9)', Math.max(1, Math.min(2.2, k * 0.9)));
      if (surfacePx > 10 && this.state.view.k > 0.7) {
        this.strokePath(screen, 'rgba(255,255,255,0.65)', 1, [7, 7]);
      }
    }

    if (opts.selected) {
      this.strokePath(screen, '#ffd166', 2, [10, 6]);
    }
    if (opts.label !== false) this.drawRoadLabel(road, screen, opts);
  }

  drawPiers(road, screen) {
    const ctx = this.ctx;
    const a = this.angle();
    const idx = road.piers || [];
    for (const i of idx) {
      const p = road.points[i];
      const z = this.roadLevel(road, i);
      const top = this.worldToScreen(p[0], p[1], z);
      const base = this.worldToScreen(p[0], p[1], 0);
      ctx.save();
      ctx.strokeStyle = 'rgba(70,80,95,0.75)';
      ctx.lineWidth = Math.max(1.5, this.state.view.k * 0.5);
      ctx.beginPath(); ctx.moveTo(top.x, top.y); ctx.lineTo(base.x, base.y); ctx.stroke();
      ctx.fillStyle = '#6b7484';
      ctx.beginPath(); ctx.arc(base.x, base.y, Math.max(2, this.state.view.k * 0.9), 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    void a; void screen;
  }

  drawRoadLabel(road, screen, opts = {}) {
    const ctx = this.ctx;
    const k = this.state.view.k;
    const selected = this.state.selectedRoadId === road.id;
    const show = selected || k > 0.85 || opts.forceLabel;
    if (!show) return;
    const anchor = screen[Math.floor(screen.length / 2)];
    const text = opts.labelText || `${road.name} · ${classInfo(road.roadClass).label}`;
    ctx.save();
    ctx.font = `${selected ? 'bold ' : ''}12px "PingFang SC","Microsoft YaHei",sans-serif`;
    const w = ctx.measureText(text).width;
    const lx = anchor.x + 10;
    const ly = anchor.y - 10;
    ctx.fillStyle = selected ? 'rgba(255,209,102,0.95)' : 'rgba(255,255,255,0.88)';
    ctx.strokeStyle = selected ? '#b8860b' : 'rgba(60,70,90,0.35)';
    ctx.lineWidth = 1;
    roundRect(ctx, lx - 5, ly - 12, w + 10, 18, 4); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#1c2433';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, lx, ly - 2);
    ctx.restore();
  }

  drawCartography(state) {
    const { project } = state;
    const ctx = this.ctx;
    const mergedSourceIds = new Set();
    for (const rec of project.mergeRecords || []) rec.sourceRoadIds.forEach((id) => mergedSourceIds.add(id));
    const showCL = state.layers.centerlines !== false;

    // 转接链（同投影不同标高的桥头过渡）
    if (state.layers.transfers !== false) this.drawTransferLinks(project);

    // 绘制顺序：地面→分道→交叉口路→匝道→高架桥面（高标高后画，重叠时在上方）
    const roads = [...project.roads].sort((a, b) => (a.elevation ?? 0) - (b.elevation ?? 0));
    for (const road of roads) {
      if (road.kind === 'centerline') {
        if (showCL) this.drawCenterline(road, state);
        continue;
      }
      const isMergedSource = mergedSourceIds.has(road.id) && showCL;
      this.drawDoubleLineRoad(road, {
        alpha: isMergedSource ? 0.28 : 1,
        selected: state.selectedRoadId === road.id,
        hover: state.hoverRoadId === road.id,
        label: isMergedSource ? false : undefined,
      });
      if (isMergedSource) this.drawMergedSourceTag(road);
    }

    this.drawJunctions(project);
    if (state.layers.markers !== false) this.drawExitMarkers(project, state);
  }

  drawMergedSourceTag(road) {
    const ctx = this.ctx;
    const screen = this.roadScreenCenter(road);
    const p = screen[0];
    ctx.save();
    ctx.font = '10px sans-serif';
    ctx.fillStyle = 'rgba(90,100,120,0.9)';
    ctx.fillText(`${road.id}（已并入中心线，记录保留）`, p.x + 6, p.y + 14);
    ctx.restore();
  }

  drawCenterline(road, state) {
    const ctx = this.ctx;
    const screen = this.roadScreenCenter(road);
    const selected = state.selectedRoadId === road.id;
    if (selected) this.strokePath(screen, 'rgba(255,196,0,0.5)', 14);
    this.strokePath(screen, '#ffffff', 8);
    this.strokePath(screen, classInfo('centerline').color, 4.5);
    this.strokePath(screen, 'rgba(255,255,255,0.9)', 1.4, [12, 8]);
    // 保留节点刻痕
    for (const nid of road.preservedNodeIds || []) {
      const n = state.project.nodes.find((x) => x.id === nid);
      if (!n) continue;
      const hit = pointToPolyline(n.x, n.y, road.points);
      const p = this.worldToScreen(hit.x, hit.y, 0);
      ctx.save();
      ctx.fillStyle = '#0f3d7a';
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
    }
    this.drawRoadLabel(road, screen, { forceLabel: true, labelText: `${road.name}（${road.mergedFrom?.join(' + ')}）` });
  }

  drawTransferLinks(project) {
    const ctx = this.ctx;
    for (const link of project.transferLinks || []) {
      const a = project.nodes.find((n) => n.id === link.a);
      const b = project.nodes.find((n) => n.id === link.b);
      if (!a || !b) continue;
      const pa = this.worldToScreen(a.x, a.y, a.z);
      const pb = this.worldToScreen(b.x, b.y, b.z);
      ctx.save();
      ctx.strokeStyle = 'rgba(155,61,222,0.85)';
      ctx.lineWidth = 2.5; ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.moveTo(pa.x, pa.y);
      // 平面同位点：画一个竖直(屏幕)转接符号
      ctx.lineTo(pb.x, pb.y); ctx.stroke();
      ctx.setLineDash([]);
      const mx = (pa.x + pb.x) / 2; const my = (pa.y + pb.y) / 2;
      ctx.fillStyle = '#7b2cbf';
      ctx.beginPath(); ctx.arc(mx, my, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 9px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('接', mx, my + 0.5);
      ctx.restore();
    }
  }

  drawJunctions(project) {
    const ctx = this.ctx;
    for (const n of project.nodes) {
      if (n.type === 'road-end') continue;
      const p = this.worldToScreen(n.x, n.y, n.z || 0);
      ctx.save();
      ctx.fillStyle = n.type === 'bridgehead' ? '#7b2cbf' : '#ffffff';
      ctx.strokeStyle = '#2b3140'; ctx.lineWidth = 1.6;
      if (n.type === 'exit') {
        ctx.translate(p.x, p.y); ctx.rotate(Math.PI / 4);
        ctx.fillRect(-3.2, -3.2, 6.4, 6.4); ctx.strokeRect(-3.2, -3.2, 6.4, 6.4);
      } else {
        ctx.beginPath(); ctx.arc(p.x, p.y, 3.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    }
  }

  drawExitMarkers(project, state) {
    const ctx = this.ctx;
    const clMap = new Map();
    for (const rec of project.mergeRecords || []) clMap.set(rec.centerlineRoadId, rec);
    for (const m of project.exitMarkers || []) {
      const n = project.nodes.find((x) => x.id === m.nodeId);
      if (!n) continue;
      const p = this.worldToScreen(n.x, n.y, n.z || 0);
      const selected = state.selectedMarkerId === m.id;
      // 并线后向中心线拉保留引线
      const owner = project.roads.find((r) => r.id === m.roadId);
      const rec = owner && (project.mergeRecords || []).find((r) => r.sourceRoadIds.includes(m.roadId));
      if (rec && state.layers.centerlines !== false) {
        const cl = project.roads.find((r) => r.id === rec.centerlineRoadId);
        if (cl) {
          const hit = pointToPolyline(n.x, n.y, cl.points);
          const q = this.worldToScreen(hit.x, hit.y, 0);
          ctx.save();
          ctx.strokeStyle = 'rgba(230,57,70,0.55)'; ctx.lineWidth = 1.4; ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
          ctx.restore();
        }
      }
      const color = m.kind === 'entrance' ? '#2a9d8f' : '#e63946';
      ctx.save();
      if (selected) {
        ctx.strokeStyle = 'rgba(255,209,102,0.9)'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(p.x, p.y, 13 + (Math.sin(performance.now() / 200) + 1) * 1.5, 0, Math.PI * 2); ctx.stroke();
      }
      // 图钉式保留标记（屏幕恒定尺寸，缩小地图仍可见）
      ctx.fillStyle = color; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.x, p.y - 2, 8.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(p.x - 4, p.y + 4); ctx.lineTo(p.x, p.y + 12); ctx.lineTo(p.x + 4, p.y + 4); ctx.closePath();
      ctx.fillStyle = color; ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(m.kind === 'entrance' ? '入' : '出', p.x, p.y - 2);
      // 标记编号标签
      const label = m.id;
      ctx.font = 'bold 10px ui-monospace, monospace';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(20,26,40,0.82)';
      roundRect(ctx, p.x + 10, p.y - 22, tw + 8, 15, 3); ctx.fill();
      ctx.fillStyle = '#ffd166'; ctx.textAlign = 'left';
      ctx.fillText(label, p.x + 14, p.y - 14.5);
      ctx.restore();
    }
  }

  drawBusMap(state) {
    const { project } = state;
    // 机动车道作浅色底图
    for (const road of project.roads) {
      if (road.kind === 'centerline') continue;
      this.drawDoubleLineRoad(road, { alpha: 0.35, label: false, selected: state.selectedRoadId === road.id });
    }
    const net = project.busNetwork;
    // 公交线
    for (const route of net.busRoutes) {
      const pts = route.stopIds.map((sid) => {
        const s = net.busStops.find((x) => x.id === sid);
        return this.worldToScreen(s.x, s.y, 0);
      });
      this.strokePath(pts, route.color, 4.5);
      this.strokePath(pts, 'rgba(255,255,255,0.6)', 1.2);
      const mid = pts[Math.floor(pts.length / 2)];
      this.drawScreenLabel(mid.x + 8, mid.y - 8, route.name, route.color);
    }
    // 步行网络
    for (const e of net.pedEdges) {
      const pts = e.points.map((p, i) => this.worldToScreen(p[0], p[1], e.levels?.[i] ?? 0));
      if (e.type === 'stair') {
        this.strokePath(pts, '#e8833a', 3.5);
        this.drawStepTicks(pts);
      } else if (e.type === 'overpass') {
        this.strokePath(pts, '#219ebc', 3.5, [10, 6]);
      } else {
        this.strokePath(pts, '#7c8aa0', 2.5);
      }
    }
    // 步行节点
    for (const n of net.pedNodes) {
      const p = this.worldToScreen(n.x, n.y, n.z || 0);
      this.ctx.save();
      this.ctx.fillStyle = n.id === 'P-METRO' ? '#6a4c93' : '#5b6b85';
      this.ctx.strokeStyle = '#fff'; this.ctx.lineWidth = 1.5;
      this.ctx.beginPath(); this.ctx.arc(p.x, p.y, 3, 0, Math.PI * 2); this.ctx.fill(); this.ctx.stroke();
      this.ctx.restore();
    }
    // 公交站
    for (const s of net.busStops) {
      const p = this.worldToScreen(s.x, s.y, 0);
      this.ctx.save();
      this.ctx.fillStyle = '#1d4ed8'; this.ctx.strokeStyle = '#fff'; this.ctx.lineWidth = 2;
      roundRect(this.ctx, p.x - 7, p.y - 7, 14, 14, 3); this.ctx.fill(); this.ctx.stroke();
      this.ctx.fillStyle = '#fff'; this.ctx.font = 'bold 9px sans-serif'; this.ctx.textAlign = 'center'; this.ctx.textBaseline = 'middle';
      this.ctx.fillText('巴', p.x, p.y + 0.5);
      this.drawScreenLabel(p.x + 9, p.y + 4, `${s.id} ${s.name}`, '#1d4ed8', true);
      this.ctx.restore();
    }
    // 跨层楼梯高亮注记
    const stair = net.pedEdges.find((e) => e.id === 'STAIR-01');
    if (stair) {
      const mid = stair.points[1];
      const p = this.worldToScreen(mid[0], mid[1], stair.levels[1]);
      this.drawScreenLabel(p.x + 10, p.y - 14, '跨层楼梯 STAIR-01（30级 0→5.4m）', '#c2410c', true);
    }
  }

  drawStepTicks(pts) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = 'rgba(120,60,10,0.8)'; ctx.lineWidth = 1;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ux = (b.x - a.x) / (len || 1), uy = (b.y - a.y) / (len || 1);
      for (let d = 6; d < len; d += 7) {
        const x = a.x + ux * d, y = a.y + uy * d;
        ctx.beginPath(); ctx.moveTo(x - uy * 3, y + ux * 3); ctx.lineTo(x + uy * 3, y - ux * 3); ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawTransferMap(state) {
    const ctx = this.ctx;
    const t = state.transfer || {};
    const doc = t.doc;

    // 道路并线源工程作为浅色底图（复用既有双线道路符号与渲染）
    if (state.project) {
      for (const road of state.project.roads) {
        if (road.kind === 'centerline') continue;
        this.drawDoubleLineRoad(road, { alpha: 0.2, label: false });
      }
    }

    if (!doc) {
      this.drawTransferEmptyHint();
      return;
    }

    const report = t.sheetReport || reconcileSheetJoins(doc);
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    const focusTicket = t.focusTicketId
      ? (t.plan?.tickets || []).find((x) => x.id === t.focusTicketId)
      : (t.plan?.tickets?.[0] || null);

    this.drawTransferSheets(doc);
    this.drawTransferNameGroups(doc, t.plan);
    this.drawTransferLinks(doc, focusTicket, now);
    this.drawTransferWalkNodes(doc, focusTicket);
    this.drawTransferGates(doc, t, focusTicket, now);
    this.drawTransferJoinMarks(report);
    this.drawTransferLegend(report);
    void ctx;
  }

  drawTransferEmptyHint() {
    const ctx = this.ctx;
    ctx.save();
    const w = 460, h = 132;
    const x = (this.w - w) / 2, y = (this.h - h) / 2;
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.strokeStyle = '#c6d0e4'; ctx.lineWidth = 1.5;
    roundRect(ctx, x, y, w, h, 12); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#0f3d7a'; ctx.font = 'bold 17px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('联票公交换乘寻路 · 道路并线的新用途', this.w / 2, y + 34);
    ctx.fillStyle = '#475569'; ctx.font = '13px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('① 载入「站名相同」参照 A：同名并点归集候选，旧配对判为走不到的换乘', this.w / 2, y + 68);
    ctx.fillText('② 替换为「闸口真连通」参照 B：侧别/方向/已核实步行链全过才出票', this.w / 2, y + 92);
    ctx.fillStyle = '#146c4c'; ctx.font = 'bold 12.5px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('或点击「▶ 从画布重放交接」一次跑通七个节拍并查到可兑现券', this.w / 2, y + 116);
    ctx.restore();
  }

  drawTransferSheets(doc) {
    const ctx = this.ctx;
    for (const sheet of doc.sheets || []) {
      const b = sheet.bbox;
      const c = [
        this.worldToScreen(b.minX, b.minY, 0), this.worldToScreen(b.maxX, b.minY, 0),
        this.worldToScreen(b.maxX, b.maxY, 0), this.worldToScreen(b.minX, b.maxY, 0),
      ];
      ctx.save();
      ctx.fillStyle = 'rgba(123,44,191,0.045)';
      ctx.strokeStyle = 'rgba(123,44,191,0.55)'; ctx.lineWidth = 1.4; ctx.setLineDash([8, 6]);
      ctx.beginPath(); ctx.moveTo(c[0].x, c[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(c[i].x, c[i].y);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.setLineDash([]);
      this.drawScreenLabel(c[0].x + 8, c[0].y + 14, `${sheet.id} ${sheet.name}`, '#7b2cbf', true);
      ctx.restore();
    }
    const seamTop = this.worldToScreen(0, (doc.sheets?.[0]?.bbox?.maxY) ?? 280, 0);
    const seamBottom = this.worldToScreen(0, (doc.sheets?.[0]?.bbox?.minY) ?? -280, 0);
    this.strokePath([seamTop, seamBottom], 'rgba(123,44,191,0.8)', 2, [10, 7]);
    this.drawScreenLabel(seamTop.x + 8, seamTop.y + 26, '跨图幅接边缝 x=0', '#7b2cbf', true);
  }

  drawTransferNameGroups(doc, plan) {
    const ctx = this.ctx;
    const groups = plan?.groups || buildNameGroups(doc);
    const byId = new Map((doc.stations || []).map((s) => [s.id, s]));
    ctx.save();
    for (const g of groups) {
      const ss = (g.stationInstanceIds || []).map((id) => byId.get(id)).filter(Boolean);
      for (let i = 0; i < ss.length - 1; i++) {
        const a = this.worldToScreen(ss[i].x, ss[i].y, ss[i].z ?? 0);
        const b = this.worldToScreen(ss[i + 1].x, ss[i + 1].y, ss[i + 1].z ?? 0);
        this.strokePath([a, b], 'rgba(65,80,107,0.75)', 2, [3, 5]);
      }
      if (ss.length >= 2) {
        const mid = {
          x: ss.reduce((a, s) => a + s.x / ss.length, 0),
          y: ss.reduce((a, s) => a + s.y / ss.length, 0),
        };
        const p = this.worldToScreen(mid.x, mid.y, 0);
        this.drawScreenLabel(p.x + 10, p.y - 10, `按站名并点 ${g.name}（${g.id}）`, '#41506b', true);
      }
    }
    ctx.restore();
  }

  drawTransferLinks(doc, focusTicket, now) {
    const ctx = this.ctx;
    const links = doc.gateLinks || [];
    const focusEdgeIds = new Set(focusTicket?.walkPath?.edgeIds || []);

    for (const e of links) {
      const pts = (e.points || []).map((p, i) => this.worldToScreen(p[0], p[1], e.levels?.[i] ?? 0));
      if (pts.length < 2) continue;
      if (e.verified === false) {
        this.strokePath(pts, '#e63946', 3.2, [9, 6]);
        const mid = pts[Math.floor(pts.length / 2)];
        ctx.save();
        ctx.fillStyle = '#e63946'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(mid.x, mid.y, 11, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('✕', mid.x, mid.y + 0.5);
        this.drawScreenLabel(mid.x + 16, mid.y - 10, `${e.id} 站名推断边·不计连通`, '#9b1c2e', true);
        ctx.restore();
        continue;
      }
      if (focusEdgeIds.has(e.id)) continue; // 胜出链最后叠加高亮
      if (e.type === 'stair') {
        this.strokePath(pts, '#e8833a', 3.2);
        this.drawStepTicks(pts);
        if (e.id === 'STAIR-01') {
          const m = pts[Math.min(1, pts.length - 1)];
          this.drawScreenLabel(m.x + 8, m.y - 12, 'STAIR-01 跨层楼梯 30级', '#c2410c', true);
        }
      } else if (e.type === 'overpass') {
        this.strokePath(pts, '#219ebc', 3.2, [10, 6]);
      } else {
        this.strokePath(pts, '#7c8aa0', 2.4);
      }
    }

    // 可兑现券步行链：绿色 casing + 流动虚线蚂蚁 + 方向箭头
    if (focusTicket?.walkPath?.edgeIds?.length) {
      const byId = new Map(links.map((e) => [e.id, e]));
      const wp = focusTicket.walkPath;
      const pathPts = [];
      wp.edgeIds.forEach((eid, i) => {
        const e = byId.get(eid);
        if (!e?.points?.length) return;
        let ep = e.points.map((p, j) => this.worldToScreen(p[0], p[1], e.levels?.[j] ?? 0));
        const fromId = wp.nodeIds[i];
        const toId = wp.nodeIds[i + 1];
        if (e.from !== fromId || e.to !== toId) ep = ep.reverse();
        if (pathPts.length) ep = ep.slice(1);
        pathPts.push(...ep);
      });
      if (pathPts.length >= 2) {
        this.strokePath(pathPts, 'rgba(15,81,50,0.95)', 8.5);
        this.strokePath(pathPts, '#16a34a', 4.2);
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.lineWidth = 2;
        ctx.setLineDash([10, 9]); ctx.lineDashOffset = -now / 35;
        this.tracePath(pathPts); ctx.stroke();
        ctx.restore();
        this.drawPathArrows(pathPts, '#0f5132');
        const mid = pathPts[Math.floor(pathPts.length / 2)];
        this.drawScreenLabel(mid.x + 10, mid.y + 16,
          `可兑现券链 ${focusTicket.couponNo} · ${wp.lengthM}m`, '#146c4c', true);
      }
    }
  }

  drawPathArrows(pts, color) {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = color;
    for (const frac of [0.28, 0.62, 0.9]) {
      const seg = this.pointAlongPolyline(pts, frac);
      if (!seg) continue;
      const { p, angle } = seg;
      const size = 7;
      ctx.beginPath();
      ctx.moveTo(p.x + Math.cos(angle) * size, p.y + Math.sin(angle) * size);
      ctx.lineTo(p.x + Math.cos(angle + 2.5) * size, p.y + Math.sin(angle + 2.5) * size);
      ctx.lineTo(p.x + Math.cos(angle - 2.5) * size, p.y + Math.sin(angle - 2.5) * size);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  pointAlongPolyline(pts, frac) {
    const lengths = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      lengths.push(l); total += l;
    }
    let target = total * frac;
    for (let i = 0; i < lengths.length; i++) {
      if (target <= lengths[i] || i === lengths.length - 1) {
        const a = pts[i], b = pts[i + 1];
        const t = lengths[i] ? target / lengths[i] : 0;
        return {
          p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t },
          angle: Math.atan2(b.y - a.y, b.x - a.x),
        };
      }
      target -= lengths[i];
    }
    return null;
  }

  drawTransferWalkNodes(doc, focusTicket) {
    const ctx = this.ctx;
    const onPath = new Set(focusTicket?.walkPath?.nodeIds || []);
    for (const n of doc.walkNodes || []) {
      const p = this.worldToScreen(n.x, n.y, n.z ?? 0);
      const hot = onPath.has(n.id);
      ctx.save();
      ctx.fillStyle = hot ? '#16a34a' : '#5b6b85';
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, hot ? 4.5 : 3, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.restore();
      this.drawScreenLabel(p.x + 6, p.y + 5, n.id, hot ? '#146c4c' : '#5b6b85', true);
    }
  }

  drawTransferGates(doc, t, focusTicket, now) {
    const ctx = this.ctx;
    for (const g of doc.gates || []) {
      const p = this.worldToScreen(g.x, g.y, g.z ?? 0);
      const isRedeem = focusTicket?.redeem?.gateId === g.id;
      const isArrival = focusTicket?.arrival?.gateId === g.id;
      if (t.hoverPick === g.id) {
        ctx.save(); ctx.strokeStyle = 'rgba(47,111,237,0.9)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(p.x, p.y, 13, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
      }
      if (isRedeem) {
        const r = 11 + (Math.sin(now / 220) + 1) * 2.2;
        ctx.save(); ctx.strokeStyle = 'rgba(31,157,107,0.85)'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
      }
      if (isArrival) {
        ctx.save(); ctx.strokeStyle = 'rgba(224,138,30,0.9)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(p.x, p.y, 12, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
      }
      const color = g.operational === false ? '#9aa3b2'
        : g.role === 'redeem' ? '#1f9d6b'
        : g.role === 'entry' ? '#2a9d8f'
        : g.role === 'exit' ? '#e8833a' : '#64748b';
      ctx.save();
      ctx.fillStyle = color; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(p.x, p.y, 8.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 10px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const glyph = g.role === 'redeem' ? '兑' : g.role === 'entry' ? '入' : g.role === 'exit' ? '出' : '闸';
      ctx.fillText(glyph, p.x, p.y + 0.5);
      ctx.restore();
      this.drawScreenLabel(p.x + 11, p.y - 11, `${g.id} ${g.side || '?'}侧/${g.direction || '?'}${g.ticketRedeem ? '·可核销' : ''}`, '#26314a', true);
    }
    // 站点符号（闸口之后画，确保同名站方块可见）
    for (const s of doc.stations || []) {
      const p = this.worldToScreen(s.x, s.y, s.z ?? 0);
      const cbq = s.name?.includes('中央桥');
      ctx.save();
      if (cbq) {
        ctx.strokeStyle = 'rgba(184,134,11,0.8)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(p.x, p.y, 16 + (Math.sin(now / 300) + 1) * 1.2, 0, Math.PI * 2); ctx.stroke();
      }
      if (s.layer === 'elevated') {
        ctx.fillStyle = '#e08a1e'; ctx.strokeStyle = '#7c3c15'; ctx.lineWidth = 1.5;
        roundRect(ctx, p.x - 9, p.y - 9, 18, 18, 3); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('高', p.x, p.y + 0.5);
      } else {
        ctx.fillStyle = '#1d4ed8'; ctx.strokeStyle = '#0b2a8a'; ctx.lineWidth = 1.5;
        roundRect(ctx, p.x - 10, p.y - 8, 20, 16, 3); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('巴', p.x, p.y + 0.5);
      }
      ctx.restore();
      this.drawScreenLabel(p.x + 13, p.y + (s.layer === 'elevated' ? -15 : 20),
        `${s.name} ${s.id} z=${s.z ?? 0}`, '#1c2433', true);
    }
  }

  drawTransferJoinMarks(report) {
    const ctx = this.ctx;
    for (const j of report.joins || []) {
      const a = this.worldToScreen(j.a.x, j.a.y, j.a.z ?? 0);
      const b = this.worldToScreen(j.b.x, j.b.y, j.b.z ?? 0);
      if (!j.ok) {
        this.strokePath([a, b], '#e63946', 2.4, [6, 5]);
        for (const p of [a, b]) {
          ctx.save(); ctx.fillStyle = '#e63946'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(p.x, p.y - 6); ctx.lineTo(p.x + 6, p.y); ctx.lineTo(p.x, p.y + 6); ctx.lineTo(p.x - 6, p.y);
          ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
        }
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        this.drawScreenLabel(mx + 10, my - 12, `接边偏差 ${j.id} Δ=${j.deltaM}m > ${j.toleranceM}m`, '#9b1c2e', true);
      } else {
        const c = j.canonical ? this.worldToScreen(j.canonical.x, j.canonical.y, j.canonical.z ?? 0) : a;
        ctx.save();
        ctx.fillStyle = '#7b2cbf'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(c.x, c.y, 5.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 9px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('接', c.x, c.y + 0.5);
        ctx.restore();
        this.drawScreenLabel(c.x + 9, c.y - 9, `${j.id} OK`, '#7b2cbf', true);
      }
    }
  }

  drawTransferLegend(report) {
    const ctx = this.ctx;
    const rows = [
      ['box', '#e08a1e', '高架同名站（z=9）'],
      ['box', '#1d4ed8', '地面同名站（z=0）'],
      ['dotline', '#6b7689', '按站名并点（省检索）'],
      ['line', '#7c8aa0', '已核实步行边'],
      ['line', '#e8833a', '跨层楼梯'],
      ['dash', '#219ebc', '人行天桥'],
      ['reddash', '#e63946', '站名推断 / 走不到的配对'],
      ['path', '#16a34a', '可兑现券步行链'],
      ['join', '#7b2cbf', '跨图幅接边 OK'],
      ['badjoin', '#e63946', '接边偏差 > 容差'],
    ];
    const w = 212, rowH = 16, h = 30 + rows.length * rowH + 14;
    const x = 12, y = 12;
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.strokeStyle = '#c6d0e4'; ctx.lineWidth = 1;
    roundRect(ctx, x, y, w, h, 8); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#0f3d7a'; ctx.font = 'bold 12px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText('联票换乘图例', x + 12, y + 15);
    rows.forEach(([kind, color, label], i) => {
      const ry = y + 32 + i * rowH;
      const sx = x + 14;
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2.5;
      if (kind === 'box') { roundRect(ctx, sx, ry - 5, 12, 10, 2); ctx.fill(); }
      else if (kind === 'dotline') { ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(sx, ry); ctx.lineTo(sx + 20, ry); ctx.stroke(); ctx.setLineDash([]); }
      else if (kind === 'dash') { ctx.setLineDash([7, 5]); ctx.beginPath(); ctx.moveTo(sx, ry); ctx.lineTo(sx + 20, ry); ctx.stroke(); ctx.setLineDash([]); }
      else if (kind === 'reddash') { ctx.setLineDash([6, 4]); ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(sx, ry); ctx.lineTo(sx + 20, ry); ctx.stroke(); ctx.setLineDash([]); }
      else if (kind === 'path') { ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(sx, ry); ctx.lineTo(sx + 20, ry); ctx.stroke(); }
      else if (kind === 'join') { ctx.beginPath(); ctx.arc(sx + 10, ry, 5, 0, Math.PI * 2); ctx.fill(); }
      else if (kind === 'badjoin') {
        ctx.beginPath(); ctx.moveTo(sx + 10, ry - 6); ctx.lineTo(sx + 16, ry); ctx.lineTo(sx + 10, ry + 6); ctx.lineTo(sx + 4, ry); ctx.closePath(); ctx.fill();
      } else { ctx.beginPath(); ctx.moveTo(sx, ry); ctx.lineTo(sx + 20, ry); ctx.stroke(); }
      ctx.fillStyle = '#33415c'; ctx.font = '10.5px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText(label, x + 40, ry + 0.5);
    });
    const bad = report?.joins?.some((j) => !j.ok);
    if (bad) {
      ctx.fillStyle = '#9b1c2e'; ctx.font = 'bold 11px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText('⚠ 存在未通过接边，请在右侧执行回接修复', x + 12, y + h - 10);
    }
    ctx.restore();
  }

  // 换乘模式屏幕拾取：闸口 / 同名站 / 步行锚点
  pickTransfer(sx, sy, state) {
    this.state = state;
    const doc = state.transfer?.doc;
    if (!doc) return [];
    const hits = [];
    const consider = (id, kind, x, y, z, radius) => {
      const p = this.worldToScreen(x ?? 0, y ?? 0, z ?? 0);
      const d = Math.hypot(sx - p.x, sy - p.y);
      if (d <= radius) hits.push({ id, kind, distancePx: Math.round(d * 10) / 10 });
    };
    for (const g of doc.gates || []) consider(g.id, 'gate', g.x, g.y, g.z ?? 0, 15);
    for (const s of doc.stations || []) consider(s.id, 'station', s.x, s.y, s.z ?? 0, 14);
    for (const n of doc.walkNodes || []) consider(n.id, 'walk', n.x, n.y, n.z ?? 0, 11);
    return hits.sort((a, b) => a.distancePx - b.distancePx);
  }

  drawMaintenanceMap(state) {
    const { project } = state;
    const roads = [...project.roads].filter((r) => r.kind !== 'centerline')
      .sort((a, b) => (a.elevation ?? 0) - (b.elevation ?? 0));
    for (const road of roads) {
      const isDeck = road.assetType === 'bridge-deck' || road.assetType === 'bridge-ramp';
      this.drawDoubleLineRoad(road, {
        color: isDeck ? (road.roadClass === 'ramp' ? '#d97b3f' : '#e08a1e') : '#8a94a6',
        selected: state.selectedRoadId === road.id,
        hover: state.hoverRoadId === road.id,
        label: false,
      });
      const screen = this.roadScreenCenter(road);
      const anchor = screen[Math.min(1, screen.length - 1)];
      this.drawScreenLabel(anchor.x + 8, anchor.y + (isDeck ? -16 : 12),
        `${road.maintainId}｜${road.assetType === 'bridge-deck' ? '桥面' : road.assetType === 'bridge-ramp' ? '桥接匝道' : '地面道路'}｜z=${road.elevation}m`,
        isDeck ? '#b45309' : '#475569', true);
    }
    this.drawJunctions(project);
  }

  drawScreenLabel(x, y, text, color, halo = false) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif';
    const w = ctx.measureText(text).width;
    if (halo) {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      roundRect(ctx, x - 4, y - 9, w + 8, 16, 3); ctx.fill();
    }
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  drawScaleBar() {
    const ctx = this.ctx;
    const k = this.state.view.k;
    const meters = k > 3 ? 20 : k > 1.2 ? 50 : 100;
    const px = meters * k;
    const x = 16, y = this.h - 22;
    ctx.save();
    ctx.strokeStyle = '#1f2937'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + px, y);
    ctx.moveTo(x, y - 5); ctx.lineTo(x, y + 5);
    ctx.moveTo(x + px, y - 5); ctx.lineTo(x + px, y + 5); ctx.stroke();
    ctx.font = '10px sans-serif'; ctx.fillStyle = '#1f2937'; ctx.textAlign = 'left';
    const denom = Math.round(3779.5 / k); // 96CSS dpi 下的屏幕比例尺分母
    ctx.fillText(`${meters} m ｜ 约 1:${denom}`, x, y - 8);
    ctx.restore();
  }

  drawCompass() {
    const ctx = this.ctx;
    const x = this.w - 30, y = 34;
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath(); ctx.arc(x, y, 16, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(60,70,90,0.4)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#d24b3a';
    ctx.beginPath(); ctx.moveTo(x, y - 11); ctx.lineTo(x - 4, y + 4); ctx.lineTo(x, y + 1); ctx.lineTo(x + 4, y + 4); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#1f2937'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('N', x, y - 18);
    ctx.restore();
  }

  // 屏幕空间拾取：对每条道路的带标高屏幕中线做距离判定，返回像素候选
  pickScreen(sx, sy, state) {
    this.state = state;
    const hits = [];
    for (const road of state.project.roads) {
      if (road.kind === 'centerline' && state.layers.centerlines === false) continue;
      const pts = this.roadScreenCenter(road);
      let best = Infinity;
      for (let i = 0; i < pts.length - 1; i++) {
        const d = pointToSegmentPx(sx, sy, pts[i], pts[i + 1]);
        if (d < best) best = d;
      }
      const halfPx = Math.max(5, (road.width || 6) * state.view.k / 2) + 7;
      if (best <= halfPx) {
        hits.push({ roadId: road.id, distancePx: Math.round(best * 10) / 10, halfPx: Math.round(halfPx) });
      }
    }
    return hits.sort((a, b) => a.distancePx - b.distancePx);
  }
}

function pointToSegmentPx(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((px - a.x) * dx + (py - a.y) * dy) / len2;
  t = clamp(t, 0, 1);
  const x = a.x + dx * t, y = a.y + dy * t;
  return Math.hypot(px - x, py - y);
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x + w, y, x, y, rr);
  ctx.closePath();
}

export { bboxOf };
