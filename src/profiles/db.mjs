// Orca/Bambu-format profile database: inheritance ("inherits"), template includes ("include"),
// vendor-scoped name lookup, and printer compatibility rules for filament and process presets.
import { evalExpr } from '../engine/macro.mjs';

const SHARED = ['OrcaFilamentLibrary', 'Custom'];
const META = new Set(['inherits', 'include', 'instantiation', 'from', 'setting_id', 'base_id', 'filament_id', 'version', 'is_custom_defined', 'description']);

export class ProfileDB {
  constructor() { this.raw = new Map(); this.cache = new Map(); this.vendors = new Map(); }
  /** Add one vendor bundle: { vendor, name, version, profiles: [obj, ...] } */
  addVendor(bundle) {
    this.vendors.set(bundle.vendor, { name: bundle.name, version: bundle.version });
    for (const p of bundle.profiles) {
      if (!p || !p.type || !p.name) continue;
      const key = `${p.type === 'machine_model' ? 'machine_model' : p.type}:${p.name}`;
      if (!this.raw.has(key)) this.raw.set(key, []);
      this.raw.get(key).push({ vendor: bundle.vendor, obj: p });
    }
    this.cache.clear();
  }
  find(type, name, vendor) {
    const l = this.raw.get(`${type}:${name}`); if (!l) return null;
    return l.find(e => e.vendor === vendor) || l.find(e => SHARED.includes(e.vendor)) || l[0];
  }
  /** Fully resolved profile (parents and includes merged, child wins). */
  resolve(type, name, vendor, seen = new Set()) {
    const ck = `${type}:${vendor}:${name}`; if (this.cache.has(ck)) return this.cache.get(ck);
    const e = this.find(type, name, vendor); if (!e) return null;
    if (seen.has(ck)) throw new Error(`inheritance loop at ${name}`); seen.add(ck);
    const own = e.obj, out = {};
    if (own.inherits) { const par = this.resolve(type, own.inherits, e.vendor, seen); if (par) Object.assign(out, par); }
    for (const inc of [].concat(own.include || [])) { const p = this.resolve(type, inc, e.vendor, seen); if (p) for (const [k, v] of Object.entries(p)) if (!META.has(k) && k !== 'name' && k !== 'type') out[k] = v; }
    for (const [k, v] of Object.entries(own)) if (k !== 'include') out[k] = v;
    out.__vendor = e.vendor; out.inherits = own.inherits || '';
    this.cache.set(ck, out); return out;
  }
  list(type, vendors) {
    const out = [];
    for (const [key, l] of this.raw) { if (!key.startsWith(type + ':')) continue; for (const e of l) if ((!vendors || vendors.includes(e.vendor)) && String(e.obj.instantiation) === 'true') out.push({ name: e.obj.name, vendor: e.vendor }); }
    return out;
  }
  /** Is a resolved filament/process preset usable on a resolved printer? */
  static compatible(preset, printer, processPreset) {
    const list = preset.compatible_printers;
    if (Array.isArray(list) && list.length) { if (!list.includes(printer.name)) return false; }
    const cond = preset.compatible_printers_condition;
    if (cond && String(cond).trim()) { try { if (!evalExpr(String(cond), printer)) return false; } catch (e) { return false; } }
    const pc = preset.compatible_prints_condition;
    if (processPreset && pc && String(pc).trim()) { try { if (!evalExpr(String(pc), processPreset)) return false; } catch (e) { return true; } }
    return true;
  }
  compatibleList(type, printer) {
    const vendors = [printer.__vendor, ...SHARED];
    return this.list(type, vendors).map(e => this.resolve(type, e.name, e.vendor)).filter(p => p && ProfileDB.compatible(p, printer));
  }
}
