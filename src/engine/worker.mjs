// Web Worker wrapper so slicing never blocks the UI.
import { slicePlate } from './index.mjs';
self.onmessage = async ({ data }) => {
  if (data.cmd !== 'slice') return;
  try {
    const r = await slicePlate(data.job, (f, msg) => self.postMessage({ type: 'progress', f, msg }));
    const p = r.preview, transfer = [p.pos.buffer, p.wh.buffer, p.role.buffer, p.fil.buffer, p.speed.buffer, p.tEnd.buffer, p.layerStart.buffer, p.travel.buffer, p.z.buffer];
    const { cfg, ...rest } = r;
    self.postMessage({ type: 'done', result: { ...rest, cfgSummary: { flavor: cfg.flavor, filaments: cfg.filaments, bbl: cfg.bbl, nozzle: cfg.nozzle, support: cfg.support, wb: cfg.wb } } }, transfer);
  } catch (e) { self.postMessage({ type: 'error', message: e.message, stack: e.stack }); }
};
