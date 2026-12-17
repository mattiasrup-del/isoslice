// Turns resolved Orca-format presets (strings and string arrays) into
//  1) a typed settings object the engine reads (cfg), and
//  2) the placeholder map that custom G-code templates expand against (machineVars).

export const BED_TYPES = {
  'Cool Plate': 'cool_plate_temp',
  'Engineering Plate': 'eng_plate_temp',
  'High Temp Plate': 'hot_plate_temp',
  'Textured PEI Plate': 'textured_plate_temp',
  'Textured Cool Plate': 'textured_cool_plate_temp',
  'SuperTack Plate': 'supertack_plate_temp',
};

const arr = v => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]);
const first = v => arr(v)[0];
export const n = (v, d = 0) => { const x = parseFloat(first(v)); return Number.isFinite(x) ? x : d; };
const b = (v, d = false) => { const x = first(v); return x === undefined ? d : x === '1' || x === 1 || x === true || x === 'true'; };
const s = (v, d = '') => { const x = first(v); return x === undefined || x === null ? d : String(x); };
// Value that may be absolute mm or a percentage of a reference (e.g. line width vs nozzle).
const pct = (v, ref, d) => { const x = first(v); if (x === undefined || x === '' || x === '0' || x === '0%') return d; const str = String(x); return str.endsWith('%') ? parseFloat(str) / 100 * ref : parseFloat(str) || d; };
// Filament value with "nil" meaning "use the printer's value".
const fil = (f, key, fallback) => { const x = first(f[key]); return x === undefined || x === 'nil' || x === '' ? fallback : x; };

export function bedTemps(filament, bedType) {
  const key = BED_TYPES[bedType] || 'hot_plate_temp';
  const t = n(filament[key], NaN), t0 = n(filament[key + '_initial_layer'], NaN);
  const fb = n(filament.hot_plate_temp, n(filament.bed_temperature, 60));
  return { bed: Number.isFinite(t) && t > 0 ? t : fb, bed0: Number.isFinite(t0) && t0 > 0 ? t0 : Number.isFinite(t) && t > 0 ? t : fb };
}

/**
 * @param machine   resolved machine preset
 * @param filaments array of resolved filament presets, one per filament slot
 * @param process   resolved process preset
 * @param over      user overrides {key: value} applied on top of the process (strings or numbers)
 */
export function buildConfig(machine, filaments, process, over = {}, opts = {}) {
  const P = { ...process, ...over }, M = machine, noz = n(M.nozzle_diameter, 0.4);
  const lw = pct(P.line_width, noz, noz * 1.05);
  const width = k => pct(P[k], noz, lw);
  const area = arr(M.printable_area).length ? arr(M.printable_area) : ['0x0', '220x0', '220x220', '0x220'];
  const bed = area.map(p => p.split('x').map(Number));
  const extruders = Math.max(1, arr(M.nozzle_diameter).length);
  const fl = filaments.map((f, i) => {
    const ex = Math.min(i, extruders - 1), temps = bedTemps(f, opts.bedType);
    return {
      name: f.name, type: s(f.filament_type, 'PLA'), colour: s(f.default_filament_colour, '') || s(f.filament_colour, '#cccccc'),
      temp: n(f.nozzle_temperature, 210), temp0: n(f.nozzle_temperature_initial_layer, n(f.nozzle_temperature, 210)),
      bed: temps.bed, bed0: temps.bed0, diameter: n(f.filament_diameter, 1.75), density: n(f.filament_density, 1.24), cost: n(f.filament_cost, 0),
      flowRatio: n(f.filament_flow_ratio, 1), maxVol: n(f.filament_max_volumetric_speed, 15),
      fanMin: n(f.fan_min_speed, 20), fanMax: n(f.fan_max_speed, 100), fanOffLayers: n(f.close_fan_the_first_x_layers, 1),
      slowLayerTime: n(f.slow_down_layer_time, 8), minSpeed: n(f.slow_down_min_speed, 10), fanBelowLayerTime: n(f.fan_cooling_layer_time, 60),
      overhangFan: n(f.overhang_fan_speed, 100), auxFan: n(f.additional_cooling_fan_speed, 0), chamberTemp: n(f.chamber_temperatures, 0),
      retract: n(fil(f, 'filament_retraction_length', arr(M.retraction_length)[ex]), 0.8),
      retractSpeed: n(fil(f, 'filament_retraction_speed', arr(M.retraction_speed)[ex]), 30),
      deretractSpeed: n(fil(f, 'filament_deretraction_speed', arr(M.deretraction_speed)[ex]), 0) || n(fil(f, 'filament_retraction_speed', arr(M.retraction_speed)[ex]), 30),
      zhop: n(fil(f, 'filament_z_hop', arr(M.z_hop)[ex]), 0.4),
      retractMinTravel: n(fil(f, 'filament_retraction_minimum_travel', arr(M.retraction_minimum_travel)[ex]), 1),
      wipe: b(fil(f, 'filament_wipe', arr(M.wipe)[ex])), wipeDist: n(fil(f, 'filament_wipe_distance', arr(M.wipe_distance)[ex]), 1),
      retractOnLayer: b(fil(f, 'filament_retract_when_changing_layer', arr(M.retract_when_changing_layer)[ex]), true),
      startGcode: s(f.filament_start_gcode), endGcode: s(f.filament_end_gcode), extruder: ex,
    };
  });
  const speed = (k, d) => n(P[k], d);
  const cfg = {
    machine: M.name, printerModel: s(M.printer_model, M.name), flavor: s(M.gcode_flavor, 'marlin'), nozzle: noz, extruders,
    bed, bedMin: [Math.min(...bed.map(p => p[0])), Math.min(...bed.map(p => p[1]))], bedMax: [Math.max(...bed.map(p => p[0])), Math.max(...bed.map(p => p[1]))],
    maxZ: n(M.printable_height, 250), bedExclude: arr(M.bed_exclude_area).filter(Boolean).map(p => p.split('x').map(Number)),
    relativeE: b(M.use_relative_e_distances, true), firmwareRetract: b(M.use_firmware_retraction),
    zhopType: s(M.z_hop_types, 'Normal Lift'), extruderOffsets: arr(M.extruder_offset).map(o => String(o).split('x').map(Number)),
    maxAccel: n(M.machine_max_acceleration_extruding, 10000), maxAccelTravel: n(M.machine_max_acceleration_travel, 0) || n(M.machine_max_acceleration_extruding, 10000),
    maxSpeedX: n(M.machine_max_speed_x, 500), maxSpeedZ: n(M.machine_max_speed_z, 20), jerk: n(M.machine_max_jerk_x, 9),
    emitLimits: s(M.emit_machine_limits_to_gcode, '1') === '1',
    gcode: {
      start: s(M.machine_start_gcode), end: s(M.machine_end_gcode), layerChange: s(M.layer_change_gcode), beforeLayer: s(M.before_layer_change_gcode),
      toolChange: s(M.change_filament_gcode), pause: s(M.machine_pause_gcode), timelapse: s(M.time_lapse_gcode), processStart: s(P.process_start_gcode ?? ''),
    },
    singleExtruderMM: b(M.single_extruder_multi_material) && extruders === 1,
    thumbnails: s(M.thumbnails, ''), bbl: /bambu|bbl/i.test(s(M.printer_model, '') + ' ' + (M.__vendor || '')),
    filaments: fl,
    // process
    layerHeight: n(P.layer_height, 0.2), firstLayer: n(P.initial_layer_print_height, n(P.layer_height, 0.2)),
    adaptive: b(P.adaptive_layer_height), adaptiveQuality: n(P.adaptive_layer_height_quality ?? over.adaptive_quality, 0.5),
    minLayer: n(arr(M.min_layer_height)[0], 0.07), maxLayer: n(arr(M.max_layer_height)[0], noz * 0.75),
    lineWidth: lw, w: { outer: width('outer_wall_line_width'), inner: width('inner_wall_line_width'), sparse: width('sparse_infill_line_width'), solid: width('internal_solid_infill_line_width'), top: width('top_surface_line_width'), first: width('initial_layer_line_width'), support: width('support_line_width') },
    walls: Math.round(n(P.wall_loops, 2)), wallOrder: s(P.wall_sequence, 'inner wall/outer wall'), topLayers: Math.round(n(P.top_shell_layers, 4)), bottomLayers: Math.round(n(P.bottom_shell_layers, 3)),
    topThickness: n(P.top_shell_thickness, 0), bottomThickness: n(P.bottom_shell_thickness, 0),
    infillDensity: n(P.sparse_infill_density, 15) / 100, infillPattern: s(P.sparse_infill_pattern, 'grid'), infillAngle: n(P.infill_direction, 45),
    solidPattern: s(P.internal_solid_infill_pattern, 'zig-zag'), topPattern: s(P.top_surface_pattern, 'monotonicline'), bottomPattern: s(P.bottom_surface_pattern, 'monotonic'),
    infillWallOverlap: n(P.infill_wall_overlap, 15) / 100, onlyOneWallTop: b(P.only_one_wall_top),
    seam: s(P.seam_position, 'aligned'), ironing: s(P.ironing_type, 'no ironing'), ironingFlow: n(P.ironing_flow, 10) / 100, ironingSpacing: n(P.ironing_spacing, 0.15), ironingSpeed: n(P.ironing_speed, 30),
    bridgeFlow: n(P.bridge_flow, 1), bridgeSpeed: speed('bridge_speed', 25), detectThinWall: b(P.detect_thin_wall), gapFill: s(P.gap_infill_speed, '') !== '0',
    support: b(P.enable_support), supportType: s(P.support_type, 'normal(auto)'), supportAngle: n(P.support_threshold_angle, 30) || 30, supportOnPlate: b(P.support_on_build_plate_only),
    supportTopZ: n(P.support_top_z_distance, 0.2), supportBottomZ: n(P.support_bottom_z_distance, 0.2), supportXY: n(P.support_object_xy_distance, 0.35),
    supportSpacing: n(P.support_base_pattern_spacing, 2.5), supportInterfaceLayers: Math.round(n(P.support_interface_top_layers, 2)), supportInterfaceSpacing: n(P.support_interface_spacing, 0.5),
    supportFilament: Math.max(0, n(P.support_filament, 0) - 1), supportInterfaceFilament: Math.max(0, n(P.support_interface_filament, 0) - 1),
    brimType: s(P.brim_type, 'auto_brim'), brimWidth: n(P.brim_width, 5), brimGap: n(P.brim_object_gap, 0.1),
    skirtLoops: Math.round(n(P.skirt_loops, 0)), skirtDistance: n(P.skirt_distance, 2), skirtHeight: Math.round(n(P.skirt_height, 1)),
    primeTower: b(P.enable_prime_tower, true), primeVolume: n(P.prime_volume, 45), towerWidth: n(P.prime_tower_width, 35),
    towerX: n(P.wipe_tower_x, NaN), towerY: n(P.wipe_tower_y, NaN), printSequence: s(P.print_sequence, 'by layer'),
    spiral: b(P.spiral_mode), excludeObject: b(P.exclude_object), labelObjects: s(P.gcode_label_objects, '1') !== '0',
    elephantFoot: n(P.elefant_foot_compensation, 0), xyHole: n(P.xy_hole_compensation, 0), xyContour: n(P.xy_contour_compensation, 0),
    speeds: {
      outer: speed('outer_wall_speed', 60), inner: speed('inner_wall_speed', 100), sparse: speed('sparse_infill_speed', 150), solid: speed('internal_solid_infill_speed', 120),
      top: speed('top_surface_speed', 80), bridge: speed('bridge_speed', 25), gap: speed('gap_infill_speed', 50), support: speed('support_speed', 80), supportInterface: speed('support_interface_speed', 60),
      travel: speed('travel_speed', 200), first: speed('initial_layer_speed', 30), firstInfill: speed('initial_layer_infill_speed', 60), ironing: n(P.ironing_speed, 30), tower: speed('prime_tower_speed', 0) || speed('inner_wall_speed', 100),
    },
    accel: {
      default: n(P.default_acceleration, 0), outer: n(P.outer_wall_acceleration, 0), inner: n(P.inner_wall_acceleration, 0), top: n(P.top_surface_acceleration, 0),
      sparse: pct(P.sparse_infill_acceleration, n(P.default_acceleration, 0), 0), travel: n(P.travel_acceleration, 0), first: n(P.initial_layer_acceleration, 0), bridge: pct(P.bridge_acceleration, n(P.outer_wall_acceleration, 0), 0),
    },
    // IsoSlice process extensions (stored as isoslice_* keys in user presets)
    wb: {
      enable: b(P.isoslice_enable), gap: n(P.isoslice_gap, noz * 0.2), beadWidth: pct(P.isoslice_bead_width, noz, noz * 1.125), flow: n(P.isoslice_flow, 1),
      staggerWalls: b(P.isoslice_stagger_walls, true), xyAmp: n(P.isoslice_xy_amplitude, noz * 0.375), xyLen: n(P.isoslice_xy_wavelength, 4),
      zAmp: n(P.isoslice_z_amplitude, noz * 0.2), zLen: n(P.isoslice_z_wavelength, 6), zRamp: Math.round(n(P.isoslice_z_ramp, 3)),
      ang0: n(P.isoslice_start_angle, 45), angStep: n(P.isoslice_turn_angle, 60), block: Math.max(1, Math.round(n(P.isoslice_block_layers, 4))),
      interlock: b(P.isoslice_interlock, true), dtPeriod: n(P.isoslice_dovetail_pitch, noz * 6), dtNeck: n(P.isoslice_dovetail_neck, noz * 2.25), dtHead: n(P.isoslice_dovetail_head, noz * 3.75),
      dtDepth: n(P.isoslice_dovetail_depth, noz * 3), dtShift: Math.max(1, Math.round(n(P.isoslice_dovetail_shift, 2))), ifaceStagger: b(P.isoslice_interface_stagger, true),
      pegPeriod: n(P.isoslice_peg_pitch, noz * 6), pegLayers: Math.max(1, Math.round(n(P.isoslice_peg_layers, 3))), pegMax: n(P.isoslice_peg_base, 0.7), pegMin: n(P.isoslice_peg_neck, 0.35),
      pipe: b(P.isoslice_skin_pipe), hover: n(P.isoslice_hover, 0.1), skinFan: n(P.isoslice_skin_fan, 100), fanLead: n(P.isoslice_fan_lead, 0.8),
      inject: n(P.isoslice_overpressure, 3), pipeSpeed: n(P.isoslice_pipe_speed, 80), auxFan: n(P.isoslice_aux_fan, 0), chamberFan: n(P.isoslice_chamber_fan, 0),
    },
  };
  if (cfg.wb.enable) { const p = cfg.wb.beadWidth + cfg.wb.gap; cfg.wb.p = p; cfg.wb.h = +(Math.PI * cfg.wb.beadWidth ** 2 / (4 * p)).toFixed(3); }
  return cfg;
}

/** Placeholder map for custom G-code, mirroring the names OrcaSlicer exposes to templates. */
export function machineVars(machine, filaments, process, job = {}) {
  const v = {};
  for (const src of [process || {}, machine]) for (const [k, val] of Object.entries(src)) if (!k.startsWith('__')) v[k] = val;
  const F = filaments.filter(Boolean);
  // filament settings become per-filament arrays
  const keys = new Set(F.flatMap(f => Object.keys(f)));
  for (const k of keys) if (!k.startsWith('__') && !['name', 'inherits', 'type', 'from', 'instantiation', 'compatible_printers', 'compatible_printers_condition'].includes(k)) v[k] = F.map(f => first(f[k]) ?? '');
  const bedType = job.bedType || 'Textured PEI Plate', temps = F.map(f => bedTemps(f, bedType));
  const used = job.usedFilaments || F.map((_, i) => i), init = job.initialFilament ?? used[0] ?? 0;
  const [x0, y0, x1, y1] = job.bbox || [0, 0, 0, 0];
  const area = arr(machine.printable_area).map(p => p.split('x').map(Number)), bx = area.map(p => p[0]), by = area.map(p => p[1]);
  const now = new Date();
  Object.assign(v, {
    curr_bed_type: bedType, bed_temperature: temps.map(t => t.bed), bed_temperature_initial_layer: temps.map(t => t.bed0),
    bed_temperature_initial_layer_single: temps[init]?.bed0 ?? 60, first_layer_bed_temperature: temps.map(t => t.bed0), first_layer_temperature: F.map(f => first(f.nozzle_temperature_initial_layer)),
    temperature: F.map(f => first(f.nozzle_temperature)), initial_extruder: init, initial_tool: init, current_extruder: init, initial_filament_id: init, initial_no_support_extruder: init,
    initial_no_support_filament_id: init, current_filament_id: init, next_extruder: init, next_filament_id: init, previous_extruder: -1,
    filament_extruder_id: F.map((_, i) => Math.min(i, Math.max(1, arr(machine.nozzle_diameter).length) - 1)), filament_map: F.map((_, i) => i + 1),
    is_extruder_used: arr(machine.nozzle_diameter).map((_, e) => used.some(i => Math.min(i, arr(machine.nozzle_diameter).length - 1) === e)),
    first_layer_print_min: [x0, y0], first_layer_print_max: [x1, y1], first_layer_print_size: [x1 - x0, y1 - y0],
    print_bed_min: [Math.min(...bx), Math.min(...by)], print_bed_max: [Math.max(...bx), Math.max(...by)], print_bed_size: [Math.max(...bx) - Math.min(...bx), Math.max(...by) - Math.min(...by)],
    first_layer_height: first(process?.initial_layer_print_height) ?? 0.2, initial_layer_print_height: first(process?.initial_layer_print_height) ?? 0.2,
    total_layer_count: job.layers ?? 0, max_layer_z: job.maxZ ?? 0, max_print_z: job.maxZ ?? 0, layer_num: 0, layer_z: 0,
    has_wipe_tower: !!job.tower, enable_prime_tower: !!job.tower, plate_name: job.plateName || 'plate', timestamp: now.toISOString(),
    year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate(), hour: now.getHours(), minute: now.getMinutes(), second: now.getSeconds(),
    total_toolchanges: job.toolchanges ?? 0, num_extruders: arr(machine.nozzle_diameter).length, used_tools: used,
    outer_wall_volumetric_speed: n(process?.outer_wall_speed, 60) * n(machine.nozzle_diameter, 0.4) * n(process?.layer_height, 0.2),
    filament_area: F.map(f => Math.PI * (n(f.filament_diameter, 1.75) / 2) ** 2), is_all_bbl_filament: false, z_offset: first(machine.z_offset) ?? 0,
    adaptive_bed_mesh_min: [x0, y0], adaptive_bed_mesh_max: [x1, y1], bed_mesh_probe_count: [5, 5], bed_mesh_algo: 'bicubic',
    overall_chamber_temperature: Math.max(0, ...F.map(f => n(f.chamber_temperatures, 0))), chamber_temperature: F.map(f => n(f.chamber_temperatures, 0)),
    first_non_support_filaments: F.map((_, i) => i), first_filaments: F.map((_, i) => i), most_used_physical_extruder_id: 0,
    activate_air_filtration: F.map(f => first(f.activate_air_filtration) ?? 0), during_print_exhaust_fan_speed_num: F.map(f => first(f.during_print_exhaust_fan_speed) ?? 0),
    support_air_filtration: first(machine.support_air_filtration) ?? 0, spiral_mode: first(process?.spiral_mode) ?? 0, timelapse_type: first(process?.timelapse_type) ?? 0,
    print_sequence: first(process?.print_sequence) ?? 'by layer', printer_preset: machine.name, print_preset: process?.name ?? '', filament_preset: F.map(f => f.name),
    print_settings_id: process?.name ?? '', printer_settings_id: machine.name, filament_settings_id: F.map(f => f.name),
    nozzle_diameter_at_nozzle_id: arr(machine.nozzle_diameter), initial_nozzle_id: 0, current_nozzle_id: 0, next_nozzle_id: 0, current_hotend: 0, next_hotend: 0, initial_no_support_hotend: 0,
    max_print_height: first(machine.printable_height) ?? 250, input_filename: job.filename || "plate", input_filename_base: (job.filename || "plate").replace(/\.[^.]+$/, ""),
    extruded_weight_total: job.weight ?? 0, extruded_volume: F.map(() => 0), toolchange_count: 0, e_retracted: F.map(() => 0),
  }, job.extra || {});
  return v;
}
