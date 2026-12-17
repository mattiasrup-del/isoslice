// Builds profiles/ from an OrcaSlicer checkout (resources/profiles, JSON only).
// Usage: node scripts/build-profiles.mjs [path-to-orca-checkout]   (default .cache/orca)
// Get the checkout with:
//   git clone --filter=blob:none --no-checkout --depth 1 https://github.com/SoftFever/OrcaSlicer.git .cache/orca
//   git -C .cache/orca sparse-checkout set --no-cone '/resources/profiles/**/*.json' '/resources/profiles/*.json'
//   git -C .cache/orca checkout
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { gzipSync } from '../src/vendor/fflate.mjs';
import { ProfileDB } from '../src/profiles/db.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const orca = process.argv[2] || join(root, '.cache/orca');
const src = join(orca, 'resources/profiles'), out = join(root, 'profiles');
rmSync(join(out, 'vendors'), { recursive: true, force: true }); mkdirSync(join(out, 'vendors'), { recursive: true });
const readJSON = f => JSON.parse(readFileSync(f, 'utf8').replace(/^﻿/, ''));
const walk = d => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : n.endsWith('.json') ? [p] : []; });
const KEEP_MODEL = ['name', 'type', 'nozzle_diameter', 'default_materials', 'family', 'machine_tech', 'model_id', 'bed_model', 'bed_texture', 'hotend_model'];
const db = new ProfileDB(), vendors = [];
let commit = 'unknown'; try { commit = execSync('git rev-parse HEAD', { cwd: orca }).toString().trim(); } catch (e) {}
for (const f of readdirSync(src).filter(n => n.endsWith('.json'))) {
  const id = f.replace(/\.json$/, ''), dir = join(src, id); let meta; try { meta = readJSON(join(src, f)); } catch (e) { continue; }
  let files = []; try { files = walk(dir); } catch (e) { continue; }
  const profiles = [];
  for (const p of files) { try { const o = readJSON(p); if (o && o.type && o.name) profiles.push(o.type === 'machine_model' ? Object.fromEntries(Object.entries(o).filter(([k]) => KEEP_MODEL.includes(k))) : o); } catch (e) { console.warn('skip', p, e.message); } }
  const bundle = { vendor: id, name: meta.name || id, version: meta.version || '', profiles };
  writeFileSync(join(out, 'vendors', id + '.json.gz'), gzipSync(new TextEncoder().encode(JSON.stringify(bundle)), { level: 9 }));
  db.addVendor(bundle); vendors.push({ id, name: bundle.name, version: bundle.version, count: profiles.length });
}
const machines = [];
for (const { name, vendor } of db.list('machine')) {
  try { const m = db.resolve('machine', name, vendor); if (!m.printable_area) continue; machines.push({ name, vendor, model: m.printer_model || name, nozzle: String([].concat(m.nozzle_diameter)[0] || ''), extruders: [].concat(m.nozzle_diameter).length, flavor: m.gcode_flavor || 'marlin' }); } catch (e) { console.warn('resolve', name, e.message); }
}
machines.sort((a, b) => a.vendor.localeCompare(b.vendor) || a.name.localeCompare(b.name));
writeFileSync(join(out, 'index.json'), JSON.stringify({ source: 'https://github.com/SoftFever/OrcaSlicer', commit, built: new Date().toISOString().slice(0, 10), license: 'AGPL-3.0', vendors, machines }));
console.log(`${vendors.length} vendors, ${machines.length} printers, commit ${commit.slice(0, 10)}`);
