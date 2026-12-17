import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync, unzipSync } from '../src/vendor/fflate.mjs';
import { ProfileDB } from '../src/profiles/db.mjs';
import { slicePlate, transform, gcode3mf, md5 } from '../src/engine/index.mjs';

const root = new URL('../profiles/', import.meta.url), idx = JSON.parse(readFileSync(new URL('index.json', root)));
const db = new ProfileDB(); for (const v of ['BBL', 'Prusa', 'Voron', 'Creality', 'OrcaFilamentLibrary', 'Custom']) db.addVendor(JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(new URL(`vendors/${v}.json.gz`, root))))));
function box(x, y, z) { const v = [[0,0,0],[x,0,0],[x,y,0],[0,y,0],[0,0,z],[x,0,z],[x,y,z],[0,y,z]], f = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]], t = new Float32Array(f.length * 9); let k = 0; for (const tri of f) for (const i of tri) for (const c of v[i]) t[k++] = c; return t; }
function presets(name, vendor) {
  const m = db.resolve('machine', name, vendor), fl = db.compatibleList('filament', m), pl = db.compatibleList('process', m);
  const f = fl.find(p => /Generic PLA|PLA Basic/.test(p.name)) || fl[0], p = pl.find(q => /0\.20mm/.test(q.name)) || pl[0];
  return { machine: m, filaments: m.nozzle_diameter.map(() => f), process: p };
}
const center = (m, t) => { const a = m.printable_area.map(s => s.split('x').map(Number)); return transform(t, { pos: [(Math.min(...a.map(p => p[0])) + Math.max(...a.map(p => p[0]))) / 2, (Math.min(...a.map(p => p[1])) + Math.max(...a.map(p => p[1]))) / 2, 0] }); };

test('solid cube extrudes about its own volume', async () => {
  const P = presets('Prusa MK4 0.4 nozzle', 'Prusa');
  const r = await slicePlate({ ...P, overrides: { sparse_infill_density: '100%', skirt_loops: '0', brim_type: 'no_brim' }, objects: [{ id: 0, name: 'cube', tris: center(P.machine, box(20, 20, 10)), filament: 0 }] });
  const vol = r.stats.used[0] * Math.PI * (1.75 / 2) ** 2 / (r.cfg.filaments[0].flowRatio || 1);
  assert.ok(vol > 4000 * 0.9 && vol < 4000 * 1.1, `extruded ${vol.toFixed(0)} mm³ for a 4000 mm³ cube`);
  assert.ok(!/NaN|undefined|Infinity/.test(r.gcode));
});
test('every flavor produces layers, temperatures and its start G-code', async () => {
  for (const [n, v] of [['Bambu Lab H2D 0.4 nozzle', 'BBL'], ['Prusa MK4 0.4 nozzle', 'Prusa'], ['Voron 2.4 350 0.4 nozzle', 'Voron'], ['Creality Ender-3 V3 SE 0.4 nozzle', 'Creality']]) {
    const P = presets(n, v), r = await slicePlate({ ...P, objects: [{ id: 0, name: 'cube', tris: center(P.machine, box(15, 15, 5)), filament: 0 }] });
    assert.equal(r.stats.layers, Math.round((5 - 0.2) / 0.2) + 1, n);
    assert.ok(r.gcode.includes(';LAYER_CHANGE') && /M10[49] S\d+|PRINT_START|START_PRINT/.test(r.gcode), n);
    assert.ok(!/NaN|undefined|Infinity/.test(r.gcode), n);
    assert.ok(r.stats.time > 60, n);
  }
});
test('two filaments with IsoSlice interlock and skin-pipe hover', async () => {
  const P = presets('Bambu Lab H2D 0.4 nozzle', 'BBL'), a = center(P.machine, box(30, 20, 6));
  const right = Float32Array.from(a); // second object overlaps the right half: material B takes it, dovetails lock the seam
  const half = transform(box(15, 20, 6), { pos: [P.machine.printable_area.map(s => +s.split('x')[0]).reduce((x, y) => Math.max(x, y)) / 2 + 7.5, P.machine.printable_area.map(s => +s.split('x')[1]).reduce((x, y) => Math.max(x, y)) / 2, 0] });
  const r = await slicePlate({ ...P, overrides: { isoslice_enable: '1', isoslice_skin_pipe: '1' }, objects: [{ id: 0, name: 'a', tris: right, filament: 0 }, { id: 1, name: 'b', tris: half, filament: 1 }] });
  assert.ok(r.stats.toolchanges > 5);
  assert.ok(r.stats.used[0] > 0 && r.stats.used[1] > 0);
  assert.equal(r.stats.layers, Math.round(6 / r.cfg.wb.h));
});
test('Bambu .gcode.3mf packs G-code with a matching md5', async () => {
  const P = presets('Bambu Lab X1 Carbon 0.4 nozzle', 'BBL'), r = await slicePlate({ ...P, objects: [{ id: 0, name: 'c', tris: center(P.machine, box(10, 10, 2)), filament: 0 }] });
  const z = unzipSync(gcode3mf(r.gcode, { stats: r.stats, cfg: r.cfg, filamentPresets: P.filaments, nozzle: '0.4' }));
  assert.equal(new TextDecoder().decode(z['Metadata/plate_1.gcode.md5']), md5(z['Metadata/plate_1.gcode']).toUpperCase());
  assert.equal(md5(new TextEncoder().encode('abc')), '900150983cd24fb0d6963f7d28e17f72');
});
