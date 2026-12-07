// 纯几何工具：坐标单位为米，世界坐标 x 向东、y 向北（渲染时再翻转屏幕 y）。

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const round6 = (v) => Math.round(v * 1e6) / 1e6;

export function dist(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

export function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += dist(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
  }
  return total;
}

export function segmentLength(a, b) {
  return dist(a[0], a[1], b[0], b[1]);
}

// 点到线段的最近点与距离
export function pointToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = clamp(t, 0, 1);
  const x = ax + dx * t;
  const y = ay + dy * t;
  return { distance: dist(px, py, x, y), x, y, t };
}

// 点到折线：返回最近点、所在段索引、段内参数、沿线里程
export function pointToPolyline(px, py, points) {
  let best = { distance: Infinity, x: 0, y: 0, segIndex: 0, t: 0, along: 0 };
  let along = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const segLen = segmentLength(a, b);
    const hit = pointToSegment(px, py, a[0], a[1], b[0], b[1]);
    if (hit.distance < best.distance) {
      best = { ...hit, segIndex: i, along: along + hit.t * segLen };
    }
    along += segLen;
  }
  return best;
}

function orient(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

// 两线段最近距离（含相交为 0）
export function segmentDistance(p1, p2, p3, p4) {
  const [ax, ay] = p1;
  const [bx, by] = p2;
  const [cx, cy] = p3;
  const [dx, dy] = p4;
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  if (o1 === 0 || o2 === 0 || o3 === 0 || o4 === 0 || (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0)) {
    if ((o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0)) return 0;
  }
  const candidates = [
    pointToSegment(ax, ay, cx, cy, dx, dy).distance,
    pointToSegment(bx, by, cx, cy, dx, dy).distance,
    pointToSegment(cx, cy, ax, ay, bx, by).distance,
    pointToSegment(dx, dy, ax, ay, bx, by).distance,
  ];
  return Math.min(...candidates);
}

// 两条折线的最小平面距离
export function polylineDistance(a, b) {
  let min = Infinity;
  for (let i = 0; i < a.length - 1; i++) {
    for (let j = 0; j < b.length - 1; j++) {
      const d = segmentDistance(a[i], a[i + 1], b[j], b[j + 1]);
      if (d < min) min = d;
    }
  }
  return min;
}

export function bboxOf(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

// 按弧长重采样为 n 个点（含首尾）
export function resamplePolyline(points, n) {
  if (points.length === 1) return Array.from({ length: n }, () => [...points[0]]);
  const total = polylineLength(points);
  if (total === 0) return Array.from({ length: n }, () => [...points[0]]);
  const out = [[...points[0]]];
  const step = total / (n - 1);
  let seg = 0;
  let segStart = 0;
  let target = step;
  while (out.length < n - 1) {
    while (seg < points.length - 1) {
      const a = points[seg];
      const b = points[seg + 1];
      const segLen = segmentLength(a, b);
      if (segStart + segLen >= target - 1e-9) {
        const t = (target - segStart) / segLen;
        out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t)]);
        break;
      }
      segStart += segLen;
      seg++;
    }
    target += step;
    if (seg >= points.length - 1) { out.push([...points[points.length - 1]]); break; }
  }
  out.push([...points[points.length - 1]]);
  return out.slice(0, n);
}

// 平均两条等长（或先重采样）折线，生成示意中心线
export function averagePolylines(a, b, n = 24) {
  const ra = a.length === b.length ? a : resamplePolyline(a, n);
  const rb = a.length === b.length ? b : resamplePolyline(b, n);
  return ra.map((p, i) => [round6((p[0] + rb[i][0]) / 2), round6((p[1] + rb[i][1]) / 2)]);
}

// 折线走向夹角（度），取首尾方向；反向也取最优
export function bearingDiffDeg(a, b) {
  const ang = (p, q) => Math.atan2(q[1] - p[1], q[0] - p[0]);
  const aa = ang(a[0], a[a.length - 1]);
  const bb = ang(b[0], b[b.length - 1]);
  const norm = (d) => Math.abs(((d + 180) % 360 + 360) % 360 - 180);
  return Math.min(norm((aa - bb) * 180 / Math.PI), norm((aa - (bb + Math.PI)) * 180 / Math.PI));
}

// 成对道路的贴近度指标：双向最近距离均值/最大值、对应采样间距、长度比、走向差
export function pairMetrics(a, b) {
  const n = 32;
  const ra = resamplePolyline(a, n);
  const rb = resamplePolyline(b, n);
  const gapsSame = ra.map((p, i) => dist(p[0], p[1], rb[i][0], rb[i][1]));
  const gapsRev = ra.map((p, i) => dist(p[0], p[1], rb[n - 1 - i][0], rb[n - 1 - i][1]));
  const useRev = mean(gapsRev) < mean(gapsSame);
  const gaps = useRev ? gapsRev : gapsSame;
  const nearestA = ra.map((p) => pointToPolyline(p[0], p[1], b).distance);
  const nearestB = rb.map((p) => pointToPolyline(p[0], p[1], a).distance);
  const nearest = [...nearestA, ...nearestB];
  const la = polylineLength(a);
  const lb = polylineLength(b);
  return {
    orientation: useRev ? 'reversed' : 'same',
    minGap: round6(polylineDistance(a, b)),
    maxCorrespondGap: round6(Math.max(...gaps)),
    meanCorrespondGap: round6(mean(gaps)),
    meanNearestGap: round6(mean(nearest)),
    maxNearestGap: round6(Math.max(...nearest)),
    lengthA: round6(la),
    lengthB: round6(lb),
    lengthRatio: round6(Math.min(la, lb) / Math.max(la, lb)),
    bearingDiffDeg: round6(bearingDiffDeg(a, b)),
  };
}

export function mean(arr) {
  return arr.reduce((s, v) => s + v, 0) / (arr.length || 1);
}

// 双线带状物的左右边线（斜接连接，尖角回退为斜角）
export function ribbonEdges(points, halfWidth) {
  const left = [];
  const right = [];
  const normals = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const len = segmentLength(a, b) || 1;
    normals.push([-(b[1] - a[1]) / len, (b[0] - a[0]) / len]); // 左法线
  }
  for (let i = 0; i < points.length; i++) {
    let nx, ny, scale = halfWidth;
    if (i === 0) {
      [nx, ny] = normals[0];
    } else if (i === points.length - 1) {
      [nx, ny] = normals[normals.length - 1];
    } else {
      const n0 = normals[i - 1];
      const n1 = normals[i];
      let mx = n0[0] + n1[0];
      let my = n0[1] + n1[1];
      const ml = Math.hypot(mx, my);
      if (ml < 1e-6) { [nx, ny] = n1; }
      else {
        mx /= ml; my /= ml;
        const dot = Math.max(0.25, mx * n1[0] + my * n1[1]);
        const miterLen = halfWidth / dot;
        if (miterLen > halfWidth * 4) { [nx, ny] = n1; } // 尖角回退
        else { [nx, ny] = [mx, my]; scale = miterLen; }
      }
    }
    const p = points[i];
    left.push([round6(p[0] + nx * scale), round6(p[1] + ny * scale)]);
    right.push([round6(p[0] - nx * scale), round6(p[1] - ny * scale)]);
  }
  return { left, right };
}

// 命中测试：点到道路双线带的距离（含半宽与拾取容差，米）
export function hitRoad(px, py, road, extraTolerance = 0) {
  const center = pointToPolyline(px, py, road.points);
  const half = (road.width || 8) / 2;
  return {
    hit: center.distance <= half + extraTolerance,
    distanceToCenter: round6(center.distance),
    halfWidth: half,
    projected: { x: center.x, y: center.y, segIndex: center.segIndex, along: round6(center.along) },
  };
}
