#!/usr/bin/env node
// Command-line slicing: node cli/slice.mjs --printer "Bambu Lab H2D 0.4 nozzle" --filament "Bambu PLA Basic @BBL H2D" \
//   [--filament2 NAME] [--process NAME] [--set key=value ...] [--wrapbead] [--bed "Textured PEI Plate"] -o out.gcode model.stl [model2.stl:2]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { gunzipSync } from '../src/vendor/fflate.mjs';
import { ProfileDB } from '../src/profiles/db.mjs';
import { slicePlate, parseSTL, parseOBJ, parse3MF, transform, bbox, gcode3mf } from '../src/engine/index.mjs';

const args = process.argv.slice(2), opt = { set: {}, models: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--printer') opt.printer = args[++i]; else if (a === '--filament') opt.filament = args[++i]; else if (a === '--filament2') opt.filament2 = args[++i];
  else if (a === '--process') opt.process = args[++i]; else if (a === '--bed') opt.bed = args[++i]; else if (a === '-o') opt.out = args[++i];
  else if (a === '--set') { const [k, ...v] = args[++i].split('='); opt.set[k] = v.join('='); } else if (a === '--wrapbead') opt.set.wrapbead_enable = '1';
  else if (a === '--list') opt.list = args[++i] ?? ''; else opt.models.push(a);
}
const root = new URL('../profiles/', import.meta.url), idx = JSON.parse(readFileSync(new URL('index.json', root)));
if (opt.list !== undefined) { for (const m of idx.machines.filter(m => m.name.toLowerCase().includes(opt.list.toLowerCase()))) console.log(`${m.vendor}\t${m.name}`); process.exit(0); }
const db = new ProfileDB(), load = id => db.addVendor(JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(new URL(`vendors/${id}.json.gz`, root))))));
const mi = idx.machines.find(m => m.name === opt.printer); if (!mi) { console.error('Unknown printer. Use --list <text> to search.'); process.exit(1); }
for (const v of new Set([mi.vendor, 'OrcaFilamentLibrary', 'Custom'])) load(v);
const machine = db.resolve('machine', mi.name, mi.vendor), fl = db.compatibleList('filament', machine), pl = db.compatibleList('process', machine);
const pick = (list, name, what) => { if (!name) return (what === 'process' ? [/^0\.20mm Standard/, /0\.20mm/, /Standard/] : [/^Bambu PLA Basic/, /^Generic PLA( @|$)/, /PLA/]).map(re => list.find(p => re.test(p.name))).find(Boolean) || list[0]; const p = list.find(q => q.name === name); if (!p) { console.error(`Unknown ${what} "${name}". Options:\n` + list.slice(0, 40).map(q => '  ' + q.name).join('\n')); process.exit(1); } return p; };
const process_ = pick(pl, opt.process, 'process'), f1 = pick(fl, opt.filament, 'filament'), f2 = opt.filament2 ? pick(fl, opt.filament2, 'filament') : f1;
const filaments = Array.from({ length: Math.max(2, machine.nozzle_diameter.length) }, (_, i) => (i ? f2 : f1));
const objects = []; let id = 0;
for (const spec of opt.models) {
  const [file, fil] = spec.split(/:(?=\d+$)/), buf = readFileSync(file), ext = file.toLowerCase().split('.').pop();
  const parts = ext === '3mf' ? parse3MF(buf) : [{ name: basename(file), tris: ext === 'obj' ? parseOBJ(buf) : parseSTL(buf) }];
  for (const p of parts) objects.push({ id: id++, name: p.name, tris: p.tris, filament: (+fil || 1) - 1 });
}
// arrange side by side around the bed centre
const [bx0, by0] = [Math.min(...machine.printable_area.map(p => +p.split('x')[0])), Math.min(...machine.printable_area.map(p => +p.split('x')[1]))], [bx1, by1] = [Math.max(...machine.printable_area.map(p => +p.split('x')[0])), Math.max(...machine.printable_area.map(p => +p.split('x')[1]))];
const sizes = objects.map(o => { const b = bbox(o.tris); return b[3] - b[0]; }), total = sizes.reduce((a, b) => a + b + 5, -5); let x = (bx0 + bx1) / 2 - total / 2;
objects.forEach((o, i) => { o.tris = transform(o.tris, { pos: [x + sizes[i] / 2, (by0 + by1) / 2, 0] }); x += sizes[i] + 5; });
const t0 = Date.now();
const r = await slicePlate({ machine, filaments, process: process_, overrides: opt.set, bedType: opt.bed || 'Textured PEI Plate', objects, filename: opt.models[0] }, (f, m) => process.stderr.write(`\r${Math.round(f * 100)}% ${m}          `));
process.stderr.write('\n');
const out = opt.out || 'out.gcode';
if (out.endsWith('.3mf')) writeFileSync(out, gcode3mf(r.gcode, { stats: r.stats, cfg: r.cfg, filamentPresets: filaments, nozzle: String(machine.nozzle_diameter[0]) }));
else writeFileSync(out, r.gcode);
const s = r.stats; console.log(`${out}: ${s.layers} layers, ${(s.time / 60).toFixed(1)} min, ${s.grams.filter(g => g > 0).map(g => g.toFixed(1) + ' g').join(' + ')}, ${s.toolchanges} tool changes, sliced in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const w of r.warnings) console.log('warning:', w);
