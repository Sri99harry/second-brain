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

export function createProjectorRenderer(canvas, options = {}) {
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

  // One draw up front so lensPoint() is valid before the first frame lands.
  resize(1, 1);
  draw(16);

  return { resize, setViewport, aim, setLit, burst, settle, lensPoint, fitScale, start, stop, destroy };
}
