// Bead cooling / skin / undercut-injection model and the small on-device tuning network.
// Ported from the single-file WrapBead prototype; property values are estimates refined by fitDevice().
/* ---------- bead cooling, skin and undercut-injection model ---------- */
// Typical literature-range properties; treat as starting points that device calibration corrects.
export const THERM = {
  PLA:   { k: 0.13, rho: 1240, cp: 1800, Tnf: 140, Tg: 60,  mu: 400,  B: 8000 },
  PETG:  { k: 0.20, rho: 1270, cp: 1700, Tnf: 170, Tg: 80,  mu: 600,  B: 9000 },
  TPU:   { k: 0.19, rho: 1210, cp: 1800, Tnf: 160, Tg: 70,  mu: 900,  B: 7000 },
  PETGF: { k: 0.30, rho: 1380, cp: 1400, Tnf: 190, Tg: 80,  mu: 1500, B: 9000 },
  ABS:   { k: 0.17, rho: 1040, cp: 1900, Tnf: 170, Tg: 105, mu: 800,  B: 9000 },
};
// Fan heat-transfer coefficients at 100% (W/m²K) are estimates; device calibration scales them.
export const DEVICES = {
  H2D:   { name: 'Bambu Lab H2D', part: 180, aux: 60, chamberFan: true, Tch: 35 },
  X1:    { name: 'Bambu Lab X1 / P1S / P2S', part: 160, aux: 60, chamberFan: true, Tch: 33 },
  A1:    { name: 'Bambu Lab A1 (open frame)', part: 150, aux: 0, chamberFan: false, Tch: null },
  MK4:   { name: 'Prusa MK4 / Core One (5015)', part: 140, aux: 0, chamberFan: false, Tch: null },
  VORON: { name: 'Voron 2.4 (dual 5015)', part: 220, aux: 0, chamberFan: false, Tch: 40 },
  ENDER: { name: 'Ender-3 style (4010 blower)', part: 90, aux: 0, chamberFan: false, Tch: null },
  CPAP:  { name: 'CPAP part cooler', part: 320, aux: 0, chamberFan: false, Tch: null },
};
export function coolSim(q, trace = false) {
  const M = THERM[q.mat] || THERM.PLA, D = DEVICES[q.dev] || DEVICES.H2D, gF = q.fanGain ?? 1, gP = q.pGain ?? 1;
  const r = q.w / 2 * 1e-3, N = 14, dr = r / N, rc = M.rho * M.cp, K = 273.15;
  const Tair = D.Tch == null ? q.Troom : Math.max(q.Troom, D.Tch - (D.chamberFan ? (D.Tch - q.Troom) * 0.5 * q.chFan / 100 : 0));
  const hFan = 8 + gF * (D.part * q.skinFan / 100 + D.aux * q.auxFan / 100);
  const v = q.v * 1e-3, tNoz = (q.nozzle * 2.2e-3) / v;                      // time the bead spends under the nozzle face
  const hNoz = 0.03 / Math.max(q.hover * 1e-3, 2e-5);                       // conduction across the air gap to the hot face
  const tau = rc * r / (2 * (hFan + 60)), Tprev = Tair + (q.Tn - Tair) * Math.exp(-q.layerTime / tau);
  const phiE = 0.55, phiC = 0.45, hc = 1500;
  const T = new Float64Array(N).fill(q.Tn), rad = i => (i + 0.5) * dr;
  const dt = Math.min(0.25 * dr * dr * rc / M.k, 0.2 * rc * rad(N - 1) * dr / (r * (hc + hNoz + hFan)));
  const p = q.w + q.gap, kd = q.h - q.w / 2, keyA = kd > 0 ? kd * 1e-3 * (q.gap + (p - 2 * Math.sqrt(Math.max(0, (q.w / 2) ** 2 - kd * kd)))) / 2 * 1e-3 : 0;
  const Q = v * p * q.h * 1e-6, dPn = 128 * M.mu * 1e-3 * Q / (Math.PI * (q.nozzle * 1e-3) ** 4);
  const mu = Tc => M.mu * Math.exp(M.B * (1 / (Tc + K) - 1 / (q.Tn + K)));
  let t = 0, fill = keyA ? 0 : 1, weld = 0, skinNoz = 0, open = true; const tEnd = 1.2, tr = [];
  const tw = 0.0013, step = Math.max(1, Math.round(tEnd / dt / 160));
  for (let n = 0; t < tEnd; n++, t += dt) {
    const under = t < tNoz, Ts = T[N - 1];
    const hTop = under ? hNoz + 0.3 * hFan : hFan, Ttop = under ? q.Tn : Tair;
    const qs = phiE * hTop * (Ts - Ttop) + phiC * hc * (Ts - Tprev);
    const nT = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const ri = rad(i), Vi = ri * dr;
      let fl = 0; if (i > 0) fl -= M.k * (ri - dr / 2) * (T[i] - T[i - 1]) / dr; if (i < N - 1) fl += M.k * (ri + dr / 2) * (T[i + 1] - T[i]) / dr; else fl -= r * qs;
      nT[i] = T[i] + dt * fl / (rc * Vi);
    }
    T.set(nT);
    let sk = 0; for (let i = N - 1; i >= 0 && T[i] < M.Tnf; i--) sk++;
    const skin = sk * dr * 1e3;
    if (under) skinNoz = skin;
    const Tthroat = 0.5 * (T[N - 1] + T[N - 2]); if (Tthroat < M.Tnf) open = false;
    if (keyA && open && fill < 1) {
      const integ = Math.min(1, skin / (0.1 * q.w / 2)), hold = under ? 1 : Math.exp(-(t - tNoz) * v / ((q.holdLen ?? 3) * 1e-3));
      const seal = Math.exp(-q.hover / 0.03), dP = gP * dPn * (0.01 + q.inject / 100) * (seal + (1 - seal) * integ) * hold;
      const Tf = T[Math.round(N * 0.6)], qf = (q.gap * 1e-3) ** 3 * dP / (12 * mu(Tf) * kd * 1e-3);
      fill = Math.min(1, fill + qf * dt / keyA);
    }
    const Tif = 0.5 * (T[N - 1] + Tprev); if (Tif > M.Tg) weld += dt * Math.exp(-M.B * (1 / (Tif + K) - 1 / (q.Tn + K))) / tw;
    if (trace && n % step === 0) tr.push([t, T[0], T[N - 1], fill]);
  }
  return { fill, weld: Math.min(1, weld), skin: skinNoz, keyA, tNoz, Tair, Tprev, hFan, dPn, trace: tr };
}

/* ---------- small MLP surrogate (tanh, sigmoid out, Adam), trained on the model ---------- */
export const TUNE_IN = [['skinFan', 0, 100], ['auxFan', 0, 100], ['chFan', 0, 100], ['hover', 0, 0.3], ['inject', 0, 15], ['v', 20, 200]];
function mlp(sizes, seed = 7) {
  let s = seed; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const L = sizes.slice(1).map((n, i) => { const m = sizes[i], sc = Math.sqrt(2 / (m + n)); return { W: Float64Array.from({ length: n * m }, () => rnd() * sc * 1.7), b: new Float64Array(n), m, n }; });
  for (const l of L) Object.assign(l, { gW: new Float64Array(l.W.length), gb: new Float64Array(l.n), mW: new Float64Array(l.W.length), vW: new Float64Array(l.W.length), mb: new Float64Array(l.n), vb: new Float64Array(l.n) });
  const fwd = x => { const acts = [x]; L.forEach((l, li) => { const a = acts[acts.length - 1], o = new Float64Array(l.n); for (let j = 0; j < l.n; j++) { let z = l.b[j]; for (let i = 0; i < l.m; i++) z += l.W[j * l.m + i] * a[i]; o[j] = li === L.length - 1 ? 1 / (1 + Math.exp(-z)) : Math.tanh(z); } acts.push(o); }); return acts; };
  const back = (acts, gOut, acc = true) => { let g = gOut; for (let li = L.length - 1; li >= 0; li--) { const l = L[li], a = acts[li], o = acts[li + 1], gz = new Float64Array(l.n), gi = new Float64Array(l.m); for (let j = 0; j < l.n; j++) gz[j] = g[j] * (li === L.length - 1 ? o[j] * (1 - o[j]) : 1 - o[j] * o[j]); for (let j = 0; j < l.n; j++) { if (acc) l.gb[j] += gz[j]; for (let i = 0; i < l.m; i++) { if (acc) l.gW[j * l.m + i] += gz[j] * a[i]; gi[i] += l.W[j * l.m + i] * gz[j]; } } g = gi; } return g; };
  let t = 0; const step = (lr, bs) => { t++; const b1 = 0.9, b2 = 0.999; for (const l of L) for (const [P, G, Mm, V] of [[l.W, l.gW, l.mW, l.vW], [l.b, l.gb, l.mb, l.vb]]) for (let i = 0; i < P.length; i++) { const gg = G[i] / bs; Mm[i] = b1 * Mm[i] + (1 - b1) * gg; V[i] = b2 * V[i] + (1 - b2) * gg * gg; P[i] -= lr * (Mm[i] / (1 - b1 ** t)) / (Math.sqrt(V[i] / (1 - b2 ** t)) + 1e-8); G[i] = 0; } };
  return { fwd, back, step, pred: x => fwd(x)[L.length] };
}
const norm = s => TUNE_IN.map(([k, a, b]) => (s[k] - a) / (b - a));
const denorm = x => Object.fromEntries(TUNE_IN.map(([k, a, b], i) => [k, a + Math.max(0, Math.min(1, x[i])) * (b - a)]));
const outVec = r => [r.fill, r.weld, Math.min(1, r.skin / 0.1)];
export async function trainTuner(base, opt = {}, onProg = () => {}) {
  const n = opt.samples || 1400, ep = opt.epochs || 120, data = []; let s = 12345; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < n; i++) { const x = TUNE_IN.map(() => rnd()); data.push([x, outVec(coolSim({ ...base, ...denorm(x) }))]); if (i % 100 === 0) { onProg(0.4 * i / n, 'Sampling the model', null); await new Promise(r => setTimeout(r)); } }
  const val = data.splice(0, Math.round(n * 0.15)), net = mlp([6, 28, 28, 3]), bs = 32; let loss = 0;
  const mse = set => set.reduce((a, [x, y]) => a + net.pred(x).reduce((u, p, j) => u + (p - y[j]) ** 2, 0) / 3, 0) / set.length;
  for (let e = 0; e < ep; e++) {
    for (let i = data.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [data[i], data[j]] = [data[j], data[i]]; }
    for (let b = 0; b < data.length; b += bs) { const B = data.slice(b, b + bs); for (const [x, y] of B) { const acts = net.fwd(x), o = acts[acts.length - 1]; net.back(acts, o.map((p, j) => 2 * (p - y[j]) / 3)); } net.step(e < ep * 0.7 ? 4e-3 : 1e-3, B.length); }
    if (e % 6 === 0 || e === ep - 1) { loss = mse(val); onProg(0.4 + 0.6 * e / ep, `Training, validation error ${loss.toExponential(2)}`, loss); await new Promise(r => setTimeout(r)); }
  }
  return { net, valLoss: loss };
}
// Gradient ascent on the inputs of the trained network, then a check of the best candidates with the real model.
export function tuneSettings(net, base, tgt, fixed = {}) {
  const J = o => -40 * Math.max(0, tgt.fill - o[0]) ** 2 - 40 * Math.max(0, tgt.weld - o[1]) ** 2 - 10 * Math.max(0, tgt.skin - o[2]) ** 2;
  const score = (x, o) => J(o) + 0.6 * x[5] - 0.08 * x[4] - 0.03 * x[0];
  let s = 777; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, cands = [];
  const lock = TUNE_IN.map(([k, a, b]) => k in fixed ? (fixed[k] - a) / (b - a) : null);
  for (let r = 0; r < 32; r++) {
    const x = TUNE_IN.map((_, i) => lock[i] ?? rnd());
    for (let it = 0; it < 160; it++) {
      const acts = net.fwd(x), o = acts[acts.length - 1], e = 1e-4;
      const gO = [0, 1, 2].map(j => { const oo = [...o]; oo[j] += e; return (J(oo) - J(o)) / e; });
      const gx = net.back(acts, gO, false);
      gx[5] += 0.6; gx[4] -= 0.08; gx[0] -= 0.03;
      for (let i = 0; i < 6; i++) if (lock[i] == null) x[i] = Math.max(0, Math.min(1, x[i] + 0.02 * gx[i]));
    }
    cands.push([score(x, net.pred(x)), [...x]]);
  }
  cands.sort((a, b) => b[0] - a[0]);
  let best = null;
  for (const [, x] of cands.slice(0, 6)) { const st = denorm(x), real = coolSim({ ...base, ...st }), sc = score(x, outVec(real)); if (!best || sc > best.sc) best = { sc, st, real, pred: net.pred(x) }; }
  return best;
}
// Fit fan and pressure gains so the model reproduces what the user measured on a calibration print.
export function fitDevice(base, obs) {
  let best = null; const G = [0.3, 0.45, 0.65, 0.85, 1, 1.25, 1.6, 2, 2.6, 3.3, 4.2, 5.5];
  for (const gF of G) for (const gP of G) {
    let err = 0; for (const o of obs) { const r = coolSim({ ...base, skinFan: o.fan, fanGain: gF, pGain: gP }); err += (r.fill - o.fill) ** 2; if (o.weld != null) err += (Math.min(1, r.weld) - o.weld) ** 2 * 0.5; }
    if (!best || err < best.err) best = { err, fanGain: gF, pGain: gP };
  }
  return best;
}

