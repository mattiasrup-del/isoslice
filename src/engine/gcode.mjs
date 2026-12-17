// G-code writer: flavors, custom templates, temperatures, fans, retraction/z-hop/wipe, labels,
// layer-time slowdown, acceleration, M73 progress, thumbnails, plus preview arrays and a time estimate.
import { expand } from './macro.mjs';
import { machineVars } from './config.mjs';
import { ROLES } from './plan.mjs';

const FEATURE = { outer: 'Outer wall', inner: 'Inner wall', sparse: 'Sparse infill', solid: 'Internal solid infill', top: 'Top surface', bottom: 'Bottom surface', bridge: 'Bridge', ironing: 'Ironing', support: 'Support', 'support-interface': 'Support interface', skirt: 'Skirt', brim: 'Brim', tower: 'Prime tower', bead: 'WrapBead fill' };
const SPEED = { outer: 'outer', inner: 'inner', sparse: 'sparse', solid: 'solid', top: 'top', bottom: 'first', bridge: 'bridge', ironing: 'ironing', support: 'support', 'support-interface': 'supportInterface', skirt: 'first', brim: 'first', tower: 'tower', bead: 'sparse' };
const ACCEL = { outer: 'outer', inner: 'inner', sparse: 'sparse', solid: 'inner', top: 'top', bottom: 'first', bridge: 'bridge', ironing: 'top', support: 'default', 'support-interface': 'default', skirt: 'first', brim: 'first', tower: 'default', bead: 'inner' };

function moveTime(L, v, a, vj) {
  if (L <= 0) return 0; if (!a) return L / v; vj = Math.min(vj, v);
  const dAcc = (v * v - vj * vj) / (2 * a);
  return L >= 2 * dAcc ? 2 * (v - vj) / a + (L - 2 * dAcc) / v : 2 * (Math.sqrt(vj * vj + a * L) - vj) / a;
}

/**
 * @param res   plan() result
 * @param cfg   buildConfig() result
 * @param pre   { machine, filaments, process } resolved presets (for template variables)
 * @param opts  { bedType, thumbnails:[{w,h,png:Uint8Array}], filename }
 */
export function writeGcode(res, cfg, pre, opts = {}) {
  const g = [], F = cfg.filaments, flav = cfg.flavor, klipper = flav === 'klipper', rrf = flav === 'reprapfirmware';
  const fmt = (v, d = 3) => { const s = (+v.toFixed(d)).toString(); return s === '-0' ? '0' : s; };
  const usedFils = res.usedFils.length ? res.usedFils : [0];
  const initFil = res.layers.flatMap(l => l.ops).find(o => o.kind === 'path')?.fil ?? usedFils[0];
  const toolchanges = res.layers.reduce((s, l) => s + l.ops.filter(o => o.kind === 'tc').length, 0);
  const bb = res.bbox, globals = {};
  const vars = machineVars(pre.machine, pre.filaments, pre.process, { bedType: opts.bedType, bbox: bb, layers: res.N, maxZ: res.layers[res.N - 1]?.z ?? 0, usedFilaments: usedFils, initialFilament: initFil, tower: !!res.tower, toolchanges, filename: opts.filename, extra: opts.vars });
  const warns = new Set(), tpl = (t, extra = {}) => { if (!t) return ''; const r = expand(t, { ...vars, ...extra }, globals); r.warnings.filter(w => !/unknown variable/.test(w)).forEach(w => warns.add(w)); return r.text; };
  const W = s => g.push(s);
  // preview arrays (filled while writing)
  let nSeg = 0; for (const l of res.layers) for (const o of l.ops) if (o.kind === 'path') nSeg += o.pts.length / 4 - 1;
  const P = new Float32Array(nSeg * 6), WH = new Float32Array(nSeg * 2), RO = new Uint8Array(nSeg), FI = new Uint8Array(nSeg), SP = new Float32Array(nSeg), TE = new Float32Array(nSeg), LS = new Int32Array(res.N + 1);
  const travel = [];
  let si = 0, time = 0, e = 0, cur = { x: 0, y: 0, z: 0 }, tool = initFil, retracted = 0, accel = 0, fan = -1, lastF = 0;
  const roleTime = {}, used = F.map(() => 0), layerTimes = [];
  const fa = i => Math.PI * (F[i].diameter / 2) ** 2;
  const E = de => { if (cfg.relativeE) return `E${fmt(de, 5)}`; e += de; return `E${fmt(e, 5)}`; };
  const setAccel = a => { if (!a || a === accel) return; accel = a; W(klipper ? `SET_VELOCITY_LIMIT ACCEL=${Math.round(a)}` : rrf ? `M204 P${Math.round(a)} T${Math.round(a)}` : `M204 S${Math.round(a)}`); };
  const setFan = pct => { pct = Math.max(0, Math.min(100, Math.round(pct))); if (pct === fan) return; fan = pct; W(pct ? `M106 S${Math.round(pct * 2.55)}` : 'M106 S0'); };
  const retract = (f, travelDist) => {
    if (retracted || F[f].retract <= 0) return; const r = F[f].retract;
    if (cfg.firmwareRetract) W('G10'); else W(`G1 ${E(-r)} F${Math.round(F[f].retractSpeed * 60)}`);
    retracted = r; time += r / F[f].retractSpeed;
  };
  const unretract = f => { if (!retracted) return; if (cfg.firmwareRetract) W('G11'); else W(`G1 ${E(retracted)} F${Math.round(F[f].deretractSpeed * 60)}`); time += retracted / F[f].deretractSpeed; retracted = 0; };
  const travelTo = (x, y, z, f, nextRole, layerZ) => {
    const d = Math.hypot(x - cur.x, y - cur.y);
    const needRetract = d > F[f].retractMinTravel && !(nextRole === 'sparse' && d < 3);
    if (needRetract) {
      retract(f, d);
      const hop = F[f].zhop; const zt = hop > 0 ? Math.min(cfg.maxZ, Math.max(cur.z, z, layerZ) + hop) : Math.max(cur.z, z);
      if (zt > cur.z + 1e-4) W(`G1 Z${fmt(zt)} F${Math.round(cfg.maxSpeedZ * 60)}`);
      setAccel(cfg.accel.travel || 0);
      W(`G1 X${fmt(x)} Y${fmt(y)} F${Math.round(cfg.speeds.travel * 60)}`);
      if (Math.abs(zt - z) > 1e-4) W(`G1 Z${fmt(z)} F${Math.round(cfg.maxSpeedZ * 60)}`);
      time += moveTime(d, cfg.speeds.travel, cfg.accel.travel || cfg.maxAccelTravel, cfg.jerk) + Math.abs(zt - z) * 2 / cfg.maxSpeedZ;
      travel.push(cur.x, cur.y, cur.z, x, y, z);
    } else if (d > 1e-4 || Math.abs(z - cur.z) > 1e-4) { W(`G1 X${fmt(x)} Y${fmt(y)}${Math.abs(z - cur.z) > 1e-4 ? ' Z' + fmt(z) : ''} F${Math.round(cfg.speeds.travel * 60)}`); time += moveTime(d, cfg.speeds.travel, cfg.maxAccelTravel, cfg.jerk); travel.push(cur.x, cur.y, cur.z, x, y, z); }
    cur = { x, y, z }; lastF = 0;
  };
  // ---- start
  const startT = tpl(cfg.gcode.start);
  if (cfg.emitLimits && (flav === 'marlin' || flav === 'marlin2')) W(`M201 X${cfg.maxAccel} Y${cfg.maxAccel}\nM203 X${cfg.maxSpeedX} Y${cfg.maxSpeedX} Z${cfg.maxSpeedZ}`);
  const f0 = F[initFil], bedT = Math.max(...usedFils.map(i => F[i].bed0));
  if (!/M1(40|90)\b|PRINT_START|START_PRINT/i.test(startT)) W(`M190 S${bedT}`);
  if (!/M1(04|09)\b|PRINT_START|START_PRINT/i.test(startT)) W(`M109 S${f0.temp0}${cfg.extruders > 1 ? ' T' + initFil : ''}`);
  W(startT);
  if (f0.startGcode) W(tpl(f0.startGcode, { current_extruder: initFil }));
  W('G90'); W(cfg.relativeE ? 'M83' : 'M82'); W('G92 E0');
  // object labels
  const objs = res.objects.filter(o => o.id !== null);
  if (cfg.excludeObject && klipper) for (const o of objs) W(`EXCLUDE_OBJECT_DEFINE NAME=${String(o.name).replace(/\s+/g, '_')}_${o.id}`);
  const objName = id => { const o = objs.find(q => q.id === id); return o ? `${String(o.name).replace(/\s+/g, '_')}_${o.id}` : null; };
  let curObj = null;
  const startObj = id => { if (id === curObj) return; endObj(); if (id === null || id === undefined) return; curObj = id; const n = objName(id); W(`; printing object ${n}`); if (cfg.excludeObject && klipper) W(`EXCLUDE_OBJECT_START NAME=${n}`); else if (cfg.labelObjects && (flav === 'marlin2' || rrf)) W(`M486 S${objs.findIndex(o => o.id === id)}`); };
  const endObj = () => { if (curObj === null) return; const n = objName(curObj); if (cfg.excludeObject && klipper) W(`EXCLUDE_OBJECT_END NAME=${n}`); else if (cfg.labelObjects && (flav === 'marlin2' || rrf)) W('M486 S-1'); W(`; stop printing object ${n}`); curObj = null; };
  // ---- layers
  for (const l of res.layers) {
    LS[l.k] = si; const layerStartTime = time;
    // layer-time based slowdown and fan
    let est = 0; for (const o of l.ops) if (o.kind === 'path') { const v = cfg.speeds[SPEED[o.role]] || 60; let L = 0; for (let i = 4; i < o.pts.length; i += 4) L += Math.hypot(o.pts[i] - o.pts[i - 4], o.pts[i + 1] - o.pts[i - 3]); est += L / v; }
    endObj();
    W(tpl(cfg.gcode.beforeLayer, { layer_num: l.k, layer_z: l.z }));
    W(';LAYER_CHANGE'); W(`;Z:${fmt(l.z)}`); W(`;HEIGHT:${fmt(l.h)}`); W('; CHANGE_LAYER'); W(`; Z_HEIGHT: ${fmt(l.z)}`); W(`; LAYER_HEIGHT: ${fmt(l.h)}`);
    if (l.k > 0 && F[tool].retractOnLayer) retract(tool, 0);
    W(tpl(cfg.gcode.layerChange, { layer_num: l.k, layer_z: l.z, max_layer_z: l.z }));
    W(`\u0001M73:${time}`);
    if (l.k === 1 && cfg.bbl && cfg.wb.enable && (cfg.wb.auxFan || cfg.wb.chamberFan)) W(`M106 P2 S${Math.round(cfg.wb.auxFan * 2.55)} ; auxiliary fan\nM106 P3 S${Math.round(cfg.wb.chamberFan * 2.55)} ; chamber fan`);
    if (l.k === 1) { for (const i of usedFils) if (F[i].temp !== F[i].temp0) W(`M104 S${F[i].temp}${cfg.extruders > 1 ? ' T' + i : ''}`); if (bedT !== Math.max(...usedFils.map(i => F[i].bed))) W(`M140 S${Math.max(...usedFils.map(i => F[i].bed))}`); }
    const layerFan = f => {
      const fl = F[f]; if (l.k < fl.fanOffLayers) return 0;
      if (est < fl.slowLayerTime) return fl.fanMax;
      if (est > fl.fanBelowLayerTime) return fl.fanMin;
      return fl.fanMax - (fl.fanMax - fl.fanMin) * (est - fl.slowLayerTime) / Math.max(1, fl.fanBelowLayerTime - fl.slowLayerTime);
    };
    const slow = f => (est > 0 && est < F[f].slowLayerTime ? est / F[f].slowLayerTime : 1);
    for (const o of l.ops) {
      if (o.kind === 'tc') {
        endObj(); retract(tool, 0);
        const from = tool, to = o.fil, tz = Math.min(cfg.maxZ, l.z + 1);
        if (F[from].endGcode) W(tpl(F[from].endGcode, { current_extruder: from }));
        const tcv = { previous_extruder: from, next_extruder: to, current_extruder: from, layer_num: l.k, layer_z: l.z, max_layer_z: l.z, toolchange_z: tz, z_after_toolchange: tz, next_filament_id: to, current_filament_id: from,
          new_filament_temp: F[to].temp, old_filament_temp: F[from].temp, new_retract_length_toolchange: F[to].retract, old_retract_length_toolchange: F[from].retract, flush_length: 280 / fa(to) * 1, flush_length_1: 140 / fa(to), flush_length_2: 70 / fa(to), flush_length_3: 40 / fa(to), flush_length_4: 30 / fa(to),
          flush_temperatures: F.map(f => f.temp), flush_volumetric_speeds: F.map(f => f.maxVol), new_filament_e_feedrate: Math.round(F[to].maxVol / fa(to) * 60), old_filament_e_feedrate: Math.round(F[from].maxVol / fa(from) * 60),
          x_after_toolchange: cur.x, y_after_toolchange: cur.y, toolchange_count: 0, long_retraction_when_cut: 0, long_retraction_when_ec: 0, retraction_distance_when_cut: 18, retraction_distance_when_ec: 0, travel_point_1_x: cur.x, travel_point_1_y: cur.y, travel_point_2_x: cur.x, travel_point_2_y: cur.y, travel_point_3_x: cur.x, travel_point_3_y: cur.y };
        const t = cfg.gcode.toolChange ? tpl(cfg.gcode.toolChange, tcv) : `G1 Z${fmt(tz)} F600\nM109 S${F[to].temp} T${to}\nT${to}`;
        W(`; CP TOOLCHANGE START`); W((t.includes(`T${to}`) || /\bT\[next_extruder\]|\bT\{/.test(cfg.gcode.toolChange)) ? t : `${t}\nT${to}`); W(`; CP TOOLCHANGE END`);
        if (F[to].startGcode) W(tpl(F[to].startGcode, { current_extruder: to }));
        if (!cfg.relativeE) W('G92 E0'), e = 0;
        tool = to; retracted = 0; fan = -1; time += cfg.bbl ? 35 : 15; cur.z = tz; continue;
      }
      const f = o.fil, fl = F[f], pts = o.pts, n = pts.length / 4;
      if (o.role === 'tower' || o.role === 'skirt' || o.role === 'brim' || o.role === 'support' || o.role === 'support-interface') endObj(); else startObj(o.obj);
      W(`; FEATURE: ${FEATURE[o.role]}`); W(`; LINE_WIDTH: ${fmt(o.w)}`);
      const baseV = (l.k === 0 ? Math.min(cfg.speeds[SPEED[o.role]] || 60, o.role === 'outer' || o.role === 'inner' ? cfg.speeds.first : cfg.speeds.firstInfill) : cfg.speeds[SPEED[o.role]]) || 60;
      const aMean = (() => { let s = 0; for (let i = 3; i < pts.length; i += 4) s += pts[i]; return s / n; })();
      let v = Math.min(baseV, fl.maxVol / Math.max(1e-3, aMean * fl.flowRatio));
      if (o.role === 'bead' && cfg.wb.pipe && l.k > 0) v = Math.min(v, cfg.wb.pipeSpeed);
      v = Math.max(Math.min(v, fl.minSpeed), v * slow(f));
      let fanPct = layerFan(f); if (o.role === 'bridge') fanPct = l.k ? fl.overhangFan : 0; if (cfg.wb.enable && cfg.wb.pipe && l.k > 0 && (o.role === 'bead' || o.role === 'outer' || o.role === 'inner')) fanPct = cfg.wb.skinFan;
      setFan(fanPct);
      setAccel(l.k === 0 ? cfg.accel.first : cfg.accel[ACCEL[o.role]] || cfg.accel.default);
      travelTo(pts[0], pts[1], pts[2], f, o.role, l.z);
      unretract(f);
      const vRun = v, F60 = Math.round(vRun * 60); W(`G1 F${F60}`);
      let lastZ = pts[2], tl = 0; const a = accel || cfg.maxAccel;
      for (let i = 1; i < n; i++) {
        const A = (i - 1) * 4, B = i * 4, dx = pts[B] - pts[A], dy = pts[B + 1] - pts[A + 1], dz = pts[B + 2] - pts[A + 2], L = Math.hypot(dx, dy, dz);
        if (L < 1e-4) continue;
        const de = (pts[A + 3] + pts[B + 3]) / 2 * L / fa(f) * fl.flowRatio; used[f] += de;
        W(`G1 X${fmt(pts[B])} Y${fmt(pts[B + 1])}${Math.abs(pts[B + 2] - lastZ) > 5e-4 ? ' Z' + fmt(pts[B + 2]) : ''} ${E(de)}`); lastZ = pts[B + 2];
        const dt = moveTime(L, vRun, a, cfg.jerk); time += dt; tl += dt;
        if (si < nSeg) { P.set([pts[A], pts[A + 1], pts[A + 2], pts[B], pts[B + 1], pts[B + 2]], si * 6); WH[si * 2] = o.w; WH[si * 2 + 1] = o.h; RO[si] = ROLES.indexOf(o.role); FI[si] = f; SP[si] = vRun; TE[si] = time; si++; }
      }
      roleTime[o.role] = (roleTime[o.role] || 0) + tl;
      cur = { x: pts[(n - 1) * 4], y: pts[(n - 1) * 4 + 1], z: pts[(n - 1) * 4 + 2] };
      // wipe along the path just printed
      if (fl.wipe && fl.wipeDist > 0 && n > 1) { let d = 0; for (let i = n - 2; i >= 0 && d < fl.wipeDist; i--) { const x = pts[i * 4], y = pts[i * 4 + 1]; d += Math.hypot(x - cur.x, y - cur.y); W(`G1 X${fmt(x)} Y${fmt(y)} F${Math.round(cfg.speeds.travel * 60)}`); cur = { x, y, z: cur.z }; } }
    }
    layerTimes.push(time - layerStartTime);
  }
  endObj(); LS[res.N] = si;
  retract(tool, 0);
  if (F[tool].endGcode) W(tpl(F[tool].endGcode, { current_extruder: tool }));
  W(tpl(cfg.gcode.end, { layer_num: res.N - 1, layer_z: res.layers[res.N - 1]?.z ?? 0, max_layer_z: res.layers[res.N - 1]?.z ?? 0 }));
  // ---- progress, header, thumbnails
  const total = time, grams = used.map((mm, i) => mm * fa(i) / 1000 * F[i].density), cost = grams.reduce((s, gr, i) => s + gr / 1000 * F[i].cost, 0);
  const m73 = !rrf && flav !== 'repetier';
  const body = g.map(s => s.startsWith('\u0001M73:') ? (m73 ? (() => { const t = +s.slice(5); return `M73 P${Math.floor(t / total * 100)} R${Math.max(0, Math.round((total - t) / 60))}`; })() : null) : s).filter(s => s !== null && s !== '');
  const hms = t => { t = Math.round(t); const d = Math.floor(t / 86400), h = Math.floor(t % 86400 / 3600), m = Math.floor(t % 3600 / 60), s = t % 60; return `${d ? d + 'd ' : ''}${h ? h + 'h ' : ''}${m}m ${s}s`; };
  const head = ['; HEADER_BLOCK_START', `; generated by WrapBead Slicer on ${new Date().toISOString().replace('T', ' ').slice(0, 19)}`, `; model printing time: ${hms(total)}; total estimated time: ${hms(total)}`, `; total layer number: ${res.N}`,
    `; total filament length [mm] : ${used.map(u => u.toFixed(2)).join(',')}`, `; total filament weight [g] : ${grams.map(x => x.toFixed(2)).join(',')}`, `; filament_density: ${F.map(f => f.density).join(',')}`, `; filament_diameter: ${F.map(f => f.diameter).join(',')}`, `; max_z_height: ${fmt(res.layers[res.N - 1]?.z ?? 0)}`, '; HEADER_BLOCK_END', ''];
  const thumbs = [];
  for (const t of opts.thumbnails || []) { let bin = ''; for (let i = 0; i < t.png.length; i += 8192) bin += String.fromCharCode(...t.png.subarray(i, i + 8192)); const b64 = btoa(bin); thumbs.push('; THUMBNAIL_BLOCK_START', `; thumbnail begin ${t.w}x${t.h} ${b64.length}`); for (let i = 0; i < b64.length; i += 78) thumbs.push('; ' + b64.slice(i, i + 78)); thumbs.push('; thumbnail end', '; THUMBNAIL_BLOCK_END', ''); }
  const tail = ['', '; CONFIG_BLOCK_START', `; printer_settings_id = ${cfg.machine}`, `; print_settings_id = ${pre.process?.name ?? ''}`, `; filament_settings_id = ${pre.filaments.map(f => f?.name ?? '').join(';')}`, `; layer_height = ${cfg.layerHeight}`, `; wrapbead_enable = ${cfg.wb.enable ? 1 : 0}`, '; CONFIG_BLOCK_END'];
  const gcode = [...head, ...thumbs, ...body, ...tail].join('\n') + '\n';
  return {
    gcode, warnings: [...warns],
    stats: { time: total, layers: res.N, toolchanges, used, grams, cost, roleTime, layerTimes, segments: si },
    preview: { n: si, pos: P, wh: WH, role: RO, fil: FI, speed: SP, tEnd: TE, layerStart: LS, travel: Float32Array.from(travel), z: Float32Array.from(res.layers.map(l => l.z)) },
  };
}
