// Canvas projector for the Cinema portal: a 16mm machine drawn in projected
// 3D, lit by its own beam. Same contract as the brain renderer — create,
// ignite, extinguish, destroy — and every colour read from the CSS custom
// properties so the canvas and the UI re-theme together.

const TAU = Math.PI * 2;

export function projectorPalette(root = typeof document !== "undefined" ? document.documentElement : null) {
  if (!root || typeof getComputedStyle !== "function") {
    return { bg1: "#05070b", silver: "#e8eef5", cyan: "#67b7d1", violet: "#8b7ec8", ivory: "#f5f1e6" };
  }
  const css = getComputedStyle(root);
  const read = (name, fallback) => (css.getPropertyValue(name) || "").trim() || fallback;
  return {
    bg1: read("--brain-bg-1", "#05070b"),
    silver: read("--brain-silver", "#e8eef5"),
    cyan: read("--brain-cyan", "#67b7d1"),
    violet: read("--brain-violet", "#8b7ec8"),
    ivory: read("--brain-ivory", "#f5f1e6"),
  };
}

// A point rotated by yaw (Y), pitch (X) and roll (Z), then pushed away from the
// camera by perspective. Focal length keeps the maths cheap: one divide.
function project(p, yaw, pitch, roll, scale, cx, cy) {
  let x = p.x;
  let y = p.y;
  let z = p.z;
  let c = Math.cos(yaw);
  let s = Math.sin(yaw);
  const x1 = x * c - z * s;
  const z1 = x * s + z * c;
  c = Math.cos(pitch);
  s = Math.sin(pitch);
  const y1 = y * c - z1 * s;
  const z2 = y * s + z1 * c;
  c = Math.cos(roll);
  s = Math.sin(roll);
  const x2 = x1 * c - y1 * s;
  const y2 = x1 * s + y1 * c;
  const d = 4.2;
  const f = d / (d + z2);
  return { x: cx + x2 * f * scale, y: cy + y2 * f * scale, f };
}

// A lathe/plate part: drawn as a set of arcs and lines in local space, then
// mapped through the projection each frame. Every part carries its own stroke
// weight in local units.
function circle3(cx, cy, cz, r, segments = 40, axis = "z") {
  const pts = [];
  for (let i = 0; i <= segments; i += 1) {
    const a = (i / segments) * TAU;
    if (axis === "z") pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), z: cz });
    else if (axis === "y") pts.push({ x: cx + r * Math.cos(a), y: cy, z: cz + r * Math.sin(a) });
    else pts.push({ x: cx, y: cy + r * Math.cos(a), z: cz + r * Math.sin(a) });
  }
  return pts;
}

function dot3(x, y, z) {
  return { x, y, z };
}

// The whole machine in local units; the stage scales it to fit.
export function buildProjectorGeometry() {
  const parts = [];
  // Plinth: a flat slab the machine stands on.
  parts.push({
    kind: "poly",
    weight: 2,
    tone: "silver",
    pts: [
      dot3(-1.5, 0.62, -0.7), dot3(1.5, 0.62, -0.7), dot3(1.5, 0.62, 0.7), dot3(-1.5, 0.62, 0.7),
      dot3(-1.5, 0.62, -0.7),
    ],
  });
  // Body: a box between the reels and the lens.
  for (const z of [-0.55, 0.55]) {
    parts.push({
      kind: "poly",
      weight: 1.6,
      tone: "silver",
      pts: [dot3(-0.55, -0.1, z), dot3(0.6, -0.1, z), dot3(0.6, 0.5, z), dot3(-0.55, 0.5, z), dot3(-0.55, -0.1, z)],
    });
  }
  for (const x of [-0.55, 0.6]) {
    parts.push({
      kind: "poly",
      weight: 1.2,
      tone: "silver",
      pts: [dot3(x, -0.1, -0.55), dot3(x, -0.1, 0.55), dot3(x, 0.5, 0.55), dot3(x, 0.5, -0.55), dot3(x, -0.1, -0.55)],
    });
  }
  // Twin perforated reels, spoke rings so the perforation reads as structure.
  for (const [x, r] of [[-1.0, 0.78], [0.95, 0.6]]) {
    for (const ring of [r, r * 0.62, r * 0.3]) {
      parts.push({ kind: "poly", weight: ring === r ? 1.8 : 1, tone: "silver", pts: circle3(x, -0.42, 0, ring, 44) });
    }
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * TAU;
      parts.push({
        kind: "poly",
        weight: 0.9,
        tone: "silver",
        pts: [dot3(x, -0.42, 0), dot3(x + Math.cos(a) * 0.16, -0.42 + Math.sin(a) * 0.16, 0)],
      });
      // perforations: small dots on the rim
      const b = a + TAU / 12;
      parts.push({ kind: "dot", tone: "silver", p: dot3(x + Math.cos(b) * (r * 0.86), -0.42 + Math.sin(b) * (r * 0.86), 0), r: 0.028 });
      parts.push({ kind: "dot", tone: "silver", p: dot3(x + Math.cos(b + TAU / 6) * (r * 0.86), -0.42 + Math.sin(b + TAU / 6) * (r * 0.86), 0), r: 0.028 });
    }
  }
  // Lens barrel pointing at the viewer-right; three rings and the glass.
  for (const [x0, x1, r] of [[0.6, 1.15, 0.24], [1.15, 1.45, 0.2], [1.45, 1.62, 0.16]]) {
    for (const xx of [x0, x1]) parts.push({ kind: "poly", weight: 1.2, tone: "silver", pts: circle3(xx, 0.2, 0, r, 30, "y") });
  }
  parts.push({ kind: "poly", weight: 1.4, tone: "cyan", pts: circle3(1.63, 0.2, 0, 0.13, 30, "y") });
  parts.push({ kind: "dot", tone: "cyan", p: dot3(1.66, 0.2, 0), r: 0.09 });
  // Sprocket wheels under the body carrying the film path.
  for (const x of [-0.35, 0.25]) {
    parts.push({ kind: "poly", weight: 1, tone: "silver", pts: circle3(x, 0.56, 0, 0.13, 20) });
  }
  // Film path: reel to sprockets to lens gate.
  parts.push({
    kind: "poly",
    weight: 1.1,
    tone: "violet",
    pts: [dot3(-1.0, 0.36, 0), dot3(-0.6, 0.56, 0), dot3(-0.35, 0.42, 0), dot3(0.25, 0.7, 0), dot3(0.6, 0.44, 0), dot3(0.9, 0.24, 0)],
  });
  // Feet.
  for (const x of [-1.1, 1.1]) {
    parts.push({ kind: "poly", weight: 1.6, tone: "silver", pts: [dot3(x, 0.62, 0), dot3(x * 0.7, 0.5, 0)] });
  }
  return { parts };
}

export function createProjector(canvas, options = {}) {
  const ctx = canvas.getContext("2d", { alpha: true });
  const palette = options.palette || projectorPalette();
  const geometry = options.geometry || buildProjectorGeometry();
  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const state = {
    w: 0,
    h: 0,
    dpr: 1,
    cx: 0,
    cy: 0,
    scale: 90,
    yaw: -0.42,
    pitch: 0.16,
    roll: 0,
    yawTarget: -0.42,
    pitchTarget: 0.16,
    lit: 0,
    litTarget: 0,
    reelAngle: 0,
    running: false,
    raf: 0,
    destroyed: false,
    motes: [],
    pointerX: 0,
    pointerY: 0,
    t: 0,
  };

  // Drifting dust in the beam, seeded once so nothing pops in and out.
  function seedMotes() {
    state.motes = Array.from({ length: reduced ? 0 : 46 }, () => ({
      x: Math.random(),
      y: Math.random(),
      z: 0.3 + Math.random() * 0.7,
      speed: 0.02 + Math.random() * 0.06,
      phase: Math.random() * TAU,
    }));
  }
  seedMotes();

  function resize() {
    if (state.destroyed) return;
    const rect = canvas.getBoundingClientRect();
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.w = Math.max(rect.width, 10);
    state.h = Math.max(rect.height, 10);
    canvas.width = Math.round(state.w * state.dpr);
    canvas.height = Math.round(state.h * state.dpr);
    state.cx = state.w / 2;
    state.cy = state.h * 0.46;
    state.scale = Math.min(state.w / 3.6, state.h / 2.1);
  }

  function tone(name, alpha) {
    return palette[name] || palette.silver;
  }

  function strokePoly(pts, weight, toneName, alpha) {
    ctx.beginPath();
    let started = false;
    for (const p of pts) {
      const q = project(p, state.yaw, state.pitch, state.roll, state.scale, state.cx, state.cy);
      if (!started) {
        ctx.moveTo(q.x, q.y);
        started = true;
      } else ctx.lineTo(q.x, q.y);
    }
    ctx.strokeStyle = tone(toneName);
    ctx.globalAlpha = alpha;
    ctx.lineWidth = Math.max(weight * (state.scale / 90), 0.6);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function drawDot(p, r, toneName, alpha) {
    const q = project(p, state.yaw, state.pitch, state.roll, state.scale, state.cx, state.cy);
    ctx.beginPath();
    ctx.arc(q.x, q.y, Math.max(r * q.f * (state.scale / 90), 0.8), 0, TAU);
    ctx.fillStyle = tone(toneName);
    ctx.globalAlpha = alpha;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  function drawFrame() {
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, state.w, state.h);
    const lit = state.lit;
    const breathe = 0.5 + 0.5 * Math.sin(state.t * 0.8);

    // Volumetric cone from the lens when lit.
    if (lit > 0.01) {
      const origin = project(dot3(1.63, 0.2, 0), state.yaw, state.pitch, state.roll, state.scale, state.cx, state.cy);
      const spread = state.scale * 1.9 * lit;
      const grad = ctx.createRadialGradient(origin.x, origin.y, 2, origin.x, origin.y, spread);
      grad.addColorStop(0, tone("ivory"));
      grad.addColorStop(0.25, tone("cyan"));
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.save();
      ctx.globalAlpha = 0.16 + 0.08 * breathe;
      ctx.beginPath();
      ctx.moveTo(origin.x, origin.y);
      ctx.arc(origin.x, origin.y, spread, -0.42, 0.42);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();
      for (const m of state.motes) {
        const mx = origin.x + Math.cos(m.phase + state.t * m.speed) * spread * m.z * 0.8;
        const my = origin.y + Math.sin(m.phase + state.t * m.speed * 0.7) * spread * m.z * 0.34;
        ctx.globalAlpha = 0.28 * lit * (0.5 + 0.5 * Math.sin(state.t * 2 + m.phase));
        ctx.fillStyle = tone("ivory");
        ctx.beginPath();
        ctx.arc(mx, my, 1.1, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    // The machine, dim when dark, bright when lit.
    const alpha = 0.4 + 0.6 * lit;
    for (const part of geometry.parts) {
      if (part.kind === "poly") {
        const pts = state.reelAngle && part.pts.length > 8 ? part.pts : part.pts;
        strokePoly(pts, part.weight ?? 1, part.tone, alpha * (part.tone === "violet" ? 0.8 : 1));
      } else drawDot(part.p, part.r ?? 0.03, part.tone, alpha);
    }
    // Lens core bloom.
    const core = project(dot3(1.66, 0.2, 0), state.yaw, state.pitch, state.roll, state.scale, state.cx, state.cy);
    const coreR = 3 + 14 * lit * (0.8 + 0.2 * breathe);
    const cg = ctx.createRadialGradient(core.x, core.y, 0, core.x, core.y, coreR);
    cg.addColorStop(0, tone("ivory"));
    cg.addColorStop(0.5, tone("cyan"));
    cg.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalAlpha = 0.25 + 0.75 * lit;
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(core.x, core.y, coreR, 0, TAU);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  function tick() {
    if (!state.running || state.destroyed) return;
    state.t += 1 / 60;
    // inertia: pointer targets ease in, then relax toward resting
    state.yaw += (state.yawTarget - state.yaw) * 0.06;
    state.pitch += (state.pitchTarget - state.pitch) * 0.06;
    state.yawTarget += (RESTING_YAW - state.yawTarget) * 0.008;
    state.pitchTarget += (RESTING_PITCH - state.pitchTarget) * 0.008;
    state.lit += (state.litTarget - state.lit) * (state.litTarget > state.lit ? 0.05 : 0.08);
    // reels spin up with eased inertia when lit, coast when dark
    state.reelAngle += state.lit * 0.045 + 0.002;
    drawFrame();
    state.raf = requestAnimationFrame(tick);
  }

  const RESTING_YAW = -0.42;
  const RESTING_PITCH = 0.16;

  function onPointer(event) {
    if (reduced || state.destroyed) return;
    const rect = canvas.getBoundingClientRect();
    const px = (event.clientX - rect.left) / Math.max(rect.width, 1) - 0.5;
    const py = (event.clientY - rect.top) / Math.max(rect.height, 1) - 0.5;
    state.pointerX = px;
    state.pointerY = py;
    state.yawTarget = RESTING_YAW + px * 0.5;
    state.pitchTarget = RESTING_PITCH + py * 0.35;
  }

  function start() {
    if (state.running || state.destroyed) return;
    state.running = true;
    state.raf = requestAnimationFrame(tick);
  }

  function ignite() {
    state.litTarget = 1;
  }

  function extinguish() {
    state.litTarget = 0;
  }

  let observer = null;
  function watchResize() {
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", resize);
      return;
    }
    observer = new ResizeObserver(resize);
    observer.observe(canvas);
  }

  function destroy() {
    state.destroyed = true;
    state.running = false;
    if (state.raf) cancelAnimationFrame(state.raf);
    if (observer) observer.disconnect();
    else window.removeEventListener("resize", resize);
  }

  resize();
  watchResize();
  if (!reduced) canvas.addEventListener("pointermove", onPointer);

  return {
    palette,
    geometry,
    reduced,
    state,
    resize,
    start,
    ignite,
    extinguish,
    destroy,
  };
}
