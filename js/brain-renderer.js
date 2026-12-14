// Canvas point-cloud brain for the landing view. No dependencies: the geometry
// is generated from maths, and every colour is read from the CSS custom
// properties so the canvas and the UI re-theme together.

const TAU = Math.PI * 2;

export function brainPalette(root) {
  const el = root || document.documentElement;
  const cs = getComputedStyle(el);
  const read = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    bg1: read("--brain-bg-1", "#090A0D"),
    bg2: read("--brain-bg-2", "#0E1015"),
    gold: read("--brain-gold", "#B6A477"),
    cyan: read("--brain-cyan", "#5C6B73"),
    violet: read("--brain-violet", "#7E6C84"),
    ivory: read("--brain-ivory", "#F0EFE9"),
  };
}

export function rgb(hex) {
  const raw = String(hex || "").trim().replace("#", "");
  const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw;
  const n = Number.parseInt(full.slice(0, 6), 16);
  if (Number.isNaN(n)) return [182, 164, 119];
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

// Two hemispheres split by the longitudinal fissure, a flattened base, a
// cerebellum tucked under the occipital lobe and a short brainstem. Radius is
// perturbed by a slow ripple so the silhouette reads as cortex rather than as
// a sphere.
export function buildBrainCloud({ count = 1750, filaments = 300, seed = 11 } = {}) {
  const rand = mulberry32(seed);
  const points = [];
  const add = (x, y, z, tint) => {
    points.push({
      x,
      y,
      z,
      tint,
      size: 0.55 + rand() * 1.5,
      phase: rand() * TAU,
    });
  };
  const tintOf = () => (rand() < 0.6 ? "gold" : rand() < 0.55 ? "cyan" : "violet");

  const cblCount = Math.round(count * 0.13);
  const stemCount = Math.round(count * 0.045);
  const cerebrum = Math.max(0, count - cblCount - stemCount);

  let guard = 0;
  while (points.length < cerebrum && guard < cerebrum * 60) {
    guard += 1;
    const u = rand() * 2 - 1;
    const t = rand() * TAU;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const fill = Math.cbrt(rand());
    let x = s * Math.cos(t) * fill;
    let y = u * fill * 0.74;
    let z = s * Math.sin(t) * fill * 0.9;
    if (Math.abs(x) < 0.1) continue; // midline fissure
    if (y < -0.6 && Math.abs(x) < 0.28) continue; // room for the stem
    if (z < -0.28 && y < -0.34) continue; // cerebellum sits under here
    const ripple = 1 + 0.035 * Math.sin(6 * Math.atan2(y, z)) * Math.cos(4 * Math.atan2(x, z));
    add(x * ripple, y * ripple, z * ripple, tintOf());
  }

  // Cerebellum: a smaller, denser lobe behind and below the cerebrum.
  for (let i = 0; i < cblCount; i += 1) {
    let x;
    let y;
    let z;
    do {
      const u = rand() * 2 - 1;
      const t = rand() * TAU;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      const fill = Math.cbrt(rand());
      x = s * Math.cos(t) * fill * 0.52;
      y = u * fill * 0.24 - 0.58;
      z = s * Math.sin(t) * fill * 0.36 - 0.5;
    } while (Math.abs(x) < 0.04 && y > -0.5);
    add(x, y, z, rand() < 0.5 ? "gold" : "cyan");
  }

  // Brainstem: a short tapering cone below the centre line.
  for (let i = 0; i < stemCount; i += 1) {
    const t = rand();
    const angle = rand() * TAU;
    const radius = 0.12 * (1 - 0.5 * t) * Math.sqrt(rand());
    add(
      Math.cos(angle) * radius,
      -0.52 - 0.5 * t,
      -0.36 + Math.cos(angle) * radius + 0.06 * t,
      "violet",
    );
  }

  let maxR = 0.0001;
  for (const p of points) maxR = Math.max(maxR, Math.hypot(p.x, p.y, p.z));
  for (const p of points) {
    p.x /= maxR;
    p.y /= maxR;
    p.z /= maxR;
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

  return { points, links };
}

export function createBrainRenderer(canvas, options = {}) {
  const ctx = canvas.getContext("2d", { alpha: true });
  const cloud = options.cloud || buildBrainCloud(options.geometry);
  const palette = options.palette || brainPalette();
  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const state = {
    w: 0,
    h: 0,
    dpr: 1,
    cx: 0,
    cy: 0,
    scale: 200,
    yaw: -0.42,
    pitch: 0.16,
    roll: -0.05,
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
    destroyed: false,
  };

  const proj = new Float32Array(cloud.points.length * 3);

  function resize(w, h) {
    state.w = Math.max(1, Math.round(w));
    state.h = Math.max(1, Math.round(h));
    state.dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(state.w * state.dpr);
    canvas.height = Math.round(state.h * state.dpr);
  }

  function setViewport(cx, cy, scale) {
    state.cx = cx;
    state.cy = cy;
    state.scale = Math.max(24, scale);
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

  function spawnPulses(n) {
    for (let i = 0; i < n && cloud.links.length; i += 1) {
      const link = Math.floor(Math.random() * cloud.links.length);
      state.pulses.push({ link, t: 0, dur: 900 + Math.random() * 1400 });
    }
    if (state.pulses.length > 46) state.pulses.splice(0, state.pulses.length - 46);
  }

  function projectPoint(p, cy1, sy, cp, sp, cr, sr, scale, cx, cy) {
    const x1 = p.x * cy1 - p.z * sy;
    const z1 = p.x * sy + p.z * cy1;
    const y2 = p.y * cp - z1 * sp;
    const z2 = p.y * sp + z1 * cp;
    const x2 = x1 * cr - y2 * sr;
    const y3 = x1 * sr + y2 * cr;
    const k = 2.7 / (2.7 - z2);
    return [cx + x2 * scale * k, cy - y3 * scale * k, k, z2];
  }

  function draw(dt) {
    const { w, h, cx, cy, scale } = state;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!w || !h) return;

    if (!reduced) state.yaw += 0.000075 * dt;
    state.curAimX += (state.aimX - state.curAimX) * Math.min(1, dt / 220);
    state.curAimY += (state.aimY - state.curAimY) * Math.min(1, dt / 220);
    const yaw = state.yaw + state.curAimX * 0.42;
    const pitch = state.pitch + state.curAimY * 0.26;
    const cy1 = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const cr = Math.cos(state.roll);
    const sr = Math.sin(state.roll);

    state.bloom += (state.bloomTarget - state.bloom) * Math.min(1, dt / 190);
    const bloom = state.bloom;
    const brainScale = scale * (1 - 0.1 * bloom);
    const breathe = reduced ? 1 : 0.78 + 0.22 * Math.sin(state.time / 1600);
    const hover = state.hover;

    // Faint warm halo behind the cortex.
    const halo = ctx.createRadialGradient(cx, cy, brainScale * 0.2, cx, cy, brainScale * 1.9);
    halo.addColorStop(0, rgba(palette.gold, 0.055 * breathe));
    halo.addColorStop(0.55, rgba(palette.violet, 0.03 * breathe));
    halo.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);

    // Project every point once.
    for (let i = 0; i < cloud.points.length; i += 1) {
      const p = projectPoint(
        cloud.points[i], cy1, sy, cp, sp, cr, sr, brainScale, cx, cy,
      );
      proj[i * 3] = p[0];
      proj[i * 3 + 1] = p[1];
      proj[i * 3 + 2] = p[3];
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
      const mx = proj[link.a * 3] * 0.5 + proj[link.b * 3] * 0.5;
      const my = proj[link.a * 3 + 1] * 0.5 + proj[link.b * 3 + 1] * 0.5;
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo(mx, my, bx, by);
      if (hover >= 0 && state.targets[hover]) {
        const t = state.targets[hover];
        if (Math.hypot(mx - t.x, my - t.y) < 150) near.push(i);
      }
    }
    ctx.strokeStyle = rgba(palette.gold, 0.115 * breathe);
    ctx.lineWidth = 0.7;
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
      ctx.strokeStyle = rgba(palette.ivory, 0.34);
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Point cloud: three depth buckets per tint keeps the fillStyle churn down.
    const tints = { gold: palette.gold, cyan: palette.cyan, violet: palette.violet };
    const buckets = [
      [[], [], []],
      [[], [], []],
      [[], [], []],
    ];
    const keys = ["gold", "cyan", "violet"];
    for (let i = 0; i < cloud.points.length; i += 1) {
      const p = cloud.points[i];
      const z = proj[i * 3 + 2];
      const stage = z > 0.22 ? 0 : z > -0.28 ? 1 : 2;
      const ti = keys.indexOf(p.tint);
      buckets[ti][stage].push(proj[i * 3], proj[i * 3 + 1], p.size);
    }
    const alphas = [0.92, 0.5, 0.24];
    for (let ti = 0; ti < 3; ti += 1) {
      for (let stage = 0; stage < 3; stage += 1) {
        const arr = buckets[ti][stage];
        if (!arr.length) continue;
        ctx.fillStyle = rgba(tints[keys[ti]], alphas[stage] * breathe);
        for (let k = 0; k < arr.length; k += 3) {
          const size = arr[k + 2] * (stage === 0 ? 1.25 : 1);
          ctx.fillRect(arr[k] - size / 2, arr[k + 1] - size / 2, size, size);
        }
      }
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
        ctx.arc(px, py, 1.9, 0, TAU);
        ctx.fillStyle = rgba(palette.ivory, 0.85 * fade);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(px, py, 4.6, 0, TAU);
        ctx.fillStyle = rgba(palette.gold, 0.16 * fade);
        ctx.fill();
      }
    }

    // Bloom: eight branches growing from the cortex rim to their cards.
    if (bloom > 0.001) {
      state.targets.forEach((target, i) => {
        const angle = Math.atan2(target.y - cy, target.x - cx);
        const startX = cx + Math.cos(angle) * brainScale * 0.94;
        const startY = cy + Math.sin(angle) * brainScale * 0.94;
        const lit = hover === i;
        const midX = (startX + target.x) / 2 - Math.sin(angle) * 34;
        const midY = (startY + target.y) / 2 + Math.cos(angle) * 34;
        const steps = 22;
        const shown = Math.max(2, Math.round(steps * Math.min(1, bloom * 1.1)));
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        for (let s = 1; s <= shown; s += 1) {
          const t = (s / steps);
          const x = (1 - t) * (1 - t) * startX + 2 * (1 - t) * t * midX + t * t * target.x;
          const y = (1 - t) * (1 - t) * startY + 2 * (1 - t) * t * midY + t * t * target.y;
          ctx.lineTo(x, y);
        }
        ctx.strokeStyle = rgba(lit ? palette.ivory : palette.gold, lit ? 0.6 : 0.24 * bloom + 0.08);
        ctx.lineWidth = lit ? 1.6 : 1;
        ctx.stroke();

        if (bloom > 0.55) {
          const li = (state.time / 2100 + i * 0.13) % 1;
          const t = Math.min(1, li);
          const px = (1 - t) * (1 - t) * startX + 2 * (1 - t) * t * midX + t * t * target.x;
          const py = (1 - t) * (1 - t) * startY + 2 * (1 - t) * t * midY + t * t * target.y;
          ctx.beginPath();
          ctx.arc(px, py, lit ? 2.6 : 1.8, 0, TAU);
          ctx.fillStyle = rgba(palette.gold, 0.8 * (bloom - 0.55) * 2.2);
          ctx.fill();
        }

        const ringR = 7 + 5 * bloom + (lit ? 4 : 0);
        ctx.beginPath();
        ctx.arc(target.x, target.y, ringR, 0, TAU);
        ctx.strokeStyle = rgba(lit ? palette.ivory : palette.gold, (lit ? 0.55 : 0.28) * bloom);
        ctx.lineWidth = 1;
        ctx.stroke();
      });
    }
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

  return {
    cloud,
    palette,
    reduced,
    resize,
    setViewport,
    setTargets,
    setHover,
    setBloom,
    aim,
    start,
    stop,
    destroy,
    burst,
    settle,
    state,
  };
}
