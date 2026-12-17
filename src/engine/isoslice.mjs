// IsoSlice toolpaths: round beads with gaps, each layer staggered half a pitch into the gaps below,
// in-plane and Z waves, skin-pipe hover, and micro-dovetail / mushroom-peg interlocks between filaments.
import { C, SC, union, inter, diff, offset, toC, rect, bbox, pathArea, toMM } from './geom.mjs';
import { lineFill } from './planar.mjs';

/** Parts of A's boundary touching B, resampled, with normals pointing out of A. */
function sharedRuns(A, B, tol = 0.05) {
  const cell = 1, grid = new Map(), key = (i, j) => i * 100003 + j;
  for (const p of B) for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], s = [a.X / SC, a.Y / SC, b.X / SC, b.Y / SC];
    for (let gx = Math.floor(Math.min(s[0], s[2]) / cell); gx <= Math.floor(Math.max(s[0], s[2]) / cell); gx++)
      for (let gy = Math.floor(Math.min(s[1], s[3]) / cell); gy <= Math.floor(Math.max(s[1], s[3]) / cell); gy++) { const k = key(gx, gy); (grid.get(k) || grid.set(k, []).get(k)).push(s); }
  }
  const near = (x, y) => { const gx = Math.floor(x / cell), gy = Math.floor(y / cell); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const l = grid.get(key(gx + i, gy + j)); if (!l) continue; for (const [x0, y0, x1, y1] of l) { const dx = x1 - x0, dy = y1 - y0, L = dx * dx + dy * dy; let t = L ? ((x - x0) * dx + (y - y0) * dy) / L : 0; t = Math.max(0, Math.min(1, t)); if (Math.hypot(x0 + t * dx - x, y0 + t * dy - y) < tol) return true; } } return false; };
  const runs = [];
  for (const p of A) {
    const S = [];
    for (let i = 0; i < p.length; i++) {
      const a = p[i], b = p[(i + 1) % p.length], x0 = a.X / SC, y0 = a.Y / SC, dx = b.X / SC - x0, dy = b.Y / SC - y0, L = Math.hypot(dx, dy); if (L < 1e-6) continue;
      const n = Math.max(1, Math.ceil(L / 0.2)), nx = dy / L, ny = -dx / L;
      for (let k = 0; k < n; k++) { const x = x0 + dx * k / n, y = y0 + dy * k / n; S.push({ x, y, nx, ny, f: near(x, y) }); }
    }
    if (!S.length) continue;
    const off = S.findIndex(s => !s.f); if (off < 0) { runs.push({ pts: S, closed: true }); continue; }
    const R = S.slice(off).concat(S.slice(0, off)); let cur = null;
    for (const s of R) { if (s.f) (cur || (cur = [])).push(s); else if (cur) { runs.push({ pts: cur }); cur = null; } }
    if (cur) runs.push({ pts: cur });
  }
  return runs.filter(r => r.pts.length > 3);
}
export function dovetails(A, B, k, c) {
  const P = c.dtPeriod, a = c.dtNeck, b = c.dtHead, D = c.dtDepth, e = 0.3, phase = (Math.floor(k / c.dtShift) % 2) * 0.5, teeth = [];
  for (const run of sharedRuns(A, B)) {
    const S = run.pts, cum = [0]; for (let i = 1; i < S.length; i++) cum.push(cum[i - 1] + Math.hypot(S[i].x - S[i - 1].x, S[i].y - S[i - 1].y));
    const L = cum[cum.length - 1]; if (L < b) continue;
    let dx = S[S.length - 1].x - S[0].x, dy = S[S.length - 1].y - S[0].y, dl = Math.hypot(dx, dy);
    if (dl < P) { dx = 1; dy = 0; dl = 1; } dx /= dl; dy /= dl; if (dx < -1e-6 || (Math.abs(dx) < 1e-6 && dy < 0)) { dx = -dx; dy = -dy; }
    const g = S.map(s => s.x * dx + s.y * dy), centers = [];
    for (let i = 0; i < S.length - 1; i++) { const lo = Math.min(g[i], g[i + 1]), hi = Math.max(g[i], g[i + 1]); if (hi - lo < 1e-9) continue; for (let m = Math.ceil(lo / P - 0.5 - phase); m <= Math.floor(hi / P - 0.5 - phase); m++) { const cg = (m + 0.5 + phase) * P; centers.push(cum[i] + (cg - g[i]) / (g[i + 1] - g[i]) * (cum[i + 1] - cum[i])); } }
    centers.sort((u, v) => u - v);
    const at = (s, d) => { let lo = 0, hi = cum.length - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid; } const t = cum[hi] > cum[lo] ? (s - cum[lo]) / (cum[hi] - cum[lo]) : 0, p = S[lo], q = S[hi]; return [p.x + (q.x - p.x) * t + p.nx * d, p.y + (q.y - p.y) * t + p.ny * d]; };
    let last = -1e9;
    for (const sc of centers) {
      if (sc - last < P * 0.9 || sc - b / 2 < 0 || sc + b / 2 > L) continue; last = sc;
      const poly = [], seg = (s0, d0, s1, d1, n) => { for (let i = 0; i < n; i++) poly.push(at(s0 + (s1 - s0) * i / n, d0 + (d1 - d0) * i / n)); };
      seg(sc - a / 2, -e, sc - b / 2, D, 4); seg(sc - b / 2, D, sc + b / 2, D, 6); seg(sc + b / 2, D, sc + a / 2, -e, 4); seg(sc + a / 2, -e, sc - a / 2, -e, 3);
      const cp = toC(poly); if (!C.Clipper.Orientation(cp)) cp.reverse(); teeth.push(cp);
    }
  }
  return teeth.length ? union(teeth) : [];
}
function squares(R, t, c) {
  const P = c.pegPeriod, s = P * (c.pegMax - (c.pegMax - c.pegMin) * t), [x0, y0, x1, y1] = bbox(R), o = [];
  for (let i = Math.floor(x0 / P) - 1; i <= Math.ceil(x1 / P); i++) for (let j = Math.floor(y0 / P) - 1; j <= Math.ceil(y1 / P); j++) { const cx = (i + .5) * P, cy = (j + .5) * P; o.push(rect(cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2)[0]); }
  return o;
}
function pegs(k, low, up, N, c) {
  const addLow = [], addUp = [], m = c.pegLayers; let used = [];
  for (let j = 1; j <= m && k + j < N; j++) { const R = diff(inter(low[k], up[k + j]), used); if (!R.length) continue; used = union(used, R); addUp.push(...inter(squares(R, (m - j + 0.5) / (2 * m), c), R)); }
  used = [];
  for (let j = 1; j <= m && k - j >= 0; j++) { const R = diff(inter(up[k], low[k - j]), used); if (!R.length) continue; used = union(used, R); addLow.push(...diff(R, squares(R, (m + j - 0.5) / (2 * m), c))); }
  return { addLow, addUp };
}
/**
 * Interlock all filament regions of one layer. regions[f][k] are raw per-filament slices (µm paths).
 * Pairs are processed in filament order; returns the modified per-filament regions for layer k.
 */
export function interlockLayer(regions, k, N, wb) {
  const F = regions.length, cur = regions.map(r => r[k]);
  const U = union(cur.flat());
  for (let a = 0; a < F; a++) for (let b = a + 1; b < F; b++) {
    let A = cur[a], B = cur[b]; const UAB = union(A, B);
    if (A.length && B.length) {
      const T = dovetails(A, B, k, wb); if (T.length) { A = inter(union(A, T), UAB); B = diff(UAB, A); }
      if (wb.ifaceStagger) { if (k % 2 === 0) { A = inter(offset(A, wb.p / 4), UAB); B = diff(UAB, A); } else { B = inter(offset(B, wb.p / 4), UAB); A = diff(UAB, B); } }
    }
    for (const [lo, hi] of [[a, b], [b, a]]) {
      const { addLow, addUp } = pegs(k, regions[lo], regions[hi], N, wb);
      if (!addLow.length && !addUp.length) continue;
      let L = lo === a ? A : B, H = lo === a ? B : A;
      L = inter(union(diff(L, union(addUp)), addLow), UAB); H = diff(UAB, L);
      if (lo === a) { A = L; B = H; } else { B = L; A = H; }
    }
    cur[a] = A; cur[b] = B;
  }
  return cur.map(r => inter(r, U));
}

/** Bead walls + bead fill for one region on layer k. Returns {walls:[{i,pts}], fill:[pts]} in mm (xy only). */
export function beadPaths(region, k, nWalls, wb) {
  const w = wb.beadWidth, p = wb.p, st = wb.staggerWalls ? (k % 2 ? p / 4 : -p / 4) : 0, walls = []; let last = null;
  for (let i = 0; i < nWalls; i++) {
    const ci = Math.max(w * 0.25, w / 2 + i * p + st), loops = offset(region, -ci).filter(q => Math.abs(pathArea(q)) > w * w * 0.6);
    if (!loops.length) break; walls.push({ i, paths: loops.map(q => { const m = toMM(q); m.push(m[0]); return m; }) }); last = ci;
  }
  const fillRegion = offset(region, -(last === null ? w / 2 : last + p));
  const th = (wb.ang0 + wb.angStep * Math.floor(k / wb.block)) * Math.PI / 180, shift = ((k % wb.block) % 2) * p / 2;
  const fill = lineFill(fillRegion, th, p, { shift, amp: wb.xyAmp, wl: wb.xyLen, connect: false });
  return { walls, fill };
}
/** Height field for the Z wave: nozzle height on layer k at (x,y). */
export function zField(wb, N) {
  const amp = k => wb.zAmp > 0 ? wb.zAmp * Math.max(0, Math.min(1, k / wb.zRamp, (N - 1 - k) / wb.zRamp)) : 0;
  const f = (x, y) => Math.sin(2 * Math.PI * x / wb.zLen) * Math.sin(2 * Math.PI * y / wb.zLen);
  return (k, x, y) => k < 0 ? 0 : (k + 1) * wb.h + amp(k) * f(x, y);
}
