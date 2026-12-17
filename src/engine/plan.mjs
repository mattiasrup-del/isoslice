// Slicing pipeline: layer table → per-object (or per-filament) regions → toolpaths → ordered layer ops.
import { union, inter, diff, offset, opening, rect, area as areaOf, toMM, islands, inside, clean } from './geom.mjs';
import { prep, sliceAt, slopeLimit } from './mesh.mjs';
import { walls, lineFill, sparseFill, solidFill, bridgeAngle, beadArea, spacing, seamStart, rotateLoop, concentric } from './planar.mjs';
import { normalSupport, treeSupport } from './support.mjs';
import { interlockLayer, beadPaths, zField } from './wrapbead.mjs';

export const ROLES = ['outer', 'inner', 'sparse', 'solid', 'top', 'bottom', 'bridge', 'ironing', 'support', 'support-interface', 'skirt', 'brim', 'tower', 'bead'];
const tick = () => new Promise(r => setTimeout(r));

function layerTable(meshes, cfg) {
  const zmax = Math.max(...meshes.map(m => m.zmax)), L = [];
  if (cfg.wb.enable) { const h = cfg.wb.h; for (let z = h; z <= zmax + h * 0.5; z += h) L.push({ z: +z.toFixed(4), h }); return L; }
  let z = Math.min(cfg.firstLayer, zmax); L.push({ z, h: z });
  while (z < zmax - 1e-4) {
    let h = cfg.layerHeight;
    if (cfg.adaptive) {
      const cusp = cfg.minLayer + (cfg.maxLayer - cfg.minLayer) * (1 - cfg.adaptiveQuality) * 0.5;
      h = cfg.maxLayer; for (let it = 0; it < 4; it++) { const s = Math.max(...meshes.map(m => slopeLimit(m, z, z + h))); h = Math.max(cfg.minLayer, Math.min(cfg.maxLayer, cusp / Math.max(0.05, s))); }
    }
    if (zmax - (z + h) < cfg.minLayer * 0.5) h = zmax - z;
    z = +(z + h).toFixed(4); L.push({ z, h: +h.toFixed(4) });
  }
  return L;
}
const mkPath = (role, fil, obj, pts, zf, af, w, h) => { const a = new Float32Array(pts.length * 4); pts.forEach(([x, y], i) => { a[i * 4] = x; a[i * 4 + 1] = y; a[i * 4 + 2] = zf(x, y, i); a[i * 4 + 3] = af(x, y, i); }); return { kind: 'path', role, fil, obj, pts: a, w, h }; };
const resamp = (pts, maxSeg) => { if (!isFinite(maxSeg)) return pts; const o = [pts[0]]; for (let i = 1; i < pts.length; i++) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / maxSeg); for (let s = 1; s < n; s++) o.push([x0 + (x1 - x0) * s / n, y0 + (y1 - y0) * s / n]); o.push(pts[i]); } return o; };
function orderNearest(list, start) {
  const out = [], left = list.slice(); let p = start;
  while (left.length) {
    let bi = 0, bd = Infinity, rev = false;
    for (let i = 0; i < left.length; i++) { const q = left[i], a = q[0], b = q[q.length - 1]; const da = p ? (a[0] - p[0]) ** 2 + (a[1] - p[1]) ** 2 : 0, db = p ? (b[0] - p[0]) ** 2 + (b[1] - p[1]) ** 2 : 1; if (da < bd) { bd = da; bi = i; rev = false; } if (db < bd && !isClosed(q)) { bd = db; bi = i; rev = true; } }
    let q = left.splice(bi, 1)[0]; if (rev) q = q.slice().reverse(); out.push(q); p = q[q.length - 1];
  }
  return out;
}
const isClosed = q => q.length > 2 && q[0][0] === q[q.length - 1][0] && q[0][1] === q[q.length - 1][1];

/**
 * @param job { objects:[{id,name,tris,filament}] }
 * @param cfg from buildConfig
 */
const objTop = o => { let z = -1e9; for (let i = 2; i < o.tris.length; i += 3) if (o.tris[i] > z) z = o.tris[i]; return z; };
export async function plan(job, cfg, progress = () => {}) {
  const warns = [], objs = job.objects.filter(o => o.tris && o.tris.length);
  if (!objs.length) throw new Error('Nothing to slice: add an object to the plate.');
  const meshes = objs.map(o => prep(o.tris)), L = layerTable(meshes, cfg), N = L.length;
  progress(0.02, `${N} layers`);
  // 1. slice
  let groups = objs.map((o, i) => ({ id: o.id, name: o.name, fil: Math.min(o.filament || 0, cfg.filaments.length - 1), S: [] }));
  for (let k = 0; k < N; k++) {
    const zc = L[k].z - L[k].h / 2;
    groups.forEach((g, i) => { let s = sliceAt(meshes[i], zc); if (cfg.xyContour) s = offset(s, cfg.xyContour); if (k === 0 && cfg.elephantFoot) s = offset(s, -cfg.elephantFoot); g.S.push(s); });
    if (k % 10 === 0) { progress(0.02 + 0.2 * k / N, `Slicing layer ${k + 1}/${N}`); await tick(); }
  }
  const usedFils = [...new Set(groups.map(g => g.fil))].sort();
  // 2. WrapBead interlock: regroup by filament and lock the materials together
  const wb = cfg.wb;
  if (wb.enable && wb.interlock && usedFils.length > 1) {
    const raw = usedFils.map(f => groups.filter(g => g.fil === f)), R = raw.map(() => []);
    for (let k = 0; k < N; k++) { let taken = []; const per = usedFils.map(() => []); for (let gi = groups.length - 1; gi >= 0; gi--) { const g = groups[gi], s = diff(g.S[k], taken); taken = union(taken, s); per[usedFils.indexOf(g.fil)].push(...s); } per.forEach((ps, fi) => R[fi].push(union(ps))); } // later objects take precedence where objects overlap
    const out = usedFils.map(() => []);
    for (let k = 0; k < N; k++) { const lay = interlockLayer(R, k, N, wb); lay.forEach((r, fi) => out[fi].push(r)); if (k % 6 === 0) { progress(0.22 + 0.1 * k / N, `Interlocking layer ${k + 1}/${N}`); await tick(); } }
    groups = usedFils.map((f, fi) => ({ id: 'material-' + (f + 1), name: `Filament ${f + 1}`, fil: f, S: out[fi] }));
  }
  const allS = []; for (let k = 0; k < N; k++) allS.push(union(groups.flatMap(g => g.S[k])));
  // 3. supports
  let sup = null;
  if (cfg.support && !wb.enable) sup = /tree/.test(cfg.supportType) ? treeSupport(allS, L, cfg) : normalSupport(allS, L, cfg);
  else if (cfg.support && wb.enable) sup = normalSupport(allS, L, cfg);
  progress(0.4, 'Supports');
  await tick();
  // 4. per-layer toolpaths
  const zf = wb.enable ? zField(wb, N) : null, hov = k => wb.enable && wb.pipe && k > 0 ? wb.hover : 0;
  const maxSeg = wb.enable && wb.zAmp > 0 ? Math.min(wb.zLen / 10, 1) : Infinity;
  const towerFils = usedFils.length > 1 && cfg.primeTower && !(cfg.extruders > 1 && cfg.bbl && false);
  const bbAll = (() => { let b = [1e9, 1e9, -1e9, -1e9]; for (const o of objs) { for (let i = 0; i < o.tris.length; i += 3) { b[0] = Math.min(b[0], o.tris[i]); b[1] = Math.min(b[1], o.tris[i + 1]); b[2] = Math.max(b[2], o.tris[i]); b[3] = Math.max(b[3], o.tris[i + 1]); } } return b; })();
  let lastMulti = -1; for (let k = 0; k < N; k++) if (new Set(groups.filter(g => g.S[k].length).map(g => g.fil)).size > 1) lastMulti = k;
  const tw = cfg.towerWidth || 35, tdepth = Math.max(6, Math.min(40, cfg.primeVolume / Math.max(0.08, cfg.layerHeight) / tw * 1.2));
  let tx = Number.isFinite(cfg.towerX) ? cfg.towerX : bbAll[2] + 10, ty = Number.isFinite(cfg.towerY) ? cfg.towerY : bbAll[1];
  if (tx + tw > cfg.bedMax[0] - 2) tx = Math.max(cfg.bedMin[0] + 2, bbAll[0] - 10 - tw);
  const tower = towerFils && lastMulti >= 0 ? { x: tx, y: ty, w: tw, d: tdepth } : null;
  const seams = new Map(), layers = []; let fil = null, pos = null;
  for (let k = 0; k < N; k++) {
    const { z, h } = L[k], first = k === 0, ops = [];
    const wO = first ? cfg.w.first : cfg.w.outer, wI = first ? cfg.w.first : cfg.w.inner;
    const flatZ = () => z, A = w => () => beadArea(w, h);
    const byFil = new Map(); for (const g of groups) if (g.S[k].length) (byFil.get(g.fil) || byFil.set(g.fil, []).get(g.fil)).push(g);
    const supFil = Math.min(cfg.supportFilament, cfg.filaments.length - 1);
    let order = [...byFil.keys()]; const supHere = sup && (sup.base[k].length || sup.iface[k].length);
    if (supHere && !order.includes(supFil)) order.push(supFil);
    if (fil !== null) order.sort((a, b) => (a === fil ? -1 : b === fil ? 1 : a - b));
    // skirt and brim (layer 0, printed by the first filament)
    if (first || k < cfg.skirtHeight) {
      const f0 = order[0] ?? 0, wS = cfg.w.first;
      if (first && cfg.brimType !== 'no_brim') {
        for (const g of groups) {
          const S0 = g.S[0]; if (!S0.length) continue; const a0 = areaOf(S0), H = meshes[groups.indexOf(g)]?.zmax ?? 0;
          const want = cfg.brimType === 'auto_brim' ? (a0 < 300 || H > Math.sqrt(a0) * 2.5) : true; if (!want || cfg.brimWidth <= 0) continue;
          const n = Math.max(1, Math.round(cfg.brimWidth / spacing(wS, h)));
          for (let i = n - 1; i >= 0; i--) for (const p of offset(S0, cfg.brimGap + wS / 2 + i * spacing(wS, h))) { const m = toMM(p); m.push(m[0]); ops.push(mkPath('brim', f0, g.id, m, flatZ, A(wS), wS, h)); }
        }
      }
      if (cfg.skirtLoops > 0) { const base = union(allS[0], tower ? rect(tower.x, tower.y, tower.x + tower.w, tower.y + tower.d) : []); for (let i = cfg.skirtLoops - 1; i >= 0; i--) for (const p of offset(base, cfg.skirtDistance + cfg.brimWidth * (cfg.brimType === 'no_brim' ? 0 : 1) + i * spacing(wS, h))) { const m = toMM(p); m.push(m[0]); ops.push(mkPath('skirt', f0, null, m, flatZ, A(wS), wS, h)); } }
    }
    const towerOps = (f, dense) => {
      if (!tower || k > lastMulti + 1) return [];
      const r = rect(tower.x, tower.y, tower.x + tower.w, tower.y + tower.d), o = [], w = cfg.w.inner;
      const ring = toMM(offset(r, -w / 2)[0] || r[0]); ring.push(ring[0]); o.push(mkPath('tower', f, null, ring, flatZ, A(w), w, h));
      const lines = dense ? lineFill(offset(r, -w), (k % 2 ? 0 : Math.PI / 2), spacing(w, h)) : lineFill(offset(r, -w), Math.PI / 4 + (k % 2) * Math.PI / 2, 4);
      for (const l of lines) o.push(mkPath('tower', f, null, l, flatZ, A(w), w, h));
      return o;
    };
    let towerDone = false;
    order.forEach((f, oi) => {
      if (fil !== null && f !== fil) { ops.push({ kind: 'tc', fil: f, from: fil }); if (tower && k <= lastMulti + 1) { ops.push(...towerOps(f, true)); towerDone = true; } }
      fil = f;
      // supports first, by the support filament
      if (supHere && f === supFil) {
        const ws = cfg.w.support;
        for (const l of lineFill(sup.base[k], 0, sup.tree ? cfg.supportSpacing * 0.8 + ws : cfg.supportSpacing + ws, { connect: true })) ops.push(mkPath('support', f, null, l, flatZ, A(ws), ws, h));
        if (sup.tree) for (const p of sup.base[k]) { const m = toMM(p); m.push(m[0]); ops.push(mkPath('support', f, null, m, flatZ, A(ws), ws, h)); }
        for (const l of lineFill(sup.iface[k], Math.PI / 2, cfg.supportInterfaceSpacing + ws, { connect: true })) ops.push(mkPath('support-interface', f, null, l, flatZ, A(ws), ws, h));
      }
      for (const g of (byFil.get(f) || [])) {
        const S = g.S[k];
        if (wb.enable) {
          const { walls: W, fill } = beadPaths(S, k, cfg.walls, wb), hz = hov(k);
          const zz = (x, y) => zf(k, x, y) + hz, aa = (x, y) => wb.flow * wb.p * Math.max(0.02, zf(k, x, y) - zf(k - 1, x, y)) * (wb.pipe && k > 0 ? 1 + wb.inject / 100 : 1);
          for (let i = W.length - 1; i >= 0; i--) for (const lp of W[i].paths) { const s = seamStart(lp, cfg.seam, seams.get(g.id), pos), q = resamp(rotateLoop(lp, s), maxSeg); if (W[i].i === 0) seams.set(g.id, q[0]); ops.push(mkPath(W[i].i === 0 ? 'outer' : 'inner', f, g.id, q, zz, aa, wb.beadWidth, wb.h)); pos = q[q.length - 1]; }
          for (const l of orderNearest(fill, pos)) { const q = resamp(l, maxSeg); ops.push(mkPath('bead', f, g.id, q, zz, aa, wb.beadWidth, wb.h)); pos = q[q.length - 1]; }
          continue;
        }
        if (cfg.spiral && k >= cfg.bottomLayers) { // vase: one outer loop, z rising through the loop
          const isl = islands(S).sort((a, b) => areaOf(b) - areaOf(a))[0]; if (!isl) continue;
          const lp = toMM(offset([isl[0]], -wO / 2)[0] || isl[0]); lp.push(lp[0]); const s = seamStart(lp, 'aligned', seams.get(g.id), pos), q = rotateLoop(lp, s); seams.set(g.id, q[0]);
          let tot = 0; const cum = [0]; for (let i = 1; i < q.length; i++) { tot += Math.hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]); cum.push(tot); }
          ops.push(mkPath('outer', f, g.id, q, (x, y, i) => z - h + h * cum[i] / tot, A(wO), wO, h)); pos = q[q.length - 1]; continue;
        }
        const { loops, inner } = walls(S, cfg.walls, wO, wI, h);
        const seq = /^outer/.test(cfg.wallOrder) ? loops : loops.slice().reverse();
        for (const lp of seq) for (const p of lp.paths) { const s = lp.i === 0 ? seamStart(p, cfg.seam, seams.get(g.id), pos) : seamStart(p, 'nearest', null, pos); const q = rotateLoop(p, s); if (lp.i === 0) seams.set(g.id, q[0]); ops.push(mkPath(lp.i === 0 ? 'outer' : 'inner', f, g.id, q, flatZ, A(lp.w), lp.w, h)); pos = q[q.length - 1]; }
        if (!inner.length) continue;
        // surface classification
        const T = Math.max(cfg.topLayers, Math.ceil(cfg.topThickness / h - 1e-6)), B = Math.max(cfg.bottomLayers, Math.ceil(cfg.bottomThickness / h - 1e-6));
        let covA = inner; for (let j = 1; j <= T; j++) covA = k + j < N ? inter(covA, g.S[k + j]) : [];
        let covB = inner; for (let j = 1; j <= B; j++) covB = k - j >= 0 ? inter(covB, g.S[k - j]) : [];
        const wS = first ? cfg.w.first : cfg.w.solid, ov = cfg.infillWallOverlap * wS, fillArea = offset(inner, ov - wS / 2);
        const topExp = k + 1 < N ? opening(diff(inner, g.S[k + 1]), wS * 0.4) : inner;
        const bridge = k > 0 ? opening(diff(inner, offset(g.S[k - 1], -wS * 0.5)), wS * 0.6) : [];
        const solid = opening(union(diff(inner, covA), diff(inner, covB)), wS * 0.4);
        const internal = diff(solid, union(topExp, bridge)), sparse = diff(inner, solid);
        const angBase = cfg.infillAngle * Math.PI / 180;
        const clipTo = r => inter(r, fillArea);
        if (first) for (const l of orderNearest(solidFill(clipTo(inner), cfg.bottomPattern, spacing(wS, h), k, angBase, true), pos)) { ops.push(mkPath('bottom', f, g.id, l, flatZ, A(wS), wS, h)); pos = l[l.length - 1]; }
        else {
          for (const isl of islands(clipTo(bridge))) { const ang = bridgeAngle(isl), wb2 = cfg.nozzle; for (const l of lineFill(isl, ang, wb2, { connect: true })) { ops.push(mkPath('bridge', f, g.id, l, flatZ, () => Math.PI * wb2 * wb2 / 4 * cfg.bridgeFlow, wb2, h)); pos = l[l.length - 1]; } }
          for (const l of orderNearest(solidFill(clipTo(internal), cfg.solidPattern, spacing(wS, h), k, angBase), pos)) { ops.push(mkPath('solid', f, g.id, l, flatZ, A(wS), wS, h)); pos = l[l.length - 1]; }
          const wSp = cfg.w.sparse;
          for (const l of orderNearest(sparseFill(inter(sparse, offset(inner, ov - wSp / 2)), cfg.infillPattern, cfg.infillDensity, spacing(wSp, h), z, k, angBase), pos)) { ops.push(mkPath('sparse', f, g.id, l, flatZ, A(wSp), wSp, h)); pos = l[l.length - 1]; }
          const wT = cfg.w.top;
          for (const l of orderNearest(solidFill(clipTo(topExp), cfg.topPattern, spacing(wT, h), k, angBase, true), pos)) { ops.push(mkPath('top', f, g.id, l, flatZ, A(wT), wT, h)); pos = l[l.length - 1]; }
          const iron = cfg.ironing !== 'no ironing' && (cfg.ironing === 'solid' ? solid : cfg.ironing === 'topmost' ? (k === N - 1 ? topExp : []) : topExp);
          if (iron && iron.length) for (const l of lineFill(offset(iron, -wT), angBase + Math.PI / 4, cfg.ironingSpacing)) { ops.push(mkPath('ironing', f, g.id, l, flatZ, () => beadArea(wT, h) * cfg.ironingFlow, wT, h)); pos = l[l.length - 1]; }
        }
      }
      if (!towerDone && oi === 0 && tower && k <= lastMulti + 1 && order.length === 1) ops.push(...towerOps(f, false));
    });
    if (tower && !order.length && k <= lastMulti + 1) ops.push(...towerOps(fil ?? 0, false));
    layers.push({ k, z, h, ops });
    if (k % 4 === 0) { progress(0.4 + 0.5 * k / N, `Toolpaths ${k + 1}/${N}`); await tick(); }
  }
  if (wb.enable && wb.block === 1) warns.push('WrapBead: layers per block is 1, so beads never nest into the gaps below.');
  if (wb.enable && wb.zAmp > 0 && new Set(objs.map(o => Math.round(objTop(o) * 10))).size > 1) warns.push('WrapBead: the Z wave flattens only at the bottom and top of the whole plate, so tops of shorter objects stay wavy.');
  const bb = bbAll; if (bb[0] < cfg.bedMin[0] - 0.5 || bb[1] < cfg.bedMin[1] - 0.5 || bb[2] > cfg.bedMax[0] + 0.5 || bb[3] > cfg.bedMax[1] + 0.5) warns.push('Some objects are outside the printable area.');
  if (L[N - 1].z > cfg.maxZ + 0.01) warns.push(`The plate is taller than the printer's ${cfg.maxZ} mm.`);
  return { layers, N, warns, tower, usedFils: [...new Set(layers.flatMap(l => l.ops.filter(o => o.kind === 'path').map(o => o.fil)))].sort(), bbox: bb, objects: groups.map(g => ({ id: g.id, name: g.name })) };
}
