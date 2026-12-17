// Conventional (planar) toolpaths: walls, seams, solid/sparse infill patterns, bridges, ironing.
import { C, SC, offset, clipLines, rotate, bbox, toMM, inside, islands, pathArea } from './geom.mjs';

export const spacing = (w, h) => w - h * (1 - Math.PI / 4);           // centre distance of touching rounded-rectangle beads
export const beadArea = (w, h) => (w - h) * h + Math.PI * (h / 2) ** 2; // extrusion cross-section (mm²)

/** Parallel (optionally wavy) lines across a region, ordered and joined into zig-zags where the join stays inside. */
export function lineFill(region, angle, sp, opts = {}) {
  if (!region.length || sp <= 0) return [];
  const { shift = 0, amp = 0, wl = 4, connect = true, monotonic = false, zig = 0 } = opts;
  const R = rotate(region, -angle), [u0, v0, u1, v1] = bbox(R), step = amp > 0 || zig > 0 ? Math.min(wl / 16, 0.5) : (u1 - u0 + 4);
  const lines = [];
  const vAt = (u, j) => j * sp + shift + (amp > 0 ? amp * Math.sin(2 * Math.PI * u / wl) : 0) + (zig > 0 ? zig * (Math.abs(((u / wl) % 1 + 1) % 1 * 2 - 1) * 2 - 1) * (j % 2 ? -1 : 1) : 0);
  const j0 = Math.floor((v0 - amp - zig - shift) / sp) - 1, j1 = Math.ceil((v1 + amp + zig - shift) / sp) + 1;
  if (j1 - j0 > 20000) return [];
  for (let j = j0; j <= j1; j++) { const pts = []; for (let u = u0 - 2; u <= u1 + 2 + 1e-9; u += step) pts.push({ X: Math.round(u * SC), Y: Math.round(vAt(u, j) * SC) }); pts.j = j; lines.push(pts); }
  const segs = [];
  for (let p of clipLines(lines, R)) {
    if (p.length < 2) continue; if (p[0].X > p[p.length - 1].X) p = p.slice().reverse();
    const u = p[0].X / SC, row = Math.round((p[0].Y / SC - shift - (amp > 0 ? amp * Math.sin(2 * Math.PI * u / wl) : 0)) / sp);
    segs.push({ row, u: p[0].X, pts: p });
  }
  segs.sort((a, b) => a.row - b.row || a.u - b.u);
  const cs = Math.cos(angle), sn = Math.sin(angle), back = p => [p.X / SC * cs - p.Y / SC * sn, p.X / SC * sn + p.Y / SC * cs];
  // order: serpentine by rows; monotonic keeps one direction
  const out = []; let flip = false, prevRow = null, cur = null;
  const byRow = new Map(); for (const s of segs) (byRow.get(s.row) || byRow.set(s.row, []).get(s.row)).push(s);
  const rows = [...byRow.keys()].sort((a, b) => a - b);
  // Greedy: walk rows in order, within a row pick segments in sweep order; alternate direction unless monotonic.
  const used = new Set();
  for (const r of rows) {
    const list = byRow.get(r); const ord = flip && !monotonic ? list.slice().reverse() : list;
    for (const s of ord) {
      if (used.has(s)) continue; used.add(s);
      let pts = s.pts.map(back); if (flip && !monotonic) pts.reverse();
      if (cur && connect && !monotonic) {
        const a = cur[cur.length - 1], b = pts[0], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (d < sp * 2.6 && inside(region, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) { cur.push(...pts); continue; }
      }
      if (cur) out.push(cur); cur = pts;
    }
    if (prevRow !== r) flip = !flip; prevRow = r;
  }
  if (cur) out.push(cur);
  return out;
}

export function concentric(region, sp) {
  const out = []; let r = region, guard = 0;
  while (r.length && guard++ < 400) { for (const p of r) { const pts = toMM(p); pts.push(pts[0]); out.push(pts); } r = offset(r, -sp); }
  return out;
}

const FALLBACK = { lightning: 'rectilinear', adaptivecubic: 'cubic', supportcubic: 'cubic', quartercubic: 'cubic', '3dhoneycomb': 'honeycomb', crosshatch: 'grid', alignedrectilinear: 'line', hilbertcurve: 'rectilinear', archimedeanchords: 'concentric', octagramspiral: 'concentric', tpmsd: 'gyroid', tpmsfk: 'gyroid', crosszag: 'zig-zag', lockedzag: 'zig-zag' };
export const patternUsed = p => (FALLBACK[p] || p);

/** Sparse infill in the given pattern. Returns polylines (mm). */
export function sparseFill(region, pattern, density, w, z, k, base) {
  if (!region.length || density <= 0) return [];
  if (density >= 0.999) return lineFill(region, base + (k % 2 ? Math.PI / 2 : 0), w);
  const p = patternUsed(pattern), sp = w / density, a = base;
  switch (p) {
    case 'grid': return [...lineFill(region, a, sp * 2, { connect: false }), ...lineFill(region, a + Math.PI / 2, sp * 2, { connect: false })];
    case 'triangles': return [0, 1, 2].flatMap(i => lineFill(region, a + i * Math.PI / 3, sp * 3, { connect: false }));
    case 'cubic': { const s3 = sp * 3, sh = (z * Math.SQRT2) % s3; return [0, 1, 2].flatMap(i => lineFill(region, a + i * Math.PI / 3, s3, { shift: sh, connect: false })); }
    case 'gyroid': { // gyroid-like: wavy lines whose phase and direction drift with height
      const P = sp * 2, ph = 2 * Math.PI * z / P, sx = Math.sin(ph), cx = Math.cos(ph), dirY = Math.abs(sx) > Math.abs(cx);
      return lineFill(region, a + (dirY ? Math.PI / 2 : 0), P / 2, { amp: P / 4 * Math.abs(dirY ? cx : sx) + P * 0.05, wl: P * 2, shift: (z % P) * 0.25, connect: true });
    }
    case 'honeycomb': return lineFill(region, a + (k % 3) * Math.PI / 3, sp * 1.5, { zig: sp * 0.43, wl: sp * 3.46, connect: false });
    case 'concentric': return concentric(region, sp);
    case 'line': return lineFill(region, a, sp, { connect: false });
    case 'zig-zag': return lineFill(region, a + (k % 2 ? Math.PI / 2 : 0), sp);
    default: return lineFill(region, a + (k % 2 ? Math.PI / 2 : 0), sp); // rectilinear
  }
}

export function solidFill(region, pattern, w, k, base, monotonic = false) {
  if (!region.length) return [];
  if (/concentric/.test(pattern)) return concentric(region, w);
  return lineFill(region, base + (k % 2 ? Math.PI / 2 : 0), w, { monotonic: monotonic || /monotonic/.test(pattern) });
}

/** Bridge direction: the angle across which each island is narrowest. */
export function bridgeAngle(island) {
  let best = 0, bw = Infinity;
  for (let a = 0; a < 180; a += 10) {
    const r = a * Math.PI / 180, R = rotate(island, -r), [, v0, , v1] = bbox(R);
    if (v1 - v0 < bw) { bw = v1 - v0; best = r; }
  }
  return best + Math.PI / 2; // lines run across the short span
}

/** Walls of one region. Returns loops from outer (i=0) inward, plus the area left for infill. */
export function walls(region, n, wO, wI, h) {
  const loops = []; let c = wO / 2, last = null, lastW = wO;
  for (let i = 0; i < n; i++) {
    const w = i === 0 ? wO : wI; if (i > 0) c += (spacing(lastW, h) + spacing(w, h)) / 2;
    const ring = offset(region, -c).filter(p => Math.abs(pathArea(p)) > w * w * 0.25);
    if (!ring.length) break;
    loops.push({ i, w, paths: ring.map(p => { const m = toMM(p); m.push(m[0]); return m; }) }); last = c; lastW = w;
  }
  const edge = last === null ? 0 : last + lastW / 2;
  return { loops, inner: last === null ? region : offset(region, -edge) };
}

/** Choose a loop's start point. */
export function seamStart(pts, mode, prev, cur) {
  const n = pts.length - 1; if (n < 3) return 0;
  const corner = i => { const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n]; const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1]; const cr = ux * vy - uy * vx, d = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1; return -cr / d; }; // >0: concave for CCW loops
  let best = 0, bs = Infinity;
  for (let i = 0; i < n; i++) {
    const [x, y] = pts[i]; let s;
    if (mode === 'back') s = -y * 10 - Math.max(0, corner(i)) * 2;
    else if (mode === 'random') s = Math.random();
    else { const ref = mode === 'nearest' ? cur : prev || cur; s = ref ? Math.hypot(x - ref[0], y - ref[1]) - Math.max(0, corner(i)) * 1.5 : -y; }
    if (s < bs) { bs = s; best = i; }
  }
  return best;
}
export const rotateLoop = (pts, i) => { const n = pts.length - 1, o = []; for (let k = 0; k <= n; k++) o.push(pts[(i + k) % n]); return o; };
export { islands, inside, C };
