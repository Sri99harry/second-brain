// Canvas point-cloud projector for the Cinema portal, built the same way as the
// Brain: the geometry is generated from maths, every colour comes from the CSS
// custom properties, and the module owns no DOM beyond the canvas it is given.

import { createHolo, HOLO } from "./holo-lib.js";

const TAU = Math.PI * 2;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rgba(hex, alpha) {
  const r = hex >> 16 & 255;
  const g = hex >> 8 & 255;
  const b = hex & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

export function rgb(hex) {
  return [hex >> 16 & 255, hex >> 8 & 255, hex & 255];
}

// Machine space: x runs to the right (the way the beam fires), y up, z toward
// the viewer. Roughly two reels on top, a lamp/gear body below, a lens barrel
// poking out front-right, and a film strip threading reels → body → lens.
const REELS = [
  { cx: -0.5, cy: 0.42, r: 0.34, spin: 1 },
  { cx: 0.42, cy: 0.54, r: 0.44, spin: -1 },
];
const RESTING_YAW = -0.34;
const RESTING_PITCH = 0.12;

export function projectorPalette(root = document.documentElement) {
  const read = (name, fallback) => {
    const value = getComputedStyle(root).getPropertyValue(name).trim();
    if (!value || value[0] !== "#") return fallback;
    return parseInt(value.slice(1), 16);
  };
  return {
    silver: read("--brain-silver", 0xe8eef5),
    cyan: read("--brain-cyan", 0x38bdf8),
    violet: read("--brain-violet", 0x1e3a8a),
    ivory: read("--brain-ivory", 0xe0f2fe),
    gold: read("--portal-rim", 0x7dd3fc),
  };
}

// One reel: rim beads on two z planes, five spokes, a hub and six punched
// cutouts, so the perforation reads from the point cloud alone.
function reelPoints(rand, reel, out, tintOf) {
  const { cx, cy, r } = reel;
  const rim = Math.round(r * 46);
  for (let i = 0; i < rim; i += 1) {
    const a = (i / rim) * TAU;
    for (const z of [-0.06, 0.06]) {
      out.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, z, tint: tintOf(true), size: 0.6 + rand() * 0.7, reel, a0: a, pr: r });
    }
  }
  for (let s = 0; s < 5; s += 1) {
    const a = (s / 5) * TAU + 0.3;
    const spokes = 9;
    for (let i = 2; i < spokes; i += 1) {
      const rr = (i / spokes) * (r - 0.06);
      out.push({ x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr, z: 0, tint: tintOf(false), size: 0.55 + rand() * 0.5, reel, a0: a, pr: rr });
    }
  }
  const hub = 22;
  for (let i = 0; i < hub; i += 1) {
    const a = rand() * TAU;
    const rr = Math.sqrt(rand()) * 0.07;
    out.push({ x: cx + Math.cos(a) * rr, y: cy + Math.sin(a) * rr, z: 0.02, tint: "gold", size: 0.7 + rand() * 0.7, reel, a0: a, pr: rr });
  }
  const cut = 6;
  for (let c = 0; c < cut; c += 1) {
    const a = (c / cut) * TAU + 0.26;
    const mid = r * 0.58;
    const ring = 8;
    for (let i = 0; i < ring; i += 1) {
      const aa = a + (i / ring) * (TAU / cut);
      // Cutouts are holes: their beads stay put while the disc turns, exactly
      // like the rim beads, hence the same reel bookkeeping.
      out.push({ x: cx + Math.cos(aa) * mid, y: cy + Math.sin(aa) * mid, z: 0, tint: tintOf(true), size: 0.5 + rand() * 0.5, reel, a0: aa, pr: mid });
    }
  }
}

export function buildProjectorCloud({ count = 1800, filaments = 300, seed = 23 } = {}) {
  const rand = mulberry32(seed);
  const tintOf = (steel) => {
    if (!steel && rand() < 0.18) return "gold";
    return rand() < 0.72 ? "silver" : "cyan";
  };
  const points = [];
  const add = (x, y, z, tint, size) => {
    points.push({ x, y, z, tint, size: size ?? 0.5 + rand() * 1.1 });
  };

  // Twin reels get a fixed slice of the budget so the perforation stays crisp
  // even at the small end of the viewport.
  for (const reel of REELS) reelPoints(rand, reel, points, tintOf);

  const bodyBudget = Math.max(120, count - points.length - 320);
  let made = 0;
  while (made < bodyBudget) {
    // Lamp house and gear cluster: a solid-ish slab behind the reels.
    if (made < bodyBudget * 0.62) {
      add(
        -0.62 + rand() * 0.94,
        -0.5 + rand() * 0.48,
        -0.17 + rand() * 0.34,
        rand() < 0.5 ? "silver" : "cyan",
      );
    } else {
      // Plinth: a wider base slab.
      add(-0.72 + rand() * 1.3, -0.8 + rand() * 0.28, -0.2 + rand() * 0.4, rand() < 0.6 ? "cyan" : "silver");
    }
    made += 1;
  }

  // Lens barrel: a tapered multi-ring tube pointing +x, its mouth the light.
  const lensRings = 5;
  for (let i = 0; i < 150; i += 1) {
    const t = rand();
    const along = 0.3 + t * 0.72;
    const rr = 0.085 + t * 0.035;
    const a = rand() * TAU;
    const shell = rand() < 0.72;
    const rad = shell ? rr : Math.sqrt(rand()) * rr;
    add(along, -0.22 + Math.sin(a) * rad, 0.04 + Math.cos(a) * rad, shell ? (i % lensRings === 0 ? "gold" : "silver") : "cyan");
  }

  // Film strip: a dark S-curve from the lower reel down through the body's
  // film gate and out to the lens. Dark points: dim steel beads.
  const filmPath = [];
  const curve = (t) => {
    // Reel A bottom → gate (center of body) → lens throat.
    const x0 = REELS[0].cx, y0 = REELS[0].cy - REELS[0].r - 0.03;
    const x1 = 0.05, y1 = -0.3;
    const x2 = 0.98, y2 = -0.2;
    const mt = 1 - t;
    const x = mt * mt * x0 + 2 * mt * t * x1 + t * t * x2;
    const y = mt * mt * y0 + 2 * mt * t * y1 + t * t * y2;
    return [x, y, 0.04 + Math.sin(t * 7) * 0.015];
  };
  const filmCount = 130;
  for (let i = 0; i < filmCount; i += 1) {
    const [fx, fy, fz] = curve(i / (filmCount - 1));
    const px = (rand() - 0.5) * 0.05;
    const pz = (rand() - 0.5) * 0.05;
    add(fx + px, fy + pz, fz, "violet", 0.45 + rand() * 0.5);
    filmPath.push([fx + px, fy + pz, fz]);
  }

  // Delicate filaments: short arcing links between nearby points, the same
  // construction the Brain uses — no long boxy spans, just edge sparkle.
  const links = [];
  for (let f = 0; f < filaments; f += 1) {
    const a = Math.floor(rand() * points.length);
    const pa = points[a];
    let best = -1;
    let bestD = 0.18 * 0.18;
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
      midX: (pa.x + pb.x) / 2 + (rand() - 0.5) * 0.05,
      midY: (pa.y + pb.y) / 2 + (rand() - 0.5) * 0.05,
      midZ: (pa.z + pb.z) / 2 + (rand() - 0.5) * 0.05,
      speed: 0.45 + rand() * 0.9,
      offset: rand(),
    });
  }

  const lens = [1.04, -0.22, 0.04];

  // Fit bounds: the worst-case projected half-extents over the whole sway and
  // pitch range, perspective included, so the machine never clips the canvas.
  const sample = (x, y, z, yaw, pitch) => {
    const cy1 = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const x1 = x * cy1 - z * sy;
    const z1 = x * sy + z * cy1;
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    const k = 2.7 / (2.7 - z2);
    return [x2k(x1, k), -y2k(y2, k)];
  };
  const x2k = (x1, k) => x1 * k;
  const y2k = (y2, k) => y2 * k;
  let maxPx = 0.001;
  let maxPy = 0.001;
  for (const p of points) {
    for (const yaw of [RESTING_YAW - 0.38, RESTING_YAW, RESTING_YAW + 0.38]) {
      for (const pitch of [RESTING_PITCH - 0.08, RESTING_PITCH + 0.34]) {
        const [rx, ry] = sample(p.x, p.y, p.z, yaw, pitch);
        maxPx = Math.max(maxPx, Math.abs(rx));
        maxPy = Math.max(maxPy, Math.abs(ry));
      }
    }
  }
  const [lx] = sample(lens[0], lens[1], lens[2], RESTING_YAW, RESTING_PITCH);
  maxPx = Math.max(maxPx, Math.abs(lx));

  return {
    points,
    links,
    lens,
    filmPath,
    reels: REELS,
    extent: { x: maxPx, y: maxPy },
  };
}

function createCanvasEngine(canvas, options = {}) {
  const ctx = canvas.getContext("2d", { alpha: true });
  const cloud = options.cloud || buildProjectorCloud();
  const palette = options.palette || projectorPalette();
  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const small = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 480px)").matches;
  const n = cloud.points.length;
  const proj = new Float32Array(n * 3);
  const light = new Float32Array(n);

  const state = {
    w: 0,
    h: 0,
    dpr: 1,
    cx: 0,
    cy: 0,
    scale: 100,
    yaw: RESTING_YAW,
    pitch: RESTING_PITCH,
    aimX: 0,
    aimY: 0,
    curAimX: 0,
    curAimY: 0,
    lit: false,
    litEased: 0,
    spin: 0,
    beam: [],
    pulses: [],
    pulseClock: 0,
    time: 0,
    last: 0,
    raf: 0,
    running: false,
    lensScreen: { x: 0, y: 0 },
    destroyed: false,
  };

  const beamBudget = () => (small ? 130 : 250);

  // Soft per-tint glow sprites, built once.
  const glow = {};
  for (const key of ["silver", "cyan", "violet", "gold"]) {
    const size = 32;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const g = c.getContext("2d");
    const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grd.addColorStop(0, rgba(palette[key], 1));
    grd.addColorStop(0.32, rgba(palette[key], 0.5));
    grd.addColorStop(0.7, rgba(palette[key], 0.12));
    grd.addColorStop(1, rgba(palette[key], 0));
    g.fillStyle = grd;
    g.fillRect(0, 0, size, size);
    glow[key] = c;
  }

  // fitScale: the scale that holds the full bounding box inside a w×h canvas
  // with a 12% margin on every edge.
  function fitScale(w, h, margin = 0.12) {
    const availX = w * (1 - margin * 2);
    const availY = h * (1 - margin * 2);
    return Math.min(availX / (2 * cloud.extent.x), availY / (2 * cloud.extent.y));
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
    state.scale = Math.max(8, scale);
  }

  function aim(nx, ny) {
    state.aimX = Math.max(-1, Math.min(1, nx));
    state.aimY = Math.max(-1, Math.min(1, ny));
  }

  function setLit(value) {
    state.lit = Boolean(value);
    if (state.lit && !reduced) {
      const target = beamBudget();
      while (state.beam.length < target) {
        state.beam.push({
          t: Math.random() * 1.1,
          spread: (Math.random() - 0.5) * 0.16,
          rise: (Math.random() - 0.5) * 0.1,
          speed: 0.35 + Math.random() * 0.5,
          size: 0.7 + Math.random() * 1.7,
        });
      }
    }
  }

  function spawnPulses(k) {
    for (let i = 0; i < k && cloud.links.length; i += 1) {
      const link = Math.floor(Math.random() * cloud.links.length);
      state.pulses.push({ link, t: 0, dur: 900 + Math.random() * 1200 });
    }
    if (state.pulses.length > 40) state.pulses.splice(0, state.pulses.length - 40);
  }

  function burst() {
    spawnPulses(14);
  }

  function settle() {
    state.pulses.length = 0;
  }

  // The lens tip in CSS pixels of the canvas, projected through the exact
  // yaw/pitch/breathing matrix of the most recent frame — the DOM filaments
  // anchor here.
  function lensPoint() {
    return { x: state.lensScreen.x, y: state.lensScreen.y };
  }

  function draw(dt) {
    const { w, h } = state;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!w || !h) return;

    state.time += dt;
    state.litEased += ((state.lit ? 1 : 0) - state.litEased) * Math.min(1, dt / 420);
    const lit = state.litEased;
    if (state.lit) state.spin += dt / 1000;

    if (!reduced) {
      state.curAimX += (state.aimX - state.curAimX) * Math.min(1, dt / 240);
      state.curAimY += (state.aimY - state.curAimY) * Math.min(1, dt / 240);
    }
    // Idle sway plus pointer tilt: the whole matrix the filaments must track.
    const yaw = RESTING_YAW + (reduced ? 0 : 0.08 * Math.sin(state.time / 5200)) + state.curAimX * 0.3;
    const pitch = RESTING_PITCH + (reduced ? 0 : 0.03 * Math.sin(state.time / 3600)) + state.curAimY * 0.2;
    const cy1 = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const breathe = reduced ? 1 : 0.985 + 0.015 * Math.sin(state.time / 1600);
    const scale = state.scale * breathe;
    // The frame's matrix, kept so project() can answer for lensPoint/anchorPoint.
    state.mtx = { cy1, sy, cp, sp, scale };

    // Warm halo behind the machine, blooming with the lamp.
    const halo = ctx.createRadialGradient(state.cx, state.cy, scale * 0.2, state.cx, state.cy, scale * 1.6);
    halo.addColorStop(0, rgba(palette.gold, 0.05 + 0.07 * lit));
    halo.addColorStop(0.5, rgba(palette.cyan, 0.02));
    halo.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);

    // Project every point; reel points first rotate about their own hub.
    for (let i = 0; i < n; i += 1) {
      const p = cloud.points[i];
      let px = p.x;
      let py = p.y;
      if (p.reel) {
        const reel = p.reel;
        const a = p.a0 + reel.spin * state.spin * 1.4;
        px = reel.cx + Math.cos(a) * p.pr;
        py = reel.cy + Math.sin(a) * p.pr;
      }
      const x1 = px * cy1 - p.z * sy;
      const z1 = px * sy + p.z * cy1;
      const y2 = py * cp - z1 * sp;
      const z2 = py * sp + z1 * cp;
      const k = 2.7 / (2.7 - z2);
      proj[i * 3] = state.cx + x1 * scale * k;
      proj[i * 3 + 1] = state.cy - y2 * scale * k;
      proj[i * 3 + 2] = z2;
      light[i] = 0.55 + 0.45 * Math.max(0, (x1 + z2 * 0.5) / 1.4);
    }

    // Lens tip through the same matrix, including the breathing scale.
    {
      const [lx, ly, lz] = cloud.lens;
      const x1 = lx * cy1 - lz * sy;
      const z1 = lx * sy + lz * cy1;
      const y2 = ly * cp - z1 * sp;
      const z2 = ly * sp + z1 * cp;
      const k = 2.7 / (2.7 - z2);
      state.lensScreen.x = state.cx + x1 * scale * k;
      state.lensScreen.y = state.cy - y2 * scale * k;
    }

    // Filaments first, thin and quiet, so the glow reads on top.
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = rgba(palette.gold, 0.16 + 0.1 * lit);
    ctx.beginPath();
    for (const link of cloud.links) {
      const ax = proj[link.a * 3];
      const ay = proj[link.a * 3 + 1];
      const bx = proj[link.b * 3];
      const by = proj[link.b * 3 + 1];
      const fmx = link.midX * cy1 - link.midZ * sy;
      const fmz = link.midX * sy + link.midZ * cy1;
      const fmy = link.midY * cp - fmz * sp;
      const mx = state.cx + fmx * scale;
      const my = state.cy - fmy * scale;
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(mx, my, bx, by);
    }
    ctx.stroke();

    // Travelling pulses along the filaments — ambient in State A, brisker lit.
    state.pulseClock += dt;
    if (!reduced && state.pulseClock > (state.lit ? 260 : 900)) {
      state.pulseClock = 0;
      spawnPulses(state.lit ? 3 : 1);
    }
    for (let i = state.pulses.length - 1; i >= 0; i -= 1) {
      const pulse = state.pulses[i];
      pulse.t += dt / pulse.dur;
      if (pulse.t >= 1) {
        state.pulses.splice(i, 1);
        continue;
      }
      const link = cloud.links[pulse.link];
      if (!link) continue;
      const ax = proj[link.a * 3];
      const ay = proj[link.a * 3 + 1];
      const bx = proj[link.b * 3];
      const by = proj[link.b * 3 + 1];
      const mt = pulse.t;
      const x = (1 - mt) * (1 - mt) * ax + 2 * (1 - mt) * mt * (ax + bx) / 2 + mt * mt * bx;
      const y = (1 - mt) * (1 - mt) * ay + 2 * (1 - mt) * mt * (ay + by) / 2 + mt * mt * by;
      const s = 1.4;
      ctx.globalAlpha = 0.7 * Math.sin(Math.PI * pulse.t);
      ctx.drawImage(glow.gold, x - s * 2, y - s * 2, s * 4, s * 4);
      ctx.globalAlpha = 1;
    }

    // The cloud: glow sprites, brighter where the key light lands.
    for (let i = 0; i < n; i += 1) {
      const p = cloud.points[i];
      const x = proj[i * 3];
      const y = proj[i * 3 + 1];
      if (x < -8 || y < -8 || x > w + 8 || y > h + 8) continue;
      const lum = light[i];
      const s = p.size * (0.75 + lum * 0.9);
      ctx.globalAlpha = 0.3 + 0.62 * lum;
      ctx.drawImage(glow[p.tint], x - s * 2, y - s * 2, s * 4, s * 4);
    }
    ctx.globalAlpha = 1;

    // Lit: a translucent cone leaving the lens along machine +x, drifting
    // motes riding inside it. Painted on the canvas, no DOM beam.
    if (lit > 0.02 && !reduced) {
      const bx0 = state.lensScreen.x;
      const by0 = state.lensScreen.y;
      // Beam axis in screen space: rotate machine +x by yaw/pitch.
      const dirX = cy1;
      const dirY = -(sy * sp);
      const perpX = -dirY;
      const perpY = dirX;
      const len = scale * 1.9;

      const cone = ctx.createLinearGradient(bx0, by0, bx0 + dirX * len, by0 + dirY * len);
      cone.addColorStop(0, rgba(palette.gold, 0.5 * lit));
      cone.addColorStop(0.45, rgba(palette.gold, 0.16 * lit));
      cone.addColorStop(1, rgba(palette.gold, 0));
      ctx.fillStyle = cone;
      ctx.beginPath();
      ctx.moveTo(bx0, by0);
      ctx.lineTo(bx0 + dirX * len + perpX * len * 0.16, by0 + dirY * len + perpY * len * 0.16);
      ctx.lineTo(bx0 + dirX * len + perpX * len * 0.16 - perpX * len * 0.1, by0 + dirY * len + perpY * len * 0.16 - perpY * len * 0.1);
      ctx.closePath();
      ctx.fill();

      const budget = state.beam.length;
      for (let i = 0; i < budget; i += 1) {
        const m = state.beam[i];
        m.t += (dt / 3400) * m.speed;
        if (m.t > 1) m.t -= 1;
        const d = m.t * len;
        const wobble = Math.sin(state.time / 900 + i) * 2.2;
        const x = bx0 + dirX * d + perpX * (m.spread * d * 0.5 + wobble);
        const y = by0 + dirY * d + perpY * (m.spread * d * 0.5 + m.rise * d * 0.3) + wobble * 0.6;
        const s = m.size * (0.5 + m.t * 0.9);
        ctx.globalAlpha = 0.75 * lit * Math.sin(Math.PI * Math.min(1, m.t * 1.2));
        ctx.drawImage(glow.gold, x - s * 2, y - s * 2, s * 4, s * 4);
      }
      ctx.globalAlpha = 1;
    }

    // Reduced motion in the lit state: one calm painted frame.
    if (reduced && state.lit) {
      const bx0 = state.lensScreen.x;
      const by0 = state.lensScreen.y;
      const len = scale * 1.7;
      const cone = ctx.createLinearGradient(bx0, by0, bx0 + Math.cos(RESTING_YAW) * len, by0);
      cone.addColorStop(0, rgba(palette.gold, 0.42));
      cone.addColorStop(1, rgba(palette.gold, 0));
      ctx.fillStyle = cone;
      ctx.beginPath();
      ctx.moveTo(bx0, by0);
      ctx.lineTo(bx0 + len, by0 - len * 0.14);
      ctx.lineTo(bx0 + len, by0 + len * 0.1);
      ctx.closePath();
      ctx.fill();
    }
  }

  function frame(now) {
    if (!state.running || state.destroyed) return;
    const dt = Math.min(64, now - (state.last || now));
    state.last = now;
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

  // The same matrix the last frame painted with, so the view can anchor a
  // filament to any point of the machine without a second projection model.
  function project(x, y, z) {
    const m = state.mtx;
    if (!m) return { x: state.w / 2, y: state.h / 2 };
    const x1 = x * m.cy1 - z * m.sy;
    const z1 = x * m.sy + z * m.cy1;
    const y2 = y * m.cp - z1 * m.sp;
    const z2 = y * m.sp + z1 * m.cp;
    const k = 2.7 / (2.7 - z2);
    return { x: state.cx + x1 * m.scale * k, y: state.cy - y2 * m.scale * k };
  }

  function sample() {
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let lit = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 8) lit += 1;
    return { engine: "canvas", lit, width: canvas.width, height: canvas.height };
  }

  // One draw up front so lensPoint() is valid before the first frame lands.
  resize(1, 1);
  draw(16);

  return { resize, setViewport, aim, setLit, burst, settle, lensPoint, project, fitScale, start, stop, destroy, sample };
}

// ── the WebGL engine: a lit machine on a near-black stage ───────────────────
// Machine space is shared with the canvas fallback: x right, y up, z toward the
// viewer, the plinth at y ≈ -0.9 and the reels reaching y ≈ 1.0.
const MACHINE_LENS = [0.9, -0.2, 0.18];

// Eight points on the silhouette, one per world, so the filaments fan out over
// the machine instead of piling onto the lens.
const MACHINE_ANCHORS = [
  [-0.8, 0.76, 0.05],
  [0.78, 0.98, 0.05],
  [-1.0, -0.78, 0.24],
  [1.0, -0.72, 0.24],
  [-0.74, -0.16, 0.34],
  [0.62, -0.46, 0.4],
  [0.9, -0.3, 0.34],
  [0.02, 0.06, 0.4],
];

function spriteTexture(THREE) {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.35, "rgba(255,255,255,0.55)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

// The light shaft is a camera-facing fan in machine space: a shader paints the
// radial feather and the warm-to-ice axial fade, so it can reach past the right
// edge of the stage without a hard cone silhouette.
const BEAM_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BEAM_FRAG = `
  uniform float uLit;
  uniform float uAlpha;
  uniform float uSpread;
  uniform float uTight;
  uniform vec3 uWarm;
  uniform vec3 uGold;
  uniform vec3 uIce;
  varying vec2 vUv;
  void main() {
    float t = clamp(vUv.x, 0.0, 1.0);
    float r = abs(vUv.y - 0.5) * 2.0;
    float w = uSpread * (0.04 + t * 0.96);
    float radial = 1.0 - smoothstep(0.0, w, r);
    radial = pow(radial, uTight);
    float axial = smoothstep(0.0, 0.045, t) * (1.0 - smoothstep(0.88, 1.0, t));
    vec3 col = mix(uWarm, uGold, smoothstep(0.0, 0.34, t));
    col = mix(col, uIce, smoothstep(0.42, 0.96, t));
    float a = uLit * uAlpha * radial * axial;
    if (a <= 0.001) discard;
    gl_FragColor = vec4(col, a);
  }
`;

function createWebglEngine(THREE, canvas, options = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const reduced =
    typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 160);

  const state = {
    w: 1,
    h: 1,
    frame: null,
    raf: 0,
    running: false,
    destroyed: false,
    lit: 0,
    litTarget: 0,
    time: 0,
    last: 0,
    aimYaw: 0,
    aimPitch: 0,
    dragYaw: 0,
    dragPitch: 0,
    spin: 0,
    pulse: 0,
    beamLen: 3,
    box: null,
  };

  // ── the machine: filaments, not panels ────────────────────────────────────
  // Every solid the projector used to be made of is gone. What is left is the
  // object drawn in light: Fresnel glass cages for the plinth and lamp house,
  // concentric reel rings with spinning energy arcs, a stepped lens of glowing
  // hoops, and the film ribbon as one hot fibre. The edges are dense and bright
  // on purpose — a dormant projector still has to read as a projector.
  const holo = createHolo(THREE);
  const ICE = HOLO.ice;
  const CYAN = HOLO.cyan;
  const COBALT = HOLO.cobalt;
  const INDIGO = HOLO.indigo;

  const machine = new THREE.Group();
  scene.add(machine);
  // The body is what gets framed; the beam, glow, motes and pulses hang off the
  // machine group too, but they must never stretch its bounding box.
  const body = new THREE.Group();
  machine.add(body);
  const disposables = [];
  const keep = (item) => {
    disposables.push(item);
    return item;
  };

  function edge(a, b, parent, options = {}) {
    const mesh = holo.tube([a, b], { radius: 0.008, color: COBALT, opacity: 0.6, segments: 12, radial: 4, ...options });
    parent.add(mesh);
    return mesh;
  }

  // A cage: near-invisible glass faces, hard filament edges. The matrix of
  // edges is what carries the silhouette when nothing is lit.
  function cage(w, h, d, at, options = {}) {
    const group = new THREE.Group();
    group.position.set(at[0], at[1], at[2]);
    body.add(group);
    group.add(new THREE.Mesh(holo.track(new THREE.BoxGeometry(w, h, d)), holo.fresnel(INDIGO, { opacity: 0.5, power: 1.9, core: 0.04 })));
    const w2 = w / 2;
    const h2 = h / 2;
    const d2 = d / 2;
    for (const x of [-w2, w2]) for (const z of [-d2, d2]) edge([x, -h2, z], [x, h2, z], group, options);
    for (const y of [-h2, h2]) for (const z of [-d2, d2]) edge([-w2, y, z], [w2, y, z], group, options);
    for (const x of [-w2, w2]) for (const y of [-h2, h2]) edge([x, y, -d2], [x, y, d2], group, options);
    return group;
  }

  // Plinth: a low cage with one hot rim where the machine meets the table.
  cage(2.02, 0.16, 1.0, [0, -0.86, 0], { color: COBALT, opacity: 0.45, radius: 0.007 });
  edge([-1.01, -0.775, 0.5], [1.01, -0.775, 0.5], body, { color: ICE, opacity: 0.75 });
  edge([-1.01, -0.775, -0.5], [1.01, -0.775, -0.5], body, { color: CYAN, opacity: 0.4 });

  // Lamp house: the brightest cage, so the chassis keeps its mass.
  cage(1.52, 0.88, 0.8, [0, -0.28, 0], { color: CYAN, opacity: 0.9, radius: 0.011 });
  edge([-0.78, 0.17, 0.42], [0.78, 0.17, 0.42], body, { color: ICE, opacity: 0.95, radius: 0.013 });
  edge([-0.78, 0.17, -0.42], [0.78, 0.17, -0.42], body, { color: CYAN, opacity: 0.7 });

  // Cooling fins: six vertical fibres down the lamp-house flank.
  for (let i = 0; i < 6; i += 1) {
    const z = -0.42 + i * 0.17;
    edge([-0.79, -0.58, z], [-0.79, -0.02, z], body, { color: COBALT, opacity: 0.55, radius: 0.006 });
  }

  // Front detailing: a door seam, a nameplate and three vent slits, in light.
  edge([-0.7, -0.6, 0.405], [0.3, -0.6, 0.405], body, { color: COBALT, opacity: 0.6, radius: 0.006 });
  edge([-0.7, -0.08, 0.405], [0.3, -0.08, 0.405], body, { color: CYAN, opacity: 0.7, radius: 0.007 });
  edge([-0.7, -0.6, 0.405], [-0.7, -0.08, 0.405], body, { color: COBALT, opacity: 0.5, radius: 0.006 });
  edge([-0.61, 0.08, 0.416], [-0.27, 0.08, 0.416], body, { color: ICE, opacity: 0.8, radius: 0.007 });
  for (let i = 0; i < 3; i += 1) {
    const y = -0.44 + i * 0.07;
    edge([0.48, y, 0.414], [0.64, y, 0.414], body, { color: CYAN, opacity: 0.55, radius: 0.006 });
  }

  // Carry handle: one ice arc over the lamp house.
  const handle = holo.ring(0.32, { thickness: 0.014, color: ICE, opacity: 0.8, arc: Math.PI, segments: 36 });
  handle.position.set(0, 0.24, 0);
  body.add(handle);
  for (const x of [-0.32, 0.32]) edge([x, 0.12, 0], [x, 0.24, 0], body, { color: CYAN, opacity: 0.7, radius: 0.007 });

  // ── twin reels: concentric hoops, contour splines, spinning arcs ──────────
  const makeReel = (cx, cy, radius, z) => {
    const group = new THREE.Group();
    group.position.set(cx, cy, z);
    body.add(group);
    // Rim, inner hoop and hub: three weights of light, brightest outside.
    group.add(holo.ring(radius, { thickness: 0.016, color: ICE, opacity: 0.95, segments: 72 }));
    group.add(holo.ring(radius * 0.985, { thickness: 0.007, color: CYAN, opacity: 0.6, segments: 72 }));
    group.add(holo.ring(radius * 0.6, { thickness: 0.009, color: COBALT, opacity: 0.6, segments: 56 }));
    group.add(holo.ring(radius * 0.32, { thickness: 0.012, color: CYAN, opacity: 0.75, segments: 48 }));
    // Radial contour splines bowing between hub and rim.
    for (let i = 0; i < 6; i += 1) {
      const a = (i * Math.PI) / 3;
      const bow = 0.6;
      group.add(
        holo.tube(
          [
            [Math.cos(a) * radius * 0.32, Math.sin(a) * radius * 0.32, 0],
            [Math.cos(a + 0.12) * radius * bow, Math.sin(a + 0.12) * radius * bow, 0.01],
            [Math.cos(a) * radius * 0.97, Math.sin(a) * radius * 0.97, 0],
          ],
          { radius: 0.006, color: CYAN, opacity: 0.55, segments: 18, radial: 4 },
        ),
      );
    }
    const hub = holo.glow(ICE, 0.4, radius * 0.9);
    group.add(hub);
    return group;
  };

  const leftReel = makeReel(-0.5, 0.52, 0.36, 0.24);
  const rightReel = makeReel(0.46, 0.62, 0.46, 0.2);

  // Energy sweeps: short arcs that ride the reels as they turn.
  const sweeps = [];
  for (const reel of [leftReel, rightReel]) {
    const r = reel === leftReel ? 0.36 : 0.46;
    const arc = holo.ring(r * 1.06, { thickness: 0.02, color: ICE, opacity: 0.9, arc: 1.5, segments: 28 });
    arc.position.z = 0.03;
    reel.add(arc);
    sweeps.push(arc);
  }

  for (const [x, h] of [[-0.5, 0.16], [0.46, 0.24]]) {
    edge([x, h - 0.24, 0.2], [x, h, 0.2], body, { color: COBALT, opacity: 0.5, radius: 0.006 });
  }

  // ── the celluloid ribbon: one hot fibre from reel to gate to reel ─────────
  const filmCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.46, 0.16, 0.44),
    new THREE.Vector3(0.24, -0.02, 0.5),
    new THREE.Vector3(0.06, -0.34, 0.52),
    new THREE.Vector3(-0.14, -0.06, 0.5),
    new THREE.Vector3(-0.5, 0.18, 0.44),
  ]);
  body.add(holo.tube([...Array(9)].map((_, i) => filmCurve.getPoint(i / 8)), { radius: 0.014, color: ICE, opacity: 0.9, core: 0.6, segments: 96, radial: 6 }));

  // Roller and gate: small hoops the ribbon threads around.
  for (const [x, y, z, r] of [[0.06, -0.4, 0.52, 0.05], [-0.32, -0.44, 0.48, 0.04], [0.16, -0.56, 0.46, 0.055]]) {
    const hoop = holo.ring(r, { thickness: 0.008, color: CYAN, opacity: 0.75, segments: 28 });
    hoop.position.set(x, y, z);
    hoop.rotation.y = Math.PI / 2;
    body.add(hoop);
  }
  edge([-0.07, -0.55, 0.46], [0.19, -0.55, 0.46], body, { color: COBALT, opacity: 0.6, radius: 0.006 });
  edge([-0.07, -0.13, 0.46], [0.19, -0.13, 0.46], body, { color: COBALT, opacity: 0.6, radius: 0.006 });

  // ── the lens barrel: stepped hoops, a glass mouth, a bright throat ────────
  const lensGroup = new THREE.Group();
  // The mouth sits proud of the lamp house (its edge is x = 0.76), so the lens
  // reads as a barrel and the beam starts at a visible glass, not in mid-air.
  lensGroup.position.set(MACHINE_LENS[0] - 0.24, MACHINE_LENS[1], MACHINE_LENS[2]);
  body.add(lensGroup);
  const barrel = new THREE.Mesh(holo.track(new THREE.CylinderGeometry(0.22, 0.25, 0.42, 28, 1, true)), holo.fresnel(COBALT, { opacity: 0.55, power: 1.6, core: 0.05 }));
  barrel.rotation.z = Math.PI / 2;
  lensGroup.add(barrel);
  for (const [x, r, w] of [[-0.2, 0.25, 0.014], [0.06, 0.215, 0.011], [0.16, 0.19, 0.01], [0.22, 0.175, 0.012]]) {
    const hoop = holo.ring(r, { thickness: w, color: x === 0.22 ? ICE : CYAN, opacity: 0.9, segments: 44 });
    hoop.position.x = x;
    hoop.rotation.y = Math.PI / 2;
    lensGroup.add(hoop);
  }
  for (let i = 0; i < 8; i += 1) {
    const a = (i * Math.PI) / 4;
    edge(
      [0.22, Math.sin(a) * 0.175, Math.cos(a) * 0.175],
      [0.06, Math.sin(a) * 0.215, Math.cos(a) * 0.215],
      lensGroup,
      { color: COBALT, opacity: 0.5, radius: 0.005 },
    );
  }
  // A small knob beside the reels, catching the rim light.
  const knob = holo.ring(0.09, { thickness: 0.012, color: CYAN, opacity: 0.7, segments: 24 });
  knob.position.set(-0.66, 0.02, 0.3);
  knob.rotation.y = Math.PI / 2;
  body.add(knob);

  // ── the beam: two additive fans in machine space ─────────────────────────
  const beamState = { uLit: { value: 0 } };
  function makeBeam({ spread, tight, alpha, heightRatio, warm, gold, ice }) {
    const geometry = keep(new THREE.PlaneGeometry(1, 1));
    geometry.translate(0.5, 0, 0);
    const material = keep(
      new THREE.ShaderMaterial({
        uniforms: {
          uLit: beamState.uLit,
          uAlpha: { value: alpha },
          uSpread: { value: spread },
          uTight: { value: tight },
          uWarm: { value: new THREE.Color(warm) },
          uGold: { value: new THREE.Color(gold) },
          uIce: { value: new THREE.Color(ice) },
        },
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
      }),
    );
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(MACHINE_LENS[0] + 0.08, MACHINE_LENS[1], MACHINE_LENS[2]);
    mesh.renderOrder = 8;
    mesh.frustumCulled = false;
    mesh.userData.heightRatio = heightRatio;
    machine.add(mesh);
    return mesh;
  }

  const beamHalo = makeBeam({
    spread: 0.44,
    tight: 2.4,
    alpha: 0.22,
    heightRatio: 0.62,
    warm: 0xe0f2fe,
    gold: 0x38bdf8,
    ice: 0x0b63f6,
  });
  const beamCore = makeBeam({
    spread: 0.22,
    tight: 1.7,
    alpha: 0.5,
    heightRatio: 0.36,
    warm: 0xffffff,
    gold: 0x7dd3fc,
    ice: 0x1d4ed8,
  });

  // Diverging fibres inside the beam: the light has strands, not just a haze.
  const beamFibres = new THREE.Group();
  machine.add(beamFibres);
  for (let i = 0; i < 9; i += 1) {
    const a = (i / 9) * TAU;
    const run = 1.5 + (i % 4) * 0.28;
    beamFibres.add(
      holo.tube(
        [
          [MACHINE_LENS[0] + 0.1, MACHINE_LENS[1] + Math.sin(a) * 0.03, MACHINE_LENS[2] + Math.cos(a) * 0.03],
          [MACHINE_LENS[0] + run * 0.45, MACHINE_LENS[1] + Math.sin(a) * 0.12, MACHINE_LENS[2] + Math.cos(a) * 0.1],
          [MACHINE_LENS[0] + run, MACHINE_LENS[1] + Math.sin(a) * 0.3, MACHINE_LENS[2] + Math.cos(a) * 0.16],
        ],
        { radius: 0.005, color: i % 3 === 0 ? ICE : CYAN, opacity: 0, core: 0.7, segments: 22, radial: 4 },
      ),
    );
  }
  beamFibres.renderOrder = 7;

  // A soft glow on the lens mouth, brightest on ignition.
  const lensGlow = new THREE.Sprite(
    keep(
      new THREE.SpriteMaterial({
        map: spriteTexture(THREE),
        color: 0xffe0ab,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: false,
        opacity: 0,
      }),
    ),
  );
  lensGlow.position.set(MACHINE_LENS[0] + 0.06, MACHINE_LENS[1], MACHINE_LENS[2] + 0.02);
  lensGlow.scale.setScalar(0.8);
  lensGlow.renderOrder = 9;
  machine.add(lensGlow);

  // ── dust motes streaming down the beam ───────────────────────────────────
  const MOTE_COUNT = 220;
  const moteSeed = mulberry32(90210);
  const motePos = new Float32Array(MOTE_COUNT * 3);
  const moteT = new Float32Array(MOTE_COUNT);
  const moteSpeed = new Float32Array(MOTE_COUNT);
  const moteSpan = new Float32Array(MOTE_COUNT);
  const moteAngle = new Float32Array(MOTE_COUNT);
  const moteRadius = new Float32Array(MOTE_COUNT);
  for (let i = 0; i < MOTE_COUNT; i += 1) {
    moteT[i] = moteSeed();
    moteSpeed[i] = 0.05 + moteSeed() * 0.16;
    moteSpan[i] = 0.55 + moteSeed() * 1.5;
    moteAngle[i] = moteSeed() * TAU;
    moteRadius[i] = 0.06 + Math.pow(moteSeed(), 0.7) * 0.85;
  }
  const moteGeometry = keep(new THREE.BufferGeometry());
  moteGeometry.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
  const moteMaterial = keep(
    new THREE.PointsMaterial({
      map: spriteTexture(THREE),
      size: 0.055,
      sizeAttenuation: true,
      color: 0xffe3b0,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  const motes = new THREE.Points(moteGeometry, moteMaterial);
  motes.frustumCulled = false;
  motes.renderOrder = 10;
  machine.add(motes);

  // ── pulses travelling the film ribbon ────────────────────────────────────
  const PULSE_COUNT = 3;
  const pulseGeometry = keep(new THREE.BufferGeometry());
  pulseGeometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(PULSE_COUNT * 3), 3));
  const pulseMaterial = keep(
    new THREE.PointsMaterial({
      map: spriteTexture(THREE),
      size: 0.09,
      color: 0xffd79a,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  const pulses = new THREE.Points(pulseGeometry, pulseMaterial);
  pulses.frustumCulled = false;
  machine.add(pulses);
  const pulseAttr = pulseGeometry.getAttribute("position");

  function updateMotes(dt, spread) {
    const lit = state.lit;
    moteMaterial.opacity = lit * 0.85;
    if (lit < 0.01) return;
    const L = state.beamLen;
    for (let i = 0; i < MOTE_COUNT; i += 1) {
      moteT[i] = (moteT[i] + dt * moteSpeed[i] * 0.001 * (0.6 + lit)) % 1;
      const t = moteT[i];
      const span = spread * (0.04 + t * 0.96) * moteSpan[i];
      const r = span * moteRadius[i];
      const a = moteAngle[i] + state.time * 0.00012;
      const j = i * 3;
      motePos[j] = MACHINE_LENS[0] + 0.3 + t * L;
      motePos[j + 1] = MACHINE_LENS[1] + Math.cos(a) * r * 1.9;
      motePos[j + 2] = MACHINE_LENS[2] + Math.sin(a) * r * 0.5;
    }
    moteGeometry.getAttribute("position").needsUpdate = true;
  }

  function updatePulses(dt) {
    pulseMaterial.opacity = state.lit * 0.95;
    if (state.lit < 0.01) return;
    const arr = pulseAttr.array;
    for (let i = 0; i < PULSE_COUNT; i += 1) {
      const t = (state.time * 0.00016 + i / PULSE_COUNT) % 1;
      const p = filmCurve.getPoint(t);
      arr[i * 3] = p.x;
      arr[i * 3 + 1] = p.y;
      arr[i * 3 + 2] = p.z + 0.02;
    }
    pulseAttr.needsUpdate = true;
  }

  // ── framing: fit the machine inside the hero rect, not the whole stage ───
  function frameNdc() {
    const f = state.frame;
    if (!f) return { cx: 0, cy: 0, halfW: 1, halfH: 1 };
    const w = state.w;
    const h = state.h;
    const x0 = (f.x / w) * 2 - 1;
    const x1 = ((f.x + f.w) / w) * 2 - 1;
    const y0 = 1 - ((f.y + f.h) / h) * 2;
    const y1 = 1 - (f.y / h) * 2;
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, halfW: Math.max(0.02, (x1 - x0) / 2), halfH: Math.max(0.02, (y1 - y0) / 2) };
  }

  function corners() {
    const box = new THREE.Box3().setFromObject(body, true);
    const list = [];
    for (let i = 0; i < 8; i += 1) {
      list.push(
        new THREE.Vector3(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z,
        ),
      );
    }
    return list;
  }

  const poses = [
    [0.0, 0.0],
    [0.47, 0.0],
    [0.1, 0.3],
    [0.47, 0.3],
    [0.1, -0.3],
    [0.47, -0.3],
  ];

  // Fit distance for the extremes of the idle sway and the pointer tilt: every
  // corner of the machine, rotated about its own centre, must land inside the
  // frame's safe area at every pose.
  function fit() {
    machine.rotation.set(0, 0, 0);
    machine.position.y = 0;
    machine.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(body, true);
    const centre = box.getCenter(new THREE.Vector3());
    const f = frameNdc();
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const sx = f.halfW * 0.9;
    const sy = f.halfH * 0.9;
    const rest = corners();
    let distance = 2.4;
    for (const [yaw, pitch] of poses) {
      const euler = new THREE.Euler(pitch, yaw, 0);
      for (const corner of rest) {
        const v = corner.clone().sub(centre).applyEuler(euler);
        distance = Math.max(distance, v.z + Math.abs(v.x) / (tanH * sx), v.z + Math.abs(v.y) / (tanV * sy));
      }
    }
    state.distance = distance;
    return distance;
  }

  // Nudge the target and the distance until the machine sits inside the frame
  // with an even margin, whatever the stage aspect and the hero's size.
  function autoframe() {
    const f = frameNdc();
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const tanH = tanV * camera.aspect;
    const target = new THREE.Vector3();
    let dist = state.distance ?? 3.6;
    const box = new THREE.Box3().setFromObject(body, true);
    const pts = [];
    for (let i = 0; i < 8; i += 1) {
      pts.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
    }
    for (let pass = 0; pass < 6; pass += 1) {
      camera.position.set(target.x, target.y, target.z + dist);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      for (const p of pts) {
        const v = p.clone().project(camera);
        x0 = Math.min(x0, v.x);
        x1 = Math.max(x1, v.x);
        y0 = Math.min(y0, v.y);
        y1 = Math.max(y1, v.y);
      }
      const bcx = (x0 + x1) / 2;
      const bcy = (y0 + y1) / 2;
      target.x += (bcx - f.cx) * tanH * dist;
      target.y += (bcy - f.cy) * tanV * dist;
      const halfW = Math.max(1e-4, (x1 - x0) / 2);
      const halfH = Math.max(1e-4, (y1 - y0) / 2);
      const scale = Math.max(halfW / (f.halfW * 0.92), halfH / (f.halfH * 0.92));
      dist = Math.max(0.4, Math.min(40, dist * Math.min(2, Math.max(0.5, scale))));
    }
    camera.position.set(target.x, target.y, target.z + dist);
    camera.lookAt(target);
    camera.updateMatrixWorld();
    state.distance = dist;
    state.beamLen = Math.min(9, Math.max(2.4, dist * tanH * 2.35));
    applyBeam();
  }

  function applyBeam() {
    const L = state.beamLen;
    for (const mesh of [beamHalo, beamCore]) {
      const h = L * mesh.userData.heightRatio;
      mesh.scale.set(L, h, 1);
    }
  }

  function resize(w, h, frame = null) {
    state.w = Math.max(1, w);
    state.h = Math.max(1, h);
    state.frame = frame;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(state.w, state.h, false);
    camera.aspect = state.w / state.h;
    camera.updateProjectionMatrix();
    camera.position.set(0, 0, fit());
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    autoframe();
  }

  function setFrame(frame) {
    state.frame = frame;
    autoframe();
  }

  function project(x, y, z) {
    const v = new THREE.Vector3(x, y, z).applyMatrix4(machine.matrixWorld).project(camera);
    return { x: ((v.x + 1) / 2) * state.w, y: ((1 - v.y) / 2) * state.h };
  }

  function lensPoint() {
    return project(...MACHINE_LENS);
  }

  function anchorPoint(index) {
    return project(...MACHINE_ANCHORS[index % MACHINE_ANCHORS.length]);
  }

  // ── motion ──────────────────────────────────────────────────────────────
  function step(dt) {
    const t = state.time;
    if (!reduced) {
      state.aimYaw += ((state.aimTargetYaw ?? 0) - state.aimYaw) * 0.06;
      state.aimPitch += ((state.aimTargetPitch ?? 0) - state.aimPitch) * 0.06;
    } else {
      state.aimYaw *= 0.9;
      state.aimPitch *= 0.9;
    }
    state.dragYaw *= Math.pow(0.996, dt / 16.7);
    state.dragPitch *= Math.pow(0.996, dt / 16.7);
    const sway = reduced ? 0 : 1;
    const driftYaw = Math.sin(t * 0.00021) * 0.19 * sway;
    const driftPitch = Math.sin(t * 0.000167 + 1.1) * 0.087 * sway;
    const driftRoll = Math.sin(t * 0.00013 + 0.4) * 0.035 * sway;
    machine.rotation.y = driftYaw + state.aimYaw * 0.28 + state.dragYaw;
    machine.rotation.x = driftPitch + state.aimPitch * 0.175 + state.dragPitch;
    machine.rotation.z = driftRoll;
    machine.position.y = (reduced ? 0 : Math.sin(t * 0.00023) * 0.08) + state.lit * 0.02;

    state.lit += (state.litTarget - state.lit) * Math.min(1, dt * 0.006);
    beamState.uLit.value = state.lit;
    lensGlow.material.opacity = 0.08 + state.lit * 0.9;
    lensGlow.scale.setScalar(0.7 + state.lit * 0.5 + Math.sin(t * 0.004) * 0.04 * state.lit);
    for (const fibre of beamFibres.children) {
      fibre.material.uniforms.uOpacity.value = state.lit * (0.34 + 0.22 * Math.sin(t * 0.0016 + fibre.id));
    }

    const spin = reduced ? 0 : dt * 0.0012 * state.lit;
    state.spin += spin;
    leftReel.rotation.z = state.spin;
    rightReel.rotation.z = -state.spin * 0.78;
    for (let i = 0; i < sweeps.length; i += 1) sweeps[i].rotation.z = state.spin * (2 + i) * 1.6;

    updateMotes(dt, beamHalo.material.uniforms.uSpread.value);
    updatePulses(dt);
  }

  // ── paint counter for the probe: are pixels actually landing? ────────────
  function sample() {
    // Paint first: without preserveDrawingBuffer the last frame may already be
    // presented, and a readPixels outside the draw call would come back empty.
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const w = renderer.domElement.width;
    const h = renderer.domElement.height;
    const stride = Math.max(1, Math.round(Math.max(w, h) / 700));
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let lit = 0;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let y = 0; y < h; y += stride) {
      const row = y * w * 4;
      for (let x = 0; x < w; x += stride) {
        const i = row + x * 4;
        if (pixels[i + 3] > 10 && pixels[i] + pixels[i + 1] + pixels[i + 2] > 26) {
          lit += 1;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    state.box = x1 > x0 ? { x0, y0, x1, y1, w, h } : null;
    return { engine: "webgl", lit, width: w, height: h, box: state.box, frame: state.frame, beamLen: state.beamLen };
  }

  function frame(now = 0) {
    if (!state.running || state.destroyed) return;
    const dt = Math.min(64, state.last ? now - state.last : 16);
    state.last = now;
    state.time += reduced ? 0 : dt;
    step(dt);
    holo.tick(state.time / 1000, { frozen: reduced });
    renderer.render(scene, camera);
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
    for (const item of disposables) {
      item.dispose?.();
      if (item.isTexture) item.dispose();
    }
    holo.dispose();
    renderer.dispose();
  }

  return {
    get canvas() {
      return canvas;
    },
    resize,
    setFrame,
    aim(nx, ny) {
      state.aimTargetYaw = Math.max(-1.4, Math.min(1.4, -nx));
      state.aimTargetPitch = Math.max(-1.4, Math.min(1.4, ny));
    },
    drag(dx, dy) {
      state.dragYaw = Math.max(-1.1, Math.min(1.1, state.dragYaw + dx * 0.006));
      state.dragPitch = Math.max(-0.55, Math.min(0.55, state.dragPitch + dy * 0.004));
    },
    setLit(value) {
      state.litTarget = value ? 1 : 0;
    },
    burst() {
      state.litTarget = 0;
    },
    settle() {
      state.dragYaw = 0;
      state.dragPitch = 0;
    },
    lensPoint,
    anchorPoint,
    project,
    sample,
    spin: () => state.spin,
    start,
    stop,
    destroy,
  };
}

// ── one facade ─────────────────────────────────────────────────────────────
// The canvas is never touched with getContext("2d") until WebGL has been ruled
// out: a 2D context would lock it against the WebGL renderer.
let threePromise = null;
function loadThree() {
  if (!threePromise) threePromise = import("./vendor/three.module.min.js");
  return threePromise;
}

export function createProjectorRenderer(canvas, options = {}) {
  let engine = null;
  let engineName = "pending";
  let size = { w: 1, h: 1, frame: null };
  let destroyed = false;
  let started = false;

  function boot(build, name) {
    engine = build();
    engineName = name;
    engine.resize(size.w, size.h);
    if (started) engine.start();
  }

  function fallback() {
    if (destroyed) return;
    engine = createCanvasEngine(canvas, options);
    engineName = "canvas";
    engine.resize(size.w, size.h);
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
        boot(() => createWebglEngine(THREE, canvas, options), "webgl");
      } catch (error) {
        console.warn("projector: WebGL unavailable, using the canvas engine", error);
        fallback();
        return;
      }
      engine?.setFrame?.(size.frame);
    })
    .catch(() => fallback());

  const api = {
    get canvas() {
      return canvas;
    },
    engine() {
      return engineName;
    },
    resize(w, h, frame = null) {
      size = { w: Math.max(1, w), h: Math.max(1, h), frame };
      engine?.resize(size.w, size.h, frame);
    },
    setFrame(frame) {
      size.frame = frame;
      if (engine?.setFrame) engine.setFrame(frame);
      else engine?.resize(size.w, size.h);
    },
    fitScale() {
      return 1;
    },
    aim(nx, ny) {
      engine?.aim(nx, ny);
    },
    drag(dx, dy) {
      engine?.drag?.(dx, dy);
    },
    setLit(value) {
      engine?.setLit(value);
    },
    burst() {
      engine?.burst?.();
    },
    settle() {
      engine?.settle?.();
    },
    lensPoint() {
      if (engine?.project) return engine.project(...MACHINE_LENS);
      if (engine?.lensPoint) return engine.lensPoint();
      return { x: size.w / 2, y: size.h / 2 };
    },
    anchorPoint(index) {
      if (engine?.project) return engine.project(...MACHINE_ANCHORS[index % MACHINE_ANCHORS.length]);
      return api.lensPoint();
    },
    sample() {
      if (engine?.sample) return engine.sample();
      return { engine: engineName, lit: 0 };
    },
    start() {
      started = true;
      engine?.start();
    },
    stop() {
      started = false;
      engine?.stop();
    },
    destroy() {
      destroyed = true;
      engine?.destroy();
    },
  };

  return api;
}
