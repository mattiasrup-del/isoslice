// Engine entry point: presets + plate → G-code, preview data and stats.
import { buildConfig } from './config.mjs';
import { plan } from './plan.mjs';
import { writeGcode } from './gcode.mjs';
export { gcode3mf, md5 } from './bambu3mf.mjs';
export { parseSTL, parseOBJ, parse3MF, transform, bbox, concat } from './mesh.mjs';
export { buildConfig } from './config.mjs';
export { ROLES } from './plan.mjs';

/**
 * @param job { machine, filaments:[...], process, overrides, bedType, objects:[{id,name,tris,filament}], thumbnails, filename }
 */
export async function slicePlate(job, progress = () => {}) {
  const cfg = buildConfig(job.machine, job.filaments, job.process, job.overrides || {}, { bedType: job.bedType });
  const res = await plan({ objects: job.objects }, cfg, progress);
  progress(0.93, 'Writing G-code');
  const out = writeGcode(res, cfg, { machine: job.machine, filaments: job.filaments, process: job.process }, { bedType: job.bedType, thumbnails: job.thumbnails, filename: job.filename });
  progress(1, 'Done');
  return { ...out, warnings: [...res.warns, ...out.warnings], cfg, objects: res.objects };
}
