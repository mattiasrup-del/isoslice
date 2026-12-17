// Packs G-code into a Bambu-style .gcode.3mf (Metadata/plate_1.gcode + md5 + slice_info.config).
// The layout follows files written by Bambu Studio; firmware acceptance is not guaranteed.
import { zipSync, strToU8 } from '../vendor/fflate.mjs';

export function md5(bytes) {
  const K = new Uint32Array(64), S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
  const len = bytes.length, nBlk = ((len + 8) >>> 6) + 1, M = new Uint32Array(nBlk * 16);
  for (let i = 0; i < len; i++) M[i >> 2] |= bytes[i] << ((i % 4) * 8);
  M[len >> 2] |= 0x80 << ((len % 4) * 8); M[nBlk * 16 - 2] = (len * 8) >>> 0; M[nBlk * 16 - 1] = Math.floor(len / 0x20000000);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let o = 0; o < M.length; o += 16) {
    let A = a0, B = b0, Cc = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let Fv, g; const r = i >> 4;
      if (r === 0) { Fv = (B & Cc) | (~B & D); g = i; } else if (r === 1) { Fv = (D & B) | (~D & Cc); g = (5 * i + 1) % 16; } else if (r === 2) { Fv = B ^ Cc ^ D; g = (3 * i + 5) % 16; } else { Fv = Cc ^ (B | ~D); g = (7 * i) % 16; }
      const tmp = D; D = Cc; Cc = B; const x = (A + Fv + K[i] + M[o + g]) >>> 0, s = S[r * 4 + (i % 4)];
      B = (B + ((x << s) | (x >>> (32 - s)))) >>> 0; A = tmp;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + Cc) >>> 0; d0 = (d0 + D) >>> 0;
  }
  return [a0, b0, c0, d0].map(v => [0, 8, 16, 24].map(s => ((v >>> s) & 255).toString(16).padStart(2, '0')).join('')).join('');
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/**
 * @param gcode string
 * @param info { stats, cfg, filamentPresets, modelId, thumbnail:Uint8Array(png)|null, nozzle }
 */
export function gcode3mf(gcode, info) {
  const g = strToU8(gcode), st = info.stats, F = info.cfg.filaments;
  const used = st.used.map((mm, i) => ({ i, mm, gr: st.grams[i] })).filter(u => u.mm > 0);
  const slice = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <header>
    <header_item key="X-BBL-Client-Type" value="slicer"/>
    <header_item key="X-BBL-Client-Version" value=""/>
  </header>
  <plate>
    <metadata key="index" value="1"/>
    <metadata key="printer_model_id" value="${esc(info.modelId || '')}"/>
    <metadata key="nozzle_diameters" value="${esc(info.nozzle)}"/>
    <metadata key="timelapse_type" value="0"/>
    <metadata key="prediction" value="${Math.round(st.time)}"/>
    <metadata key="weight" value="${st.grams.reduce((a, b) => a + b, 0).toFixed(2)}"/>
    <metadata key="outside" value="false"/>
    <metadata key="support_used" value="${info.cfg.support ? 'true' : 'false'}"/>
    <metadata key="label_object_enabled" value="false"/>
${used.map(u => `    <filament id="${u.i + 1}" tray_info_idx="${esc(info.filamentPresets[u.i]?.filament_id || '')}" type="${esc(F[u.i].type)}" color="${esc(F[u.i].colour || '#FFFFFF')}" used_m="${(u.mm / 1000).toFixed(2)}" used_g="${u.gr.toFixed(2)}"/>`).join('\n')}
  </plate>
</config>
`;
  const files = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="gcode" ContentType="text/x.gcode"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'),
    '3D/3dmodel.model': strToU8('<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">WrapBead Slicer</metadata><resources/><build/></model>'),
    'Metadata/plate_1.gcode': g,
    'Metadata/plate_1.gcode.md5': strToU8(md5(g).toUpperCase()),
    'Metadata/slice_info.config': strToU8(slice),
  };
  if (info.thumbnail) files['Metadata/plate_1.png'] = info.thumbnail;
  return zipSync(files, { level: 6 });
}
