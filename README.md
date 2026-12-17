# WrapBead Slicer

A desktop slicer for FDM printers that adds an experimental toolpath strategy aimed at more even strength in all directions. Ordinary prints are weakest between layers. WrapBead prints each layer as separate round beads with small gaps between them. The next layer is shifted half a bead over, so each bead presses into a gap and wraps around the beads below it. It also prints **micro-dovetails and mushroom pegs** where two filaments meet, so materials that don't fuse chemically (PLA + TPU, PET-GF + PLA, PLA + PETG) are held together mechanically.

The printer, filament and process presets come from the [OrcaSlicer](https://github.com/SoftFever/OrcaSlicer) profile library: 73 vendors and about 1,250 printer and nozzle combinations. Start, end and tool-change G-code comes from those profiles, so ordinary slicing works on every printer Orca supports. The wrap-bead mode is a separate option that you turn on.

> **Status: 0.1, experimental.** The ordinary slicing path (walls, infill, top and bottom surfaces, supports, brim, prime tower, vase mode, multi-material) works and is tested, but it has had much less real-print testing than OrcaSlicer. Check the G-code in the preview before printing, and watch the first layers.

## Features

**Slicing**
- STL (binary and ASCII), OBJ and 3MF input, including 3MF components and transforms.
- Walls with seam control (aligned, nearest, back, random), wall order, and XY hole/contour and elephant-foot compensation.
- Sparse infill: grid, rectilinear, aligned rectilinear, line, zig-zag, gyroid, cubic, triangles, honeycomb and concentric. Patterns that aren't implemented fall back to the nearest one that is.
- Top, bottom, internal solid and bridge surfaces, with monotonic ordering and ironing.
- Adaptive layer height.
- Normal and tree supports, with interface layers and a build-plate-only option.
- Skirt, brim, prime tower and spiral vase.
- Multi-material through tool changes, using each profile's change and filament G-code.
- G-code flavors: Marlin, Marlin 2, Klipper, RepRapFirmware, and Bambu (`.gcode.3mf` export).
- Fan control from layer time, layer-time slowdown, acceleration commands, M73 progress, object labels (Klipper `EXCLUDE_OBJECT` and `M486`), and PNG thumbnails at the sizes the profile asks for.

**WrapBead mode** (process tab "WrapBead")
- Bead pitch `p = w + gap`. Layer height comes out automatically as `h = πw²/(4p)`, which makes each layer's volume equal one full slab.
- Every other layer is shifted half a pitch. Bead direction turns by a set angle every N layers. Walls are staggered ±p/4.
- A sine wave in the plane and an egg-crate wave in Z key the layers into each other. Extrusion flow follows the local layer thickness.
- **Multi-material interlocks:** dovetails along vertical boundaries between filaments, anchored to world coordinates and swapped every few layers. Tapered pegs where one filament sits on top of another.
- **Skin-pipe injection (experimental):** the nozzle hovers above the bead tops while the part fan freezes a skin. A little extra flow then pushes molten plastic into the undercut. The aux and chamber fans are driven too, on Bambu printers.
- **Cooling and injection tuner:**
  - A 1D conduction model plus a Poiseuille fill model of one bead.
  - A small neural network (6→28→28→3) trained on that model, which searches for fan, hover, overpressure and speed settings that hit your fill and weld targets.
  - A "fit to my printer" step that rescales the model to undercut fills you measure on a calibration print.

**App**
- Prepare and Preview tabs; printer search across every vendor; filament slots; process presets with per-setting overrides and saved user presets.
- Drag to move objects, plus rotate, scale and arrange; each object can be assigned a filament.
- Toolpath preview drawn on the GPU (one instanced box per segment), with layer and move sliders, playback, colouring by feature, filament or speed, and travel moves.

## Install and run

You need Node 20 or newer.

```sh
git clone https://github.com/mattiasrup-del/wrapbead-slicer
cd wrapbead-slicer
npm install
npm start
```

Installers for macOS, Windows and Linux are built by `npm run dist` (electron-builder). A `v*` tag builds them in CI and attaches them to a GitHub release. The macOS builds are not signed.

## Command line

```sh
npm run slice -- --list "H2D"                         # search printers
npm run slice -- --printer "Bambu Lab H2D 0.4 nozzle" -o cube.gcode.3mf cube.stl
npm run slice -- --printer "Prusa MK4 0.4 nozzle" --process "0.20mm Standard @MK4" \
  --set sparse_infill_density=25% --set enable_support=1 -o part.gcode part.stl
# wrap-bead, two filaments, the second model printed with filament 2
npm run slice -- --printer "Bambu Lab H2D 0.4 nozzle" --filament "Bambu PLA Basic @BBL H2D" \
  --filament2 "Bambu TPU 95A @BBL H2D" --wrapbead -o joint.gcode.3mf body.stl insert.stl:2
```

`--set key=value` takes any Orca process key, plus these `wrapbead_*` keys:

| Key | Default | Meaning |
|---|---|---|
| `wrapbead_enable` | 0 | Turn wrap-bead toolpaths on |
| `wrapbead_bead_width` | 112.5% | Bead width, in mm or as a % of the nozzle |
| `wrapbead_gap` | 0.2 × nozzle | Gap between beads |
| `wrapbead_start_angle` / `_turn_angle` / `_block_layers` | 45 / 60 / 4 | Bead direction schedule |
| `wrapbead_xy_amplitude` / `_xy_wavelength` | 0.375 × nozzle / 4 | In-plane wave |
| `wrapbead_z_amplitude` / `_z_wavelength` / `_z_ramp` | 0.2 × nozzle / 6 / 3 | Egg-crate Z wave |
| `wrapbead_interlock` | 1 | Dovetails and pegs between filaments |
| `wrapbead_dovetail_pitch` / `_neck` / `_head` / `_depth` / `_shift` | 6 / 2.25 / 3.75 / 3 × nozzle, 2 layers | Dovetail shape |
| `wrapbead_peg_pitch` / `_layers` / `_base` / `_neck` | 6 × nozzle / 3 / 0.7 / 0.35 | Z-peg shape |
| `wrapbead_skin_pipe` | 0 | Hover and skin-freeze injection |
| `wrapbead_hover` / `_skin_fan` / `_overpressure` / `_pipe_speed` | 0.1 mm / 100% / 3% / 80 mm/s | Skin-pipe settings |
| `wrapbead_aux_fan` / `_chamber_fan` | 0 / 0 | Bambu auxiliary and chamber fans (`M106 P2` / `P3`) |

## Layout

| Path | Contents |
|---|---|
| `src/engine/` | The slicer, with no dependencies beyond the vendored Clipper and fflate. It runs in Node, in a Web Worker, or in the browser. Files: `mesh` (parsing and slicing), `geom` (Clipper helpers), `planar` (walls and infill), `support`, `wrapbead`, `plan` (per-layer operations), `gcode` (writer and preview arrays), `macro` (Orca/PrusaSlicer placeholder language), `config` (presets to typed config), `cooling` (bead thermal model and tuner), `bambu3mf`. |
| `src/profiles/db.mjs` | Profile `inherits` and `include` resolution, plus compatibility checks (`compatible_printers`, `compatible_printers_condition`). |
| `profiles/` | Gzipped per-vendor bundles built from the Orca profiles by `npm run profiles`. The source checkout goes in `.cache/orca`. |
| `app/` | The Electron main process, preload, and renderer (three.js). |
| `cli/slice.mjs` | Command-line slicer. |
| `tests/` | `node --test` suites: the macro language, profile resolution across all vendors, and an engine check that sliced volume matches the mesh to within ±10%. |

`WB_SMOKE=<dir> npm start` runs a headless self-test of the app. It imports a cube, slices it, and writes screenshots and the G-code to `<dir>`.

## Known limitations

- The ordinary slicing path is new and much less tested than OrcaSlicer's. Some features are missing:
  - gap fill
  - overhang detection and overhang-speed slowdown
  - pressure-advance tuning
  - variable-width (Arachne) walls
  - painted supports and seams
  - per-object setting overrides
  - "by object" printing (the setting is read but not acted on)
- Bambu `.gcode.3mf` files follow the layout of Bambu Studio's exports: `Metadata/plate_1.gcode`, `.md5` and `slice_info.config`. They have **not** been tested on a printer or in Bambu Handy yet. Plain `.gcode` from the same slice can go on the SD card.
- On the H2D, filament 1 and 2 map to the profile's `T0`/`T1` tool-change G-code. How that maps to the left and right nozzles hasn't been checked on hardware.
- The skin-pipe fan lead time (`wrapbead_fan_lead`) is accepted but not yet used. The fan switches at the start of each bead move.
- The cooling and injection model uses literature-range material properties and estimated fan heat-transfer coefficients. It says the part fan **cannot** freeze a meaningful skin in the roughly 10 ms a bead spends under the nozzle. On that reading, near-zero hover plus overpressure does most of the work. Print the calibration bands and use "fit to my printer" before trusting its numbers.
- None of the strength claims for WrapBead have been measured yet. They are design intent until someone tensile-tests printed coupons.

## License

AGPL-3.0-or-later; see [LICENSE](LICENSE). The bundled printer, filament and process profiles are derived from OrcaSlicer, which is AGPL-3.0, and are pinned to commit `73b509b` of [SoftFever/OrcaSlicer](https://github.com/SoftFever/OrcaSlicer). Many of those profiles come originally from Bambu Studio and PrusaSlicer, both AGPL-3.0.

Third-party code:
- [Clipper](http://www.angusj.com/delphi/clipper.php) (clipper-lib 6.4.2), Boost Software License 1.0. Vendored in `src/vendor/clipper.mjs`.
- [fflate](https://github.com/101arrowz/fflate), MIT. Vendored in `src/vendor/fflate.mjs`.
- [three.js](https://threejs.org), MIT.
- [Electron](https://www.electronjs.org), MIT.
