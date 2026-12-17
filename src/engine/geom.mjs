// Polygon toolkit on top of Clipper (integer coordinates, 1 unit = 1 µm).
import ClipperLib from '../vendor/clipper.mjs';
export const C = ClipperLib;
export const SC = 1000;
const PF = C.PolyFillType.pftNonZero, CT = C.ClipType, PT = C.PolyType;

function run(type, a, b, fill = PF) {
  const c = new C.Clipper(); if (a.length) c.AddPaths(a, PT.ptSubject, true); if (b && b.length) c.AddPaths(b, PT.ptClip, true);
  const o = []; c.Execute(type, o, fill, fill); return o;
}
export const union = (a, b = []) => (a.length || b.length) ? run(CT.ctUnion, a, b) : [];
export const inter = (a, b) => (a.length && b.length) ? run(CT.ctIntersection, a, b) : [];
export const diff = (a, b) => !a.length ? [] : !b.length ? a : run(CT.ctDifference, a, b);
export const unionEvenOdd = a => a.length ? run(CT.ctUnion, a, [], C.PolyFillType.pftEvenOdd) : [];
export function offset(a, d, join = C.JoinType.jtRound) {
  if (!a.length) return []; if (!d) return a;
  const o = [], co = new C.ClipperOffset(2, 10); co.AddPaths(a, join, C.EndType.etClosedPolygon); co.Execute(o, Math.round(d * SC)); return o;
}
export const opening = (a, r) => offset(offset(a, -r), r);
export const toC = pts => pts.map(([x, y]) => ({ X: Math.round(x * SC), Y: Math.round(y * SC) }));
export const toMM = path => path.map(q => [q.X / SC, q.Y / SC]);
export const rect = (x0, y0, x1, y1) => [toC([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])];
export const circle = (x, y, r, n = 24) => toC(Array.from({ length: n }, (_, i) => [x + r * Math.cos(i / n * Math.PI * 2), y + r * Math.sin(i / n * Math.PI * 2)]));
export const area = a => a.reduce((s, p) => s + C.Clipper.Area(p), 0) / SC / SC;
export const pathArea = p => C.Clipper.Area(p) / SC / SC;
export function bbox(a) { let x0 = 1e18, y0 = 1e18, x1 = -1e18, y1 = -1e18; for (const p of a) for (const q of p) { if (q.X < x0) x0 = q.X; if (q.X > x1) x1 = q.X; if (q.Y < y0) y0 = q.Y; if (q.Y > y1) y1 = q.Y; } return [x0 / SC, y0 / SC, x1 / SC, y1 / SC]; }
export const clean = (a, minArea) => a.filter(p => Math.abs(pathArea(p)) >= minArea);
export function inside(region, x, y) {
  const pt = { X: Math.round(x * SC), Y: Math.round(y * SC) }; let c = 0;
  for (const p of region) { const r = C.Clipper.PointInPolygon(pt, p); if (r === -1) return true; if (r) c += C.Clipper.Orientation(p) ? 1 : -1; }
  return c > 0;
}
export function rotate(a, ang) { const cs = Math.cos(ang), sn = Math.sin(ang); return a.map(p => p.map(q => ({ X: Math.round(q.X * cs - q.Y * sn), Y: Math.round(q.X * sn + q.Y * cs) }))); }
/** Clip open polylines (in µm) against a closed region; returns open paths. */
export function clipLines(lines, region) {
  if (!lines.length || !region.length) return [];
  const c = new C.Clipper(); for (const l of lines) c.AddPath(l, PT.ptSubject, false); c.AddPaths(region, PT.ptClip, true);
  const tree = new C.PolyTree(); c.Execute(CT.ctIntersection, tree, PF, PF); return C.Clipper.OpenPathsFromPolyTree(tree);
}
/** Separate a region into islands: [{outer, holes}] as path sets. */
export function islands(a) {
  if (!a.length) return [];
  const c = new C.Clipper(); c.AddPaths(a, PT.ptSubject, true); const tree = new C.PolyTree(); c.Execute(CT.ctUnion, tree, PF, PF);
  const out = []; const walk = node => { for (const ch of node.Childs()) { if (!ch.IsHole()) { out.push([ch.Contour(), ...ch.Childs().map(h => h.Contour())]); for (const h of ch.Childs()) walk(h); } } }; walk(tree); return out;
}
export const len = pts => { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; };
