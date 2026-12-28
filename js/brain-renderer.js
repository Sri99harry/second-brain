// Brain renderers for the landing view. The point cloud is generated from
// maths with no dependencies; the GLB engine renders assets/models/brain.glb
// through the vendored three.js behind the same facade. Every colour is read
// from the CSS custom properties so the canvas and the UI re-theme together.

const TAU = Math.PI * 2;

// Resting attitude: ~30 degrees off profile, so the frontal and temporal lobes,
// the Sylvian fissure, the cerebellum and the brainstem all show on load.
export const RESTING_YAW = -0.52;
export const RESTING_PITCH = 0.13;

// The cerebrum is an ellipsoid: length (front-back) > width (left-right) >
// height, with the crown flatter than the base.
const HEMI = { x: 0.82, y: 0.54, yLow: 0.72, z: 1 };

const KEY_LIGHT = (() => {
  const v = [-0.62, 0.55, 0.56];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();

export function brainPalette(root) {
  const el = root || document.documentElement;
  const cs = getComputedStyle(el);
  const read = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    bg1: read("--brain-bg-1", "#02040A"),
    bg2: read("--brain-bg-2", "#041B4E"),
    silver: read("--brain-silver", "#9FD8FF"),
    cyan: read("--brain-cyan", "#00C8FF"),
    violet: read("--brain-violet", "#0057FF"),
    ivory: read("--brain-ivory", "#E6F7FF"),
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
  return [
    dx * r * HEMI.x,
    dy * r * (uy < 0 ? HEMI.yLow : HEMI.y),
    dz * r * HEMI.z,
  ];
}

// A gyral spline: start on the lateral surface of one hemisphere and walk along
// the cortex, curving, so the fold lines sit on the surface rather than in it.
function foldSpline(rand, side) {
  const lat = 0.3 + rand() * 0.55;
  const lon = rand() * TAU;
  let dir = norm3([side * lat, Math.sin(lon) * 0.72, Math.cos(lon) * 0.8]);
  let tan = cross3(dir, [1, 0, 0]);
  tan = norm3(tan);
  if (Math.hypot(tan[0], tan[1], tan[2]) < 0.2) tan = [0, 0, 1];
  const steps = 10 + Math.floor(rand() * 6);
  const bend = (rand() - 0.5) * 0.4;
  const pts = [];
  for (let i = 0; i < steps; i += 1) {
    const p = surfacePoint(dir[0], dir[1], dir[2]);
    pts.push([p[0] * 1.01, p[1] * 1.01, p[2] * 1.01]);
    // Rotate the tangent a little around the normal, then step along it.
    const a = 0.1 + bend * 0.12 + 0.03 * Math.sin(i * 0.9 + side);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const next = [
      tan[0] * ca + (dir[1] * tan[2] - dir[2] * tan[1]) * sa,
      tan[1] * ca + (dir[2] * tan[0] - dir[0] * tan[2]) * sa,
      tan[2] * ca + (dir[0] * tan[1] - dir[1] * tan[0]) * sa,
    ];
    const along = Math.hypot(next[0], next[1], next[2]) || 1;
    const step = 0.11 / along;
    dir = norm3([dir[0] + next[0] * step, dir[1] + next[1] * step, dir[2] + next[2] * step]);
    // keep the spline on its own hemisphere and off the midline
    if (Math.abs(dir[0]) < 0.14) dir[0] = side * 0.16;
    // Re-project the turned tangent onto the surface at the new point: keeping
    // the old tangent (dir x tan) turned it 90 degrees a step, which curled
    // every spline into a tiny closed loop instead of a gyral ridge.
    const nd = next[0] * dir[0] + next[1] * dir[1] + next[2] * dir[2];
    tan = norm3([next[0] - dir[0] * nd, next[1] - dir[1] * nd, next[2] - dir[2] * nd]);
    if (Math.abs(tan[0]) < 0.04 && Math.abs(tan[1]) < 0.04) tan = [0, 0.3, 0.95];
  }
  return pts;
}

// Builds the anatomy once: cortex point cloud, gyral splines, cerebellum folia,
// brainstem, and the filaments that carry the firing pulses.
export function buildBrainCloud({ count = 2200, filaments = 300, seed = 11 } = {}) {
  const rand = mulberry32(seed);
  const points = [];
  const add = (x, y, z, tint, size) => {
    points.push({
      x,
      y,
      z,
      tint,
      size: size ?? 0.55 + rand() * 1.5,
      phase: rand() * TAU,
    });
  };
  const tintOf = () => (rand() < 0.58 ? "silver" : rand() < 0.6 ? "cyan" : "violet");

  const cblCount = Math.round(count * 0.13);
  const stemCount = Math.round(count * 0.045);
  const ridgeCount = 340;
  const cerebrum = Math.max(0, count - cblCount - stemCount - ridgeCount);

  let guard = 0;
  while (points.length < cerebrum && guard < cerebrum * 80) {
    guard += 1;
    const u = rand() * 2 - 1;
    const t = rand() * TAU;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const dx = s * Math.cos(t);
    const dy = u;
    const dz = s * Math.sin(t);
    const r = cortexRadius(dx, dy, dz);
    // Bias the cloud toward the cortex shell: a mostly hollow mantle reads as
    // a brain outline, a filled ball reads as a glowing orb.
    const fill = 0.62 + 0.38 * Math.cbrt(rand());
    const x = dx * r * fill * HEMI.x;
    const y = dy * r * fill * (dy < 0 ? HEMI.yLow : HEMI.y);
    const z = dz * r * fill * HEMI.z;
    if (Math.abs(x) < 0.1) continue; // longitudinal fissure
    if (y < -0.34 && Math.abs(x) < 0.22) continue; // room for the stem
    if (z < -0.16 && y < -0.26) continue; // cerebellum sits under here
    add(x, y, z, tintOf());
  }

  // Gyral splines: 26 per hemisphere, drawn as strokes under the glow.
  const folds = [];
  for (let side = -1; side <= 1; side += 2) {
    for (let i = 0; i < 26; i += 1) {
      const pts = foldSpline(rand, side);
      folds.push(pts);
    }
  }
  // Ridge points: a glowing bead along every fold, so the gyri catch light.
  const ridgeSources = [];
  for (const fold of folds) {
    for (let i = 1; i < fold.length - 1; i += 1) ridgeSources.push(fold[i]);
  }
  for (let i = 0; i < ridgeCount && ridgeSources.length; i += 1) {
    const p = ridgeSources[Math.floor(rand() * ridgeSources.length)];
    add(p[0], p[1], p[2], rand() < 0.72 ? "silver" : "cyan", 0.8 + rand() * 1.1);
  }

  // Cerebellum: concentric folia bands behind and below the cerebrum, with
  // transverse striations so the surface reads as folded rather than smooth.
  const foliaBands = 7;
  for (let i = 0; i < cblCount; i += 1) {
    const band = i % foliaBands;
    const u = rand() * 2 - 1;
    const t = rand() * TAU;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const fill = Math.cbrt(rand());
    const striate = 1 + 0.05 * Math.cos(14 * t);
    const x = s * Math.cos(t) * fill * 0.5 * striate;
    const y = u * fill * 0.2 - 0.72 + band * 0.012;
    const z = s * Math.sin(t) * fill * 0.3 - 0.62;
    if (Math.abs(x) < 0.03) continue;
    add(x, y, z, rand() < 0.45 ? "silver" : "cyan");
  }

  // Brainstem: tapered, with a small pons bulge a third of the way down.
  for (let i = 0; i < stemCount; i += 1) {
    const t = rand();
    const angle = rand() * TAU;
    const pons = 0.05 * gauss(t, 0.3, 0.16);
    const radius = (0.13 * (1 - 0.45 * t) + pons) * Math.sqrt(rand());
    add(
      Math.cos(angle) * radius,
      -0.44 - 0.62 * t,
      -0.3 + Math.sin(angle) * radius * 0.8 + 0.05 * t,
      "violet",
    );
  }

  let maxR = 0.0001;
  for (const p of points) maxR = Math.max(maxR, Math.hypot(p.x, p.y, p.z));
  maxR = Math.max(1, maxR);
  for (const p of points) {
    p.x /= maxR;
    p.y /= maxR;
    p.z /= maxR;
  }
  for (const fold of folds) {
    for (const p of fold) {
      p[0] /= maxR;
      p[1] /= maxR;
      p[2] /= maxR;
    }
  }

  // Filaments: short arcing links between nearby points, with a few crossing
  // the midline like the corpus callosum.
  const links = [];
  for (let f = 0; f < filaments; f += 1) {
    const a = Math.floor(rand() * points.length);
    const pa = points[a];
    let best = -1;
    let bestD = 0.42 * 0.42;
    for (let k = 0; k < 26; k += 1) {
      const j = Math.floor(rand() * points.length);
      if (j === a) continue;
      const pb = points[j];
      const dx = pa.x - pb.x;
      const dy = pa.y - pb.y;
      const dz = pa.z - pb.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d > 0.0004 && d < bestD) {
        bestD = d;
        best = j;
      }
    }
    if (best < 0) continue;
    const pb = points[best];
    links.push({
      a,
      b: best,
      midX: (pa.x + pb.x) / 2 + (rand() - 0.5) * 0.16,
      midY: (pa.y + pb.y) / 2 + (rand() - 0.5) * 0.16,
      midZ: (pa.z + pb.z) / 2 + (rand() - 0.5) * 0.16,
      speed: 0.45 + rand() * 0.9,
      offset: rand(),
    });
  }

  return {
    points,
    links,
    folds,
    anatomy: {
      foliaBands,
      hemisphereFolds: 26,
      extent: {
        x: 2 * Math.max(...points.map((p) => Math.abs(p.x))),
        y:
          Math.max(...points.map((p) => p.y)) -
          Math.min(...points.map((p) => p.y)),
        z: 2 * Math.max(...points.map((p) => Math.abs(p.z))),
      },
      cerebrumY: [
        Math.min(...points.filter((p) => p.y > -0.55).map((p) => p.y)),
        Math.max(...points.map((p) => p.y)),
      ],
      stemTip: Math.min(...points.filter((p) => p.tint === "violet").map((p) => p.y)),
      foldPoints: folds.reduce((sum, f) => sum + f.length, 0),
    },
  };
}

export function createBrainRenderer(canvas, options = {}) {
  const ctx = canvas.getContext("2d", { alpha: true });
  const cloud = options.cloud || buildBrainCloud(options.geometry);
  const folds = Array.isArray(cloud.folds) ? cloud.folds : [];
  const palette = options.palette || brainPalette();
  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const small = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 480px)").matches;

  const state = {
    w: 0,
    h: 0,
    dpr: 1,
    cx: 0,
    cy: 0,
    scale: 200,
    baseYaw: RESTING_YAW,
    yaw: RESTING_YAW,
    pitch: RESTING_PITCH,
    roll: -0.04,
    aimX: 0,
    aimY: 0,
    curAimX: 0,
    curAimY: 0,
    bloom: 0,
    bloomTarget: 0,
    hover: -1,
    targets: [],
    pulses: [],
    time: 0,
    last: 0,
    raf: 0,
    running: false,
    pulseClock: 0,
    dragYaw: 0,
    destroyed: false,
    // True while the canvas holds nothing visible (filaments mode, bloom 0),
    // so draw() can skip the clear+repaint entirely until something ignites.
    blank: true,
    // "full" paints the whole cloud; "filaments" only the bloom lines to the
    // cards, so the GLB model can take over the silhouette underneath.
    // v72: brain.js starts the engine in "filaments" (no 2,200-point cloud
    // flash while the model loads) and only drops to "full" if the GLB chain
    // fails — the v66 fallback path calls setMode("full").
    mode: "filaments",
  };

  const n = cloud.points.length;
  const proj = new Float32Array(n * 3);
  const light = new Float32Array(n);
  const rim = new Float32Array(n);

  // Soft per-point glow sprites, one per tint, drawn once.
  const glow = {};
  for (const key of ["silver", "cyan", "violet", "ivory"]) {
    const size = 32;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const g = c.getContext("2d");
    const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grd.addColorStop(0, rgba(palette[key], 1));
    grd.addColorStop(0.32, rgba(palette[key], 0.52));
    grd.addColorStop(0.7, rgba(palette[key], 0.12));
    grd.addColorStop(1, rgba(palette[key], 0));
    g.fillStyle = grd;
    g.fillRect(0, 0, size, size);
    glow[key] = c;
  }

  function resize(w, h) {
    state.w = Math.max(1, Math.round(w));
    state.h = Math.max(1, Math.round(h));
    state.dpr = Math.min(small ? 1.5 : 2, window.devicePixelRatio || 1);
    canvas.width = Math.round(state.w * state.dpr);
    canvas.height = Math.round(state.h * state.dpr);
  }

  function setViewport(cx, cy, scale) {
    state.cx = cx;
    state.cy = cy;
    state.scale = Math.max(24, scale);
  }

  function setMode(mode) {
    state.mode = mode === "filaments" ? "filaments" : "full";
  }

  function setTargets(targets) {
    state.targets = Array.isArray(targets) ? targets.slice(0, 8) : [];
  }

  function aim(nx, ny) {
    state.aimX = Math.max(-1, Math.min(1, nx));
    state.aimY = Math.max(-1, Math.min(1, ny));
  }

  function setHover(index) {
    state.hover = Number.isInteger(index) ? index : -1;
    if (state.hover >= 0 && !reduced) spawnPulses(2);
  }

  function setBloom(value) {
    state.bloomTarget = Math.max(0, Math.min(1, Number(value) || 0));
  }

  function spawnPulses(nPulses) {
    for (let i = 0; i < nPulses; i += 1) {
      // Two fifths of the pulses ride the gyral folds rather than the links,
      // so the motion reads as current through the whole silhouette.
      if (folds.length && Math.random() < 0.4) {
        const fold = Math.floor(Math.random() * folds.length);
        state.pulses.push({ fold, t: 0, dur: 1400 + Math.random() * 1800 });
      } else if (cloud.links.length) {
        const link = Math.floor(Math.random() * cloud.links.length);
        state.pulses.push({ link, t: 0, dur: 900 + Math.random() * 1400 });
      }
    }
    if (state.pulses.length > 46) state.pulses.splice(0, state.pulses.length - 46);
  }

  // The eight branch filaments: from the cortex rim out to each card's border
  // edge (target.anchor, set by the view from the real card rects; falls back
  // to the card centre when no anchor is known).
  function paintBranches(cx, cy, brainScale, hover, bloom) {
    if (bloom <= 0.001) return;
    state.targets.forEach((target, i) => {
      const end = target.anchor || target;
      const angle = Math.atan2(end.y - cy, end.x - cx);
      const startX = cx + Math.cos(angle) * brainScale * 0.94;
      const startY = cy + Math.sin(angle) * brainScale * 0.94;
      const lit = hover === i;
      const midX = (startX + end.x) / 2 - Math.sin(angle) * 34;
      const midY = (startY + end.y) / 2 + Math.cos(angle) * 34;
      const steps = 22;
      const shown = Math.max(2, Math.round(steps * Math.min(1, bloom * 1.1)));
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      for (let s = 1; s <= shown; s += 1) {
        const t = s / steps;
        const x = (1 - t) * (1 - t) * startX + 2 * (1 - t) * t * midX + t * t * end.x;
        const y = (1 - t) * (1 - t) * startY + 2 * (1 - t) * t * midY + t * t * end.y;
        ctx.lineTo(x, y);
      }
      ctx.strokeStyle = rgba(palette.violet, (lit ? 0.42 : 0.2) * bloom);
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = rgba(lit ? palette.ivory : palette.cyan, lit ? 0.8 : 0.34 * bloom + 0.12);
      ctx.lineWidth = lit ? 1.8 : 1.1;
      ctx.stroke();

      // Reduced motion: the filament still lights (the lit stroke above), but
      // the travelling dots stop, since nothing may loop forever.
      if (bloom > 0.55 && !reduced) {
        const li = (state.time / 2100 + i * 0.13) % 1;
        const t = Math.min(1, li);
        const px = (1 - t) * (1 - t) * startX + 2 * (1 - t) * t * midX + t * t * end.x;
        const py = (1 - t) * (1 - t) * startY + 2 * (1 - t) * t * midY + t * t * end.y;
        ctx.beginPath();
        ctx.arc(px, py, lit ? 7.4 : 5.4, 0, TAU);
        ctx.fillStyle = rgba(palette.violet, 0.22 * (bloom - 0.55) * 2.2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(px, py, lit ? 3.2 : 2.2, 0, TAU);
        ctx.fillStyle = rgba(palette.ivory, 0.95 * (bloom - 0.55) * 2.2);
        ctx.fill();
      }

      const ringR = 7 + 5 * bloom + (lit ? 4 : 0);
      ctx.beginPath();
      ctx.arc(end.x, end.y, ringR, 0, TAU);
      ctx.strokeStyle = rgba(lit ? palette.ivory : palette.silver, (lit ? 0.55 : 0.28) * bloom);
      ctx.lineWidth = 1;
      ctx.stroke();
    });
  }

  function draw(dt) {
    const { w, h, cx, cy, scale } = state;
    state.bloom += (state.bloomTarget - state.bloom) * Math.min(1, dt / 190);
    // Idle-cost gate: in filaments mode with nothing lit there is nothing to
    // paint (the canvas already holds a blank), so skip the clear, the 2,200
    // point projections and the branch pass entirely. Any bloom/interaction
    // flips blank back to false and painting resumes.
    if (state.mode === "filaments" && state.bloom <= 0.001) {
      if (!state.blank) {
        ctx.clearRect(0, 0, w, h);
        state.blank = true;
      }
      state.time += dt;
      return;
    }
    state.blank = false;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!w || !h) return;

    if (!reduced) {
      // A slow breathing sway keeps the three-quarter angle, so the temporal
      // lobe and the Sylvian fissure stay in profile instead of drifting away.
      state.yaw = state.baseYaw + 0.2 * Math.sin(state.time / 11000);
    }
    state.curAimX += (state.aimX - state.curAimX) * Math.min(1, dt / 220);
    state.curAimY += (state.aimY - state.curAimY) * Math.min(1, dt / 220);
    state.dragYaw *= Math.max(0, 1 - dt / 4200);
    const yaw = state.yaw + state.curAimX * 0.34 + state.dragYaw;
    const pitch = state.pitch + state.curAimY * 0.22;
    const cy1 = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const cr = Math.cos(state.roll);
    const sr = Math.sin(state.roll);

    const bloom = state.bloom;
    const brainScale = scale * (1 - 0.1 * bloom);
    const breathe = reduced ? 1 : 0.78 + 0.22 * Math.sin(state.time / 1600);
    const hover = state.hover;

    // GLB mode: the model paints itself on the WebGL canvas underneath; this
    // canvas only draws the eight branch filaments out to the cards. Checked
    // BEFORE the 2,200-point projection loop, which filament mode never uses.
    if (state.mode !== "full") {
      paintBranches(cx, cy, brainScale, hover, bloom);
      ctx.globalCompositeOperation = "source-over";
      return;
    }

    // PHOTON halo: a wide, soft royal-blue core behind the silhouette on the
    // void, plus the thin rim the eye reads as the surface.
    {
      const halo = ctx.createRadialGradient(cx, cy, brainScale * 0.1, cx, cy, brainScale * 1.7);
      halo.addColorStop(0, rgba(palette.bg2, 0.78 * breathe));
      halo.addColorStop(0.5, rgba(palette.bg2, 0.34 * breathe));
      halo.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, w, h);
      const ring = ctx.createRadialGradient(cx, cy, brainScale * 0.62, cx, cy, brainScale * 1.45);
      ring.addColorStop(0, "rgba(0,0,0,0)");
      ring.addColorStop(0.42, rgba(palette.silver, 0.045 * breathe));
      ring.addColorStop(0.66, rgba(palette.cyan, 0.03 * breathe));
      ring.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = ring;
      ctx.fillRect(0, 0, w, h);
    }

    // Project every point once, and carry its key-light response and fresnel.
    // (Full mode only — filament mode returned above.)
    for (let i = 0; i < n; i += 1) {
      const p = cloud.points[i];
      const x1 = p.x * cy1 - p.z * sy;
      const z1 = p.x * sy + p.z * cy1;
      const y2 = p.y * cp - z1 * sp;
      const z2 = p.y * sp + z1 * cp;
      const x2 = x1 * cr - y2 * sr;
      const y3 = x1 * sr + y2 * cr;
      const k = 2.7 / (2.7 - z2);
      proj[i * 3] = cx + x2 * brainScale * k;
      proj[i * 3 + 1] = cy - y3 * brainScale * k;
      proj[i * 3 + 2] = z2;
      const lam = x2 * KEY_LIGHT[0] + y3 * KEY_LIGHT[1] + z2 * KEY_LIGHT[2];
      light[i] = lam > 0 ? lam : 0;
      rim[i] = (1 - Math.min(1, Math.abs(z2) / 0.92)) ** 2;
    }

    // Gyral splines first, thin and low-opacity, so the folded texture reads
    // under the glow even before anything is hovered. From here on the canvas
    // composites additively, so crossing strands accumulate into white-hot
    // cores the way the reference footage does.
    ctx.globalCompositeOperation = "lighter";
    const projPoint = (x, y, z) => {
      const x1 = x * cy1 - z * sy;
      const z1 = x * sy + z * cy1;
      const y2 = y * cp - z1 * sp;
      const z2 = y * sp + z1 * cp;
      const x2 = x1 * cr - y2 * sr;
      const y3 = x1 * sr + y2 * cr;
      const k = 2.7 / (2.7 - z2);
      return [cx + x2 * brainScale * k, cy - y3 * brainScale * k];
    };
    if (folds.length) {
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      for (const fold of folds) {
        const pts = fold.map((p) => {
          const x1 = p[0] * cy1 - p[2] * sy;
          const z1 = p[0] * sy + p[2] * cy1;
          const y2 = p[1] * cp - z1 * sp;
          const z2 = p[1] * sp + z1 * cp;
          const x2 = x1 * cr - y2 * sr;
          const y3 = x1 * sr + y2 * cr;
          const kk = 2.7 / (2.7 - z2);
          return [cx + x2 * brainScale * kk, cy - y3 * brainScale * kk];
        });
        // Midpoint quadratics: the same control points, drawn as a smooth
        // cortical contour instead of an 11-segment zigzag.
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length - 1; i += 1) {
          const mx = (pts[i][0] + pts[i + 1][0]) / 2;
          const my = (pts[i][1] + pts[i + 1][1]) / 2;
          ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last[0], last[1]);
      }
      // Dual pass: a wide cobalt under-stroke reads as fibre glow, then the
      // thin cyan core that carries the contour.
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = rgba(palette.violet, 0.18 * breathe);
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.strokeStyle = rgba(palette.cyan, 0.3 * breathe);
      ctx.lineWidth = 0.85;
      ctx.stroke();
    }

    // Filaments, batched into one path; the ones near the hovered node get a
    // brighter second pass.
    const near = [];
    ctx.beginPath();
    for (let i = 0; i < cloud.links.length; i += 1) {
      const link = cloud.links[i];
      const ax = proj[link.a * 3];
      const ay = proj[link.a * 3 + 1];
      const bx = proj[link.b * 3];
      const by = proj[link.b * 3 + 1];
      const mx = (ax + bx) * 0.5;
      const my = (ay + by) * 0.5;
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(mx, my, bx, by);
      if (hover >= 0 && state.targets[hover]) {
        const t = state.targets[hover];
        if (Math.hypot(mx - t.x, my - t.y) < 150) near.push(i);
      }
    }
    ctx.strokeStyle = rgba(palette.violet, 0.13 * breathe);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.strokeStyle = rgba(palette.cyan, 0.2 * breathe);
    ctx.lineWidth = 0.75;
    ctx.stroke();

    if (near.length) {
      ctx.beginPath();
      for (const i of near) {
        const link = cloud.links[i];
        const ax = proj[link.a * 3];
        const ay = proj[link.a * 3 + 1];
        const bx = proj[link.b * 3];
        const by = proj[link.b * 3 + 1];
        ctx.moveTo(ax, ay);
        ctx.quadraticCurveTo((ax + bx) / 2, (ay + by) / 2, bx, by);
      }
      ctx.strokeStyle = rgba(palette.ivory, 0.45);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // Point cloud: tint x depth bucket. Every point is a soft radial sprite —
    // far ones smaller and dimmer — so the silhouette never shows square
    // sprites, and additive blending lets crossings pile up to white-hot.
    // Buckets of tint x depth x lit, so globalAlpha changes twelve times a
    // frame instead of once per point.
    const buckets = {};
    for (const key of ["silver", "cyan", "violet", "ivory"]) {
      buckets[key] = [[[], []], [[], []], [[], []]];
    }
    for (let i = 0; i < n; i += 1) {
      const p = cloud.points[i];
      const z = proj[i * 3 + 2];
      const stage = z > 0.22 ? 0 : z > -0.28 ? 1 : 2;
      const tint =
        light[i] > 0.82 && rim[i] > 0.55
          ? "ivory"
          : rim[i] > 0.72 && light[i] > 0.02
            ? "silver"
            : p.tint;
      const litBucket = light[i] > 0.45 ? 1 : 0;
      buckets[tint][stage][litBucket].push(proj[i * 3], proj[i * 3 + 1], p.size * (stage === 0 ? 1.2 : 1));
    }
    const alphas = [0.98, 0.62, 0.3];
    const spriteSizes = [5, 4.2, 3.4];
    for (const key of ["silver", "cyan", "violet", "ivory"]) {
      const sprite = glow[key];
      for (let stage = 0; stage < 3; stage += 1) {
        for (let lit = 0; lit < 2; lit += 1) {
          const arr = buckets[key][stage][lit];
          if (!arr.length) continue;
          ctx.globalAlpha = Math.min(1, alphas[stage] * (0.58 + 0.42 * lit) * breathe);
          for (let k = 0; k < arr.length; k += 3) {
            const size = arr[k + 2] * spriteSizes[stage];
            ctx.drawImage(sprite, arr[k] - size / 2, arr[k + 1] - size / 2, size, size);
          }
        }
      }
    }
    ctx.globalAlpha = 1;

    // Moving specular: the key light's spot on the cortex, from a fixed
    // direction in view space, so it slides as the brain sways.
    {
      const lx = KEY_LIGHT[0] * 0.86;
      const ly = KEY_LIGHT[1] * 0.86;
      const lz = KEY_LIGHT[2] * 0.86;
      const x1 = lx * cy1 - lz * sy;
      const z1 = lx * sy + lz * cy1;
      const y2 = ly * cp - z1 * sp;
      const z2 = ly * sp + z1 * cp;
      const x2 = x1 * cr - y2 * sr;
      const y3 = x1 * sr + y2 * cr;
      const k = 2.7 / (2.7 - z2);
      const sx = cx + x2 * brainScale * k;
      const syy = cy - y3 * brainScale * k;
      const rad = brainScale * 0.52;
      const spec = ctx.createRadialGradient(sx, syy, 0, sx, syy, rad);
      spec.addColorStop(0, rgba(palette.silver, 0.1 * breathe));
      spec.addColorStop(0.45, rgba(palette.silver, 0.035 * breathe));
      spec.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = spec;
      ctx.fillRect(sx - rad, syy - rad, rad * 2, rad * 2);
    }

    // Pulse: a bright seed travelling a filament.
    if (!reduced) {
      state.pulseClock += dt;
      if (state.pulseClock > 150) {
        state.pulseClock = 0;
        spawnPulses(1);
      }
      for (let i = state.pulses.length - 1; i >= 0; i -= 1) {
        const p = state.pulses[i];
        p.t += dt / p.dur;
        if (p.t >= 1) {
          state.pulses.splice(i, 1);
          continue;
        }
        const link = cloud.links[p.link];
        if (p.fold != null) {
          const fold = folds[p.fold];
          if (!fold || !fold.length) continue;
          const fpos = p.t * (fold.length - 1);
          const fi = Math.min(fold.length - 2, Math.floor(fpos));
          const ft = fpos - fi;
          const a = projPoint(fold[fi][0], fold[fi][1], fold[fi][2]);
          const b = projPoint(fold[fi + 1][0], fold[fi + 1][1], fold[fi + 1][2]);
          const px = a[0] + (b[0] - a[0]) * ft;
          const py = a[1] + (b[1] - a[1]) * ft;
          const fade = Math.sin(Math.PI * p.t);
          ctx.beginPath();
          ctx.arc(px, py, 8.6, 0, TAU);
          ctx.fillStyle = rgba(palette.violet, 0.16 * fade);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(px, py, 2.1, 0, TAU);
          ctx.fillStyle = rgba(palette.ivory, 0.95 * fade);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(px, py, 5.6, 0, TAU);
          ctx.fillStyle = rgba(palette.cyan, 0.3 * fade);
          ctx.fill();
          continue;
        }
        if (!link) continue;
        const ax = proj[link.a * 3];
        const ay = proj[link.a * 3 + 1];
        const bx = proj[link.b * 3];
        const by = proj[link.b * 3 + 1];
        const mx = (ax + bx) / 2;
        const my = (ay + by) / 2;
        const t = p.t;
        const px = (1 - t) * (1 - t) * ax + 2 * (1 - t) * t * mx + t * t * bx;
        const py = (1 - t) * (1 - t) * ay + 2 * (1 - t) * t * my + t * t * by;
        const fade = Math.sin(Math.PI * t);
        ctx.beginPath();
        ctx.arc(px, py, 9.2, 0, TAU);
        ctx.fillStyle = rgba(palette.violet, 0.18 * fade);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(px, py, 2.3, 0, TAU);
        ctx.fillStyle = rgba(palette.ivory, 0.95 * fade);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(px, py, 6, 0, TAU);
        ctx.fillStyle = rgba(palette.cyan, 0.32 * fade);
        ctx.fill();
      }
    }

    // Bloom: eight branches growing from the cortex rim to their cards.
    paintBranches(cx, cy, brainScale, hover, bloom);
    ctx.globalCompositeOperation = "source-over";
  }

  function frame(now) {
    if (!state.running || state.destroyed) return;
    const dt = Math.min(48, state.last ? now - state.last : 16);
    state.last = now;
    state.time += dt;
    draw(dt);
    state.raf = requestAnimationFrame(frame);
  }

  function start() {
    if (state.running || state.destroyed) return;
    state.running = true;
    state.last = 0;
    state.raf = requestAnimationFrame(frame);
  }

  function stop() {
    state.running = false;
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
  }

  function destroy() {
    stop();
    state.destroyed = true;
    canvas.remove();
  }

  function burst() {
    state.bloomTarget = 1;
    spawnPulses(10);
  }

  function settle() {
    state.bloomTarget = 0;
    state.hover = -1;
  }

  // Drag-to-orbit: the pointer adds yaw while dragging, and it eases back to
  // the resting three-quarter pose once released, so the profile always
  // returns to the framing the cards were laid out for.
  function orbit(delta) {
    state.dragYaw = Math.max(-0.9, Math.min(0.9, state.dragYaw + (Number(delta) || 0)));
  }

  // Probe hook: paint one frame and read the silhouette back. Brightness, not
  // alpha, decides a lit pixel — the halo is a broad low-alpha wash and must
  // not count as the silhouette.
  function sample() {
    const dpr = state.dpr || 1;
    const bw = canvas.width;
    const bh = canvas.height;
    if (!bw || !bh || !state.w) {
      return { engine: "2d", lit: 0, box: null, w: 0, h: 0, rotation: { yaw: 0 } };
    }
    draw(0);
    const data = ctx.getImageData(0, 0, bw, bh).data;
    let lit = 0;
    let x0 = bw;
    let y0 = bh;
    let x1 = -1;
    let y1 = -1;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 24 && data[i] + data[i + 1] + data[i + 2] > 220) {
        lit += 1;
        const idx = i / 4;
        const px = idx % bw;
        const py = (idx / bw) | 0;
        if (px < x0) x0 = px;
        if (px > x1) x1 = px;
        if (py < y0) y0 = py;
        if (py > y1) y1 = py;
      }
    }
    return {
      engine: "2d",
      lit,
      box: x1 >= 0 ? { x0: x0 / dpr, y0: y0 / dpr, x1: x1 / dpr, y1: y1 / dpr } : null,
      w: state.w,
      h: state.h,
      rotation: { yaw: state.yaw + state.curAimX * 0.34 + state.dragYaw },
      motion: reduced ? "still" : "drift",
      particles: n,
      links: cloud.links.length,
      folds: folds.length,
      bloom: state.bloom,
    };
  }

  return {
    cloud,
    palette,
    reduced,
    resize,
    setViewport,
    setTargets,
    setHover,
    setBloom,
    setMode,
    aim,
    orbit,
    sample,
    start,
    stop,
    destroy,
    burst,
    settle,
    state,
  };
}

// The GLB brain: assets/models/brain.glb rendered on its own WebGL canvas
// layered UNDER the point-cloud canvas, which switches to filament-only mode
// while this engine owns the silhouette. Returns a promise of a facade with
// the same API as createBrainRenderer; resolves to null (and never touches the
// point cloud) when WebGL, the loader or the model itself is unavailable, so
// the v66 point-cloud brain stays the automatic fallback.
// v72: one module-level warm-up for the three GLB assets — Three.js, the
// loader and the parsed model buffer. Kicked off at boot (see brain.js), it
// fetches during the lock screen and caches the result, so every later entry
// into the route reuses the in-memory promise instead of re-reading and
// re-parsing the 1.31 MB file. A rejection (offline, bad file) clears the
// cache so a later call retries; createGlbBrainRenderer returns null and the
// v66 point cloud stays the fallback.
let glbAssetsPromise = null;

function loadGlbBuffer() {
  return fetch("./assets/models/brain.glb").then((response) => {
    if (!response.ok) throw new Error(`brain.glb ${response.status}`);
    return response.arrayBuffer();
  });
}

export function preloadGlbBrainAssets() {
  if (!glbAssetsPromise) {
    glbAssetsPromise = Promise.all([
      import("./vendor/three.module.min.js"),
      import("./vendor/GLTFLoader.js"),
      loadGlbBuffer(),
    ]);
    glbAssetsPromise.catch(() => {
      glbAssetsPromise = null;
    });
  }
  return glbAssetsPromise;
}

export async function createGlbBrainRenderer(host, options = {}) {
  let THREE;
  let GLTFLoader;
  let glbBuffer;
  try {
    [THREE, { GLTFLoader }, glbBuffer] = await preloadGlbBrainAssets();
  } catch {
    return null;
  }

  const root = typeof host === "string" ? document.querySelector(host) : host;
  if (!root) return null;
  const reduced = options.reduced ?? window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const palette = options.palette || brainPalette(document.documentElement);

  const glbCanvas = document.createElement("canvas");
  glbCanvas.className = "brain-canvas brain-canvas-glb";
  glbCanvas.setAttribute("aria-hidden", "true");
  let renderer3d = null;
  try {
    renderer3d = new THREE.WebGLRenderer({
      canvas: glbCanvas,
      alpha: true,
      antialias: true,
      // Standard swap-chain presentation (no preserveDrawingBuffer) so frames
      // composite without a full back-buffer copy every frame; sample() reads
      // the buffer synchronously right after draw(0), which stays valid.
      powerPreference: "high-performance",
    });
  } catch {
    return null;
  }
  renderer3d.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer3d.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 40);
  const CAM_DIST = 3.4;
  camera.position.set(0, 0, CAM_DIST);

  // One warm key so the sulci/gyri read as directional shading, plus a cool
  // low fill on the shadow side so the dark folds never go fully black.
  const key = new THREE.DirectionalLight(0xeaf6ff, 2.1);
  key.position.set(-1.4, 1.1, 1.6);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0x1e3a8a, 0.55);
  fill.position.set(1.6, -0.6, -1.2);
  scene.add(fill);
  scene.add(new THREE.AmbientLight(0x223044, 0.9));

  const state = {
    destroyed: false,
    loaded: false,
    failed: false,
    w: 0,
    h: 0,
    dpr: 1,
    cx: 0,
    cy: 0,
    scale: 0,
    yaw: 0,
    dragYaw: 0,
    dragging: false,
    aimX: 0,
    aimY: 0,
    curAimX: 0,
    curAimY: 0,
    hover: -1,
    bloom: 0,
    bloomTarget: 0,
    time: 0,
    last: 0,
    raf: 0,
    running: false,
    fit: 1,
    triangles: 0,
  };

  const group = new THREE.Group();
  scene.add(group);
  const rimUniforms = { uCobalt: { value: new THREE.Color("#0057FF") }, uCyan: { value: new THREE.Color("#00C8FF") }, uIntensity: { value: 0.85 } };

  function disposeObject(obj) {
    obj.geometry?.dispose?.();
    const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const material of materials) {
      for (const value of Object.values(material)) {
        value?.isTexture && value.dispose?.();
      }
      material.dispose?.();
    }
  }

  const loader = new GLTFLoader();
  let model = null;
  let gltf = null;
  try {
    // Parse the already-cached buffer (fetch happens once per session in
    // preloadGlbBrainAssets); parse itself is a fresh, cheap pass per entry.
    gltf = await new Promise((resolve, reject) => {
      loader.parse(glbBuffer, "", resolve, reject);
    });
  } catch {
    renderer3d.dispose();
    return null;
  }
  if (state.destroyed) {
    renderer3d.dispose();
    return null;
  }

  model = gltf.scene;
  // Center on the origin and normalize the bounding sphere to radius 1, so the
  // fit maths below places it in the exact slot the point cloud occupied.
  const box = new THREE.Box3().setFromObject(model);
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const normalize = 1 / (size.length() / 2);
  model.position.sub(center);
  model.scale.setScalar(normalize);

  let triangles = 0;

  model.traverse((child) => {
    if (!child.isMesh) return;
    const geometry = child.geometry;
    if (geometry) {
      if (geometry.index) triangles += geometry.index.count / 3;
      else if (geometry.attributes?.position) triangles += geometry.attributes.position.count / 3;
    }
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    child.material = materials.map((material) => {
      // Sculpted folds read only under directional light: give any unlit
      // material (MeshBasicMaterial, common in exports) a lit replacement.
      if (material.isMeshStandardMaterial || material.isMeshPhongMaterial) {

        return material;
      }
      const lit = new THREE.MeshStandardMaterial({
        map: material.map || null,
        color: material.map ? 0xffffff : 0x9fb4c8,
        roughness: 0.62,
        metalness: 0.08,
      });

      material.dispose?.();
      return lit;
    });
  });
  state.triangles = Math.round(triangles);

  // Soft cobalt→cyan Fresnel rim on a slightly inflated back-face copy of the
  // model, so the silhouette edges glow against the void without washing out
  // the folds. One shared ShaderMaterial; the clone shares geometries.
  group.add(model);
  const rimMaterial = new THREE.ShaderMaterial({
    uniforms: rimUniforms,
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vView = normalize(cameraPosition - world.xyz);
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: `
      uniform vec3 uCobalt;
      uniform vec3 uCyan;
      uniform float uIntensity;
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        float f = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.6);
        gl_FragColor = vec4(mix(uCobalt, uCyan, f), f * uIntensity);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const rimMesh = model.clone(true);
  rimMesh.traverse((child) => {
    if (child.isMesh) child.material = rimMaterial;
  });
  rimMesh.scale.setScalar(1.035);
  group.add(rimMesh);

  state.loaded = true;
  // Pre-compile the model + rim shaders so the first animation frame doesn't
  // hitch on shader compilation.
  try {
    renderer3d.compile(scene, camera);
  } catch {
    /* a failed pre-compile only costs the normal first-frame warm-up */
  }

  function applyView() {
    // The stage coordinates are CSS pixels with the brain centre at
    // (cx, cy); the GLB canvas is inset:0 of the stage, so shift the camera
    // frame rather than moving the canvas. Only recomputed when the viewport
    // or stage geometry actually changes — never per frame.
    if (!state.w || !state.h) return;
    camera.setViewOffset(state.w, state.h, state.w / 2 - state.cx, state.h / 2 - state.cy, state.w, state.h);
  }

  function resize(w, h) {
    state.w = w;
    state.h = h;
    const small = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 480px)").matches;
    state.dpr = Math.min(small ? 1.5 : 2, window.devicePixelRatio || 1);
    renderer3d.setPixelRatio(state.dpr);
    renderer3d.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    applyView();
    fit();
  }

  // Match the v66 framing: measured against the point cloud's own sample()
  // silhouette (455x418 at 1280, 266x247 at 390), a straight 1.0 multiplier
  // puts the model's lit bounding box on the same card clearances.
  function fit() {
    if (!state.h) return;
    const targetR = state.scale;
    state.fit = (targetR * CAM_DIST * 2 * Math.tan((camera.fov * Math.PI) / 360)) / state.h;
    group.scale.setScalar(state.fit);
    group.position.set(0, 0, 0);
  }

  function setViewport(cx, cy, scale) {
    state.cx = cx;
    state.cy = cy;
    state.scale = scale;
    applyView();
    fit();
  }

  function setTargets() {} // Filament endpoints live on the 2D canvas only.

  function setHover(index) {
    state.hover = Number.isInteger(index) ? index : -1;
    rimUniforms.uIntensity.value = state.hover >= 0 ? 1.25 : 0.85;
  }

  function setBloom(value) {
    state.bloomTarget = Math.max(0, Math.min(1, Number(value) || 0));
  }

  function aim(x, y) {
    state.aimX = Math.max(-1, Math.min(1, Number(x) || 0));
    state.aimY = Math.max(-1, Math.min(1, Number(y) || 0));
  }

  function orbit(delta) {
    state.dragYaw = Math.max(-1.2, Math.min(1.2, state.dragYaw + (Number(delta) || 0)));
  }

  function setDragActive(active) {
    state.dragging = Boolean(active);
  }

  function draw(dt) {
    state.time += dt;
    // Gentle parallax from the pointer, matching the point cloud's sway.
    state.curAimX += (state.aimX - state.curAimX) * Math.min(1, dt / 220);
    state.curAimY += (state.aimY - state.curAimY) * Math.min(1, dt / 220);
    // Slow automatic rotation; paused while the user drags, resumed after.
    if (!reduced && !state.dragging) state.yaw += dt * 0.00022;

    group.rotation.y = state.yaw + state.curAimX * 0.34 + state.dragYaw;
    group.rotation.x = RESTING_PITCH + state.curAimY * 0.16;

    state.bloom += (state.bloomTarget - state.bloom) * Math.min(1, dt / 260);

    const w = state.w;
    const h = state.h;
    if (!w || !h) return;
    group.position.x = 0;
    group.position.y = 0;
    renderer3d.render(scene, camera);
  }

  function frame(now) {
    if (state.destroyed || !state.running) return;
    state.raf = requestAnimationFrame(frame);
    const dt = Math.min(64, now - (state.last || now));
    state.last = now;
    draw(dt);
  }

  function start() {
    if (state.destroyed || state.running) return;
    state.running = true;
    state.last = 0;
    state.raf = requestAnimationFrame(frame);
  }

  function stop() {
    state.running = false;
    cancelAnimationFrame(state.raf);
  }

  function burst() {
    state.bloomTarget = 1;
  }

  function settle() {
    state.bloomTarget = 0;
    state.hover = -1;
  }

  // Probe hook, same contract as the 2D sample(): paint, then read the frame
  // back and bound the lit pixels (brightness, not alpha — additive rim glow).
  function sample(options = {}) {
    const base = {
      engine: "glb",
      lit: 0,
      box: null,
      w: state.w,
      h: state.h,
      rotation: { yaw: group.rotation.y },
      motion: reduced ? "still" : "drift",
      particles: state.triangles,
      links: 0,
      folds: 0,
      bloom: state.bloom,
      triangles: state.triangles,
    };
    if (!state.loaded || !state.w) return base;
    draw(0);
    if (options.pixels === false) return base;
    const gl = renderer3d.getContext();
    const dpr = state.dpr || 1;
    const bw = gl.drawingBufferWidth;
    const bh = gl.drawingBufferHeight;
    const data = new Uint8Array(bw * bh * 4);
    gl.readPixels(0, 0, bw, bh, gl.RGBA, gl.UNSIGNED_BYTE, data);
    let lit = 0;
    let x0 = bw;
    let y0 = bh;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < bh; y += 1) {
      const row = (bh - 1 - y) * bw; // readPixels is bottom-up; flip back.
      for (let x = 0; x < bw; x += 1) {
        const i = (row + x) * 4;
        if (data[i] + data[i + 1] + data[i + 2] > 220 && data[i + 3] > 24) {
          lit += 1;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    base.lit = lit;
    base.box = x1 >= 0 ? { x0: x0 / dpr, y0: y0 / dpr, x1: x1 / dpr, y1: y1 / dpr } : null;
    return base;
  }

  function destroy() {
    if (state.destroyed) return;
    stop();
    state.destroyed = true;
    scene.traverse(disposeObject);
    rimMaterial.dispose();
    scene.clear();
    renderer3d.dispose();
    glbCanvas.remove();
  }

  return {
    engineTag: "glb",
    loaded: true,
    reduced,
    canvas: glbCanvas,
    debug: { scene, camera, renderer3d, group, model, rimMesh },
    cloud: { points: [], links: [], folds: [] },
    state,
    resize,
    setViewport,
    setTargets,
    setHover,
    setBloom,
    setMode: () => {},
    aim,
    orbit,
    setDragActive,
    sample,
    start,
    stop,
    destroy,
    burst,
    settle,
  };
}
