// ── the tome: one WebGL volume of light behind the Books portal ────────────
// The Cinema room renders a 35mm projector; this room renders the object the
// library is actually made of — a folio of glowing fibres, its spine bright
// with ignition, bokeh lifting out of the leaves. The facade below mirrors
// createProjectorRenderer's (canvas, engine, resize, aim, drag, setLit, burst,
// settle, anchorPoint, sample, start, stop, destroy) so js/portal-stage.js can
// drive either room without knowing which object it is turning.
//
// Two engines, one API: WebGL when the machine has it, a 2D open-book cast when
// it does not, so the portal still renders something honest and the browser
// checks still have a picture to measure.

import { createHolo, HOLO } from "./holo-lib.js";

const TAU = Math.PI * 2;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rgba(hex, alpha) {
  const value = hex.replace("#", "");
  const n = parseInt(value.length === 3 ? value.replace(/(.)/g, "$1$1") : value, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function prefersReducedMotion() {
  return typeof matchMedia === "function" && matchMedia(REDUCED_MOTION).matches;
}

// ── palette ────────────────────────────────────────────────────────────────
// Read from the tokens so the book cannot drift from the cobalt/cyan system.
// v63: the tome is light, so even the 2D fallback stays in the hologram palette.
const BOOK_DEFAULTS = {
  paper: "#dff0fb",
  paperEdge: "#9cc9ea",
  cover: "#0d1830",
  coverEdge: "#1e3a8a",
  ember: "#7dd3fc",
  ice: "#e0f2fe",
  ink: "#03050a",
};

export function bookPalette(root = document.documentElement) {
  const read = (name, fallback) => {
    try {
      const value = getComputedStyle(root).getPropertyValue(name).trim();
      return value || fallback;
    } catch {
      return fallback;
    }
  };
  return {
    paper: read("--book-paper", BOOK_DEFAULTS.paper),
    paperEdge: read("--book-paper-edge", BOOK_DEFAULTS.paperEdge),
    cover: read("--book-cover", BOOK_DEFAULTS.cover),
    coverEdge: read("--book-cover-edge", BOOK_DEFAULTS.coverEdge),
    ember: read("--portal-rim", BOOK_DEFAULTS.ember),
    ice: read("--ice", BOOK_DEFAULTS.ice),
    ink: read("--ink", BOOK_DEFAULTS.ink),
  };
}

// Where a filament lands on the open spread: gutter, page corners and the two
// lifted page faces. World units, projected through the camera every frame.
export const BOOK_ANCHORS = [
  [-2.42, 0.34, 0.78],
  [-1.15, 0.44, 1.2],
  [0.15, 0.52, 0.62],
  [1.35, 0.44, 1.05],
  [2.46, 0.32, 0.7],
  [-1.75, 0.3, -0.72],
  [0.9, 0.42, -0.95],
  [2.3, 0.3, -0.66],
];

const BOOK_SPREAD = 5.9; // open width, world units
const BOOK_DEPTH = 3.4;
const BOOK_RISE = 1.4; // page lift + gutter arch above the boards

// ── WebGL engine ───────────────────────────────────────────────────────────
function createWebglEngine(THREE, canvas, options = {}) {
  const reduced = prefersReducedMotion();
  const random = mulberry32(options.seed ?? 6102);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 120);

  const state = {
    w: 1,
    h: 1,
    frame: null,
    time: 0,
    lit: 0,
    glow: 0,
    aimYaw: 0,
    aimPitch: 0,
    targetYaw: 0,
    targetPitch: 0,
    spin: 0,
    pitchSpin: 0,
    motes: null,
    motePhase: null,
    moteSpeed: null,
    raf: 0,
    running: false,
    last: 0,
    width: 1,
    height: 1,
  };

  const holo = createHolo(THREE);

  // ── the tome ──────────────────────────────────────────────────────────────
  // Not printed matter on a table any more: a volume of light. Two Fresnel
  // cover shells, a doubled ice rim, a fibre per leaf and ribs across the
  // spine. Shut, it is one hard outline; lit, it unfolds and the pages fan.
  const book = new THREE.Group();
  book.rotation.order = "YXZ";
  scene.add(book);

  const HALF_LEN = 2.9; // spine to fore-edge
  const HALF_DEPTH = 1.66; // head to tail
  const PAGE_COUNT = 11;
  const halves = [];

  function coverShell() {
    const geo = holo.track(new THREE.PlaneGeometry(HALF_LEN, HALF_DEPTH * 2, 14, 10));
    geo.rotateX(-Math.PI / 2);
    geo.translate(HALF_LEN / 2, 0, 0);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const dome = 0.07 * Math.sin(Math.PI * Math.min(1, x / HALF_LEN)) * (1 - Math.min(1, Math.abs(z) / HALF_DEPTH) * 0.7);
      pos.setY(i, -0.07 + dome);
    }
    geo.computeVertexNormals();
    return geo;
  }

  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.y = side * 0.19;
    book.add(pivot);
    const half = { side, pivot, pages: [] };
    halves.push(half);

    const shell = new THREE.Mesh(coverShell(), holo.fresnel(HOLO.indigo, { opacity: 0.7, power: 1.6, core: 0.06 }));
    pivot.add(shell);

    // The rim: a hot ice fore-edge with a second cobalt filament tucked just
    // inside it. That doubled contour is what keeps a shut book legible.
    for (const inset of [0, 0.045]) {
      pivot.add(
        holo.tube(
          [
            [HALF_LEN - inset, -0.06, -(HALF_DEPTH - inset * 0.8)],
            [HALF_LEN - inset + 0.03, -0.02, 0],
            [HALF_LEN - inset, -0.06, HALF_DEPTH - inset * 0.8],
          ],
          {
            radius: inset ? 0.008 : 0.016,
            color: inset ? HOLO.cobalt : HOLO.ice,
            opacity: inset ? 0.75 : 1,
            core: 0.7,
            segments: 34,
          },
        ),
      );
    }

    // Head and tail edges of the board.
    for (const z of [-1, 1]) {
      pivot.add(
        holo.tube(
          [
            [0.05, -0.055, z * (HALF_DEPTH - 0.02)],
            [HALF_LEN * 0.5, -0.005, z * (HALF_DEPTH - 0.07)],
            [HALF_LEN - 0.04, -0.055, z * (HALF_DEPTH - 0.02)],
          ],
          { radius: 0.011, color: HOLO.cyan, opacity: 0.8, segments: 28 },
        ),
      );
    }

    // One fibre per leaf, arched spine to fore-edge and stacked a hair apart,
    // so the block reads as paper rather than as a slab.
    for (let i = 0; i < PAGE_COUNT; i += 1) {
      const group = new THREE.Group();
      pivot.add(group);
      half.pages.push(group);
      const y = 0.01 + i * 0.013;
      const zc = (i / (PAGE_COUNT - 1) - 0.5) * HALF_DEPTH * 1.42;
      const lift = 0.04 + i * 0.012;
      group.add(
        holo.tube(
          [
            [0.06, y, zc * 0.92],
            [HALF_LEN * 0.34, y + lift * 0.7, zc * 0.98],
            [HALF_LEN * 0.7, y + lift, zc],
            [HALF_LEN - 0.07, y + lift * 0.5, zc * 0.95],
          ],
          { radius: 0.0075, color: i % 3 === 0 ? HOLO.ice : HOLO.cyan, opacity: 0.8, core: 0.62, segments: 30, radial: 4 },
        ),
      );
    }
  }

  // ── the spine: ribs across the fold, the line that says bound ─────────────
  const spine = new THREE.Group();
  book.add(spine);
  for (let i = 0; i < 5; i += 1) {
    const y = -0.26 + i * 0.13;
    spine.add(
      holo.tube(
        [
          [-0.07, y, -HALF_DEPTH * 0.92],
          [0, y + 0.02, 0],
          [-0.07, y, HALF_DEPTH * 0.92],
        ],
        { radius: 0.0085, color: HOLO.ice, opacity: 0.72, segments: 24, radial: 4 },
      ),
    );
  }
  for (const z of [-0.72, 0, 0.72]) {
    spine.add(
      holo.tube(
        [
          [-0.02, -0.34, z * HALF_DEPTH],
          [0.02, 0, z * HALF_DEPTH * 1.02],
          [-0.02, 0.12, z * HALF_DEPTH],
        ],
        { radius: 0.008, color: HOLO.cobalt, opacity: 0.7, segments: 18, radial: 4 },
      ),
    );
  }
  const spineGlow = holo.glow(HOLO.ice, 0.16, 1.5);
  spineGlow.position.set(0, 0.1, 0);
  spine.add(spineGlow);

  // ── bokeh held inside the leaves ──────────────────────────────────────────
  const MOTE_COUNT = 170;
  state.motePhase = new Float32Array(MOTE_COUNT);
  state.moteSpeed = new Float32Array(MOTE_COUNT);
  const motes = holo.bokeh({ count: MOTE_COUNT, color: HOLO.cyan, size: 0.045, opacity: 0.22, seed: random });
  const motePos = motes.geometry.attributes.position;
  for (let i = 0; i < MOTE_COUNT; i += 1) {
    motePos.setXYZ(i, (random() - 0.5) * 5.6, random() * 3.0, (random() - 0.5) * 3.2);
    state.motePhase[i] = random() * TAU;
    state.moteSpeed[i] = 0.22 + random() * 0.5;
  }
  motePos.needsUpdate = true;
  book.add(motes);
  state.motes = motes;

  // ── camera framing ────────────────────────────────────────────────────────
  const target = new THREE.Vector3(0, 0.34, 0);
  const viewDir = new THREE.Vector3(0, 0.62, 1).normalize();

  function fit() {
    const w = state.w;
    const h = state.h;
    const aspect = w / h;
    camera.aspect = aspect;
    const fov = (camera.fov * Math.PI) / 180;
    const frame = state.frame;
    const viewH = frame && frame.h > 1 && frame.w > 1 ? Math.min(1, frame.h / h) : 1;
    const viewW = frame && frame.h > 1 && frame.w > 1 ? Math.min(1, frame.w / w) : 1;
    // Fit the open spread inside the hero box with ~12% margin on both axes,
    // so nothing clips at the stage edges at any width.
    const neededH = (BOOK_RISE * 1.2 + 2.6) / (2 * Math.tan(fov / 2) * Math.max(0.25, viewH));
    const neededW = (BOOK_SPREAD * 1.12) / (2 * Math.tan(fov / 2) * aspect * Math.max(0.25, viewW));
    const dist = Math.max(neededH * 0.72, neededW * 0.78, 7.2);
    camera.position.copy(target).addScaledVector(viewDir, dist);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    // The book is framed inside the hero, not the whole stage: shift the
    // frustum so the spread centres on the hero's box.
    if (frame && frame.w > 1 && frame.h > 1) {
      const dx = frame.x + frame.w / 2 - w / 2;
      const dy = frame.y + frame.h / 2 - h / 2;
      camera.setViewOffset(w, h, -dx, -dy, w, h);
    } else if (camera.clearViewOffset) {
      camera.clearViewOffset();
    }
    camera.updateProjectionMatrix();
    state.width = w;
    state.height = h;
  }

  // ── projection for filaments ──────────────────────────────────────────────
  function project(x, y, z) {
    const v = new THREE.Vector3(x, y, z).applyMatrix4(book.matrixWorld).project(camera);
    return { x: (v.x * 0.5 + 0.5) * state.w, y: (-v.y * 0.5 + 0.5) * state.h };
  }

  function anchorPoint(index) {
    const p = BOOK_ANCHORS[index % BOOK_ANCHORS.length];
    return project(p[0], p[1], p[2]);
  }

  // ── motion ────────────────────────────────────────────────────────────────
  function step(dt) {
    state.time += dt;
    const t = state.time;
    if (!reduced) {
      state.aimYaw += (state.targetYaw - state.aimYaw) * 0.07;
      state.aimPitch += (state.targetPitch - state.aimPitch) * 0.07;
      book.rotation.y = -0.06 + Math.sin(t * 0.33) * 0.05 + state.aimYaw * 0.2 + state.spin;
      book.rotation.x = 0.0 + Math.sin(t * 0.26) * 0.012 + state.aimPitch * 0.09 + state.pitchSpin;
    } else {
      book.rotation.y = state.aimYaw * 0.12 + state.spin;
      book.rotation.x = state.aimPitch * 0.06 + state.pitchSpin;
    }
    book.rotation.z = Math.sin(t * 0.21) * 0.008;

    // Ignition is the book opening: the two halves swing flat, the leaves fan,
    // the spine brightens. Escape folds it shut again.
    state.glow += ((state.lit ? 1 : 0) - state.glow) * 0.06;
    const glow = state.glow;
    for (const half of halves) {
      half.pivot.rotation.z = half.side < 0 ? -Math.PI * glow : 0;
      half.pivot.position.y = half.side * 0.19 * (1 - glow);
      for (let i = 0; i < half.pages.length; i += 1) {
        half.pages[i].rotation.z = -glow * (0.02 + i * 0.008);
        half.pages[i].rotation.y = glow * (i - (PAGE_COUNT - 1) / 2) * 0.004;
      }
    }
    spineGlow.material.opacity = 0.14 + glow * 0.5;
    spineGlow.scale.setScalar(1.2 + glow * 1.0);

    // Dust rises continuously; ignition gives it somewhere to go.
    if (state.motes) {
      const pos = state.motes.geometry.attributes.position;
      const speed = 0.35 + glow * 1.5;
      for (let i = 0; i < MOTE_COUNT; i += 1) {
        let y = pos.getY(i) + state.moteSpeed[i] * speed * dt * 0.5;
        if (y > 3.2) y -= 3.1;
        pos.setY(i, y);
        const phase = state.motePhase[i] + t * 0.6;
        pos.setX(i, pos.getX(i) + Math.sin(phase) * dt * 0.045);
        pos.setZ(i, pos.getZ(i) + Math.cos(phase * 0.8) * dt * 0.035);
      }
      pos.needsUpdate = true;
      motes.material.opacity = 0.32 + glow * 0.42;
    }
  }

  function draw() {
    renderer.render(scene, camera);
  }

  function loop(now) {
    if (!state.running) return;
    const dt = Math.min(0.05, (now - (state.last || now)) / 1000);
    state.last = now;
    step(dt);
    holo.tick(state.time, { frozen: reduced });
    draw();
    state.raf = requestAnimationFrame(loop);
  }

  function sample() {
    try {
      // SwiftShader (headless) can starve requestAnimationFrame while the
      // probe's own readPixels stall the GPU, so the eased glow would never
      // advance and a lit frame would read back dark. Advance the sim on
      // wall-clock time before painting; sample() runs at most twice a second.
      if (!reduced) {
        const nowMs = performance.now();
        // Cap at the probe interval (500ms), not at one frame: with rAF
        // starved each measure tick must carry the full elapsed time, or the
        // eased glow advances ten times slower than the wall clock.
        const dt = Math.min(0.5, (nowMs - (state.last || nowMs)) / 1000);
        state.last = nowMs;
        if (dt > 0) step(dt);
      }
      // Paint first: without preserveDrawingBuffer the last frame is already
      // presented, so a readPixels outside the draw call comes back empty.
      draw();
      const gl = renderer.getContext();
      const bw = gl.drawingBufferWidth || state.width;
      const bh = gl.drawingBufferHeight || state.height;
      const w = 96;
      const h = 96;
      // Read around the book itself, not the buffer centre: the book sits in
      // the hero's upper half, so a centred box can land on empty stage and
      // read zero lit pixels off a frame the eye sees as white-hot.
      const c = project(0, 0, 0);
      const dpr = state.w ? bw / state.w : 1;
      const left = Math.max(0, Math.min(bw - w, Math.round(c.x * dpr) - w / 2));
      const bottom = Math.max(0, Math.min(bh - h, Math.round(bh - c.y * dpr) - h / 2));
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(
        left,
        bottom,
        w,
        h,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        px,
      );
      let painted = 0;
      let warm = 0;
      for (let i = 0; i < px.length; i += 4) {
        // Additive glow on a transparent clear leaves almost no alpha behind,
        // so the lit read is luminance (the projector's sample does the same);
        // alpha alone reads zero on a frame the eye sees as white-hot.
        if (px[i + 3] > 8 || px[i] + px[i + 1] + px[i + 2] > 26) {
          painted += 1;
          if (px[i] > px[i + 2] + 8) warm += 1;
        }
      }
      return { engine: "webgl", lit: Number(state.glow.toFixed(3)), painted, warm, w, h };
    } catch {
      return { engine: "webgl", lit: Number(state.glow.toFixed(3)), painted: -1 };
    }
  }

  function resize(w, h, frame = null) {
    state.w = Math.max(1, w);
    state.h = Math.max(1, h);
    state.frame = frame;
    fit();
    step(0);
    draw();
  }

  function start() {
    if (state.running) return;
    state.running = true;
    state.last = 0;
    if (reduced) {
      step(0);
      draw();
      return;
    }
    state.raf = requestAnimationFrame(loop);
  }

  function stop() {
    state.running = false;
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
  }

  function destroy() {
    stop();
    scene.traverse((child) => {
      child.geometry?.dispose?.();
      const mats = Array.isArray(child.material) ? child.material : child.material ? [child.material] : [];
      for (const mat of mats) {
        mat.map?.dispose?.();
        mat.dispose?.();
      }
    });
    holo.dispose();
    renderer.dispose();
  }

  // First paint: settle the pose before anything is measured.
  step(0);
  draw();

  return {
    setFrame(frame) {
      state.frame = frame;
      fit();
    },
    resize,
    aim(nx, ny) {
      state.targetYaw = reduced ? nx * 0.2 : nx;
      state.targetPitch = reduced ? ny * 0.2 : ny;
    },
    drag(dx, dy) {
      state.spin += dx * 0.005;
      state.pitchSpin = Math.max(-0.3, Math.min(0.3, state.pitchSpin + dy * 0.003));
    },
    setLit(value) {
      state.lit = Boolean(value);
      if (reduced) {
        state.time += 0.4;
        step(0);
        draw();
      }
    },
    burst() {
      state.time += 0.2;
    },
    settle() {
      state.targetYaw = 0;
      state.targetPitch = 0;
      state.spin = 0;
      state.pitchSpin = 0;
    },
    project,
    anchorPoint,
    sample,
    start,
    stop,
    destroy,
    canvas,
  };
}

// ── 2D fallback: an open book drawn with real light, not a grey placeholder ──
function createCanvasEngine(canvas, options = {}) {
  const palette = { ...BOOK_DEFAULTS, ...(options.palette ?? {}) };
  const ctx = canvas.getContext("2d");
  const reduced = prefersReducedMotion();
  const random = mulberry32(options.seed ?? 6102);
  const state = { w: 1, h: 1, frame: null, time: 0, lit: 0, glow: 0, spin: 0, raf: 0, running: false, last: 0 };
  const motes = Array.from({ length: 90 }, () => ({
    x: random(),
    y: random(),
    r: 0.6 + random() * 1.3,
    s: 0.2 + random() * 0.6,
  }));

  function fitBox() {
    const frame = state.frame;
    if (frame && frame.w > 1 && frame.h > 1) return frame;
    return { x: state.w * 0.1, y: state.h * 0.2, w: state.w * 0.8, h: state.h * 0.6 };
  }

  function draw() {
    const { w, h } = state;
    ctx.clearRect(0, 0, w, h);
    if (!w || !h) return;
    const box = fitBox();
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const spread = box.w * 0.86;
    const depth = Math.min(box.h * 0.72, spread * 0.46);
    const lift = depth * 0.12;
    const glow = state.glow;

    const light = ctx.createRadialGradient(cx, cy - depth * 0.1, 4, cx, cy, spread * 0.62);
    light.addColorStop(0, rgba(palette.ember, 0.1 + glow * 0.3));
    light.addColorStop(0.55, rgba(palette.ember, 0.03 + glow * 0.08));
    light.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.sin(state.time * 0.2) * 0.004 + state.spin * 0.25);
    const skew = state.spin * 0.16;

    for (const side of [-1, 1]) {
      const outer = side * (spread / 2);
      const inner = side * spread * 0.02;
      ctx.beginPath();
      ctx.moveTo(inner + skew * inner, -depth * 0.42 - lift);
      ctx.quadraticCurveTo(outer * 0.55, -depth * 0.5 - lift * 1.4, outer, -depth * 0.4);
      ctx.lineTo(outer, depth * 0.4 + lift * 0.2);
      ctx.quadraticCurveTo(outer * 0.55, depth * 0.5, inner, depth * 0.42 + lift);
      ctx.closePath();
      const page = ctx.createLinearGradient(inner, 0, outer, 0);
      page.addColorStop(0, rgba("#8d7752", 0.85));
      page.addColorStop(0.12, rgba(palette.paper, 0.98));
      page.addColorStop(1, rgba(palette.paperEdge, 0.95));
      ctx.fillStyle = page;
      ctx.fill();
      // Cover peeking under the page.
      ctx.strokeStyle = rgba(palette.coverEdge, 0.9);
      ctx.lineWidth = Math.max(1.5, depth * 0.03);
      ctx.stroke();
      // Type lines.
      ctx.strokeStyle = rgba("#3a2f24", 0.16);
      ctx.lineWidth = 1;
      for (let i = 1; i < 9; i += 1) {
        const y = -depth * 0.3 + (depth * 0.66 * i) / 9;
        const from = inner + side * spread * 0.12;
        const to = outer - side * spread * 0.1;
        ctx.beginPath();
        ctx.moveTo(from, y + lift * 0.3);
        ctx.lineTo(to, y - lift * 0.1);
        ctx.stroke();
      }
    }

    // Gutter.
    const gutter = ctx.createLinearGradient(-spread * 0.08, 0, spread * 0.08, 0);
    gutter.addColorStop(0, "rgba(32, 24, 16, 0)");
    gutter.addColorStop(0.5, "rgba(32, 24, 16, 0.55)");
    gutter.addColorStop(1, "rgba(32, 24, 16, 0)");
    ctx.fillStyle = gutter;
    ctx.fillRect(-spread * 0.08, -depth * 0.5, spread * 0.16, depth);

    // Rising motes.
    ctx.globalCompositeOperation = "lighter";
    for (const mote of motes) {
      const y = ((mote.y - state.time * mote.s * (0.06 + glow * 0.16)) % 1 + 1) % 1;
      const px = cx + (mote.x - 0.5) * spread * 1.15;
      const py = cy + depth * 0.3 - y * depth * 1.5;
      ctx.fillStyle = rgba(palette.ember, (0.16 + glow * 0.4) * (1 - y));
      ctx.beginPath();
      ctx.arc(px, py, mote.r * (1 + glow * 0.5), 0, TAU);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.restore();
  }

  function loop(now) {
    if (!state.running) return;
    const dt = Math.min(0.05, (now - (state.last || now)) / 1000);
    state.last = now;
    state.time += dt;
    state.glow += ((state.lit ? 1 : 0) - state.glow) * 0.06;
    draw();
    state.raf = requestAnimationFrame(loop);
  }

  function anchorPoint(index) {
    const box = fitBox();
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const layout = [
      [-0.42, -0.06],
      [-0.16, 0.04],
      [0.06, -0.02],
      [0.34, 0.05],
      [0.46, 0.16],
      [-0.3, 0.2],
      [0.14, 0.22],
      [0.4, 0.24],
    ];
    const p = layout[index % layout.length];
    return { x: cx + p[0] * box.w * 0.9, y: cy + p[1] * box.h * 0.9 };
  }

  return {
    canvas,
    setFrame(frame) {
      state.frame = frame;
      draw();
    },
    resize(w, h, frame = null) {
      state.w = Math.max(1, w);
      state.h = Math.max(1, h);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(state.w * dpr);
      canvas.height = Math.round(state.h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (frame) state.frame = frame;
      draw();
    },
    aim(nx) {
      state.spin = state.spin * 0.85 + nx * 0.03;
    },
    drag(dx) {
      state.spin += dx * 0.004;
    },
    setLit(value) {
      state.lit = Boolean(value);
      if (reduced) {
        state.glow = state.lit ? 1 : 0;
        draw();
      }
    },
    burst() {
      state.time += 0.2;
    },
    settle() {
      state.spin = 0;
    },
    anchorPoint,
    project: null,
    sample() {
      return { engine: "canvas", lit: Number(state.glow.toFixed(3)), painted: 1 };
    },
    start() {
      if (state.running) return;
      state.running = true;
      state.last = 0;
      if (reduced) {
        draw();
        return;
      }
      state.raf = requestAnimationFrame(loop);
    },
    stop() {
      state.running = false;
      if (state.raf) cancelAnimationFrame(state.raf);
      state.raf = 0;
    },
    destroy() {
      this.stop();
    },
  };
}

// ── facade ─────────────────────────────────────────────────────────────────
let threePromise = null;
function loadThree() {
  if (!threePromise) threePromise = import("./vendor/three.module.min.js");
  return threePromise;
}

export function createBookRenderer(canvas, options = {}) {
  let engine = null;
  let engineName = "pending";
  let size = { w: 1, h: 1, frame: null };
  let destroyed = false;
  let started = false;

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
        engine = createWebglEngine(THREE, canvas, options);
        engineName = "webgl";
        engine.resize(size.w, size.h, size.frame);
        if (started) engine.start();
      } catch (error) {
        console.warn("book: WebGL unavailable, using the canvas engine", error);
        fallback();
      }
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
    gutterPoint() {
      if (engine?.project) return engine.project(0, 0.5, 0.1);
      return api.anchorPoint(2);
    },
    anchorPoint(index) {
      if (engine?.anchorPoint) return engine.anchorPoint(index);
      return { x: size.w / 2, y: size.h / 2 };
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
