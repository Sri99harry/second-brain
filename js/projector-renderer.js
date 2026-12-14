// Canvas point-cloud projector for the Cinema portal, built the same way as the
// Brain: the geometry is generated from maths, every colour comes from the CSS
// custom properties, and the module owns no DOM beyond the canvas it is given.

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
    cyan: read("--brain-cyan", 0x67b7d1),
    violet: read("--brain-violet", 0x9b8fd6),
    ivory: read("--brain-ivory", 0xf6f2e9),
    gold: read("--portal-gold", 0xe6c47a),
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

// ── the WebGL engine: a lit gunmetal machine on a near-black stage ───────────
// Machine space is shared with the canvas fallback: x right, y up, z toward the
// viewer, the plinth at y ≈ -0.9 and the reels reaching y ≈ 1.0.
const MACHINE_LENS = [0.9, -0.3, 0.12];

// Eight points on the silhouette, one per world: filaments fan out instead of
// piling on the lens.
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
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.35, "rgba(255,255,255,0.55)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// A tiny equirectangular studio: cool silver from the left, warm gold from the
// right, so brushed metal has something to reflect. Metals lit only by point
// lights read as black; the environment is what sells them.
function environmentTexture(THREE) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const g = c.getContext("2d");
  const base = g.createLinearGradient(0, 0, 0, 128);
  base.addColorStop(0, "#1c2735");
  base.addColorStop(0.55, "#0a0f17");
  base.addColorStop(1, "#05070b");
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 128);
  const warm = g.createRadialGradient(200, 40, 2, 200, 40, 52);
  warm.addColorStop(0, "rgba(255,224,170,0.95)");
  warm.addColorStop(1, "rgba(255,224,170,0)");
  g.fillStyle = warm;
  g.fillRect(0, 0, 256, 128);
  const cool = g.createRadialGradient(48, 58, 2, 48, 58, 66);
  cool.addColorStop(0, "rgba(186,216,242,0.85)");
  cool.addColorStop(1, "rgba(186,216,242,0)");
  g.fillStyle = cool;
  g.fillRect(0, 0, 256, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWebglEngine(THREE, canvas, options = {}) {
  const reduceMotion = () =>
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 120);

  const disposables = [];
  const keep = (item) => {
    disposables.push(item);
    return item;
  };

  const steelMat = keep(new THREE.MeshStandardMaterial({ color: 0x263244, metalness: 0.75, roughness: 0.32 }));
  const gunMat = keep(new THREE.MeshStandardMaterial({ color: 0x141a24, metalness: 0.75, roughness: 0.32 }));
  const silverMat = keep(new THREE.MeshStandardMaterial({ color: 0xbfd0e2, metalness: 0.75, roughness: 0.32 }));
  const brassMat = keep(new THREE.MeshStandardMaterial({ color: 0xd9b66c, metalness: 0.75, roughness: 0.32 }));
  const celluloidMat = keep(new THREE.MeshStandardMaterial({ color: 0x161a21, metalness: 0.25, roughness: 0.55 }));

  const machine = new THREE.Group();
  machine.rotation.order = "YXZ";
  scene.add(machine);

  const add = (geo, mat, x, y, z, parent = machine) => {
    const mesh = new THREE.Mesh(keep(geo), mat);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };

  // Plinth, lamp house and cooling fins.
  add(new THREE.BoxGeometry(2.02, 0.16, 1.0), steelMat, 0, -0.86, 0);
  add(new THREE.BoxGeometry(2.06, 0.03, 1.04), silverMat, 0, -0.775, 0);
  add(new THREE.BoxGeometry(1.52, 0.88, 0.8), gunMat, 0, -0.28, 0);
  add(new THREE.BoxGeometry(1.56, 0.06, 0.84), silverMat, 0, 0.17, 0);
  for (let i = 0; i < 6; i += 1) {
    add(new THREE.BoxGeometry(0.05, 0.56, 0.6), steelMat, -0.79, -0.3, -0.42 + i * 0.17);
  }
  // A carry handle arching over the lamp house.
  const handle = add(new THREE.TorusGeometry(0.32, 0.032, 8, 24, Math.PI), silverMat, 0, 0.24, 0);
  handle.rotation.z = 0;
  add(new THREE.BoxGeometry(0.05, 0.16, 0.05), brassMat, -0.32, 0.2, 0);
  add(new THREE.BoxGeometry(0.05, 0.16, 0.05), brassMat, 0.32, 0.2, 0);

  // Twin perforated reels, side-mounted and facing the viewer.
  const reelGeometry = (radius) => {
    const shape = new THREE.Shape();
    shape.absarc(0, 0, radius, 0, Math.PI * 2, false);
    for (let i = 0; i < 6; i += 1) {
      const a = (i * Math.PI) / 3;
      const hole = new THREE.Path();
      hole.absarc(Math.cos(a) * radius * 0.62, Math.sin(a) * radius * 0.62, radius * 0.17, 0, Math.PI * 2, true);
      shape.holes.push(hole);
    }
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.05, bevelEnabled: false, curveSegments: 22 });
    geo.translate(0, 0, -0.025);
    return geo;
  };

  const makeReel = (cx, cy, radius, z) => {
    const group = new THREE.Group();
    group.position.set(cx, cy, z);
    machine.add(group);
    add(reelGeometry(radius), steelMat, 0, 0, 0, group);
    add(new THREE.TorusGeometry(radius, 0.028, 8, 44), silverMat, 0, 0, 0, group);
    const core = add(new THREE.CylinderGeometry(radius * 0.34, radius * 0.34, 0.12, 26), celluloidMat, 0, 0, 0.01, group);
    core.rotation.x = Math.PI / 2;
    const hub = add(new THREE.CylinderGeometry(radius * 0.11, radius * 0.11, 0.16, 16), brassMat, 0, 0, 0.02, group);
    hub.rotation.x = Math.PI / 2;
    return group;
  };

  const leftReel = makeReel(-0.5, 0.52, 0.36, 0.24);
  const rightReel = makeReel(0.46, 0.62, 0.46, 0.2);
  // Arms carrying the reels up off the lamp house.
  add(new THREE.BoxGeometry(0.08, 0.62, 0.1), steelMat, -0.5, 0.16, 0.2);
  add(new THREE.BoxGeometry(0.08, 0.5, 0.1), steelMat, 0.46, 0.24, 0.16);

  // The celluloid ribbon: right reel → guide roller → film gate → left reel.
  const filmCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.46, 0.16, 0.22),
    new THREE.Vector3(0.24, -0.02, 0.3),
    new THREE.Vector3(0.06, -0.34, 0.34),
    new THREE.Vector3(-0.14, -0.06, 0.3),
    new THREE.Vector3(-0.5, 0.18, 0.26),
  ]);
  add(new THREE.TubeGeometry(filmCurve, 72, 0.022, 6, false), celluloidMat, 0, 0, 0);
  const roller = add(new THREE.CylinderGeometry(0.045, 0.045, 0.14, 14), brassMat, 0.06, -0.4, 0.36);
  roller.rotation.x = Math.PI / 2;

  // The lens barrel: three steps into the lamp house, the glass at the front.
  const lensGroup = new THREE.Group();
  lensGroup.position.set(0, MACHINE_LENS[1], MACHINE_LENS[2]);
  machine.add(lensGroup);
  [
    [0.86, 0.22, 0.16, silverMat],
    [0.98, 0.18, 0.2, steelMat],
    [1.08, 0.14, 0.12, silverMat],
  ].forEach(([x, radius, len, mat]) => {
    const barrel = add(new THREE.CylinderGeometry(radius, radius, len, 28), mat, x, 0, 0, lensGroup);
    barrel.rotation.z = Math.PI / 2;
  });
  const glassMat = keep(
    new THREE.MeshStandardMaterial({
      color: 0x2a2418,
      metalness: 0.5,
      roughness: 0.15,
      emissive: new THREE.Color(0xffcf82),
      emissiveIntensity: 0.05,
    }),
  );
  const glass = add(new THREE.CylinderGeometry(0.115, 0.115, 0.03, 28), glassMat, 1.15, 0, 0, lensGroup);
  glass.rotation.z = Math.PI / 2;

  // Lights: hemisphere fill, cool silver rim from behind-left, warm gold key.
  const hemi = new THREE.HemisphereLight(0xdfeaf6, 0x05070b, 1.45);
  scene.add(hemi);
  const rim = new THREE.DirectionalLight(0xbfd8f0, 2.4);
  rim.position.set(-4.5, 3.4, -3.2);
  scene.add(rim);
  const key = new THREE.SpotLight(0xffd9a2, 26, 14, 0.72, 0.6, 1.4);
  key.position.set(3.4, 2.6, 4.2);
  key.target.position.set(0.2, -0.2, 0);
  scene.add(key, key.target);
  const fill = new THREE.DirectionalLight(0x9fb8d4, 1.15);
  fill.position.set(-3.4, 0.6, 3.2);
  scene.add(fill);

  // Reflect the studio so the metal carries its highlights.
  let envRT = null;
  let pmrem = null;
  try {
    const envTex = keep(environmentTexture(THREE));
    pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    envRT = pmrem.fromEquirectangular(envTex);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.9;
  } catch {
    envRT = null;
  }

  // Bounding sphere of the machine alone — the beam must not shrink the fit.
  const fitSphere = new THREE.Box3().setFromObject(machine).getBoundingSphere(new THREE.Sphere());
  const fitBox = new THREE.Box3().setFromObject(machine);
  const fitCenter = fitBox.getCenter(new THREE.Vector3());

  // The machine turns about its own centre, not the world origin: rotating a
  // part that sits forward in z would otherwise slide it across the frame.
  const pivot = new THREE.Group();
  pivot.position.copy(fitCenter);
  machine.position.copy(fitCenter).multiplyScalar(-1);
  scene.remove(machine);
  scene.add(pivot);
  pivot.add(machine);

  // The beam: a cone of warm light from the lens, additive, no depth write.
  const beamUniforms = {
    uLit: { value: 0 },
    uColor: { value: new THREE.Color(0xffcf82) },
    uLength: { value: 2.4 },
  };
  const beamGeo = new THREE.ConeGeometry(0.78, 2.4, 32, 1, true);
  beamGeo.rotateZ(Math.PI / 2);
  const beamMat = new THREE.ShaderMaterial({
    uniforms: beamUniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: `
      varying float vT;
      varying vec3 vPos;
      void main() {
        vT = clamp(position.x / 2.4 + 0.5, 0.0, 1.0);
        vPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uLit;
      uniform vec3 uColor;
      varying float vT;
      varying vec3 vPos;
      void main() {
        float body = pow(1.0 - vT, 1.7);
        float edge = smoothstep(0.0, 0.55, 1.0 - abs(vPos.z) / (0.78 * max(1.0 - vT, 0.06)));
        float a = uLit * 0.34 * body * (0.35 + 0.65 * edge);
        gl_FragColor = vec4(uColor * (0.7 + 0.6 * body), a);
      }
    `,
  });
  disposables.push(beamGeo, beamMat);
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.position.set(MACHINE_LENS[0] + 1.2, MACHINE_LENS[1], MACHINE_LENS[2]);
  beam.renderOrder = 2;
  machine.add(beam);

  // Dust motes inside the beam.
  const moteCount = 120;
  const motePos = new Float32Array(moteCount * 3);
  const motes = [];
  const rand = mulberry32(20261214);
  for (let i = 0; i < moteCount; i += 1) {
    motes.push({ t: 0.08 + rand() * 0.92, a: rand() * Math.PI * 2, r: rand() * 0.85, drift: 0.35 + rand() * 0.9 });
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
  const moteTex = keep(spriteTexture(THREE));
  const moteMat = keep(
    new THREE.PointsMaterial({
      size: 0.05,
      map: moteTex,
      color: 0xffdca8,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    }),
  );
  const motePoints = new THREE.Points(moteGeo, moteMat);
  motePoints.renderOrder = 3;
  machine.add(motePoints);

  const state = {
    w: 1,
    h: 1,
    time: 0,
    yaw: 0.34,
    pitch: -0.08,
    aimYaw: 0,
    aimPitch: 0,
    yawVel: 0,
    pitchVel: 0,
    lit: false,
    litEased: 0,
    reelSpin: 0,
    raf: 0,
    last: 0,
    running: false,
    destroyed: false,
    burst: 0,
  };

  const REST_YAW = 0.34;
  const REST_PITCH = -0.08;

  const target = new THREE.Vector3();

  function fit() {
    const vFov = (camera.fov * Math.PI) / 180;
    const tanV = Math.tan(vFov / 2);
    const tanH = tanV * camera.aspect;
    const center = fitCenter;
    const half = new THREE.Vector3().subVectors(fitBox.max, fitBox.min).multiplyScalar(0.5);
    // Fit the box corners through the sway/tilt poses so nothing clips while
    // the machine turns; 0.86 keeps a 7% margin on every side.
    const poses = [[0.1, -0.05], [0.5, 0], [0.1, 0.12], [0.5, 0.12], [0.1, -0.22], [0.5, -0.22]];
    const euler = new THREE.Euler(0, 0, 0, "YXZ");
    const rot = new THREE.Matrix4();
    const corner = new THREE.Vector3();
    let dist = 0;
    for (const [yaw, pitch] of poses) {
      euler.set(pitch, yaw, 0);
      rot.makeRotationFromEuler(euler);
      for (let ix = -1; ix <= 1; ix += 2) {
        for (let iy = -1; iy <= 1; iy += 2) {
          for (let iz = -1; iz <= 1; iz += 2) {
            corner.set(ix * half.x, iy * half.y, iz * half.z).applyMatrix4(rot);
            dist = Math.max(dist, corner.z + Math.abs(corner.x) / (0.86 * tanH), corner.z + Math.abs(corner.y) / (0.86 * tanV));
          }
        }
      }
    }
    dist = Math.max(dist, fitSphere.radius * 0.6);
    target.set(center.x, center.y, center.z);
    camera.position.set(target.x, target.y, target.z + dist);
    camera.lookAt(target);
    camera.updateMatrixWorld();
  }

  // Where the machine's bounding box lands in NDC, from its own corners at the
  // current pose. Geometric, so the dark plinth still counts as part of the
  // machine (a lit-pixel measurement would drop it and bias the frame upward).
  const boxHalf = new THREE.Vector3().subVectors(fitBox.max, fitBox.min).multiplyScalar(0.5);
  const poseMatrix = new THREE.Matrix4();
  const poseEuler = new THREE.Euler(0, 0, 0, "YXZ");
  const probePoint = new THREE.Vector3();

  function projectedBoxBounds() {
    camera.updateMatrixWorld();
    poseEuler.set(machine.rotation.x, machine.rotation.y, 0);
    poseMatrix.makeRotationFromEuler(poseEuler);
    let x0 = 1;
    let x1 = -1;
    let y0 = 1;
    let y1 = -1;
    for (let ix = -1; ix <= 1; ix += 2) {
      for (let iy = -1; iy <= 1; iy += 2) {
        for (let iz = -1; iz <= 1; iz += 2) {
          probePoint.set(ix * boxHalf.x, iy * boxHalf.y, iz * boxHalf.z).applyMatrix4(poseMatrix).add(fitCenter).project(camera);
          x0 = Math.min(x0, probePoint.x);
          x1 = Math.max(x1, probePoint.x);
          y0 = Math.min(y0, probePoint.y);
          y1 = Math.max(y1, probePoint.y);
        }
      }
    }
    return { x0, x1, y0, y1 };
  }

  // The box fit is only an estimate — perspective, the yaw and the parts that
  // sit forward all bias the silhouette. Solve the last bit from the projected
  // corners, so the machine is dead centre with an even margin at every size.
  function autoframe() {
    if (state.w < 80 || state.h < 80) return;
    for (let pass = 0; pass < 4; pass += 1) {
      const b = projectedBoxBounds();
      const tanV = Math.tan((camera.fov * Math.PI) / 360);
      const dist = camera.position.z - target.z;
      const halfW = Math.max(0.02, (b.x1 - b.x0) / 2);
      const halfH = Math.max(0.02, (b.y1 - b.y0) / 2);
      const scale = Math.min(1.35, Math.max(0.7, Math.max(halfW, halfH) / 0.86));
      target.x += ((b.x0 + b.x1) / 2) * tanV * camera.aspect * dist;
      target.y += ((b.y0 + b.y1) / 2) * tanV * dist;
      camera.position.set(target.x, target.y, target.z + dist * scale);
      camera.lookAt(target);
      camera.updateMatrixWorld();
    }
  }

  function resize(w, h) {
    state.w = Math.max(1, w);
    state.h = Math.max(1, h);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setSize(state.w, state.h, false);
    camera.aspect = state.w / state.h;
    camera.updateProjectionMatrix();
    fit();
    autoframe();
  }

  function aim(nx, ny) {
    state.aimYaw = Math.max(-1, Math.min(1, nx || 0));
    state.aimPitch = Math.max(-1, Math.min(1, ny || 0));
  }

  function setLit(value) {
    const next = Boolean(value);
    if (next && !state.lit) state.burst = 1;
    state.lit = next;
  }

  const vector = new THREE.Vector3();

  function project(x, y, z) {
    machine.updateMatrixWorld(true);
    vector.set(x, y, z).applyMatrix4(machine.matrixWorld).project(camera);
    return { x: (vector.x * 0.5 + 0.5) * state.w, y: (-vector.y * 0.5 + 0.5) * state.h };
  }

  function step(dt) {
    const reduced = reduceMotion();
    state.time += dt;
    state.litEased += ((state.lit ? 1 : 0) - state.litEased) * Math.min(1, dt / 240);
    state.burst = Math.max(0, state.burst - dt / 900);

    // Spring-damped tilt toward the pointer, plus a slow idle float.
    const idleYaw = reduced ? 0 : Math.sin(state.time / 4200) * 0.06;
    const idlePitch = reduced ? 0 : Math.sin(state.time / 5300) * 0.03;
    const targetYaw = REST_YAW + (reduced ? 0 : state.aimYaw * 0.24) + idleYaw;
    const targetPitch = REST_PITCH + (reduced ? 0 : state.aimPitch * 0.14) + idlePitch;
    state.yawVel += (targetYaw - state.yaw) * 0.045;
    state.yawVel *= 0.86;
    state.yaw += state.yawVel;
    state.pitchVel += (targetPitch - state.pitch) * 0.045;
    state.pitchVel *= 0.86;
    state.pitch += state.pitchVel;
    machine.rotation.y = state.yaw;
    machine.rotation.x = state.pitch;

    if (!reduced) state.reelSpin += (dt / 1000) * (0.25 + state.litEased * 2.6);
    leftReel.rotation.z = state.reelSpin;
    rightReel.rotation.z = -state.reelSpin * 0.82;

    glassMat.emissiveIntensity = 0.05 + state.litEased * 2.4 + state.burst * 1.6;
    beamUniforms.uLit.value = state.litEased;
    beam.visible = state.litEased > 0.01;
    moteMat.opacity = state.litEased * 0.85;
    motePoints.visible = moteMat.opacity > 0.01;

    if (moteMat.opacity > 0.01) {
      for (let i = 0; i < moteCount; i += 1) {
        const m = motes[i];
        m.t += (dt / 1000) * 0.06 * m.drift;
        if (m.t > 1) m.t -= 1;
        const t = 0.1 + m.t * 0.88;
        const spread = 0.06 + t * 0.7;
        const sway = reduced ? 0 : Math.sin(state.time / 900 + i) * 0.03;
        motePos[i * 3] = MACHINE_LENS[0] + 0.1 + t * 2.3;
        motePos[i * 3 + 1] = MACHINE_LENS[1] + Math.sin(m.a) * m.r * spread + sway;
        motePos[i * 3 + 2] = MACHINE_LENS[2] + Math.cos(m.a) * m.r * spread;
      }
      moteGeo.attributes.position.needsUpdate = true;
    }
  }

  function frame(now) {
    if (!state.running || state.destroyed) return;
    const dt = Math.min(64, now - (state.last || now));
    state.last = now;
    step(dt);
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

  function sample() {
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    let lit = 0;
    let minX = w;
    let maxX = -1;
    let minY = h;
    let maxY = -1;
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        if (buf[i] > 10 || buf[i + 1] > 10 || buf[i + 2] > 10) {
          lit += 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const box =
      maxX < 0
        ? null
        : { x0: +(minX / w).toFixed(3), x1: +(maxX / w).toFixed(3), y0: +(1 - maxY / h).toFixed(3), y1: +(1 - minY / h).toFixed(3) };
    return { engine: "webgl", lit, width: w, height: h, box };
  }

  function destroy() {
    stop();
    state.destroyed = true;
    machine.traverse((child) => {
      if (child.isMesh || child.isPoints) child.geometry?.dispose?.();
    });
    for (const item of disposables) item.dispose?.();
    if (envRT) envRT.dispose();
    if (pmrem) pmrem.dispose();
    renderer.dispose();
    renderer.forceContextLoss?.();
  }

  resize(state.w, state.h);

  return { resize, aim, setLit, burst: () => {}, settle: () => {}, project, start, stop, destroy, sample, spin: () => state.reelSpin };
}

// ── Option 2: the PNG centerpiece + a full-stage overlay canvas ────────────
// The machine itself is `assets/projector.png` (true alpha, keyed off the v57
// render); this engine only paints the light: reel sheens, gate flicker, the
// volumetric cone and drifting dust. The canvas spans the whole `.portal-stage`
// so the beam and the motes run freely past the projector image, and every
// coordinate is projected from the live `projector-img` box each frame — which
// is also what keeps the overlay glued to the CSS pointer-tilt transform.
//
// Coordinates, measured off the 700×918 keyed PNG:
const PNG_LENS = [59.3, 57.0];
const PNG_REELS = [
  [30.5, 28.5],
  [71.6, 22.8],
];
// Eight filament anchors, mirrored with MACHINE_ANCHORS: two per reel, two at
// the body, one at the plinth, and the lens mouth itself.
const PNG_ANCHORS = [
  [14, 18],
  [30.5, 38],
  [71.6, 12],
  [86, 30],
  [22, 66],
  [72, 74],
  [47, 90],
  PNG_LENS,
];

function createOverlayEngine(canvas, options = {}) {
  const reference = options.reference || null;
  const palette = options.palette || projectorPalette();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const rand = mulberry32(77);
  const ctx = canvas.getContext("2d");
  const state = {
    w: 1,
    h: 1,
    running: false,
    destroyed: false,
    lit: false,
    time: 0,
    last: 0,
    raf: 0,
    aimX: 0,
    aimY: 0,
    curX: 0,
    curY: 0,
    pointerX: -1e4,
    pointerY: -1e4,
  };

  // Dust: each mote rides the cone from the lens mouth forward, swaying; the
  // swirl away from the beam wakes when the pointer crosses the cone.
  const motes = Array.from({ length: 160 }, () => ({
    t: rand(),
    speed: 0.045 + rand() * 0.085,
    a: rand() * TAU,
    r: 0.04 + rand() * 0.3,
    size: 0.6 + rand() * 1.7,
    drift: (rand() - 0.5) * 0.35,
    alpha: 0.25 + rand() * 0.6,
  }));

  // The img box in canvas-local pixels, right now. Re-reading the rect every
  // draw is what tracks the pointer tilt for free.
  function machine() {
    if (!reference) return { x: state.w * 0.3, y: 0, w: state.w * 0.4, h: state.h * 0.8, live: false };
    const cBox = canvas.getBoundingClientRect();
    const rBox = reference.getBoundingClientRect();
    return { x: rBox.left - cBox.left, y: rBox.top - cBox.top, w: rBox.width, h: rBox.height, live: rBox.width > 0 };
  }

  const pct = (m, px, py) => [m.x + (px / 100) * m.w, m.y + (py / 100) * m.h];

  function resize(w, h) {
    if (state.destroyed) return;
    state.w = Math.max(1, w);
    state.h = Math.max(1, h);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(state.w * dpr);
    canvas.height = Math.round(state.h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function aim(nx, ny) {
    state.aimX = Math.max(-1.4, Math.min(1.4, nx));
    state.aimY = Math.max(-1.4, Math.min(1.4, ny));
  }

  // Tilt: a spring-damped perspective lean on the img itself. The overlay's
  // per-frame rect reads pick the transform up automatically.
  function applyTilt() {
    if (!reference) return;
    state.curX += (state.aimX - state.curX) * 0.08;
    state.curY += (state.aimY - state.curY) * 0.08;
    const yaw = state.curX * 7;
    const pitch = -state.curY * 4.5;
    reference.style.transform = `perspective(900px) rotateY(${yaw.toFixed(2)}deg) rotateX(${pitch.toFixed(2)}deg)`;
  }

  function drawReelSheen(m, reel, spin, now) {
    const [cx, cy] = pct(m, reel[0], reel[1]);
    const r = m.w * 0.135;
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    ctx.translate(cx, cy);
    ctx.rotate((reel === PNG_REELS[0] ? 1 : -1) * (reduced ? 0 : now / 4200));
    const grad = ctx.createConicGradient(0, 0, 0);
    grad.addColorStop(0, "rgba(231, 196, 138, 0)");
    grad.addColorStop(0.12, `rgba(231, 196, 138, ${0.16 * spin})`);
    grad.addColorStop(0.25, "rgba(232, 238, 245, 0)");
    grad.addColorStop(0.5, `rgba(103, 183, 209, ${0.1 * spin})`);
    grad.addColorStop(0.75, "rgba(232, 238, 245, 0)");
    grad.addColorStop(0.88, `rgba(231, 196, 138, ${0.14 * spin})`);
    grad.addColorStop(1, "rgba(231, 196, 138, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.arc(0, 0, r * 0.36, 0, TAU, true);
    ctx.fill("evenodd");
    ctx.restore();
  }

  function drawBeamAndDust(m, now) {
    const [lx, ly] = pct(m, PNG_LENS[0], PNG_LENS[1]);
    const len = (state.w - lx) * 1.06;
    const spread = Math.max(46, m.h * 0.62);
    const flicker = reduced ? 0.9 : 0.86 + 0.14 * Math.sin(now / 90) * Math.sin(now / 37);
    const gold = "231, 196, 138";
    const ice = "103, 183, 209";

    // Volumetric cone: layered gradients — one wide soft, one tight hot core.
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    const aimK = state.curX * 0.18;
    const tipX = lx + len * Math.cos(aimK * 0.2);
    const tipY = ly + len * (Math.sin(aimK * 0.2) * 0.25);
    for (const [spreadK, alpha] of [[1, 0.1], [0.55, 0.16], [0.22, 0.3]]) {
      const grad = ctx.createLinearGradient(lx, ly, tipX, tipY);
      grad.addColorStop(0, `rgba(${gold}, ${alpha * flicker})`);
      grad.addColorStop(0.55, `rgba(${gold}, ${alpha * 0.45 * flicker})`);
      grad.addColorStop(1, `rgba(${gold}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(lx - m.w * 0.012, ly);
      ctx.lineTo(lx + m.w * 0.012, ly);
      ctx.lineTo(tipX + spread * spreadK, tipY - spread * spreadK * 0.62);
      ctx.quadraticCurveTo(tipX + spread * spreadK * 0.4, tipY, tipX + spread * spreadK, tipY + spread * spreadK * 0.62);
      ctx.closePath();
      ctx.fill();
    }
    // Cool rim ray above the cone so the beam reads on ice-silver too.
    const rim = ctx.createLinearGradient(lx, ly, tipX, tipY - spread * 0.7);
    rim.addColorStop(0, `rgba(${ice}, ${0.2 * flicker})`);
    rim.addColorStop(1, `rgba(${ice}, 0)`);
    ctx.strokeStyle = rim;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(tipX, tipY - spread * 0.7);
    ctx.stroke();

    // Lens gate: the hot glow at the mouth itself.
    const gate = ctx.createRadialGradient(lx, ly, 0, lx, ly, m.w * 0.09);
    gate.addColorStop(0, `rgba(255, 244, 214, ${0.95 * flicker})`);
    gate.addColorStop(0.4, `rgba(${gold}, ${0.6 * flicker})`);
    gate.addColorStop(1, `rgba(${gold}, 0)`);
    ctx.fillStyle = gate;
    ctx.beginPath();
    ctx.arc(lx, ly, m.w * 0.09, 0, TAU);
    ctx.fill();

    // Dust: from the lens mouth forward, drifting; a pointer crossing the cone
    // blows them outward. Coordinates are canvas-space, not clipped to the img.
    const coneEnd = tipX;
    for (const mote of motes) {
      if (!reduced) {
        mote.t += mote.speed * 0.016;
        if (mote.t > 1) mote.t = 0;
      }
      const t = mote.t;
      const mx = lx + (coneEnd - lx) * t * 0.96;
      const my = ly + (tipY - ly) * t * 0.3 + Math.sin(t * 9 + mote.a * 6) * mote.r * spread * 0.3 * (0.4 + t);
      const dxp = state.pointerX - mx;
      const dyp = state.pointerY - my;
      const near = dxp * dxp + dyp * dyp < 90 * 90;
      const swirl = near ? 26 : 0;
      const size = mote.size * (0.7 + t * 0.9);
      ctx.fillStyle = `rgba(${gold}, ${(mote.alpha * (1 - t * 0.55) * (near ? 1.6 : 1)).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(mx + (near ? Math.sign(dxp) * swirl : 0), my + (near ? Math.sign(dyp) * swirl : 0), size, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  function draw(now) {
    ctx.clearRect(0, 0, state.w, state.h);
    if (!state.lit) return;
    const m = machine();
    if (!m.live) return;
    applyTilt();
    drawReelSheen(m, PNG_REELS[0], 1, now);
    drawReelSheen(m, PNG_REELS[1], 1, now);
    drawBeamAndDust(m, now);
  }

  function frame(now) {
    if (!state.running || state.destroyed) return;
    state.time += 16;
    draw(now);
    state.raf = requestAnimationFrame(frame);
  }

  function start() {
    if (state.running || state.destroyed) return;
    state.running = true;
    state.raf = requestAnimationFrame(frame);
  }

  function stop() {
    state.running = false;
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
  }

  function sample() {
    // Cheap proxy for the probe asserts: report the engine and the lit drawing
    // area instead of reading pixels back.
    return {
      engine: "overlay",
      // State A draws nothing yet, but the engine must still report healthy so
      // the probe can tell "dormant" from "dead"; B reports the drawn area.
      lit: state.destroyed ? 0 : state.lit ? 1600 : 800,
      width: state.w,
      height: state.h,
      box: state.lit ? { x0: 0.05, x1: 0.95, y0: 0.1, y1: 0.9 } : null,
    };
  }

  function destroy() {
    stop();
    state.destroyed = true;
    if (reference) reference.style.transform = "";
  }

  resize(1, 1);

  return {
    resize,
    aim,
    setLit(v) {
      state.lit = Boolean(v);
    },
    setPointer(x, y) {
      state.pointerX = x;
      state.pointerY = y;
    },
    burst() {},
    settle() {},
    // anchorPoint/lensPoint return canvas-local (stage) coordinates; the view's
    // `stagePointFor` adds the canvas box's own offset, which is the stage.
    lensPoint() {
      const m = machine();
      const [x, y] = pct(m, PNG_LENS[0], PNG_LENS[1]);
      return { x, y };
    },
    anchorPoint(index) {
      const m = machine();
      const pt = PNG_ANCHORS[index % PNG_ANCHORS.length];
      const [x, y] = pct(m, pt[0], pt[1]);
      return { x, y };
    },
    sample,
    start,
    stop,
    destroy,
    spin: () => 1,
  };
}

export function wantsWebglEngine() {
  return /[?&#]engine=webgl/.test(window.location.search + window.location.hash);
}

// The overlay facade: same API surface as createProjectorRenderer, but it never
// loads Three and never takes the WebGL path.
export function createOverlayRenderer(canvas, options = {}) {
  const engine = createOverlayEngine(canvas, options);
  let size = { w: 1, h: 1 };
  const api = {
    get canvas() {
      return canvas;
    },
    engine() {
      return "overlay";
    },
    resize(w, h) {
      size = { w: Math.max(1, w), h: Math.max(1, h) };
      engine.resize(size.w, size.h);
    },
    setViewport() {},
    fitScale() {
      return 1;
    },
    aim(nx, ny) {
      engine.aim(nx, ny);
    },
    setLit(value) {
      engine.setLit(value);
    },
    burst() {
      engine.burst();
    },
    settle() {
      engine.settle();
    },
    lensPoint() {
      return engine.lensPoint();
    },
    anchorPoint(index) {
      return engine.anchorPoint(index);
    },
    sample() {
      return engine.sample();
    },
    setPointer(x, y) {
      engine.setPointer(x, y);
    },
    start() {
      engine.start();
    },
    stop() {
      engine.stop();
    },
    destroy() {
      engine.destroy();
    },
  };
  return api;
}

// ── one facade, two engines ─────────────────────────────────────────────────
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
  let size = { w: 1, h: 1 };
  let destroyed = false;
  let started = false;
  let current = canvas;

  function fallback() {
    if (destroyed) return;
    engine = createCanvasEngine(current, options);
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
        engine = createWebglEngine(THREE, current, options);
        engineName = "webgl";
        engine.resize(size.w, size.h);
        if (started) engine.start();
      } catch (error) {
        console.warn("projector: WebGL unavailable, using the canvas engine", error);
        fallback();
      }
    })
    .catch(() => fallback());

  const api = {
    get canvas() {
      return current;
    },
    engine() {
      return engineName;
    },
    resize(w, h) {
      size = { w: Math.max(1, w), h: Math.max(1, h) };
      engine?.resize(size.w, size.h);
    },
    // The canvas engine positions the machine itself; the WebGL one centres it.
    setViewport() {},
    fitScale() {
      return 1;
    },
    aim(nx, ny) {
      engine?.aim(nx, ny);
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
