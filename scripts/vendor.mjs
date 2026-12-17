// Copies browser/worker-safe ES module builds of runtime dependencies into src/vendor,
// so the engine has no bare imports and runs unchanged in Node, Web Workers and Electron.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'src', 'vendor');
mkdirSync(out, { recursive: true });
const clip = readFileSync(join(root, 'node_modules/clipper-lib/clipper.js'), 'utf8');
writeFileSync(join(out, 'clipper.mjs'),
  '// clipper-lib 6.4.2 (Angus Johnson, Boost Software License 1.0), wrapped as an ES module.\n' +
  'const module = { exports: {} };\nconst self = globalThis;\nconst navigator = globalThis.navigator || { userAgent: "" };\n' +
  clip + '\nexport default module.exports;\n');
writeFileSync(join(out, 'fflate.mjs'),
  '// fflate 0.8.2 (MIT), ESM browser build.\n' + readFileSync(join(root, 'node_modules/fflate/esm/browser.js'), 'utf8'));
// three's OrbitControls lives under examples/, which electron-builder leaves out of packaged apps.
writeFileSync(join(out, 'OrbitControls.mjs'),
  '// three.js OrbitControls (MIT), copied from three/examples/jsm/controls.\n' + readFileSync(join(root, 'node_modules/three/examples/jsm/controls/OrbitControls.js'), 'utf8'));
console.log('vendored clipper.mjs, fflate.mjs and OrbitControls.mjs');
