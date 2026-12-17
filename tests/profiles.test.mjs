import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from '../src/vendor/fflate.mjs';
import { ProfileDB } from '../src/profiles/db.mjs';
import { expand } from '../src/engine/macro.mjs';
import { machineVars } from '../src/engine/config.mjs';

const load = id => JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(new URL(`../profiles/vendors/${id}.json.gz`, import.meta.url)))));
const db = new ProfileDB(); for (const v of ['BBL', 'OrcaFilamentLibrary', 'Prusa', 'Creality', 'Voron', 'Custom']) db.addVendor(load(v));

test('H2D resolves with two extruders and real start G-code', () => {
  const m = db.resolve('machine', 'Bambu Lab H2D 0.4 nozzle', 'BBL');
  assert.equal([].concat(m.nozzle_diameter).length, 2);
  assert.match(m.machine_start_gcode, /machine: H2D/);
});
test('compatible filament and process presets exist for common printers', () => {
  for (const [n, v] of [['Bambu Lab H2D 0.4 nozzle', 'BBL'], ['Prusa MK4 0.4 nozzle', 'Prusa'], ['Creality Ender-3 V3 SE 0.4 nozzle', 'Creality']]) {
    const m = db.resolve('machine', n, v); assert.ok(m, n);
    assert.ok(db.compatibleList('filament', m).length > 5, n + ' filaments');
    assert.ok(db.compatibleList('process', m).length > 2, n + ' processes');
  }
});
test('start G-code of several vendors expands without macro errors', () => {
  for (const [n, v] of [['Bambu Lab H2D 0.4 nozzle', 'BBL'], ['Bambu Lab X1 Carbon 0.4 nozzle', 'BBL'], ['Prusa MK4 0.4 nozzle', 'Prusa'], ['Creality Ender-3 V3 SE 0.4 nozzle', 'Creality']]) {
    const m = db.resolve('machine', n, v), f = db.compatibleList('filament', m)[0], p = db.compatibleList('process', m)[0];
    const vars = machineVars(m, [f, f], p, { bedType: 'Textured PEI Plate', bbox: [100, 100, 150, 150], layers: 50, maxZ: 10 });
    const r = expand(m.machine_start_gcode, vars);
    assert.ok(!/macro error/.test(r.text), n);
    assert.ok(r.text.length > 50, n);
    const hard = r.warnings.filter(w => !/unknown variable/.test(w));
    assert.deepEqual(hard, [], n + ': ' + hard.join('; '));
  }
});
