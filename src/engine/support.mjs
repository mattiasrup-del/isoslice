// Support generation: "normal" (projected grid columns) and a simplified "tree" (branching columns).
import { union, inter, diff, offset, circle, islands, area as areaOf } from './geom.mjs';

/** Overhang areas per layer: parts of a layer not resting on the layer below within the threshold angle. */
export function overhangs(S, layers, cfg) {
  const out = [];
  for (let k = 0; k < S.length; k++) {
    if (k === 0) { out.push([]); continue; }
    const h = layers[k].h, d = h / Math.tan(Math.max(5, cfg.supportAngle) * Math.PI / 180);
    out.push(diff(S[k], offset(S[k - 1], d)).filter(p => true));
  }
  return out.map(o => (areaOf(o) < 0.5 ? [] : o));
}

/** Normal supports. S: union of all model slices per layer. Returns {base:[], iface:[]} per layer. */
export function normalSupport(S, layers, cfg) {
  const N = S.length, O = overhangs(S, layers, cfg), base = Array(N).fill(null).map(() => []), iface = Array(N).fill(null).map(() => []);
  const h = layers.length > 1 ? layers[1].h : cfg.layerHeight;
  const topGap = Math.max(1, Math.round(cfg.supportTopZ / h)), botGap = Math.max(0, Math.round(cfg.supportBottomZ / h));
  let col = [], blocked = [];
  const blockedBelow = [];
  if (cfg.supportOnPlate) for (let k = 0; k < N; k++) { blocked = union(blocked, S[k]); blockedBelow.push(blocked); }
  for (let k = N - 1; k >= 0; k--) {
    const src = k + topGap < N ? O[k + topGap] : [];
    col = union(col, src);
    let here = diff(col, offset(S[k], cfg.supportXY));
    for (let j = 1; j <= botGap && k - j >= 0; j++) here = diff(here, offset(S[k - j], cfg.supportXY));
    if (cfg.supportOnPlate) here = diff(here, offset(blockedBelow[k], cfg.supportXY));
    here = here.filter(p => Math.abs(p.length) > 2); col = here;
    let roof = [];
    for (let j = 0; j < cfg.supportInterfaceLayers && k + topGap + j < N; j++) roof = union(roof, O[k + topGap + j] || []);
    const I = inter(here, offset(roof, 0.5));
    iface[k] = I; base[k] = diff(here, I);
  }
  return { base, iface, O };
}

/** Tree supports: nodes from overhang samples descend, avoid the model and merge. */
export function treeSupport(S, layers, cfg) {
  const N = S.length, O = overhangs(S, layers, cfg), base = Array(N).fill(null).map(() => []), iface = Array(N).fill(null).map(() => []);
  const h = layers.length > 1 ? layers[1].h : cfg.layerHeight, topGap = Math.max(1, Math.round(cfg.supportTopZ / h));
  const tipR = Math.max(cfg.w.support, 0.8), grow = h * Math.tan(5 * Math.PI / 180), step = h * Math.tan(40 * Math.PI / 180), spacing = 3;
  let nodes = [];
  const sample = region => { const pts = []; for (const isl of islands(region)) { const [x0, y0, x1, y1] = bboxOf(isl); let n = 0; for (let x = x0 + spacing / 2; x < x1; x += spacing) for (let y = y0 + spacing / 2; y < y1; y += spacing) if (insideAny(isl, x, y)) { pts.push([x, y]); n++; } if (!n) { const c = centroid(isl[0]); pts.push(c); } } return pts; };
  for (let k = N - 1; k >= 0; k--) {
    const src = k + topGap < N ? O[k + topGap] : [];
    for (const [x, y] of sample(src)) nodes.push({ x, y, r: tipR, age: 0 });
    if (src.length) iface[k] = union(iface[k], inter(offset(src, 0.3), diff(offset(src, 0.3), offset(S[k], cfg.supportXY))));
    const avoid = offset(S[k], cfg.supportXY);
    const next = [];
    for (const nd of nodes) {
      // merge toward the nearest neighbour
      let best = null, bd = Infinity; for (const o of nodes) { if (o === nd) continue; const d = Math.hypot(o.x - nd.x, o.y - nd.y); if (d < bd) { bd = d; best = o; } }
      if (best && bd < 8) { const t = Math.min(1, step / Math.max(bd, 1e-6)) * 0.5; nd.x += (best.x - nd.x) * t; nd.y += (best.y - nd.y) * t; }
      if (insideAny(avoid, nd.x, nd.y)) { // push out of the model, or rest on it
        let moved = false; for (let r = step; r <= step * 4 && !moved; r += step) for (let a = 0; a < 16; a++) { const x = nd.x + r * Math.cos(a * Math.PI / 8), y = nd.y + r * Math.sin(a * Math.PI / 8); if (!insideAny(avoid, x, y)) { nd.x = x; nd.y = y; moved = true; break; } }
        if (!moved) { if (cfg.supportOnPlate) continue; else continue; } // rests on the model
      }
      nd.r += grow; nd.age++; next.push(nd);
    }
    // merge coincident nodes
    nodes = [];
    for (const nd of next) { const m = nodes.find(o => Math.hypot(o.x - nd.x, o.y - nd.y) < (o.r + nd.r) * 0.35); if (m) { m.x = (m.x + nd.x) / 2; m.y = (m.y + nd.y) / 2; m.r = Math.min(6, Math.sqrt(m.r * m.r + nd.r * nd.r)); } else nodes.push(nd); }
    const circles = nodes.map(nd => circle(nd.x, nd.y, nd.r));
    base[k] = diff(union(circles), avoid);
  }
  return { base, iface, O, tree: true };
}
function bboxOf(paths) { let x0 = 1e18, y0 = 1e18, x1 = -1e18, y1 = -1e18; for (const p of paths) for (const q of p) { x0 = Math.min(x0, q.X); y0 = Math.min(y0, q.Y); x1 = Math.max(x1, q.X); y1 = Math.max(y1, q.Y); } return [x0 / 1000, y0 / 1000, x1 / 1000, y1 / 1000]; }
function centroid(p) { let x = 0, y = 0; for (const q of p) { x += q.X; y += q.Y; } return [x / p.length / 1000, y / p.length / 1000]; }
import { inside as insideAny } from './geom.mjs';
