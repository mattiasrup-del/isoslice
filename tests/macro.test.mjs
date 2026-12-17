import test from 'node:test';
import assert from 'node:assert/strict';
import { expand, evalExpr } from '../src/engine/macro.mjs';

test('placeholders, arrays and legacy syntax', () => {
  const v = { bed_temperature: ['60', '65'], initial_extruder: 1, nozzle_temperature: ['210', '230'], layer_z: 0.2 };
  assert.equal(expand('M140 S[bed_temperature_0] M104 S{nozzle_temperature[initial_extruder]}', v).text, 'M140 S60 M104 S230');
  assert.equal(expand('Z{layer_z + 0.4}', v).text, 'Z0.6');
});
test('if / elsif / else and locals', () => {
  const tpl = '{local t = 3}{if t > 5}big{elsif t == 3}three{else}small{endif}';
  assert.equal(expand(tpl, {}).text, 'three');
  assert.equal(expand('{if curr_bed_type=="Textured PEI Plate"}G29.1 Z-0.02{endif}', { curr_bed_type: 'Textured PEI Plate' }).text, 'G29.1 Z-0.02');
});
test('functions and regex conditions', () => {
  assert.equal(evalExpr('printer_notes=~/.*PRINTER_VENDOR_PRUSA3D.*/ and nozzle_diameter[0]==0.4', { printer_notes: 'x PRINTER_VENDOR_PRUSA3D y', nozzle_diameter: ['0.4'] }), true);
  assert.equal(expand('{max(2, 5)} {min(2,5)} {int(3.7)} {interpolate_table(5, (0,0), (10,100))}', {}).text, '5 2 3 50');
  assert.equal(expand('{if one_of(filament_type[0], "PLA", "PETG")}ok{endif}', { filament_type: ['PETG'] }).text, 'ok');
});
test('unknown variables warn instead of failing', () => {
  const r = expand('A{does_not_exist}B', {});
  assert.equal(r.text, 'A0B'); assert.ok(r.warnings.length === 1);
});
