// ── the brain: a knot of light on the landing stage ─────────────────────────
// The landing is the same room as the two portals — a deep-void stage with
// fibre-optic light held in shape. The brain is 160 neural ribbons: cortex
// folds, longitudinal tracts, commissural crossings, cerebellar folia and the
// stem, all generated from maths and drawn as glowing tubes.
//
// Two engines, one API: WebGL when the machine has it, a 2D cast that strokes
// the *same* polylines when it does not, so the front door is never blank and
// the browser checks always have a picture to measure.

import { createHolo, HOLO } from "./holo-lib.js";

const TAU = Math.PI * 2;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

// Resting attitude: ~30 degrees off profile, so the frontal and temporal lobes,
// the Sylvian fissure, the cerebellum and the brainstem all show on load.
export const RESTING_YAW = -0.52;
export const RESTING_PITCH = 0.13;

// The cerebrum is an ellipsoid: length (front-back) > width (left-right) >
// height, with the crown flatter than the base.
const HEMI = { x: 0.82, y: 0.62, yLow: 0.78 };

const MOTE_COUNT = 280;

// Tube detail per tessellation step. The ribbon count never changes — only how
// many segments each pipe is cut into, which is the whole vertex cost.
const DETAIL_LEVELS = [
  { name: "low", segments: 12, radial: 3 },
  { name: "mid", segments: 20, radial: 4 },
  { name: "high", segments: 30, radial: 5 },
];
const FRAME_BUDGET_MS = 16.6;
const SPAN_WARMUP_FRAMES = 40;
const SPAN_SLOW_FRAMES = 45;

// The adaptive-detail rule, as one pure function so it can be tested without a
// GPU: count consecutive frames over the budget, and ask for a coarser cut once
// the count runs out. Returns the new counter and whether to step down.
export function adaptiveDecision(
  frameMs,
  slowCount,
  frames,
  { warmup = SPAN_WARMUP_FRAMES, budget = FRAME_BUDGET_MS, span = SPAN_SLOW_FRAMES } = {},
) {
  if (frames <= warmup) return { slow: 0, degrade: false };
  const slow = frameMs > budget ? slowCount + 1 : 0;
  return { slow, degrade: slow >= span };
}

export function brainPalette(root) {
  const el = root || document.documentElement;
  const cs = getComputedStyle(el);
  const read = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    bg1: read("--brain-bg-1", HOLO.void),
    bg2: read("--brain-bg-2", "#061435"),
    silver: read("--brain-silver", "#9FD8FF"),
    cyan: read("--brain-cyan", HOLO.cyan),
    violet: read("--brain-violet", HOLO.cobalt),
    ivory: read("--brain-ivory", HOLO.ice),
    glow: read("--brain-glow", "#4FD4FF"),
  };
}

export function rgb(hex) {
  const raw = String(hex || "").trim().replace("#", "");
  const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw;
  const n = Number.parseInt(full.slice(0, 6), 16);
  if (Number.isNaN(n)) return [232, 238, 245];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgba(hex, alpha) {
  const [r, g, b] = rgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const gauss = (v, mu, sigma) => Math.exp(-((v - mu) ** 2) / (2 * sigma * sigma));

const norm3 = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

const cross3 = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// Rodrigues rotation: turn v around the unit axis k by `angle`.
const rotateAround = (v, k, angle) => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const d = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
  const cx = k[1] * v[2] - k[2] * v[1];
  const cy = k[2] * v[0] - k[0] * v[2];
  const cz = k[0] * v[1] - k[1] * v[0];
  return [
    v[0] * c + cx * s + k[0] * d * (1 - c),
    v[1] * c + cy * s + k[1] * d * (1 - c),
    v[2] * c + cz * s + k[2] * d * (1 - c),
  ];
};

// The lateral (Sylvian) fissure, as a curve in the side profile: it starts low
// and forward under the frontal lobe, runs back, then lifts into the parietal
// lobe. Points are [z (front +), y (up +)].
const SYLVIAN = (() => {
  const p0 = [0.66, -0.28];
  const p1 = [0.22, -0.32];
  const p2 = [-0.28, 0.02];
  const pts = [];
  for (let i = 0; i <= 16; i += 1) {
    const t = i / 16;
    const u = 1 - t;
    pts.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return pts;
})();

// Radius of the cortex in a given direction: a sphere multiplied by the lobes.
// Frontal pole broad, crown dropping behind the forehead, occipital full,
// temporal lobe bulging down and out, and the Sylvian fissure cut above it.
export function cortexRadius(dx, dy, dz) {
  const [ux, uy, uz] = norm3([dx, dy, dz]);
  const ax = Math.abs(ux);
  let r = 1;
  r += 0.05 * smooth(uz * 1.3) * smooth(1 - Math.abs(uy) * 0.85);
  r -= 0.11 * smooth((uz - 0.3) / 0.55) * smooth((uy - 0.3) / 0.5);
  r += 0.035 * smooth((0.1 - uz) / 0.6) * smooth((0.3 - uy) / 0.5);
  r += 0.19 * gauss(uz, 0.42, 0.24) * gauss(uy, -0.66, 0.17) * smooth((ax - 0.22) / 0.35);
  let d = 9;
  for (const [pz, py] of SYLVIAN) {
    const dist = Math.hypot(uz - pz, uy - py);
    if (dist < d) d = dist;
  }
  r -= 0.16 * (1 - smooth(d / 0.075)) * smooth((ax - 0.3) / 0.32);
  return r;
}

function surfacePoint(dx, dy, dz) {
  const r = cortexRadius(dx, dy, dz);
  const [, uy] = norm3([dx, dy, dz]);
  return [dx * r * HEMI.x, dy * r * (uy < 0 ? HEMI.yLow : HEMI.y), dz * r];
}

// A gyral stroke: a short arc of a great circle on the cortex. Rotating one
// start direction around a fixed axis gives a clean arc — no loops, no kinks,
// which is what an incremental tangent walk produces on a sphere.
function arcStroke(rand, start, axis, arc, samples = 8, drift = 0) {
  const pts = [];
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    // The axis tilts along the arc, so the great circle bends like a gyrus.
    const localAxis = drift
      ? norm3([axis[0] + drift * t * start[0], axis[1] + drift * t * start[1], axis[2] + drift * t * start[2]])
      : axis;
    const d = rotateAround(start, localAxis, arc * t);
    const p = surfacePoint(d[0], d[1], d[2]);
    pts.push([p[0] * 1.012, p[1] * 1.012, p[2] * 1.012]);
  }
  return pts;
}

function foldSpline(rand, side) {
  const lat = 0.3 + rand() * 0.66;
  const lon = rand() * TAU;
  // 45% of strokes start low, on the temporal lobe: without that bias the
  // cortex is hatched only across the crown and the brain reads as a loaf.
  const low = rand() < 0.45;
  const start = norm3([
    side * lat,
    (low ? -0.42 : 0.12) + Math.sin(lon) * 0.46,
    Math.cos(lon) * 0.8,
  ]);
  let axis = norm3(cross3(start, [Math.sin(lon * 2.3), 0.3 + rand() * 0.6, Math.cos(lon * 1.7)]));
  if (Math.hypot(axis[0], axis[1], axis[2]) < 0.2) axis = [0, 1, 0];
  const arc = 0.26 + rand() * 0.5;
  return arcStroke(rand, start, axis, arc, 6 + Math.floor(rand() * 4), (rand() - 0.5) * 0.6);
}

// A longitudinal tract: a long fibre sweeping front to back over the crown at
// one latitude, lifted just clear of the cortex.
// A longitudinal tract: a long sweep front to back over the crown, drawn as a
// great-circle arc around the vertical axis so it hugs the surface.
function tractSpline(rand, index, side) {
  const lat = -0.3 + (index % 8) * 0.14;
  const start = norm3([side * (0.42 + rand() * 0.34), lat, 0.62]);
  const axis = norm3([0, 1, side * 0.12]);
  return arcStroke(rand, start, axis, 1.5 + rand() * 0.5, 14, (rand() - 0.5) * 0.3);
}

// A commissural crossing: hemisphere to hemisphere through the midline, the
// way the corpus callosum joins the two halves.
function commissureSpline(rand, k) {
  const zf = 0.5 - k * 0.11;
  const yl = 0.4 - Math.abs(zf) * 0.3;
  const a = surfacePoint(-0.92, yl, zf);
  const b = surfacePoint(0.92, yl, zf);
  return [
    [a[0] * 1.02, a[1] * 1.02, a[2] * 1.02],
    [a[0] * 0.62, a[1] * 0.86, a[2] * 0.82],
    [0, yl * (0.5 + rand() * 0.15), zf * 0.82],
    [b[0] * 0.62, b[1] * 0.86, b[2] * 0.82],
    [b[0] * 1.02, b[1] * 1.02, b[2] * 1.02],
  ];
}

// One cerebellar folium: a nested arc under the cerebrum. Nested arcs read as a
// cerebellum; parallel straight lines read as a comb.
function foliumSpline(band, side) {
  const cy = -0.42 - band * 0.016;
  const r = 0.15 + band * 0.024;
  const pts = [];
  const steps = 9;
  for (let i = 0; i <= steps; i += 1) {
    const a = Math.PI * (0.1 + 0.8 * (i / steps));
    pts.push([
      side * (0.02 + Math.abs(Math.cos(a)) * r * 1.45),
      cy - Math.sin(a) * r,
      -0.5 - 0.14 * Math.sin(a),
    ]);
  }
  return pts;
}

// A core fibre: a chord across the interior, so the middle of the knot carries
// light instead of reading as a hollow shell.
function coreSpline(rand) {
  const a = rand() * TAU;
  const b = a + Math.PI * (0.6 + rand() * 0.8);
  const lift = -0.15 + rand() * 0.3;
  const p0 = [Math.cos(a) * 0.34, lift + Math.sin(a * 2) * 0.12, Math.sin(a) * 0.42];
  const p1 = [(rand() - 0.5) * 0.12, lift * 0.5, (rand() - 0.5) * 0.2];
  const p2 = [Math.cos(b) * 0.34, lift - Math.sin(b * 2) * 0.12, Math.sin(b) * 0.42];
  return [p0, [p0[0] * 0.55, lift * 0.8, p0[2] * 0.6], p1, [p2[0] * 0.55, lift * 0.8, p2[2] * 0.6], p2];
}

// The brainstem: tapered fibres with a small pons bulge a third of the way down.
function stemSpline(k) {
  const angle = (k / 8) * TAU;
  const pts = [];
  const steps = 7;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const pons = 0.045 * gauss(t, 0.35, 0.18);
    const r = 0.1 * (1 - 0.3 * t) + pons;
    pts.push([
      Math.cos(angle) * r + 0.03 * t * t,
      -0.44 - 0.42 * t,
      -0.28 + Math.sin(angle) * r * 0.85 - 0.05 * t * t,
    ]);
  }
  return pts;
}

// Builds the anatomy once: ~160 ribbons with their colour weight, plus the
// measurements the probe reports. Every engine draws these same polylines.
export function buildRibbonCloud({ seed = 11 } = {}) {
  const rand = mulberry32(seed);
  const raw = [];
  const push = (points, tint, opts = {}) => {
    if (!points || points.length < 2) return;
    let mx = 0;
    let my = 0;
    for (const p of points) {
      mx += p[0];
      my += p[1];
    }
    mx /= points.length;
    my /= points.length;
    const row = my > 0.16 ? 0 : my > -0.16 ? 1 : my > -0.42 ? 2 : 3;
    raw.push({
      points,
      tint,
      radius: opts.radius ?? 0.0072 + rand() * 0.0042,
      opacity: opts.opacity ?? 0.5 + rand() * 0.36,
      glow: opts.glow ?? 0.28 + rand() * 0.4,
      speed: opts.speed ?? 0.09 + rand() * 0.17,
      phase: rand(),
      sector: (mx < 0 ? row : 4 + row) % 8,
    });
  };

  // 50 gyral strokes per hemisphere (100) plus 10 echoes: a dense hatch of
  // short fibres over the cortex, which is what makes the surface read folded.
  for (let side = -1; side <= 1; side += 2) {
    for (let i = 0; i < 50; i += 1) {
      const fold = foldSpline(rand, side);
      push(fold, rand() < 0.66 ? "cyan" : "violet", {
        radius: 0.0042 + rand() * 0.0022,
        opacity: 0.34 + rand() * 0.26,
        glow: 0.22 + rand() * 0.4,
      });
      if (i % 10 !== 0) continue;
      const echo = fold.map(([x, y, z]) => {
        const k = 0.955 + rand() * 0.02;
        return [x * k + (rand() - 0.5) * 0.018, y * k + (rand() - 0.5) * 0.018, z * k + (rand() - 0.5) * 0.018];
      });
      push(echo, rand() < 0.5 ? "cyan" : "ivory", {
        radius: 0.003 + rand() * 0.0016,
        opacity: 0.18 + rand() * 0.18,
        glow: 0.16 + rand() * 0.26,
      });
    }
  }

  // 12 core fibres through the interior.
  for (let k = 0; k < 12; k += 1) {
    push(coreSpline(rand), k % 3 === 0 ? "ivory" : "violet", {
      radius: 0.0026 + rand() * 0.0012,
      opacity: 0.16 + rand() * 0.16,
      glow: 0.2 + rand() * 0.3,
    });
  }

  // 6 longitudinal tracts sweeping front to back over the crown. Long sweeps
  // band the middle of the brain horizontally, so these stay short.
  for (let k = 0; k < 6; k += 1) {
    const side = k % 2 === 0 ? -1 : 1;
    push(tractSpline(rand, k, side), k % 3 === 0 ? "ivory" : "cyan", {
      radius: 0.0032 + rand() * 0.0014,
      opacity: 0.22 + rand() * 0.18,
      glow: 0.3 + rand() * 0.34,
    });
  }

  // 6 commissural crossings.
  for (let k = 0; k < 6; k += 1) {
    push(commissureSpline(rand, k), k % 2 === 0 ? "ivory" : "cyan", {
      radius: 0.003 + rand() * 0.0014,
      opacity: 0.2 + rand() * 0.18,
      glow: 0.24 + rand() * 0.34,
    });
  }

  // 18 folia (nine bands, two sides each).
  const foliaBands = 9;
  for (let b = 0; b < foliaBands; b += 1) {
    for (const side of [-1, 1]) {
      push(foliumSpline(b, side), b % 3 === 0 ? "cyan" : "violet", {
        radius: 0.0036 + rand() * 0.0016,
        opacity: 0.26 + rand() * 0.2,
        glow: 0.2 + rand() * 0.28,
      });
    }
  }

  // 8 stem fibres.
  for (let k = 0; k < 8; k += 1) {
    push(stemSpline(k), "violet", {
      radius: 0.004 + rand() * 0.0016,
      opacity: 0.3 + rand() * 0.18,
      glow: 0.18 + rand() * 0.2,
    });
  }

  // Normalise so the bounding sphere is 1: "scale" in the renderer is then the
  // brain's radius in CSS pixels.
  let maxR = 0.0001;
  for (const ribbon of raw) {
    for (const p of ribbon.points) maxR = Math.max(maxR, Math.hypot(p[0], p[1], p[2]));
  }
  maxR = Math.max(0.8, maxR);
  let minY = Infinity;
  let maxY = -Infinity;
  let maxX = 0;
  let maxZ = 0;
  for (const ribbon of raw) {
    for (const p of ribbon.points) {
      p[0] /= maxR;
      p[1] /= maxR;
      p[2] /= maxR;
      minY = Math.min(minY, p[1]);
      maxY = Math.max(maxY, p[1]);
      maxX = Math.max(maxX, Math.abs(p[0]));
      maxZ = Math.max(maxZ, Math.abs(p[2]));
    }
  }

  return {
    ribbons: raw,
    anatomy: {
      ribbons: raw.length,
      folds: 52,
      foliaBands,
      extent: { x: maxX * 2, y: maxY - minY, z: maxZ * 2 },
      cerebrumY: [minY + 0.45, maxY],
      stemTip: minY,
    },
  };
}

// ── WebGL engine ────────────────────────────────────────────────────────────
function createWebglEngine(THREE, canvas, options = {}) {
  const palette = options.palette || brainPalette();
  const holo = createHolo(THREE);
  const { ribbons: spec, anatomy } = options.cloud || buildRibbonCloud(options.geometry);
  const reduced = typeof window !== "undefined" && window.matchMedia(REDUCED_MOTION).matches;
  const forcedDetail = Number.isFinite(options.detail) ? options.detail : null;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
  renderer.setClearColor(0x000000, 0);

  // Which renderer actually drew this frame: on a laptop it is the GPU, in a
  // headless check it is usually a software rasteriser, and the two frame
  // times are not comparable.
  let gpu = "unknown";
  try {
    const gl = renderer.getContext();
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    gpu = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "masked";
  } catch {
    gpu = "unknown";
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
  const brain = new THREE.Group();
  scene.add(brain);

  const state = {
    w: 1,
    h: 1,
    cx: 0,
    cy: 0,
    scale: 1,
    time: 0,
    running: false,
    destroyed: false,
    raf: 0,
    last: 0,
    aimX: 0,
    aimY: 0,
    aimTargetX: 0,
    aimTargetY: 0,
    spin: 0,
    spinVel: 0,
    pitch: 0,
    pitchVel: 0,
    bloom: 0,
    bloomTarget: 0,
    hover: -1,
    hoverGain: 0,
    detail: 0,
    frameMs: 0,
    frames: 0,
    slow: 0,
    drawn: 0,
    engine: "webgl",
    motion: reduced ? "reduced" : "live",
    anatomy,
  };

  const tone = (tint) => (tint === "ivory" ? palette.ivory : tint === "violet" ? palette.violet : palette.cyan);
  const meshes = [];

  // A phone builds the mid cut first, a desktop the fine one: the ribbon count
  // is the same either way, only the number of segments along each pipe.
  function pickStartLevel() {
    const narrow = (window.innerWidth || 1280) < 768;
    const level = forcedDetail != null ? forcedDetail : narrow ? 1 : 2;
    return Math.max(0, Math.min(DETAIL_LEVELS.length - 1, level));
  }
  state.detail = pickStartLevel();

  const core = holo.glow(palette.violet, 0.34, 1.9);
  core.position.set(0, -0.05, -0.4);
  core.renderOrder = -1;
  brain.add(core);
  const halo = holo.glow(palette.cyan, 0.12, 0.9);
  halo.position.set(0.1, 0.08, -0.3);
  halo.renderOrder = -1;
  brain.add(halo);

  const moteRand = mulberry32(29);
  const motes = holo.bokeh({
    count: MOTE_COUNT,
    color: palette.cyan,
    size: 0.03,
    opacity: 0.22,
    spread: [2.5, 2.1, 2.1],
    seed: moteRand,
  });
  motes.renderOrder = 1;
  brain.add(motes);
  const moteSpeed = new Float32Array(MOTE_COUNT);
  const motePhase = new Float32Array(MOTE_COUNT);
  for (let i = 0; i < MOTE_COUNT; i += 1) {
    moteSpeed[i] = 0.35 + moteRand() * 0.9;
    motePhase[i] = moteRand() * TAU;
  }

  for (const ribbon of spec) {
    const curve = new THREE.CatmullRomCurve3(ribbon.points.map(holo.vec));
    const level = DETAIL_LEVELS[state.detail];
    const geometry = holo.track(
      new THREE.TubeGeometry(curve, level.segments, ribbon.radius, level.radial, false),
    );
    const material = holo.fibre(tone(ribbon.tint), {
      opacity: ribbon.opacity,
      core: 0.42,
      glow: ribbon.glow,
      speed: ribbon.speed,
      phase: ribbon.phase,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    brain.add(mesh);
    meshes.push({ mesh, curve, ribbon, baseOpacity: ribbon.opacity, baseGlow: ribbon.glow });
  }

  // Swap every pipe's geometry for the coarser or finer cut. The curve is kept
  // from the first build, so a level change costs no maths — only buffers.
  function retessellate(levelIndex) {
    const level = DETAIL_LEVELS[levelIndex];
    if (!level) return;
    for (const entry of meshes) {
      const old = entry.mesh.geometry;
      entry.mesh.geometry = holo.track(
        new THREE.TubeGeometry(entry.curve, level.segments, entry.ribbon.radius, level.radial, false),
      );
      old.dispose();
    }
    state.detail = levelIndex;
  }

  function applyCamera() {
    const { w, h, cx, cy, scale } = state;
    if (w < 2 || h < 2) return;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Pixels per world unit at the origin plane: the brain's radius is 1, so
    // `scale` is its radius in CSS pixels.
    const ppu = Math.max(1, scale);
    const fov = (camera.fov * Math.PI) / 180;
    const dist = h / ppu / (2 * Math.tan(fov / 2));
    camera.position.set(0, 0, dist);
    camera.lookAt(0, 0, 0);
    camera.setViewOffset(w, h, -(cx - w / 2), -(cy - h / 2), w, h);
    camera.updateProjectionMatrix();
    state.centre = { x: cx, y: cy, scale: ppu };
  }

  function step(dt) {
    state.time += dt;
    const t = state.time;
    const bloom = state.bloom;
    if (!reduced) {
      state.aimX += (state.aimTargetX - state.aimX) * 0.06;
      state.aimY += (state.aimTargetY - state.aimY) * 0.06;
      state.spin += state.spinVel * dt;
      state.spinVel *= 0.92;
      state.pitch += state.pitchVel * dt;
      state.pitchVel *= 0.92;
      state.pitch = Math.max(-0.85, Math.min(0.85, state.pitch));
    }
    applyAttitude();
    brain.rotation.z = Math.sin(t * 0.17) * 0.012;
    brain.scale.setScalar(1 + bloom * 0.05);

    state.hoverGain += ((state.hover >= 0 ? 1 : 0) - state.hoverGain) * 0.1;
    for (const entry of meshes) {
      const lit = entry.ribbon.sector === state.hover ? state.hoverGain : 0;
      entry.mesh.material.uniforms.uGlow.value = entry.baseGlow + bloom * 0.85 + lit * 0.9;
      entry.mesh.material.uniforms.uOpacity.value = Math.min(
        1,
        entry.baseOpacity * (1 + bloom * 0.4 + lit * 0.45),
      );
    }
    core.material.opacity = 0.26 + bloom * 0.34 + state.hoverGain * 0.1;
    halo.material.opacity = 0.1 + bloom * 0.3;

    if (motes) {
      const pos = motes.geometry.attributes.position;
      const speed = 0.5 + bloom * 1.4;
      for (let i = 0; i < MOTE_COUNT; i += 1) {
        let y = pos.getY(i) + moteSpeed[i] * speed * dt * 0.06;
        if (y > 1.15) y -= 2.3;
        pos.setY(i, y);
        const phase = motePhase[i] + t * 0.5;
        pos.setX(i, pos.getX(i) + Math.sin(phase) * dt * 0.012);
        pos.setZ(i, pos.getZ(i) + Math.cos(phase * 0.8) * dt * 0.01);
      }
      pos.needsUpdate = true;
      motes.material.opacity = 0.18 + bloom * 0.5;
    }

    holo.tick(t, { frozen: reduced });
    // Bloom springs toward its target rather than snapping.
    state.bloom += (state.bloomTarget - state.bloom) * 0.055;
  }

  function draw() {
    renderer.render(scene, camera);
    state.drawn += 1;
  }

  function loop(now) {
    if (!state.running) return;
    const rawMs = now - (state.last || now);
    const dt = Math.min(0.05, rawMs / 1000);
    state.last = now;
    state.frames += 1;
    if (rawMs > 0 && rawMs < 200) {
      state.frameMs = state.frameMs ? state.frameMs * 0.9 + rawMs * 0.1 : rawMs;
      // Adaptive tube detail: keep all 160 ribbons, give back vertex count when
      // the frame budget is blown for a sustained stretch.
      if (forcedDetail == null && state.detail > 0) {
        const decision = adaptiveDecision(state.frameMs, state.slow, state.frames);
        state.slow = decision.slow;
        if (decision.degrade) {
          state.slow = 0;
          retessellate(state.detail - 1);
        }
      }
    }
    step(dt);
    draw();
    state.raf = requestAnimationFrame(loop);
  }

  // Where the ribbons actually land on screen. The pixel box is dominated by
  // the soft core glow, so layout questions (size, margins, clearance from the
  // cards) are answered from the geometry instead.
  function geometryBox() {
    if (!meshes.length) return null;
    const v = new THREE.Vector3();
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    brain.updateMatrixWorld();
    camera.updateMatrixWorld();
    for (const entry of meshes) {
      for (const p of entry.ribbon.points) {
        v.set(p[0], p[1], p[2]).applyMatrix4(brain.matrixWorld).project(camera);
        const x = (v.x * 0.5 + 0.5) * state.w;
        const y = (-v.y * 0.5 + 0.5) * state.h;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    return { x0, y0, x1, y1 };
  }

  function sample(options = {}) {
    try {
      const wantPixels = options.pixels !== false;
      let lit = state.lastLit ?? 0;
      // The geometry box is the brain's own footprint; the pixel box carries the
      // glow as well and is only there for diagnostics.
      const box = geometryBox();
      let pixelBox = state.lastPixelBox ?? null;
      if (wantPixels) {
        // Paint first: without preserveDrawingBuffer the presented frame is gone,
        // so a readPixels outside the draw call comes back empty.
        draw();
        const gl = renderer.getContext();
        const bufW = gl.drawingBufferWidth;
        const bufH = gl.drawingBufferHeight;
        if (!bufW || !bufH) return null;
        const px = new Uint8Array(bufW * bufH * 4);
        gl.readPixels(0, 0, bufW, bufH, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const stepX = Math.max(1, Math.floor(bufW / 360));
        const stepY = Math.max(1, Math.floor(bufH / 360));
        lit = 0;
        let minX = bufW;
        let maxX = -1;
        let minY = bufH;
        let maxY = -1;
        for (let y = 0; y < bufH; y += stepY) {
          const row = y * bufW;
          for (let x = 0; x < bufW; x += stepX) {
            if (px[(row + x) * 4 + 3] > 12) {
              lit += 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        const dpr = state.w ? bufW / state.w : 1;
        pixelBox =
          maxX < 0
            ? null
            : {
                x0: minX / dpr,
                y0: (bufH - maxY - stepY) / dpr,
                x1: (maxX + stepX) / dpr,
                y1: (bufH - minY) / dpr,
              };
        state.lastLit = lit;
        state.lastPixelBox = pixelBox;
      }
      return {
        engine: "webgl",
        w: state.w,
        h: state.h,
        lit,
        box,
        pixelBox,
        pixels: wantPixels,
        detail: DETAIL_LEVELS[state.detail].name,
        segments: DETAIL_LEVELS[state.detail].segments,
        radial: DETAIL_LEVELS[state.detail].radial,
        frameMs: Number(state.frameMs.toFixed(2)),
        frames: state.frames,
        ribbons: meshes.length,
        bokeh: MOTE_COUNT,
        motion: state.motion,
        rotation: { yaw: brain.rotation.y, pitch: brain.rotation.x },
        gpu,
        anatomy,
      };
    } catch (error) {
      return { engine: "webgl", w: state.w, h: state.h, error: String(error && error.message) };
    }
  }

  // Turn the object as the pointer moves, not only on the next frame: a drag
  // has to answer immediately even if the loop is throttled.
  function applyAttitude() {
    if (reduced) {
      brain.rotation.y = RESTING_YAW + state.spin;
      brain.rotation.x = RESTING_PITCH + state.pitch;
      return;
    }
    const idleYaw = Math.sin(state.time * 0.19) * 0.06;
    const idlePitch = Math.sin(state.time * 0.23) * 0.03;
    brain.rotation.y = RESTING_YAW + idleYaw + state.spin + state.aimX * 0.16;
    brain.rotation.x = RESTING_PITCH + idlePitch + state.pitch + state.aimY * 0.1;
  }

  function drag(dx, dy) {
    state.spin += dx * 0.0032;
    state.pitch = Math.max(-0.85, Math.min(0.85, state.pitch + dy * 0.0026));
    applyAttitude();
  }

  const api = {
    state,
    resize(w, h) {
      state.w = Math.max(1, w);
      state.h = Math.max(1, h);
      applyCamera();
    },
    setViewport(cx, cy, scale) {
      state.cx = cx;
      state.cy = cy;
      state.scale = Math.max(1, scale);
      applyCamera();
    },
    setTargets() {},
    setHover(index) {
      state.hover = Number.isFinite(index) ? index : -1;
    },
    setBloom(value) {
      state.bloomTarget = Math.max(0, Math.min(1, value));
    },
    aim(nx, ny) {
      state.aimTargetX = nx;
      state.aimTargetY = ny;
    },
    drag,
    burst() {
      state.bloomTarget = 1;
      state.spinVel += 0.55;
    },
    settle() {
      state.bloomTarget = 0;
      state.spinVel *= 0.4;
    },
    sample,
    start() {
      if (state.running || state.destroyed) return;
      state.running = true;
      state.last = 0;
      state.raf = requestAnimationFrame(loop);
    },
    stop() {
      state.running = false;
      cancelAnimationFrame(state.raf);
    },
    destroy() {
      state.running = false;
      state.destroyed = true;
      cancelAnimationFrame(state.raf);
      holo.dispose();
      renderer.dispose();
    },
  };
  return api;
}

// ── 2D engine: the same ribbons, stroked ────────────────────────────────────
function createCanvasEngine(canvas, options = {}) {
  const ctx = canvas.getContext("2d");
  const palette = options.palette || brainPalette();
  const { ribbons: spec, anatomy } = options.cloud || buildRibbonCloud(options.geometry);
  const reduced = typeof window !== "undefined" && window.matchMedia(REDUCED_MOTION).matches;
  const rand = mulberry32(41);

  const state = {
    w: 1,
    h: 1,
    cx: 0,
    cy: 0,
    scale: 1,
    dpr: 1,
    time: 0,
    running: false,
    destroyed: false,
    raf: 0,
    last: 0,
    aimX: 0,
    aimY: 0,
    aimTargetX: 0,
    aimTargetY: 0,
    spin: 0,
    pitch: 0,
    bloom: 0,
    bloomTarget: 0,
    hover: -1,
    hoverGain: 0,
    detail: 0,
    frameMs: 0,
    frames: 0,
    engine: "canvas",
    motion: reduced ? "reduced" : "live",
    anatomy,
  };

  const hex = (tint) => (tint === "ivory" ? palette.ivory : tint === "violet" ? palette.violet : palette.cyan);
  const motes = Array.from({ length: MOTE_COUNT }, () => ({
    x: rand() * 2 - 1,
    y: rand() * 2 - 1,
    z: rand() * 2 - 1,
    size: 0.6 + rand() * 1.8,
    speed: 0.3 + rand() * 0.8,
    phase: rand() * TAU,
  }));

  function project(x, y, z, cosY, sinY, cosP, sinP) {
    const xr = x * cosY + z * sinY;
    const zr = -x * sinY + z * cosY;
    const yr = y * cosP - zr * sinP;
    const zr2 = y * sinP + zr * cosP;
    const persp = 1 - zr2 * 0.06;
    return { x: state.cx + xr * state.scale * persp, y: state.cy - yr * state.scale * persp, z: zr2 };
  }

  let drawnYaw = 0;
  let drawnPitch = 0;

  function step(dt) {
    state.time += dt;
    if (!reduced) {
      state.aimX += (state.aimTargetX - state.aimX) * 0.06;
      state.aimY += (state.aimTargetY - state.aimY) * 0.06;
    }
    state.hoverGain += ((state.hover >= 0 ? 1 : 0) - state.hoverGain) * 0.1;
    state.bloom += (state.bloomTarget - state.bloom) * 0.055;
  }

  function draw() {
    const { w, h } = state;
    if (w < 2 || h < 2) return;
    state.dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * state.dpr) || canvas.height !== Math.round(h * state.dpr)) {
      canvas.width = Math.round(w * state.dpr);
      canvas.height = Math.round(h * state.dpr);
    }
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const t = state.time;
    const yaw = RESTING_YAW + (reduced ? 0 : Math.sin(t * 0.19) * 0.06) + state.spin + state.aimX * 0.16;
    const pitch = RESTING_PITCH + (reduced ? 0 : Math.sin(t * 0.23) * 0.03) + state.pitch + state.aimY * 0.1;
    drawnYaw = yaw;
    drawnPitch = pitch;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const bloom = state.bloom;
    const breath = 1 + (reduced ? 0 : Math.sin(t * 0.7) * 0.04) + bloom * 0.05;

    // Core: one soft cobalt bloom behind the knot.
    const coreR = state.scale * 1.2 * breath;
    const grad = ctx.createRadialGradient(state.cx, state.cy - state.scale * 0.05, 0, state.cx, state.cy, coreR);
    grad.addColorStop(0, rgba(palette.violet, 0.2 + bloom * 0.14));
    grad.addColorStop(0.55, rgba(palette.cyan, 0.05 + bloom * 0.05));
    grad.addColorStop(1, rgba(palette.violet, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(state.cx, state.cy, coreR, 0, TAU);
    ctx.fill();

    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const ribbon of spec) {
      const pts = ribbon.points;
      const boost = ribbon.sector === state.hover ? state.hoverGain : 0;
      const alpha = Math.min(0.95, (ribbon.opacity + bloom * 0.24 + boost * 0.4) * 0.62);
      ctx.strokeStyle = rgba(hex(ribbon.tint), alpha);
      ctx.lineWidth = Math.max(0.7, ribbon.radius * state.scale * 1.9 * (1 + boost * 0.4));
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 1) {
        const p = project(pts[i][0], pts[i][1], pts[i][2], cosY, sinY, cosP, sinP);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }

    for (const mote of motes) {
      const drift = reduced ? 0 : (t * mote.speed) % 2;
      let y = mote.y + drift;
      if (y > 1.05) y -= 2.1;
      const p = project(mote.x * 1.2, y * 0.95, mote.z * 1.1, cosY, sinY, cosP, sinP);
      ctx.fillStyle = rgba(palette.cyan, 0.16 + bloom * 0.3);
      ctx.fillRect(p.x, p.y, mote.size, mote.size);
    }
    ctx.globalCompositeOperation = "source-over";
  }

  function loop(now) {
    if (!state.running) return;
    const rawMs = now - (state.last || now);
    const dt = Math.min(0.05, rawMs / 1000);
    state.last = now;
    state.frames += 1;
    if (rawMs > 0 && rawMs < 200) {
      state.frameMs = state.frameMs ? state.frameMs * 0.9 + rawMs * 0.1 : rawMs;
    }
    step(dt);
    draw();
    state.raf = requestAnimationFrame(loop);
  }

  function geometryBox() {
    const cosY = Math.cos(drawnYaw);
    const sinY = Math.sin(drawnYaw);
    const cosP = Math.cos(drawnPitch);
    const sinP = Math.sin(drawnPitch);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const ribbon of spec) {
      for (const p of ribbon.points) {
        const q = project(p[0], p[1], p[2], cosY, sinY, cosP, sinP);
        if (q.x < x0) x0 = q.x;
        if (q.x > x1) x1 = q.x;
        if (q.y < y0) y0 = q.y;
        if (q.y > y1) y1 = q.y;
      }
    }
    return x1 < x0 ? null : { x0, y0, x1, y1 };
  }

  function sample(options = {}) {
    try {
      const wantPixels = options.pixels !== false;
      let lit = state.lastLit ?? 0;
      const box = geometryBox();
      let pixelBox = state.lastPixelBox ?? null;
      if (wantPixels) {
        draw();
        const dpr = state.dpr || 1;
        const bufW = canvas.width;
        const bufH = canvas.height;
        if (!bufW || !bufH) return null;
        const img = ctx.getImageData(0, 0, bufW, bufH).data;
        const stepX = Math.max(1, Math.floor(bufW / 360));
        const stepY = Math.max(1, Math.floor(bufH / 360));
        lit = 0;
        let minX = bufW;
        let maxX = -1;
        let minY = bufH;
        let maxY = -1;
        for (let y = 0; y < bufH; y += stepY) {
          const row = y * bufW;
          for (let x = 0; x < bufW; x += stepX) {
            if (img[(row + x) * 4 + 3] > 12) {
              lit += 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        pixelBox =
          maxX < 0
            ? null
            : {
                x0: minX / dpr,
                y0: minY / dpr,
                x1: (maxX + stepX) / dpr,
                y1: (maxY + stepY) / dpr,
              };
        state.lastLit = lit;
        state.lastPixelBox = pixelBox;
      }
      return {
        engine: "canvas",
        w: state.w,
        h: state.h,
        lit,
        box,
        pixelBox,
        pixels: wantPixels,
        detail: "cast",
        segments: 0,
        radial: 0,
        frameMs: Number(state.frameMs.toFixed(2)),
        frames: state.frames,
        ribbons: spec.length,
        bokeh: MOTE_COUNT,
        motion: state.motion,
        rotation: { yaw: drawnYaw, pitch: drawnPitch },
        gpu: "2d",
        anatomy,
      };
    } catch (error) {
      return { engine: "canvas", w: state.w, h: state.h, error: String(error && error.message) };
    }
  }

  const api = {
    state,
    resize(w, h) {
      state.w = Math.max(1, w);
      state.h = Math.max(1, h);
    },
    setViewport(cx, cy, scale) {
      state.cx = cx;
      state.cy = cy;
      state.scale = Math.max(1, scale);
    },
    setTargets() {},
    setHover(index) {
      state.hover = Number.isFinite(index) ? index : -1;
    },
    setBloom(value) {
      state.bloomTarget = Math.max(0, Math.min(1, value));
    },
    aim(nx, ny) {
      state.aimTargetX = nx;
      state.aimTargetY = ny;
    },
    drag(dx, dy) {
      state.spin += dx * 0.0032;
      state.pitch = Math.max(-0.85, Math.min(0.85, state.pitch + dy * 0.0026));
    },
    burst() {
      state.bloomTarget = 1;
    },
    settle() {
      state.bloomTarget = 0;
    },
    sample,
    start() {
      if (state.running || state.destroyed) return;
      state.running = true;
      state.last = 0;
      state.raf = requestAnimationFrame(loop);
    },
    stop() {
      state.running = false;
      cancelAnimationFrame(state.raf);
    },
    destroy() {
      state.running = false;
      state.destroyed = true;
      cancelAnimationFrame(state.raf);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
  return api;
}

// ── facade ──────────────────────────────────────────────────────────────────
let threePromise = null;
function loadThree() {
  if (!threePromise) threePromise = import("./vendor/three.module.min.js");
  return threePromise;
}

export function createBrainRenderer(canvas, options = {}) {
  let engine = null;
  let engineName = "pending";
  let engineError = null;
  let size = { w: 1, h: 1 };
  let view = { cx: 0, cy: 0, scale: 1 };
  let started = false;
  let destroyed = false;
  const cloud = options.cloud || buildRibbonCloud(options.geometry);
  const forcedDetail = (() => {
    if (Number.isFinite(options.detail)) return options.detail;
    try {
      const raw = new URLSearchParams(window.location.search).get("detail");
      return raw == null || raw === "" ? null : Number(raw);
    } catch {
      return null;
    }
  })();
  const settings = { ...options, cloud, detail: forcedDetail };

  // Paint the 2D cast straight away on a seed canvas, so the stage is never
  // blank while the WebGL module is loading. The seed is swapped out the moment
  // the real engine is ready.
  let seed = null;
  let seedEngine = null;
  if (canvas.parentNode) {
    seed = canvas.cloneNode(false);
    canvas.parentNode.insertBefore(seed, canvas);
    seedEngine = createCanvasEngine(seed, settings);
    seedEngine.resize(size.w, size.h);
    seedEngine.setViewport(view.cx, view.cy, view.scale);
    if (started) seedEngine.start();
  }

  // The painter in charge: the WebGL engine once it is up, the 2D cast before.
  function live() {
    return engine || seedEngine;
  }

  function fallback() {
    if (destroyed) return;
    if (seedEngine) {
      engine = seedEngine;
      engineName = "canvas";
      seedEngine = null;
      seed = null;
      return;
    }
    engine = createCanvasEngine(canvas, settings);
    engineName = "canvas";
    engine.resize(size.w, size.h);
    engine.setViewport(view.cx, view.cy, view.scale);
    if (started) engine.start();
  }

  loadThree()
    .then((THREE) => {
      if (destroyed) return;
      let supported = false;
      try {
        const probe = document.createElement("canvas");
        supported = Boolean(probe.getContext("webgl2") || probe.getContext("webgl"));
      } catch {
        supported = false;
      }
      if (!supported) {
        fallback();
        return;
      }
      try {
        engine = createWebglEngine(THREE, canvas, settings);
        engineName = "webgl";
        engine.resize(size.w, size.h);
        engine.setViewport(view.cx, view.cy, view.scale);
        if (started) engine.start();
        if (seedEngine) {
          seedEngine.destroy();
          seedEngine = null;
        }
        if (seed) {
          seed.remove();
          seed = null;
        }
      } catch (error) {
        engineError = String((error && error.message) || error);
        console.warn("brain: WebGL unavailable, using the canvas engine", error);
        fallback();
      }
    })
    .catch((error) => {
      engineError = `three: ${(error && error.message) || error}`;
      fallback();
    });

  const api = {
    get canvas() {
      return canvas;
    },
    engine() {
      return engineName;
    },
    state: {
      destroyed: false,
    },
    resize(w, h) {
      size = { w: Math.max(1, w), h: Math.max(1, h) };
      engine?.resize(size.w, size.h);
      seedEngine?.resize(size.w, size.h);
    },
    setViewport(cx, cy, scale) {
      view = { cx, cy, scale };
      engine?.setViewport(cx, cy, scale);
      seedEngine?.setViewport(cx, cy, scale);
    },
    setTargets(targets) {
      live()?.setTargets?.(targets);
    },
    setHover(index) {
      live()?.setHover(index);
    },
    setBloom(value) {
      live()?.setBloom(value);
      seedEngine?.setBloom?.(value);
    },
    aim(nx, ny) {
      live()?.aim(nx, ny);
    },
    drag(dx, dy) {
      live()?.drag?.(dx, dy);
    },
    burst() {
      live()?.burst?.();
    },
    settle() {
      live()?.settle?.();
    },
    sample(options) {
      const active = live();
      if (!active) return { engine: "pending", w: size.w, h: size.h, fallback: engineError };
      const out = active.sample(options);
      return out
        ? { ...out, engine: active === engine ? engineName : "canvas", fallback: engineError }
        : out;
    },
    start() {
      started = true;
      engine?.start();
      seedEngine?.start();
    },
    stop() {
      started = false;
      engine?.stop();
      seedEngine?.stop();
    },
    destroy() {
      destroyed = true;
      api.state.destroyed = true;
      started = false;
      engine?.destroy();
      seedEngine?.destroy();
      engine = null;
      seedEngine = null;
      if (seed) {
        seed.remove();
        seed = null;
      }
    },
  };
  return api;
}
