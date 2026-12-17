// IsoSlice renderer: profiles, plate editing, settings, slicing worker, toolpath preview, export, cooling tuner.
import * as THREE from 'three';
import { OrbitControls } from '../../src/vendor/OrbitControls.mjs';
import { gunzipSync } from '../../src/vendor/fflate.mjs';
import { ProfileDB } from '../../src/profiles/db.mjs';
import { parseSTL, parseOBJ, parse3MF, transform, bbox, gcode3mf, ROLES } from '../../src/engine/index.mjs';
import { BED_TYPES } from '../../src/engine/config.mjs';
import { coolSim, trainTuner, tuneSettings, fitDevice, DEVICES, THERM } from '../../src/engine/cooling.mjs';

const $ = id => document.getElementById(id);
const host = window.host || { get: async () => null, set: async () => {}, openDialog: async () => [], save: async () => null, onFiles() {}, onMenu() {} };
const S = { db: new ProfileDB(), idx: null, loaded: new Set(), machine: null, filLists: [], procList: [], fils: [], process: null, over: {}, objects: [], sel: -1, result: null, mode: 'prepare', tab: 'Quality', nextId: 1 };
const status = (t, cls = '') => { $('statusText').textContent = t; $('statusText').className = cls; };
const prog = f => { const w = f == null ? '0' : `${Math.round(f * 100)}%`; $('prog').firstChild.style.width = w; $('btnSlice').querySelector('.fill').style.width = w; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const ic = id => `<svg class="ic"><use href="#${id}"/></svg>`;
const first = v => [].concat(v ?? '')[0];
const fgFor = hex => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150 ? '#111' : '#fff'; };

/* ---------------- profiles ---------------- */
async function loadVendor(id) {
  if (S.loaded.has(id)) return; S.loaded.add(id);
  const buf = new Uint8Array(await (await fetch(`app://local/profiles/vendors/${encodeURIComponent(id)}.json.gz`)).arrayBuffer());
  S.db.addVendor(JSON.parse(new TextDecoder().decode(gunzipSync(buf))));
}
const words = q => q.toLowerCase().split(/\s+/).filter(Boolean);
const matchAll = (text, ws) => { const t = text.toLowerCase(); return ws.every(w => t.includes(w)); };
const PR = { list: [], i: 0 };
function showPrinterResults() {
  const ws = words($('printerFilter').value), box = $('printerResults');
  if (!ws.length || !S.idx) { box.hidden = true; return; }
  const all = S.idx.machines.filter(m => matchAll(m.vendor + ' ' + m.name, ws));
  PR.list = all.slice(0, 80); PR.i = Math.min(PR.i, Math.max(0, PR.list.length - 1));
  box.innerHTML = PR.list.length ? PR.list.map((m, i) => `<div class="r${i === PR.i ? ' on' : ''}" role="option" data-i="${i}"><span>${esc(m.name)}</span><small>${esc(m.vendor)}</small></div>`).join('') + (all.length > PR.list.length ? `<div class="more">${all.length - PR.list.length} more, keep typing to narrow</div>` : '') : '<div class="nores">No printers match</div>';
  box.hidden = false;
  box.querySelectorAll('.r').forEach(r => r.onmousedown = e => { e.preventDefault(); pickPrinter(+r.dataset.i); });
  box.querySelector('.r.on')?.scrollIntoView({ block: 'nearest' });
}
async function pickPrinter(i) {
  const m = PR.list[i]; if (!m) return;
  $('printerFilter').value = ''; $('printerResults').hidden = true; $('printerFilter').blur(); S.over = {};
  await selectPrinter(m.vendor, m.name, { fils: S.fils.map(f => f.name), bed: $('bedType').value }); fillPrinterSelect();
}
function fillPrinterSelect() {
  const sel = $('printer'), cur = S.machine?.name;
  const byV = new Map();
  for (const m of S.idx.machines) { if (!byV.has(m.vendor)) byV.set(m.vendor, []); byV.get(m.vendor).push(m); }
  sel.innerHTML = [...byV].map(([v, ms]) => `<optgroup label="${esc(v)}">${ms.map(m => `<option value="${esc(m.vendor + '\u0000' + m.name)}"${m.name === cur ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</optgroup>`).join('');
}
async function selectPrinter(vendor, name, keep = {}) {
  status(`Loading ${name}…`);
  for (const v of [vendor, 'OrcaFilamentLibrary', 'Custom']) await loadVendor(v);
  const m = S.db.resolve('machine', name, vendor); if (!m) return status(`Printer ${name} not found`, 'err');
  S.machine = m;
  const fl = S.db.compatibleList('filament', m), pl = S.db.compatibleList('process', m);
  const user = (await host.get('userPresets')) || {};
  for (const [n, u] of Object.entries(user.process || {})) { const base = pl.find(p => p.name === u.inherits); if (base) pl.push({ ...base, ...u.values, name: n, __user: true, __base: u.inherits }); }
  S.filLists = fl.sort((a, b) => a.name.localeCompare(b.name)); S.procList = pl.sort((a, b) => a.name.localeCompare(b.name));
  const pick = (list, wanted, prefs) => list.find(p => p.name === wanted) || prefs.map(re => list.find(p => re.test(p.name))).find(Boolean) || list[0];
  const ext = Math.max(1, [].concat(m.nozzle_diameter).length);
  const n = Math.max(ext, keep.fils?.length || 1);
  S.fils = Array.from({ length: n }, (_, i) => pick(fl, keep.fils?.[i], [/^Bambu PLA Basic/, /^Generic PLA( @|$)/, /PLA/]));
  S.process = pick(pl, keep.process, [/^0\.20mm Standard/, /0\.20mm/, /Standard/]);
  S.over = keep.over || {};
  // plate types (Bambu-style curr_bed_type); non-Bambu printers have one plate
  const bt = $('bedType'), types = Object.keys(BED_TYPES);
  bt.innerHTML = types.map(t => `<option${t === (keep.bed || m.default_bed_type || 'Textured PEI Plate') ? ' selected' : ''}>${esc(t)}</option>`).join('');
  $('btnExport3mf').hidden = !/bambu|bbl/i.test((m.printer_model || '') + m.__vendor);
  renderPrinterInfo(); renderFilaments(); renderProcess(); buildBed(); invalidate();
  status(`${m.name}: ${fl.length} filaments, ${pl.length} process presets`);
  savePrefs();
}
function renderPrinterInfo() {
  const m = S.machine, [x0, y0, x1, y1] = bedBox(), h = +first(m.printable_height || 250), noz = [].concat(m.nozzle_diameter || []);
  $('printerInfo').innerHTML = [`Nozzle <b>${noz.length > 1 && new Set(noz).size > 1 ? noz.join(' / ') : noz[0] || '0.4'} mm</b>`, `Volume <b>${Math.round(x1 - x0)} × ${Math.round(y1 - y0)} × ${Math.round(h)}</b>`, noz.length > 1 ? `<b>${noz.length}</b> nozzles` : ''].filter(Boolean).map(t => `<span class="chip">${t}</span>`).join('');
  $('plateInfo').textContent = `${m.name} · ${$('bedType').value}`;
}
function savePrefs() { host.set('last', { vendor: S.machine.__vendor, printer: S.machine.name, fils: S.fils.map(f => f.name), process: S.process?.name, over: S.over, bed: $('bedType').value }); }
const minSlots = () => Math.max(1, [].concat(S.machine?.nozzle_diameter || []).length);
function renderFilaments() {
  const opts = S.filLists.map(f => `<option>${esc(f.name)}</option>`).join('');
  $('filaments').innerHTML = S.fils.map((f, i) => { const c = colourOf(i); return `<div class="fil"><label class="sw" style="--c:${c};--fg:${fgFor(c)}" title="Filament ${i + 1} colour">${i + 1}<input type="color" data-i="${i}" value="${c}" aria-label="Filament ${i + 1} colour"></label><select data-i="${i}" aria-label="Filament ${i + 1}">${opts}</select><span class="tag">${esc(first(f?.filament_type) || '—')}</span>${i >= minSlots() ? `<button class="icon" data-rm="${i}" title="Remove slot" aria-label="Remove filament ${i + 1}">${ic('i-minus')}</button>` : '<span></span>'}</div>`; }).join('');
  $('filaments').querySelectorAll('select').forEach(s => { s.value = S.fils[+s.dataset.i].name; s.onchange = () => { S.fils[+s.dataset.i] = S.filLists.find(f => f.name === s.value); renderFilaments(); renderObjects(); invalidate(); savePrefs(); }; });
  $('filaments').querySelectorAll('input[type=color]').forEach(c => c.oninput = () => { (S.colours ||= {})[c.dataset.i] = c.value; const sw = c.parentElement; sw.style.setProperty('--c', c.value); sw.style.setProperty('--fg', fgFor(c.value)); refreshObjectColours(); renderObjects(); });
  $('filaments').querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { const i = +b.dataset.rm; S.fils.splice(i, 1); for (const o of S.objects) if (o.filament >= S.fils.length) { o.filament = 0; } if (S.colours) { const c = {}; for (const [k, v] of Object.entries(S.colours)) if (+k < i) c[k] = v; else if (+k > i) c[k - 1] = v; S.colours = c; } refreshObjectColours(); renderFilaments(); renderObjects(); invalidate(); savePrefs(); });
}
function colourOf(i) {
  const c = S.colours?.[i] || [].concat(S.fils[i]?.default_filament_colour || S.fils[i]?.filament_colour || '')[0];
  return /^#[0-9a-f]{6}$/i.test(c || '') ? c : ['#ff6a2a', '#4c78ff', '#2fbf71', '#e6c229', '#c04ae0', '#22c3d6', '#e04a6a', '#aaaaaa'][i % 8];
}

/* ---------------- process settings ---------------- */
const E = (...v) => ({ t: 'enum', v });
const SCHEMA = {
  Quality: [['layer_height', 'Layer height', 'mm'], ['initial_layer_print_height', 'First layer height', 'mm'], ['line_width', 'Line width', 'mm or %'], ['outer_wall_line_width', 'Outer wall width', 'mm or %'],
    ['seam_position', 'Seam', E('aligned', 'nearest', 'back', 'random')], ['wall_sequence', 'Wall order', E('inner wall/outer wall', 'outer wall/inner wall', 'inner-outer-inner wall')],
    ['adaptive_layer_height', 'Adaptive layer height', 'bool'], ['ironing_type', 'Ironing', E('no ironing', 'top', 'topmost', 'solid')], ['ironing_flow', 'Ironing flow', '%'], ['ironing_spacing', 'Ironing spacing', 'mm'],
    ['xy_hole_compensation', 'Hole XY compensation', 'mm'], ['xy_contour_compensation', 'Contour XY compensation', 'mm'], ['elefant_foot_compensation', 'Elephant foot compensation', 'mm']],
  Strength: [['wall_loops', 'Walls', 'int'], ['top_shell_layers', 'Top layers', 'int'], ['top_shell_thickness', 'Top min thickness', 'mm'], ['bottom_shell_layers', 'Bottom layers', 'int'], ['bottom_shell_thickness', 'Bottom min thickness', 'mm'],
    ['sparse_infill_density', 'Infill density', '%'], ['sparse_infill_pattern', 'Infill pattern', E('grid', 'gyroid', 'rectilinear', 'alignedrectilinear', 'line', 'zig-zag', 'cubic', 'adaptivecubic', 'triangles', 'tri-hexagon', 'honeycomb', '3dhoneycomb', 'lightning', 'concentric', 'crosshatch')],
    ['top_surface_pattern', 'Top pattern', E('monotonic', 'monotonicline', 'rectilinear', 'alignedrectilinear', 'concentric')], ['bottom_surface_pattern', 'Bottom pattern', E('monotonic', 'monotonicline', 'rectilinear', 'alignedrectilinear', 'concentric')],
    ['internal_solid_infill_pattern', 'Internal solid pattern', E('monotonic', 'rectilinear', 'concentric')], ['infill_direction', 'Infill direction', '°'], ['infill_wall_overlap', 'Infill/wall overlap', '%'], ['only_one_wall_top', 'One wall on top', 'bool']],
  Speed: [['initial_layer_speed', 'First layer', 'mm/s'], ['initial_layer_infill_speed', 'First layer infill', 'mm/s'], ['outer_wall_speed', 'Outer wall', 'mm/s'], ['inner_wall_speed', 'Inner wall', 'mm/s'], ['sparse_infill_speed', 'Sparse infill', 'mm/s'],
    ['internal_solid_infill_speed', 'Solid infill', 'mm/s'], ['top_surface_speed', 'Top surface', 'mm/s'], ['gap_infill_speed', 'Gap infill', 'mm/s'], ['bridge_speed', 'Bridge', 'mm/s'], ['support_speed', 'Support', 'mm/s'], ['travel_speed', 'Travel', 'mm/s'],
    ['default_acceleration', 'Default accel', 'mm/s²'], ['outer_wall_acceleration', 'Outer wall accel', 'mm/s²'], ['inner_wall_acceleration', 'Inner wall accel', 'mm/s²'], ['sparse_infill_acceleration', 'Infill accel', 'mm/s²'], ['top_surface_acceleration', 'Top accel', 'mm/s²'], ['travel_acceleration', 'Travel accel', 'mm/s²'], ['initial_layer_acceleration', 'First layer accel', 'mm/s²']],
  Support: [['enable_support', 'Enable support', 'bool'], ['support_type', 'Type', E('normal(auto)', 'tree(auto)', 'normal(manual)', 'tree(manual)')], ['support_threshold_angle', 'Threshold angle', '°'], ['support_on_build_plate_only', 'Build plate only', 'bool'],
    ['support_top_z_distance', 'Top Z distance', 'mm'], ['support_bottom_z_distance', 'Bottom Z distance', 'mm'], ['support_object_xy_distance', 'XY distance', 'mm'], ['support_base_pattern_spacing', 'Base spacing', 'mm'],
    ['support_interface_top_layers', 'Interface layers', 'int'], ['support_interface_spacing', 'Interface spacing', 'mm'], ['support_filament', 'Support filament (0 = any)', 'int'], ['support_interface_filament', 'Interface filament (0 = any)', 'int']],
  Others: [['brim_type', 'Brim', E('auto_brim', 'outer_only', 'inner_only', 'outer_and_inner', 'no_brim')], ['brim_width', 'Brim width', 'mm'], ['brim_object_gap', 'Brim gap', 'mm'], ['skirt_loops', 'Skirt loops', 'int'], ['skirt_distance', 'Skirt distance', 'mm'], ['skirt_height', 'Skirt height', 'layers'],
    ['enable_prime_tower', 'Prime tower', 'bool'], ['prime_tower_width', 'Prime tower width', 'mm'], ['prime_volume', 'Prime volume', 'mm³'], ['spiral_mode', 'Spiral vase', 'bool'], ['print_sequence', 'Print sequence', E('by layer', 'by object')], ['gcode_label_objects', 'Label objects', 'bool'], ['exclude_object', 'Exclude object (Klipper)', 'bool']],
  IsoSlice: [['isoslice_enable', 'Enable IsoSlice', 'bool'], ['isoslice_bead_width', 'Bead width', 'mm or %'], ['isoslice_gap', 'Gap between beads', 'mm'], ['isoslice_flow', 'Flow', '×'], ['isoslice_stagger_walls', 'Stagger walls', 'bool'],
    ['isoslice_xy_amplitude', 'XY wave amplitude', 'mm'], ['isoslice_xy_wavelength', 'XY wavelength', 'mm'], ['isoslice_z_amplitude', 'Z wave amplitude', 'mm'], ['isoslice_z_wavelength', 'Z wavelength', 'mm'], ['isoslice_z_ramp', 'Z ramp', 'layers'],
    ['isoslice_start_angle', 'Start angle', '°'], ['isoslice_turn_angle', 'Turn per block', '°'], ['isoslice_block_layers', 'Block', 'layers'],
    ['isoslice_interlock', 'Multi-material interlock', 'bool'], ['isoslice_dovetail_pitch', 'Dovetail pitch', 'mm'], ['isoslice_dovetail_neck', 'Dovetail neck', 'mm'], ['isoslice_dovetail_head', 'Dovetail head', 'mm'], ['isoslice_dovetail_depth', 'Dovetail depth', 'mm'], ['isoslice_dovetail_shift', 'Dovetail swap', 'layers'], ['isoslice_interface_stagger', 'Interface stagger', 'bool'],
    ['isoslice_peg_pitch', 'Z-peg pitch', 'mm'], ['isoslice_peg_layers', 'Z-peg layers', 'int'], ['isoslice_peg_base', 'Peg base', 'mm'], ['isoslice_peg_neck', 'Peg neck', 'mm'],
    ['isoslice_skin_pipe', 'Skin-pipe injection', 'bool'], ['isoslice_hover', 'Hover above beads', 'mm'], ['isoslice_skin_fan', 'Skin-freeze fan', '%'], ['isoslice_fan_lead', 'Fan lead', 's'], ['isoslice_overpressure', 'Overpressure', '%'], ['isoslice_pipe_speed', 'Pipe speed cap', 'mm/s'], ['isoslice_aux_fan', 'Aux fan', '%'], ['isoslice_chamber_fan', 'Chamber fan', '%']],
};
const ISO_DEF = { isoslice_enable: '0', isoslice_bead_width: '112.5%', isoslice_gap: '0.08', isoslice_flow: '1', isoslice_stagger_walls: '1', isoslice_xy_amplitude: '0.15', isoslice_xy_wavelength: '4', isoslice_z_amplitude: '0.08', isoslice_z_wavelength: '6', isoslice_z_ramp: '3', isoslice_start_angle: '45', isoslice_turn_angle: '60', isoslice_block_layers: '4', isoslice_interlock: '1', isoslice_dovetail_pitch: '2.4', isoslice_dovetail_neck: '0.9', isoslice_dovetail_head: '1.5', isoslice_dovetail_depth: '1.2', isoslice_dovetail_shift: '2', isoslice_interface_stagger: '1', isoslice_peg_pitch: '2.4', isoslice_peg_layers: '3', isoslice_peg_base: '0.7', isoslice_peg_neck: '0.35', isoslice_skin_pipe: '0', isoslice_hover: '0.1', isoslice_skin_fan: '100', isoslice_fan_lead: '0.8', isoslice_overpressure: '3', isoslice_pipe_speed: '80', isoslice_aux_fan: '0', isoslice_chamber_fan: '0' };
const val = k => { const v = k in S.over ? S.over[k] : (S.process?.[k] ?? ISO_DEF[k] ?? ''); return Array.isArray(v) ? v[0] : String(v); };
const TAB_ICON = { Quality: 'i-quality', Strength: 'i-strength', Speed: 'i-speed', Support: 'i-support', Others: 'i-others', IsoSlice: 'i-beads' };
const UNIT = { 'mm or %': '', int: '', bool: '', '×': '×' };
function settingRow([k, label, u]) {
  const v = val(k), mod = k in S.over, id = 'k_' + k;
  let ctl;
  if (u === 'bool') ctl = `<span class="ck"><input id="${id}" type="checkbox" data-k="${k}"${v === '1' || v === 'true' ? ' checked' : ''}></span>`;
  else if (u?.t === 'enum') ctl = `<select id="${id}" data-k="${k}">${[...new Set([v, ...u.v])].filter(Boolean).map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  else { const un = u in UNIT ? UNIT[u] : /%$/.test(v) && u === '%' ? '' : u; ctl = `<span class="inp" style="--pr:${un ? 16 + un.length * 6.5 : 8}px"><input id="${id}" data-k="${k}" value="${esc(v)}" inputmode="decimal" title="${esc(u)}" spellcheck="false">${un ? `<i>${esc(un)}</i>` : ''}</span>`; }
  return `<div class="set${mod ? ' mod' : ''}"><label for="${id}" title="${esc(label)} (${k})">${esc(label)}</label>${ctl}<button class="icon rst" data-rst="${k}" title="Reset to preset value" aria-label="Reset ${esc(label)}">${ic('i-undo')}</button></div>`;
}
function renderProcess() {
  $('process').innerHTML = S.procList.map(p => `<option${p.name === S.process?.name ? ' selected' : ''}>${esc(p.name)}${p.__user ? ' (user)' : ''}</option>`).join('');
  $('process').querySelectorAll('option').forEach((o, i) => o.value = S.procList[i].name);
  const modIn = t => SCHEMA[t].filter(([k]) => k in S.over).length;
  const q = (S.q || '').trim().toLowerCase();
  $('setTabs').hidden = !!q;
  $('setTabs').innerHTML = Object.keys(SCHEMA).map(t => `<button class="${t === S.tab ? 'on' : ''}" data-t="${t}" title="${t}${modIn(t) ? ` (${modIn(t)} changed)` : ''}">${ic(TAB_ICON[t])}<span>${t}${modIn(t) ? ' •' : ''}</span></button>`).join('');
  $('setTabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.tab = b.dataset.t; renderProcess(); });
  let html;
  if (q) {
    html = Object.entries(SCHEMA).map(([t, rows]) => { const ws = words(q), hit = rows.filter(([k, l]) => matchAll(`${l} ${k.replace(/_/g, ' ')} ${t}`, ws)); return hit.length ? `<div class="grp-h">${t}</div>` + hit.map(settingRow).join('') : ''; }).join('') || '<div class="nores">No matching settings</div>';
  } else {
    html = SCHEMA[S.tab].map(settingRow).join('');
    if (S.tab === 'IsoSlice') html += `<div class="callout"><p class="note" style="margin:0">IsoSlice replaces walls and infill with spaced round beads; each layer is shifted half a pitch and injects into the gaps below. Layer height is set automatically from bead width and gap.</p><button id="openTuner" class="small">${ic('i-sliders')} Cooling and injection tuner…</button></div>`;
  }
  const nMod = Object.keys(S.over).length;
  if (nMod) html += `<div class="changed"><span>${nMod} setting${nMod > 1 ? 's' : ''} changed from preset</span><button id="resetOver" class="small">${ic('i-undo')} Reset all</button></div>`;
  $('settings').innerHTML = html;
  $('settings').querySelectorAll('[data-k]').forEach(el => el.onchange = () => {
    const k = el.dataset.k, nv = el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value.trim();
    const base = S.process?.[k] ?? ISO_DEF[k]; if (String(Array.isArray(base) ? base[0] : base) === nv) delete S.over[k]; else S.over[k] = nv;
    renderProcess(); invalidate(); savePrefs();
  });
  $('settings').querySelectorAll('[data-rst]').forEach(b => b.onclick = () => { delete S.over[b.dataset.rst]; renderProcess(); invalidate(); savePrefs(); });
  $('resetOver') && ($('resetOver').onclick = () => { S.over = {}; renderProcess(); invalidate(); savePrefs(); });
  $('openTuner') && ($('openTuner').onclick = openTuner);
}
async function savePreset() {
  const name = await ask('Save process preset as', (S.process.__user ? S.process.name : S.process.name.replace(/ @.*$/, '') + ' (custom)'));
  if (!name) return;
  const user = (await host.get('userPresets')) || {}; user.process ||= {};
  const base = S.process.__user ? S.process.__base : S.process.name;
  user.process[name] = { inherits: base, values: { ...(S.process.__user ? user.process[S.process.name]?.values : {}), ...S.over } };
  await host.set('userPresets', user); S.over = {};
  await selectPrinter(S.machine.__vendor, S.machine.name, { fils: S.fils.map(f => f.name), process: name, bed: $('bedType').value });
  status(`Saved preset "${name}"`);
}
function ask(title, def = '') {
  return new Promise(res => {
    const m = $('tuner'); m.hidden = false;
    m.innerHTML = `<div role="dialog" aria-label="${esc(title)}"><h2 style="margin-top:0">${esc(title)}</h2><input id="askIn" value="${esc(def)}"><div class="row2" style="margin-top:12px;justify-content:flex-end"><button id="askNo">Cancel</button><button id="askOk" class="pri">Save</button></div></div>`;
    const done = v => { m.hidden = true; m.innerHTML = ''; res(v); };
    $('askOk').onclick = () => done($('askIn').value.trim()); $('askNo').onclick = () => done(null);
    $('askIn').onkeydown = e => { if (e.key === 'Enter') $('askOk').click(); if (e.key === 'Escape') done(null); };
    $('askIn').select();
  });
}

/* ---------------- 3D view ---------------- */
const view = $('view'), renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(devicePixelRatio); view.appendChild(renderer.domElement);
const scene = new THREE.Scene(); renderer.setClearColor(0x000000, 0);
const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 5000); camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x3a4250, 1.5)); const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(-1, -2, 3); scene.add(sun); const rim = new THREE.DirectionalLight(0xbfd4ff, 0.5); rim.position.set(2, 3, 1); scene.add(rim);
const bedGroup = new THREE.Group(), objGroup = new THREE.Group(), prevGroup = new THREE.Group(); scene.add(bedGroup, objGroup, prevGroup);
function bedPoly() { return [].concat(S.machine?.printable_area || ['0x0', '220x0', '220x220', '0x220']).map(p => p.split('x').map(Number)); }
function bedBox() { const b = bedPoly(); return [Math.min(...b.map(p => p[0])), Math.min(...b.map(p => p[1])), Math.max(...b.map(p => p[0])), Math.max(...b.map(p => p[1]))]; }
function buildBed() {
  bedGroup.clear(); const poly = bedPoly(), [x0, y0, x1, y1] = bedBox();
  const shape = new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x, y)));
  const slab = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 4, bevelEnabled: true, bevelSize: 1.5, bevelThickness: 1, bevelSegments: 2 }), new THREE.MeshStandardMaterial({ color: 0x1c1f25, roughness: 0.7, metalness: 0.2 }));
  slab.position.z = -5.2; bedGroup.add(slab);
  const plate = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshStandardMaterial({ color: 0x30353e, roughness: 0.95 })); plate.position.z = -0.05; bedGroup.add(plate);
  const minor = [], major = [];
  for (let x = Math.ceil(x0 / 10) * 10; x <= x1; x += 10) (x % 50 ? minor : major).push(x, y0, 0, x, y1, 0);
  for (let y = Math.ceil(y0 / 10) * 10; y <= y1; y += 10) (y % 50 ? minor : major).push(x0, y, 0, x1, y, 0);
  const lines = (pts, color, opacity) => new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
  bedGroup.add(lines(minor, 0x4a515c, 0.55), lines(major, 0x667080, 0.8));
  const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(poly.map(([x, y]) => new THREE.Vector3(x, y, 0.02))), new THREE.LineBasicMaterial({ color: 0x8a919c })); bedGroup.add(edge);
  const L = Math.min(30, (x1 - x0) / 6), axis = (dx, dy, dz, c) => { const m = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x0, y0, 0.05), new THREE.Vector3(x0 + dx, y0 + dy, 0.05 + dz)]), new THREE.LineBasicMaterial({ color: c })); bedGroup.add(m); };
  axis(L, 0, 0, 0xff5d5d); axis(0, L, 0, 0x46d07f); axis(0, 0, L, 0x4c8dff);
  const hmax = +first(S.machine?.printable_height || 250);
  const vol = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(x1 - x0, y1 - y0, hmax)), new THREE.LineBasicMaterial({ color: 0x8a919c, transparent: true, opacity: 0.18 })); vol.position.set((x0 + x1) / 2, (y0 + y1) / 2, hmax / 2); bedGroup.add(vol);
  setView('iso', true); if (S.objects.length) { highlight(); renderObjects(); }
}
function setView(v, bed = false) {
  const [x0, y0, x1, y1] = bedBox(); let c = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, 0), r = Math.max(x1 - x0, y1 - y0);
  if (v === 'fit' || (!bed && S.objects.length)) { const box = new THREE.Box3(); for (const o of S.objects) if (o.mesh) box.expandByObject(o.mesh); if (!box.isEmpty()) { c = box.getCenter(new THREE.Vector3()); r = Math.max(30, box.getSize(new THREE.Vector3()).length() * 1.6); } if (v === 'fit') v = S.lastView || 'iso'; }
  S.lastView = v;
  const d = { iso: [0.55, -1.25, 1.0], top: [0, -0.001, 1.55], bottom: [0, 0.001, -1.55], front: [0, -1.6, 0.18], rear: [0, 1.6, 0.18], left: [-1.6, 0, 0.18], right: [1.6, 0, 0.18] }[v] || [0.55, -1.25, 1.0];
  controls.target.copy(c); camera.position.set(c.x + d[0] * r, c.y + d[1] * r, c.z + d[2] * r); controls.update();
}
function resize() { const r = view.getBoundingClientRect(); renderer.setSize(r.width, r.height, false); renderer.domElement.style.width = r.width + 'px'; renderer.domElement.style.height = r.height + 'px'; camera.aspect = r.width / Math.max(1, r.height); camera.updateProjectionMatrix(); }
new ResizeObserver(resize).observe(view);
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });

/* ---------------- objects ---------------- */
// Each object: { id, name, base (centred, z from 0), filament, x, y, rx, ry, rz, s, mesh }
function centred(tris) { const b = bbox(tris); return transform(tris, { pos: [-(b[0] + b[3]) / 2, -(b[1] + b[4]) / 2, -b[2]] }); }
function worldTris(o) { return transform(o.base, { scale: [o.s / 100, o.s / 100, o.s / 100], rot: [o.rx, o.ry, o.rz], pos: [o.x, o.y, 0] }); }
function meshFor(o) {
  const t = worldTris(o), geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(t, 3)); geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: colourOf(o.filament), roughness: 0.55, metalness: 0.05, emissive: 0x000000 }));
}
function rebuildMesh(o) { if (o.mesh) { objGroup.remove(o.mesh); o.mesh.geometry.dispose(); } o.mesh = meshFor(o); o.mesh.userData.id = o.id; objGroup.add(o.mesh); highlight(); }
function refreshObjectColours() { for (const o of S.objects) o.mesh.material.color.set(colourOf(o.filament)); }
const selBox = new THREE.Box3Helper(new THREE.Box3(), 0xff8a52); selBox.visible = false; scene.add(selBox);
function outside(o) { const [x0, y0, x1, y1] = bedBox(), b = new THREE.Box3().setFromObject(o.mesh); return b.min.x < x0 - 0.01 || b.min.y < y0 - 0.01 || b.max.x > x1 + 0.01 || b.max.y > y1 + 0.01 || b.max.z > +first(S.machine?.printable_height || 1e9) + 0.01; }
function highlight() {
  let sel = null;
  for (const o of S.objects) { o.out = outside(o); o.mesh.material.emissive.set(o.out ? 0x5a1010 : o.id === S.sel ? 0x6a3010 : 0x000000); if (o.id === S.sel) sel = o; }
  selBox.visible = !!sel && S.mode === 'prepare'; if (sel) selBox.box.setFromObject(sel.mesh).expandByScalar(0.8);
}
async function importFiles(files) {
  const [x0, y0, x1, y1] = bedBox();
  for (const f of files) {
    try {
      const buf = f.data instanceof ArrayBuffer ? new Uint8Array(f.data) : new Uint8Array(f.data.buffer || f.data, f.data.byteOffset || 0, f.data.byteLength), ext = f.name.toLowerCase().split('.').pop();
      const parts = ext === '3mf' ? parse3MF(buf) : [{ name: f.name, tris: ext === 'obj' ? parseOBJ(buf) : parseSTL(buf) }];
      for (const p of parts) {
        if (!p.tris.length) continue;
        const o = { id: S.nextId++, name: p.name || f.name, base: centred(p.tris), filament: 0, x: (x0 + x1) / 2, y: (y0 + y1) / 2, rx: 0, ry: 0, rz: 0, s: 100 };
        S.objects.push(o); rebuildMesh(o);
      }
    } catch (e) { status(`Could not read ${f.name}: ${e.message}`, 'err'); }
  }
  if (S.objects.length > 1) arrange(); renderObjects(); invalidate(); setMode('prepare');
}
function arrange() {
  // shelf packing by footprint, centred on the bed
  const [x0, y0, x1, y1] = bedBox(), gap = 6, items = S.objects.map(o => { const b = bbox(transform(o.base, { scale: [o.s / 100, o.s / 100, o.s / 100], rot: [o.rx, o.ry, o.rz] })); return { o, w: b[3] - b[0], d: b[4] - b[1], cx: (b[0] + b[3]) / 2, cy: (b[1] + b[4]) / 2 }; }).sort((a, b) => b.d - a.d);
  const W = x1 - x0, rows = []; let row = { items: [], w: 0, d: 0 };
  for (const it of items) { if (row.items.length && row.w + gap + it.w > W) { rows.push(row); row = { items: [], w: 0, d: 0 }; } row.w += (row.items.length ? gap : 0) + it.w; row.d = Math.max(row.d, it.d); row.items.push(it); }
  rows.push(row);
  const H = rows.reduce((s, r) => s + r.d, 0) + gap * (rows.length - 1); let y = (y0 + y1) / 2 - H / 2;
  for (const r of rows) { let x = (x0 + x1) / 2 - r.w / 2; for (const it of r.items) { it.o.x = x + it.w / 2 - it.cx; it.o.y = y + r.d / 2 - it.cy; x += it.w + gap; rebuildMesh(it.o); } y += r.d + gap; }
  renderObjects(); invalidate();
}
function renderObjects() {
  const nf = S.fils.length;
  $('objCount').textContent = S.objects.length || '';
  $('empty').hidden = !!S.objects.length || S.mode !== 'prepare'; $('btnDelete').disabled = S.sel < 0;
  $('objects').innerHTML = S.objects.length ? S.objects.map(o => { const b = new THREE.Box3().setFromObject(o.mesh), z = b.getSize(new THREE.Vector3()); o.size = z; const c = colourOf(o.filament);
    return `<div class="o${o.id === S.sel ? ' sel' : ''}" data-id="${o.id}">${ic(o.out ? 'i-warn' : 'i-cube')}<span class="nm" title="${esc(o.name)}${o.out ? ' — outside the printable area' : ''}">${esc(o.name)}</span><span class="dim">${z.x.toFixed(0)}×${z.y.toFixed(0)}×${z.z.toFixed(0)}</span><select data-id="${o.id}" style="--c:${c}" title="Filament ${o.filament + 1}" aria-label="Filament for ${esc(o.name)}">${Array.from({ length: nf }, (_, i) => `<option value="${i}"${i === o.filament ? ' selected' : ''}>Filament ${i + 1}</option>`).join('')}</select><button class="icon" data-del="${o.id}" title="Delete" aria-label="Delete ${esc(o.name)}">${ic('i-x')}</button></div>`; }).join('') : '<div class="empty-row">No objects on the plate.</div>';
  $('objects').querySelectorAll('.o').forEach(d => d.onclick = e => { if (!e.target.closest('select,button')) select(+d.dataset.id); });
  $('objects').querySelectorAll('select').forEach(s => s.onchange = () => { const o = S.objects.find(o => o.id === +s.dataset.id); o.filament = +s.value; o.mesh.material.color.set(colourOf(o.filament)); renderObjects(); invalidate(); });
  $('objects').querySelectorAll('[data-del]').forEach(b => b.onclick = () => remove(+b.dataset.del));
  const o = S.objects.find(o => o.id === S.sel); $('xform').hidden = !o || S.mode !== 'prepare';
  if (o) { $('xName').textContent = o.name; $('oX').value = o.x.toFixed(1); $('oY').value = o.y.toFixed(1); $('oRZ').value = o.rz; $('oRX').value = o.rx; $('oRY').value = o.ry; $('oS').value = o.s; $('xSize').textContent = `${o.size.x.toFixed(1)}×${o.size.y.toFixed(1)}×${o.size.z.toFixed(1)}`; }
  setMode(S.mode, true);
}
function select(id) { S.sel = id; highlight(); renderObjects(); }
function remove(id) { const i = S.objects.findIndex(o => o.id === id); if (i < 0) return; objGroup.remove(S.objects[i].mesh); S.objects[i].mesh.geometry.dispose(); S.objects.splice(i, 1); if (S.sel === id) S.sel = -1; highlight(); renderObjects(); invalidate(); }
for (const [k, f] of [['oX', 'x'], ['oY', 'y'], ['oRZ', 'rz'], ['oRX', 'rx'], ['oRY', 'ry'], ['oS', 's']]) $(k).onchange = () => { const o = S.objects.find(o => o.id === S.sel); if (!o) return; const v = parseFloat($(k).value); if (!Number.isFinite(v) || (f === 's' && v <= 0)) return renderObjects(); o[f] = v; rebuildMesh(o); renderObjects(); invalidate(); };
// click to select, drag in Prepare to move on the bed
const ray = new THREE.Raycaster(), ndc = e => { const r = renderer.domElement.getBoundingClientRect(); return new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); };
let drag = null;
renderer.domElement.addEventListener('pointerdown', e => {
  if (S.mode !== 'prepare' || e.button !== 0) return;
  ray.setFromCamera(ndc(e), camera); const hit = ray.intersectObjects(objGroup.children)[0];
  if (!hit) { select(-1); return; }
  const o = S.objects.find(o => o.id === hit.object.userData.id); select(o.id);
  drag = { o, p0: hit.point.clone(), x: o.x, y: o.y, plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -hit.point.z) }; controls.enabled = false;
});
addEventListener('pointermove', e => { if (!drag) return; ray.setFromCamera(ndc(e), camera); const p = new THREE.Vector3(); if (!ray.ray.intersectPlane(drag.plane, p)) return; drag.o.x = drag.x + p.x - drag.p0.x; drag.o.y = drag.y + p.y - drag.p0.y; drag.o.mesh.position.set(drag.o.x - drag.x, drag.o.y - drag.y, 0); selBox.box.setFromObject(drag.o.mesh).expandByScalar(0.8); drag.moved = true; });
addEventListener('pointerup', () => { if (!drag) return; if (drag.moved) { drag.o.mesh.position.set(0, 0, 0); rebuildMesh(drag.o); renderObjects(); invalidate(); } drag = null; controls.enabled = true; });
addEventListener('keydown', e => {
  if (e.target.closest('input:not([type=range]),select') || e.metaKey || e.ctrlKey || e.altKey) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel >= 0 && S.mode === 'prepare') remove(S.sel);
  const v = { 0: 'iso', 1: 'top', 2: 'bottom', 3: 'front', 4: 'rear', 5: 'left', 6: 'right', z: 'fit', Z: 'fit' }[e.key]; if (v) setView(v);
  if (e.key === 'Escape' && S.sel >= 0) select(-1);
  if ((e.key === 'a' || e.key === 'A') && S.mode === 'prepare' && S.objects.length) arrange();
});
// drag and drop files
let dragDepth = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types.includes('Files') && !dragDepth++) $('stage').classList.add('drop'); });
addEventListener('dragleave', () => { if (!--dragDepth) $('stage').classList.remove('drop'); });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => { e.preventDefault(); dragDepth = 0; $('stage').classList.remove('drop'); const fs = [...e.dataTransfer.files].filter(f => /\.(stl|3mf|obj)$/i.test(f.name)); importFiles(await Promise.all(fs.map(async f => ({ name: f.name, data: await f.arrayBuffer() })))); });

/* ---------------- slicing ---------------- */
let worker = null;
function invalidate() { S.result = null; $('btnExport').disabled = $('btnExport3mf').disabled = true; clearPreview(); $('stats').textContent = ''; $('tabPreview').disabled = true; if (S.mode === 'preview') setMode('prepare'); }
function thumbnailSpecs() {
  const t = [].concat(S.machine.thumbnails || []).join(',').split(/[,;]/).map(s => s.trim()).filter(Boolean);
  const out = t.map(s => { const m = s.match(/^(\d+)x(\d+)(?:\/(\w+))?/); return m && (!m[3] || /png/i.test(m[3])) ? { w: +m[1], h: +m[2] } : null; }).filter(Boolean);
  if (/bambu|bbl/i.test((S.machine.printer_model || '') + S.machine.__vendor) && !out.some(o => o.w >= 512)) out.push({ w: 512, h: 512, plate: true });
  return out;
}
async function renderThumbs() {
  const specs = thumbnailSpecs(); if (!specs.length || !S.objects.length) return [];
  const box = new THREE.Box3().setFromObject(objGroup), c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2;
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 5000); cam.up.set(0, 0, 1); cam.position.set(c.x + r * 1.8, c.y - r * 2.6, c.z + r * 2.2); cam.lookAt(c);
  const out = [], bg = scene.background, sv = selBox.visible; scene.background = null; bedGroup.visible = selBox.visible = false;
  const tr = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  for (const s of specs) {
    tr.setSize(s.w, s.h, false); cam.aspect = s.w / s.h; cam.updateProjectionMatrix(); tr.render(scene, cam);
    const blob = await new Promise(res => tr.domElement.toBlob(res, 'image/png'));
    out.push({ w: s.w, h: s.h, png: new Uint8Array(await blob.arrayBuffer()), plate: !!s.plate });
  }
  tr.dispose(); scene.background = bg; bedGroup.visible = true; selBox.visible = sv; return out;
}
async function slice() {
  if (!S.objects.length) return status('Add a model first.', 'warn');
  if (worker) worker.terminate();
  const thumbs = await renderThumbs();
  const job = { machine: S.machine, filaments: S.fils, process: S.process, overrides: S.over, bedType: $('bedType').value, objects: S.objects.map(o => ({ id: o.id, name: o.name, tris: worldTris(o), filament: Math.min(o.filament, S.fils.length - 1) })), thumbnails: thumbs.filter(t => !t.plate), filename: S.objects[0].name };
  for (const o of job.objects) { const b = bbox(o.tris), [x0, y0, x1, y1] = bedBox(); if (b[0] < x0 - 0.01 || b[1] < y0 - 0.01 || b[3] > x1 + 0.01 || b[4] > y1 + 0.01) return status(`${o.name} is outside the printable area. Move it or press Arrange.`, 'err'); }
  const t0 = performance.now(); $('btnSlice').disabled = true; status('Slicing…'); prog(0);
  worker = new Worker(new URL('../../src/engine/worker.mjs', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') { prog(data.f); status(data.msg + '…'); return; }
    $('btnSlice').disabled = false; prog(null); worker.terminate(); worker = null;
    if (data.type === 'error') { status('Slicing failed: ' + data.message, 'err'); console.error(data.stack); return; }
    S.result = data.result; S.result.plateThumb = thumbs.find(t => t.plate)?.png || thumbs.at(-1)?.png;
    const st = S.result.stats, w = S.result.warnings;
    $('stats').textContent = `${fmtTime(st.time)} · ${st.grams.filter(g => g > 0).map(g => g.toFixed(1) + ' g').join(' + ')} · ${st.layers} layers${st.toolchanges ? ` · ${st.toolchanges} tool changes` : ''}${st.cost > 0 ? ` · cost ${st.cost.toFixed(2)}` : ''}`;
    status(w.length ? `Sliced in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${w.length} warning(s): ${w.slice(0, 2).join('; ')}` : `Sliced in ${((performance.now() - t0) / 1000).toFixed(1)} s`, w.length ? 'warn' : '');
    $('btnExport').disabled = $('btnExport3mf').disabled = false;
    buildPreview(); setMode('preview'); frameModels();
  };
  worker.onerror = e => { $('btnSlice').disabled = false; prog(null); status('Worker error: ' + e.message, 'err'); };
  worker.postMessage({ cmd: 'slice', job });
}
const fmtTime = s => { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; };
async function exportGcode(as3mf) {
  if (!S.result) return;
  const base = (S.objects[0]?.name || 'plate').replace(/\.(stl|3mf|obj)$/i, ''), r = S.result;
  let p;
  if (as3mf) {
    const data = gcode3mf(r.gcode, { stats: r.stats, cfg: r.cfgSummary, filamentPresets: S.fils, nozzle: String([].concat(S.machine.nozzle_diameter)[0]), modelId: S.machine.printer_model || '', thumbnail: r.plateThumb });
    p = await host.save(`${base}.gcode.3mf`, data, [{ name: 'Bambu G-code 3MF', extensions: ['3mf'] }]);
  } else p = await host.save(`${base}.gcode`, r.gcode, [{ name: 'G-code', extensions: ['gcode', 'gco', 'g'] }]);
  if (p) status(`Saved ${p}`);
}

/* ---------------- toolpath preview ---------------- */
// One instanced box per extrusion segment; the vertex shader places it and hides segments outside the layer/move range.
const ROLE_COL = { outer: '#ff8a3d', inner: '#ffd23d', sparse: '#b0362b', solid: '#a03cdc', top: '#ff3d6a', bottom: '#6a5acd', bridge: '#3d8bff', ironing: '#88ff88', support: '#3dd68c', 'support-interface': '#2a9d6a', skirt: '#9aa6c6', brim: '#9aa6c6', tower: '#c9a227', bead: '#29b6d6' };
const PV = { mesh: null, travel: null, nozzle: null, hidden: new Set(), uniforms: null };
function clearPreview() { prevGroup.clear(); PV.mesh = PV.travel = null; $('layerBar').hidden = $('moveBar').hidden = $('legend').hidden = true; }
function buildPreview() {
  clearPreview(); const p = S.result.preview, n = p.n; if (!n) return;
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0.5, 0, -0.5);
  const g = new THREE.InstancedBufferGeometry(); g.index = box.index; g.setAttribute('position', box.getAttribute('position')); g.setAttribute('normal', box.getAttribute('normal'));
  const A = new Float32Array(n * 3), B = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { A[i * 3] = p.pos[i * 6]; A[i * 3 + 1] = p.pos[i * 6 + 1]; A[i * 3 + 2] = p.pos[i * 6 + 2]; B[i * 3] = p.pos[i * 6 + 3]; B[i * 3 + 1] = p.pos[i * 6 + 4]; B[i * 3 + 2] = p.pos[i * 6 + 5]; }
  let vmin = Infinity, vmax = 0; for (let i = 0; i < n; i++) { if (p.speed[i] < vmin) vmin = p.speed[i]; if (p.speed[i] > vmax) vmax = p.speed[i]; }
  const idx = new Float32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
  g.setAttribute('a', new THREE.InstancedBufferAttribute(A, 3)); g.setAttribute('b', new THREE.InstancedBufferAttribute(B, 3)); g.setAttribute('wh', new THREE.InstancedBufferAttribute(p.wh, 2));
  g.setAttribute('role', new THREE.InstancedBufferAttribute(Float32Array.from(p.role), 1)); g.setAttribute('fil', new THREE.InstancedBufferAttribute(Float32Array.from(p.fil), 1));
  g.setAttribute('spd', new THREE.InstancedBufferAttribute(p.speed, 1)); g.setAttribute('idx', new THREE.InstancedBufferAttribute(idx, 1)); g.instanceCount = n;
  const roleCols = ROLES.map(r => new THREE.Color(ROLE_COL[r] || '#888')), filCols = Array.from({ length: 16 }, (_, i) => new THREE.Color(colourOf(i)));
  while (roleCols.length < 16) roleCols.push(new THREE.Color('#888'));
  PV.uniforms = { lo: { value: 0 }, hi: { value: n }, top: { value: n }, mode: { value: 0 }, roleCols: { value: roleCols }, filCols: { value: filCols }, vis: { value: Array(16).fill(1) }, vr: { value: new THREE.Vector2(vmin, Math.max(vmax, vmin + 1)) }, light: { value: new THREE.Vector3(-0.4, -0.6, 0.8).normalize() } };
  const mat = new THREE.ShaderMaterial({
    uniforms: PV.uniforms,
    vertexShader: `attribute vec3 a; attribute vec3 b; attribute vec2 wh; attribute float role; attribute float fil; attribute float spd; attribute float idx;
      uniform float lo, hi, top; uniform int mode; uniform vec3 roleCols[16]; uniform vec3 filCols[16]; uniform float vis[16]; uniform vec2 vr; varying vec3 vCol; varying vec3 vN; varying float vDim;
      vec3 ramp(float t){ return clamp(vec3(1.5-abs(4.0*t-3.0), 1.5-abs(4.0*t-2.0), 1.5-abs(4.0*t-1.0)),0.0,1.0); }
      void main(){
        int r = int(role + 0.5); if (idx < lo || idx >= hi || vis[r] < 0.5) { gl_Position = vec4(2.0,2.0,2.0,1.0); return; }
        vec3 d = b - a; float L = length(d.xy); vec3 t = L > 1e-6 ? vec3(d.xy / L, 0.0) : vec3(1.0,0.0,0.0); vec3 s = vec3(-t.y, t.x, 0.0);
        float ext = wh.x * 0.5;                       // round the ends so corners join
        vec3 p = a - t * ext * (1.0 - position.x * 2.0) * step(position.x, 0.5) + (d + t * ext) * step(0.5, position.x) + s * position.y * wh.x + vec3(0.0,0.0,1.0) * position.z * wh.y;
        p.z = mix(a.z, b.z, step(0.5, position.x)) + position.z * wh.y;
        vN = normalize(t * normal.x + s * normal.y + vec3(0.0,0.0,1.0) * normal.z * 1.6);
        vCol = mode == 0 ? roleCols[r] : mode == 1 ? filCols[int(fil + 0.5)] : ramp(clamp((spd - vr.x) / (vr.y - vr.x), 0.0, 1.0));
        vDim = idx < top ? 0.78 : 1.0;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `uniform vec3 light; varying vec3 vCol; varying vec3 vN; varying float vDim;
      void main(){ float l = 0.42 + 0.58 * max(dot(normalize(vN), light), 0.0) + 0.15 * max(vN.z, 0.0); gl_FragColor = vec4(vCol * l * vDim, 1.0); }`,
  });
  PV.mesh = new THREE.Mesh(g, mat); PV.mesh.frustumCulled = false; prevGroup.add(PV.mesh);
  if (p.travel.length) { const tg = new THREE.BufferGeometry(); tg.setAttribute('position', new THREE.BufferAttribute(p.travel, 3)); PV.travel = new THREE.LineSegments(tg, new THREE.LineBasicMaterial({ color: 0x4c78ff, transparent: true, opacity: 0.6 })); PV.travel.visible = $('showTravel').checked; prevGroup.add(PV.travel); }
  PV.nozzle = new THREE.Mesh(new THREE.ConeGeometry(1.2, 4, 16).rotateX(-Math.PI / 2).translate(0, 0, 2), new THREE.MeshStandardMaterial({ color: 0xff6a2a, emissive: 0x552200 })); prevGroup.add(PV.nozzle);
  const N = S.result.stats.layers; $('layerTop').max = $('layerBot').max = N - 1; $('layerTop').value = N - 1; $('layerBot').value = 0; $('move').value = 1000;
  renderLegend(); updateRange();
}
function frameModels() { if (S.objects.length) setView('fit'); }
function updateRange() {
  if (!PV.uniforms) return; const p = S.result.preview, N = S.result.stats.layers;
  let top = +$('layerTop').value, bot = +$('layerBot').value; if (bot > top) { bot = top; $('layerBot').value = bot; }
  const s0 = p.layerStart[top], s1 = top + 1 < N ? p.layerStart[top + 1] : p.n, cut = Math.round(s0 + (s1 - s0) * (+$('move').value / 1000));
  Object.assign(PV.uniforms, {}); PV.uniforms.lo.value = p.layerStart[bot]; PV.uniforms.hi.value = Math.max(cut, s0); PV.uniforms.top.value = s0;
  const z = p.z[top] ?? 0, mx = Math.max(1, N - 1); $('layerLabel').innerHTML = `<b>${top + 1}</b><br>${z.toFixed(2)}`; $('layerBotLabel').innerHTML = `<b>${bot + 1}</b><br>${(p.z[bot] ?? 0).toFixed(2)}`;
  Object.assign($('layerFill').style, { bottom: `calc(13px + (100% - 26px) * ${bot / mx})`, top: `calc(13px + (100% - 26px) * ${1 - top / mx})` });
  $('moveLabel').textContent = `${Math.max(0, Math.min(cut, p.n) - s0)} / ${s1 - s0} moves`;
  const k = Math.max(s0, Math.min(cut, p.n) - 1); if (PV.nozzle) { PV.nozzle.position.set(p.pos[k * 6 + 3], p.pos[k * 6 + 4], p.pos[k * 6 + 5]); PV.nozzle.visible = cut < s1; }
  if (PV.travel) { const t = p.travel, zMax = z + 1e-3, zMin = (p.z[bot] ?? 0) - (bot ? 0.4 : 1e9); let a = 0, b = 0; const m = t.length / 6; for (let i = 0; i < m; i++) { if (t[i * 6 + 5] < zMin) a = i + 1; if (t[i * 6 + 5] <= zMax) b = i + 1; } PV.travel.geometry.setDrawRange(a * 2, Math.max(0, b - a) * 2); }
  const lt = S.result.stats.layerTimes?.[top]; $('hud').textContent = `Layer ${top + 1} of ${N} · Z ${z.toFixed(2)} mm${lt ? ` · ${lt.toFixed(1)} s` : ''}`;
}
function renderLegend() {
  const mode = $('colorBy').value, st = S.result.stats, p = S.result.preview; PV.uniforms.mode.value = mode === 'role' ? 0 : mode === 'fil' ? 1 : 2;
  const NAME = { outer: 'Outer wall', inner: 'Inner wall', sparse: 'Sparse infill', solid: 'Internal solid infill', top: 'Top surface', bottom: 'Bottom surface', bridge: 'Bridge', ironing: 'Ironing', support: 'Support', 'support-interface': 'Support interface', skirt: 'Skirt', brim: 'Brim', tower: 'Prime tower', bead: 'IsoSlice beads' };
  if (mode === 'role') {
    const present = new Set(p.role);
    $('legendBody').innerHTML = '<div class="lh"><span></span><span>Line type</span><span>Time</span><span>%</span></div>' + ROLES.map((r, i) => present.has(i) ? `<div class="l${PV.hidden.has(i) ? ' off' : ''}" data-r="${i}" title="Click to show or hide"><i style="background:${ROLE_COL[r]}"></i><span>${NAME[r] || r}</span><span>${fmtTime(st.roleTime?.[r] || 0)}</span><span>${st.time ? Math.round(100 * (st.roleTime?.[r] || 0) / st.time) : 0}%</span></div>` : '').join('');
    $('legendBody').querySelectorAll('.l').forEach(d => d.onclick = () => { const r = +d.dataset.r; PV.hidden.has(r) ? PV.hidden.delete(r) : PV.hidden.add(r); PV.uniforms.vis.value = Array.from({ length: 16 }, (_, i) => PV.hidden.has(i) ? 0 : 1); renderLegend(); });
  } else if (mode === 'fil') $('legendBody').innerHTML = '<div class="lh"><span></span><span>Filament</span><span>Weight</span><span>Length</span></div>' + st.grams.map((g, i) => g > 0 ? `<div class="l"><i style="background:${colourOf(i)}"></i><span title="${esc(S.fils[i]?.name || '')}">${i + 1}: ${esc(S.fils[i]?.name || 'Filament ' + (i + 1))}</span><span>${g.toFixed(1)} g</span><span>${(st.used[i] / 1000).toFixed(1)} m</span></div>` : '').join('');
  else { const v = PV.uniforms.vr.value; $('legendBody').innerHTML = `<div class="ramp"></div><div class="ramp-l"><span>${v.x.toFixed(0)} mm/s</span><span>${v.y.toFixed(0)} mm/s</span></div>`; }
  const grams = st.grams.reduce((a, b) => a + b, 0), w = S.result.warnings || [];
  $('sumBody').innerHTML = `${ic('i-clock')}<span>Estimated time</span><span>${fmtTime(st.time)}</span>${ic('i-weight')}<span>Filament</span><span>${grams.toFixed(1)} g · ${(st.used.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} m</span>${ic('i-layers')}<span>Layers</span><span>${st.layers}</span>${st.toolchanges ? `${ic('i-swap')}<span>Filament changes</span><span>${st.toolchanges}</span>` : ''}${st.cost > 0 ? `<span></span><span>Cost</span><span>${st.cost.toFixed(2)}</span>` : ''}` + w.map(t => `<div class="w">${ic('i-warn')}<span>${esc(t)}</span></div>`).join('');
}
$('layerTop').oninput = $('layerBot').oninput = () => { $('move').value = 1000; updateRange(); };
$('move').oninput = updateRange; $('colorBy').onchange = renderLegend; $('showTravel').onchange = () => { if (PV.travel) PV.travel.visible = $('showTravel').checked; };
let playing = null; const playIcon = n => $('play').innerHTML = ic(n); $('play').onclick = () => { if (playing) { clearInterval(playing); playing = null; playIcon('i-play'); return; } playIcon('i-pause'); if (+$('move').value >= 1000) $('move').value = 0; playing = setInterval(() => { let v = +$('move').value + 8; if (v > 1000) { const t = +$('layerTop').value; if (t >= +$('layerTop').max) { $('play').click(); return; } $('layerTop').value = t + 1; v = 0; } $('move').value = v; updateRange(); }, 30); };
addEventListener('keydown', e => { if (S.mode !== 'preview' || e.target.closest('input:not([type=range]),select')) return; const t = $('layerTop'); if (e.key === 'ArrowUp') { t.value = +t.value + 1; updateRange(); } if (e.key === 'ArrowDown') { t.value = +t.value - 1; updateRange(); } const mv = $('move'); if (e.key === 'ArrowRight') { mv.value = +mv.value + 10; updateRange(); } if (e.key === 'ArrowLeft') { mv.value = +mv.value - 10; updateRange(); } });
function setMode(m, quiet = false) {
  if (m === 'preview' && !S.result) return;
  const changed = S.mode !== m; S.mode = m; $('tabPrepare').classList.toggle('on', m === 'prepare'); $('tabPreview').classList.toggle('on', m === 'preview'); $('tabPreview').disabled = !S.result;
  objGroup.visible = m === 'prepare'; prevGroup.visible = m === 'preview'; $('layerBar').hidden = $('moveBar').hidden = $('legend').hidden = m !== 'preview';
  $('editTools').hidden = m !== 'prepare'; $('empty').hidden = m !== 'prepare' || !!S.objects.length;
  const sel = S.objects.some(o => o.id === S.sel); $('xform').hidden = m !== 'prepare' || !sel; selBox.visible = m === 'prepare' && sel;
  if (m === 'prepare') { const out = S.objects.filter(o => o.out).length; $('hud').textContent = out ? `${out} object${out > 1 ? 's are' : ' is'} outside the printable area` : S.objects.length && !sel ? 'Click an object to select it · drag to move · 0–6 change view' : ''; }
  else updateRange();
  if (changed && !quiet && m === 'prepare') renderObjects();
}

/* ---------------- cooling and injection tuner ---------------- */
function tunerBase() {
  const f = S.fils[0] || {}, t = String([].concat(f.filament_type || 'PLA')[0]).toUpperCase().replace(/[^A-Z]/g, '');
  const mat = THERM[t] ? t : /GF|CF/.test(t) && /PET/.test(t) ? 'PETGF' : /PET/.test(t) ? 'PETG' : /TPU|TPE/.test(t) ? 'TPU' : /ABS|ASA/.test(t) ? 'ABS' : 'PLA';
  const nm = S.machine.name, dev = /H2D/.test(nm) ? 'H2D' : /X1|P1S|P2S/.test(nm) ? 'X1' : /A1/.test(nm) ? 'A1' : /MK4|Core One/i.test(nm) ? 'MK4' : /Voron/i.test(nm) ? 'VORON' : /Ender/i.test(nm) ? 'ENDER' : 'H2D';
  const noz = +[].concat(S.machine.nozzle_diameter)[0] || 0.4, wv = val('isoslice_bead_width'), w = /%$/.test(wv) ? noz * parseFloat(wv) / 100 : parseFloat(wv) || noz * 1.125, gap = parseFloat(val('isoslice_gap')) || 0.08;
  return { mat, dev, w, gap, h: Math.PI * w * w / (4 * (w + gap)), nozzle: noz, Tn: +[].concat(f.nozzle_temperature || 215)[0], Troom: 24, layerTime: 12, holdLen: 1.5, v: +val('isoslice_pipe_speed') || 80, hover: +val('isoslice_hover'), inject: +val('isoslice_overpressure'), skinFan: +val('isoslice_skin_fan'), auxFan: +val('isoslice_aux_fan'), chFan: +val('isoslice_chamber_fan'), fanGain: S.gains?.fanGain ?? 1, pGain: S.gains?.pGain ?? 1 };
}
async function openTuner() {
  S.gains ||= (await host.get('deviceGains')) || null;
  const m = $('tuner'), base = tunerBase(), cur = coolSim(base); m.hidden = false;
  m.innerHTML = `<div role="dialog" aria-label="Cooling and injection tuner"><h2 style="margin-top:0">Cooling and injection tuner</h2>
    <p class="note">${esc(DEVICES[base.dev].name)} · ${base.mat} at ${base.Tn} °C · bead ${base.w.toFixed(2)} mm, gap ${base.gap} mm. The model is a 1D conduction and Poiseuille-fill estimate; fit it to your printer below before trusting it.</p>
    <div class="kv" id="tvCur"></div>
    <h3>Targets</h3><div class="grid4"><label>Undercut fill<input id="tgFill" value="0.9"></label><label>Weld index<input id="tgWeld" value="0.8"></label><label>Skin<input id="tgSkin" value="0"></label><label>Fix hover (blank = free)<input id="tgHover" placeholder="mm"></label></div>
    <div class="row2" style="margin:10px 0"><button id="tTrain" class="pri">Train network and tune</button><button id="tApply" disabled>Apply to process</button><button id="tClose" style="margin-left:auto">Close</button></div>
    <div class="kv" id="tvBest"></div>
    <h3>Fit to my printer</h3><p class="note">Print the calibration bands (Skin-pipe on, bands of skin fan %), cut a bead section, and enter the fraction of the undercut that filled in each band.</p>
    <div id="bands" class="grid4">${[0, 25, 50, 75, 100].map(f => `<label>Fill at fan ${f}%<input data-fan="${f}" placeholder="0–1"></label>`).join('')}</div>
    <div class="row2" style="margin-top:8px"><button id="tFit">Fit gains</button><span id="tFitOut" class="note"></span></div></div>`;
  const kv = (o) => Object.entries(o).map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('');
  $('tvCur').innerHTML = kv({ 'Undercut fill': cur.fill.toFixed(2), 'Weld index': cur.weld.toFixed(2), 'Skin under nozzle': cur.skin.toFixed(3) + ' mm', 'Time under nozzle': (cur.tNoz * 1000).toFixed(1) + ' ms', 'Fan h': cur.hFan.toFixed(0) + ' W/m²K', 'Device gains': `fan ${base.fanGain}, pressure ${base.pGain}` });
  let best = null;
  $('tClose').onclick = () => { m.hidden = true; m.innerHTML = ''; };
  $('tTrain').onclick = async () => {
    $('tTrain').disabled = true; const { net, valLoss } = await trainTuner(base, {}, (f, msg) => { $('tvBest').innerHTML = kv({ Status: `${msg} (${Math.round(f * 100)}%)` }); });
    const fixed = {}; if ($('tgHover').value.trim()) fixed.hover = +$('tgHover').value;
    best = tuneSettings(net, base, { fill: +$('tgFill').value, weld: +$('tgWeld').value, skin: +$('tgSkin').value }, fixed);
    const s = best.st;
    $('tvBest').innerHTML = kv({ 'Validation error': valLoss.toExponential(2), 'Skin fan': s.skinFan.toFixed(0) + '%', 'Aux fan': s.auxFan.toFixed(0) + '%', 'Chamber fan': s.chFan.toFixed(0) + '%', Hover: s.hover.toFixed(3) + ' mm', Overpressure: s.inject.toFixed(1) + '%', 'Pipe speed': s.v.toFixed(0) + ' mm/s', 'Fill (model check)': best.real.fill.toFixed(2), 'Weld (model check)': best.real.weld.toFixed(2) });
    $('tTrain').disabled = false; $('tApply').disabled = false;
  };
  $('tApply').onclick = () => {
    const s = best.st, r = v => String(+v.toFixed(3));
    Object.assign(S.over, { isoslice_enable: '1', isoslice_skin_pipe: '1', isoslice_skin_fan: r(s.skinFan), isoslice_aux_fan: r(s.auxFan), isoslice_chamber_fan: r(s.chFan), isoslice_hover: r(s.hover), isoslice_overpressure: r(s.inject), isoslice_pipe_speed: r(s.v) });
    $('tClose').click(); S.tab = 'IsoSlice'; renderProcess(); invalidate(); savePrefs(); status('Applied tuned skin-pipe settings');
  };
  $('tFit').onclick = async () => {
    const obs = [...document.querySelectorAll('#bands input')].filter(i => i.value.trim()).map(i => ({ fan: +i.dataset.fan, fill: +i.value }));
    if (obs.length < 2) { $('tFitOut').textContent = 'Enter at least two bands.'; return; }
    const g = fitDevice({ ...base, fanGain: 1, pGain: 1 }, obs); S.gains = { fanGain: g.fanGain, pGain: g.pGain }; await host.set('deviceGains', S.gains);
    $('tFitOut').textContent = `fan gain ${g.fanGain}, pressure gain ${g.pGain} (residual ${g.err.toFixed(3)}). Saved; retrain to use them.`;
  };
}

/* ---------------- wiring ---------------- */
$('tabPrepare').onclick = () => setMode('prepare'); $('tabPreview').onclick = () => setMode('preview');
$('btnImport').onclick = $('btnImport2').onclick = async () => importFiles(await host.openDialog());
$('btnDelete').onclick = () => S.sel >= 0 && remove(S.sel);
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => setView(b.dataset.view));
$('setSearch').oninput = () => { S.q = $('setSearch').value; renderProcess(); };
$('setSearch').onkeydown = e => { if (e.key === 'Escape') { $('setSearch').value = S.q = ''; renderProcess(); } };
(async () => { const shut = new Set((await host.get('shutSections')) || []); document.querySelectorAll('.sec').forEach(sec => { sec.classList.toggle('shut', shut.has(sec.dataset.sec)); sec.querySelector('.sh').onclick = e => { if (e.target.closest('.sa')) return; sec.classList.toggle('shut'); shut[sec.classList.contains('shut') ? 'add' : 'delete'](sec.dataset.sec); host.set('shutSections', [...shut]); }; }); })();
$('btnArrange').onclick = arrange; $('btnSlice').onclick = slice; $('btnExport').onclick = () => exportGcode(false); $('btnExport3mf').onclick = () => exportGcode(true);
$('savePreset').onclick = savePreset;
$('addFil').onclick = () => { if (S.fils.length >= 16) return; S.fils.push(S.fils.at(-1)); renderFilaments(); renderObjects(); invalidate(); savePrefs(); };
$('printerFilter').oninput = () => { PR.i = 0; showPrinterResults(); };
$('printerFilter').onfocus = showPrinterResults;
$('printerFilter').onblur = () => setTimeout(() => $('printerResults').hidden = true, 120);
$('printerFilter').onkeydown = e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); PR.i = Math.max(0, Math.min(PR.list.length - 1, PR.i + (e.key === 'ArrowDown' ? 1 : -1))); showPrinterResults(); }
  else if (e.key === 'Enter') { e.preventDefault(); pickPrinter(PR.i); }
  else if (e.key === 'Escape') { $('printerFilter').value = ''; $('printerResults').hidden = true; }
};
$('printer').onchange = () => { const [v, n] = $('printer').value.split('\u0000'); S.over = {}; selectPrinter(v, n, { fils: S.fils.map(f => f.name), bed: $('bedType').value }); };
$('process').onchange = () => { S.process = S.procList.find(p => p.name === $('process').value); S.over = {}; renderProcess(); invalidate(); savePrefs(); };
$('bedType').onchange = () => { renderPrinterInfo(); invalidate(); savePrefs(); };
host.onFiles(importFiles);
host.onMenu(cmd => ({ import: () => $('btnImport').click(), slice, export: () => exportGcode(false), delete: () => S.sel >= 0 && remove(S.sel), arrange, prepare: () => setMode('prepare'), preview: () => setMode('preview') })[cmd]?.());

(async () => {
  try {
    S.idx = await (await fetch('app://local/profiles/index.json')).json();
    const last = await host.get('last');
    const m = (last && S.idx.machines.find(x => x.name === last.printer && x.vendor === last.vendor)) || S.idx.machines.find(x => x.name === 'Bambu Lab H2D 0.4 nozzle') || S.idx.machines[0];
    S.machine = { name: m.name }; fillPrinterSelect();
    await selectPrinter(m.vendor, m.name, last && last.printer === m.name ? last : {});
    setMode('prepare'); renderObjects(); window.__ready = true;
  } catch (e) { status('Startup failed: ' + e.message, 'err'); console.error(e); }
})();
window.__app = { S, importFiles, slice, setMode, exportGcode, select, renderProcess };
