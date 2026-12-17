// Mesh import (STL, OBJ, 3MF), transforms and plane slicing.
// A mesh is a Float32Array with 9 floats (three xyz vertices) per triangle.
import { unzipSync } from '../vendor/fflate.mjs';
import { toC, unionEvenOdd } from './geom.mjs';

const td = new TextDecoder();
export function parseSTL(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length >= 84) { const n = dv.getUint32(80, true); if (84 + n * 50 === u8.length) { const t = new Float32Array(n * 9); for (let i = 0; i < n; i++) { const o = 84 + i * 50 + 12; for (let j = 0; j < 9; j++) t[i * 9 + j] = dv.getFloat32(o + j * 4, true); } return t; } }
  const txt = td.decode(u8), out = [], re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g; let m;
  while ((m = re.exec(txt))) out.push(+m[1], +m[2], +m[3]);
  if (!out.length || out.length % 9) throw new Error('Not a readable STL file');
  return Float32Array.from(out);
}
export function parseOBJ(buf) {
  const txt = typeof buf === 'string' ? buf : td.decode(buf), V = [], out = [];
  for (const line of txt.split('\n')) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'v') V.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'f') { const idx = p.slice(1).map(s => { const i = parseInt(s.split('/')[0], 10); return i < 0 ? V.length + i : i - 1; }); for (let k = 1; k < idx.length - 1; k++) for (const i of [idx[0], idx[k], idx[k + 1]]) out.push(...V[i]); }
  }
  if (!out.length) throw new Error('OBJ has no faces');
  return Float32Array.from(out);
}
const attr = (s, k) => { const m = new RegExp(`\\b${k}="([^"]*)"`).exec(s); return m ? m[1] : null; };
const mat = s => { if (!s) return null; const v = s.trim().split(/\s+/).map(Number); return [v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9], v[10], v[11]]; };
const mul = (a, b) => !a ? b : !b ? a : [ // 3MF row-major 3x4 affine, applied as p' = p·M
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  a[9] * b[0] + a[10] * b[3] + a[11] * b[6] + b[9], a[9] * b[1] + a[10] * b[4] + a[11] * b[7] + b[10], a[9] * b[2] + a[10] * b[5] + a[11] * b[8] + b[11]];
const apply = (t, M) => { if (!M) return t; const o = new Float32Array(t.length); for (let i = 0; i < t.length; i += 3) { const x = t[i], y = t[i + 1], z = t[i + 2]; o[i] = x * M[0] + y * M[3] + z * M[6] + M[9]; o[i + 1] = x * M[1] + y * M[4] + z * M[7] + M[10]; o[i + 2] = x * M[2] + y * M[5] + z * M[8] + M[11]; } return o; };
/** 3MF (incl. Bambu/Orca projects with components): returns [{name, tris}] per build item. */
export function parse3MF(buf) {
  const files = unzipSync(buf instanceof Uint8Array ? buf : new Uint8Array(buf)), models = {};
  for (const [name, data] of Object.entries(files)) if (/\.model$/i.test(name)) models['/' + name.replace(/^\//, '')] = td.decode(data);
  const objects = {};
  for (const [path, xml] of Object.entries(models)) {
    for (const m of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
      const id = attr(m[1], 'id'), body = m[2], key = path + '#' + id, o = { name: attr(m[1], 'name') || 'object ' + id, tris: null, comps: [] };
      const vs = body.indexOf('<vertices'), ts = body.indexOf('<triangles');
      if (vs >= 0) {
        const V = []; for (const v of body.slice(vs, ts).matchAll(/<vertex\b[^>]*?x="([^"]+)"[^>]*?y="([^"]+)"[^>]*?z="([^"]+)"/g)) V.push(+v[1], +v[2], +v[3]);
        const T = []; for (const t of body.slice(ts).matchAll(/<triangle\b[^>]*?v1="(\d+)"[^>]*?v2="(\d+)"[^>]*?v3="(\d+)"/g)) for (const i of [t[1], t[2], t[3]]) T.push(V[i * 3], V[i * 3 + 1], V[i * 3 + 2]);
        o.tris = Float32Array.from(T);
      }
      for (const c of body.matchAll(/<component\b([^>]*)\/?>/g)) o.comps.push({ ref: (attr(c[1], 'p:path') || path) + '#' + attr(c[1], 'objectid'), M: mat(attr(c[1], 'transform')) });
      objects[key] = o;
    }
  }
  const flat = (key, M, depth = 0) => { const o = objects[key]; if (!o || depth > 8) return []; const parts = o.tris ? [apply(o.tris, M)] : []; for (const c of o.comps) parts.push(...flat(c.ref, mul(c.M, M), depth + 1)); return parts; };
  const root = models['/3D/3dmodel.model'] || Object.values(models)[0], out = [];
  for (const it of root.matchAll(/<item\b([^>]*)\/?>/g)) {
    const key = '/3D/3dmodel.model#' + attr(it[1], 'objectid'), parts = flat(key, mat(attr(it[1], 'transform')));
    if (parts.length) out.push({ name: objects[key]?.name || 'object', tris: concat(...parts) });
  }
  if (!out.length) throw new Error('3MF has no printable objects');
  return out;
}
export function concat(...ts) { const o = new Float32Array(ts.reduce((s, t) => s + t.length, 0)); let k = 0; for (const t of ts) { o.set(t, k); k += t.length; } return o; }
export function bbox(t) { const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]; for (let i = 0; i < t.length; i += 3) for (let j = 0; j < 3; j++) { const v = t[i + j]; if (v < b[j]) b[j] = v; if (v > b[j + 3]) b[j + 3] = v; } return b; }
/** Apply scale (xyz), rotation (degrees, XYZ order) and translation; then drop onto z = 0. */
export function transform(t, { scale = [1, 1, 1], rot = [0, 0, 0], pos = [0, 0, 0] } = {}) {
  const [a, b, c] = rot.map(d => d * Math.PI / 180), ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  const bb = bbox(t), cx = (bb[0] + bb[3]) / 2, cy = (bb[1] + bb[4]) / 2, cz = (bb[2] + bb[5]) / 2, o = new Float32Array(t.length);
  for (let i = 0; i < t.length; i += 3) {
    let x = (t[i] - cx) * scale[0], y = (t[i + 1] - cy) * scale[1], z = (t[i + 2] - cz) * scale[2];
    [y, z] = [y * ca - z * sa, y * sa + z * ca]; [x, z] = [x * cb + z * sb, -x * sb + z * cb]; [x, y] = [x * cc - y * sc, x * sc + y * cc];
    o[i] = x; o[i + 1] = y; o[i + 2] = z;
  }
  const b2 = bbox(o); for (let i = 0; i < o.length; i += 3) { o[i] += pos[0]; o[i + 1] += pos[1]; o[i + 2] += -b2[2] + (pos[2] || 0); }
  return o;
}
/** Index vertices for fast repeated slicing. */
export function prep(t) {
  const n = t.length / 9, map = new Map(), V = [], I = new Uint32Array(n * 3);
  for (let i = 0; i < n * 3; i++) { const x = t[i * 3], y = t[i * 3 + 1], z = t[i * 3 + 2], k = Math.round(x * 2e3) + '_' + Math.round(y * 2e3) + '_' + Math.round(z * 2e3); let id = map.get(k); if (id === undefined) { id = V.length / 3; V.push(x, y, z); map.set(k, id); } I[i] = id; }
  const zlo = new Float32Array(n), zhi = new Float32Array(n), nz = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = I[i * 3] * 3, b = I[i * 3 + 1] * 3, c = I[i * 3 + 2] * 3; zlo[i] = Math.min(V[a + 2], V[b + 2], V[c + 2]); zhi[i] = Math.max(V[a + 2], V[b + 2], V[c + 2]);
    const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nn = ux * vy - uy * vx, L = Math.hypot(nx, ny, nn) || 1; nz[i] = nn / L;
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => zlo[a] - zlo[b]);
  return { V: Float64Array.from(V), I, n, zlo, zhi, nz, order: Uint32Array.from(order), nv: V.length / 3, zmax: n ? Math.max(...zhi) : 0 };
}
/** Cross-section at height z as Clipper paths (µm), even-odd filled so holes come out right. */
export function sliceAt(m, z) {
  const { V, I, zlo, zhi, nv, order } = m, P = new Map(), adj = new Map();
  const link = (a, b) => { let l = adj.get(a); if (!l) adj.set(a, l = []); l.push(b); };
  for (let oi = 0; oi < order.length; oi++) {
    const i = order[oi]; if (zlo[i] > z) break; if (zhi[i] <= z) continue;
    const v = [I[i * 3], I[i * 3 + 1], I[i * 3 + 2]], up = v.map(q => V[q * 3 + 2] > z), ks = [];
    for (let e = 0; e < 3; e++) {
      const e2 = (e + 1) % 3; if (up[e] === up[e2]) continue;
      const a = Math.min(v[e], v[e2]), b = Math.max(v[e], v[e2]), k = a * nv + b;
      if (!P.has(k)) { const za = V[a * 3 + 2], s = (z - za) / (V[b * 3 + 2] - za); P.set(k, [V[a * 3] + s * (V[b * 3] - V[a * 3]), V[a * 3 + 1] + s * (V[b * 3 + 1] - V[a * 3 + 1])]); }
      ks.push(k);
    }
    if (ks.length === 2) { link(ks[0], ks[1]); link(ks[1], ks[0]); }
  }
  const seen = new Set(), loops = [];
  for (const s of adj.keys()) {
    if (seen.has(s)) continue; const loop = []; let prev = -1, cur = s;
    while (cur !== undefined && !seen.has(cur)) { seen.add(cur); loop.push(P.get(cur)); let nx; for (const q of adj.get(cur)) if (q !== prev && !seen.has(q)) { nx = q; break; } prev = cur; cur = nx; }
    if (loop.length >= 3) loops.push(toC(loop));
  }
  return unionEvenOdd(loops);
}
/** Max layer height allowed at each z by surface slope (adaptive layers, cusp-height criterion). */
export function slopeLimit(m, z0, z1) {
  let worst = 1; const { zlo, zhi, nz, order } = m;
  for (let oi = 0; oi < order.length; oi++) { const i = order[oi]; if (zlo[i] > z1) break; if (zhi[i] < z0) continue; const a = Math.abs(nz[i]); if (a > 0.02 && a < 0.999) worst = Math.max(worst, a); else if (a >= 0.999 && zlo[i] > z0 && zlo[i] < z1) worst = Math.max(worst, 0.999); }
  return worst;
}
