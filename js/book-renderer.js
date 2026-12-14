// ── the open book: one WebGL tome behind the Books portal ──────────────────
// The Cinema room renders a 35mm projector; this room renders the object the
// library is actually made of — a hardcover book lying open, its gutter warm
// with reading light, dust lifting off the pages. The facade below mirrors
// createProjectorRenderer's (canvas, engine, resize, aim, drag, setLit, burst,
// settle, anchorPoint, sample, start, stop, destroy) so js/portal-stage.js can
// drive either room without knowing which object it is turning.
//
// Two engines, one API: WebGL when the machine has it, a 2D open-book cast when
// it does not, so the portal still renders something honest and the browser
// checks still have a picture to measure.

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
// Read from the tokens so the book cannot drift from the obsidian/ice system.
// `ember` is the one warm value in the app: reading light on paper.
const BOOK_DEFAULTS = {
  paper: "#efe3cb",
  paperEdge: "#d8c8a6",
  cover: "#251a2b",
  coverEdge: "#3a2b42",
  ember: "#e9b884",
  ice: "#c9dced",
  ink: "#151118",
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
    ember: read("--portal-gold", BOOK_DEFAULTS.ember),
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
  const palette = { ...BOOK_DEFAULTS, ...(options.palette ?? {}) };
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

  // ── paper texture: warm cream, faint ruled lines, a shadow near the gutter ──
  function paperTexture(warm) {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 384;
    const ctx = c.getContext("2d");
    const base = ctx.createLinearGradient(0, 0, c.width, 0);
    base.addColorStop(0, warm ? "#f4e8cf" : "#e9dcc3");
    base.addColorStop(0.72, "#eee1c8");
    base.addColorStop(1, "#d9c9a9");
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, c.width, c.height);
    // Ruled lines of type: quiet, uneven, never a comb.
    for (let y = 26; y < c.height - 18; y += 9) {
      const w = 0.62 + random() * 0.3;
      ctx.fillStyle = rgba("#3a2f24", 0.1 + random() * 0.08);
      ctx.fillRect(20 + random() * 6, y, (c.width - 52) * w, 1);
    }
    // Gutter shadow, bottom of the page.
    const shade = ctx.createLinearGradient(0, 0, 0, c.height);
    shade.addColorStop(0, "rgba(53, 39, 24, 0)");
    shade.addColorStop(1, "rgba(53, 39, 24, 0.16)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, c.width, c.height);
    const texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  function glowTexture() {
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext("2d");
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "rgba(255, 233, 199, 1)");
    g.addColorStop(0.35, "rgba(233, 184, 132, 0.55)");
    g.addColorStop(1, "rgba(233, 184, 132, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    const texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  // ── the book ──────────────────────────────────────────────────────────────
  const book = new THREE.Group();
  book.rotation.order = "YXZ";
  scene.add(book);

  const coverMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(palette.cover),
    metalness: 0.18,
    roughness: 0.66,
  });
  const coverEdgeMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(palette.coverEdge),
    metalness: 0.3,
    roughness: 0.48,
  });

  for (const side of [-1, 1]) {
    // Board: the hard cover the pages sit on.
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.94, 0.1, 3.32), coverMat);
    board.position.set(side * 1.52, 0, 0);
    book.add(board);

    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.12, 3.34), coverEdgeMat);
    edge.position.set(side * 2.96, 0.01, 0);
    book.add(edge);

    // Page block: the stacked leaves behind the open sheet.
    const blockMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(palette.paperEdge),
      metalness: 0.05,
      roughness: 0.92,
    });
    const block = new THREE.Mesh(new THREE.BoxGeometry(2.9, 0.3, 3.24), blockMat);
    block.position.set(side * 1.5, 0.16, 0);
    book.add(block);
  }

  // Open sheets. Each sheet is a plane lifted into a shallow arch toward the
  // gutter, so the light has a curve to catch instead of a flat page.
  function sheetGeometry(side) {
    const geo = new THREE.PlaneGeometry(2.86, 3.18, 28, 14);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const toSpine = Math.max(0, 1 - Math.abs(x + side * 1.44) / 1.5);
      const arch = 0.16 * toSpine * toSpine;
      const swoop = 0.05 * (1 - Math.abs(z) / 1.62);
      pos.setY(i, 0.32 + arch + swoop);
      // Vertical curl at the outer edge of the page.
      pos.setX(i, x + side * 0.02 * Math.max(0, 1 - Math.abs(z) / 1.4));
    }
    geo.computeVertexNormals();
    return geo;
  }

  const paperMaps = [paperTexture(false), paperTexture(true)];
  const sheetMats = [];
  for (const side of [0, 1]) {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(palette.paper),
      map: paperMaps[side],
      metalness: 0.02,
      roughness: 0.88,
      emissive: new THREE.Color(palette.ember),
      emissiveIntensity: 0.04,
    });
    sheetMats.push(mat);
    const sheet = new THREE.Mesh(sheetGeometry(side === 0 ? -1 : 1), mat);
    sheet.position.set(side === 0 ? -1.44 : 1.44, 0, 0);
    book.add(sheet);
  }

  // Gutter: the dark seam where the two halves meet.
  const gutterMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color("#2b2118"),
    metalness: 0.1,
    roughness: 0.95,
  });
  const gutter = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 3.2), gutterMat);
  gutter.position.set(0, 0.36, 0);
  book.add(gutter);

  // A ribbon marker falling out of the gutter: the one flourish that says book.
  const ribbonMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(palette.ember),
    metalness: 0.1,
    roughness: 0.72,
    emissive: new THREE.Color(palette.ember),
    emissiveIntensity: 0.18,
  });
  const ribbonGeo = new THREE.PlaneGeometry(0.16, 1.5, 1, 10);
  ribbonGeo.rotateX(-Math.PI / 2);
  const ribbon = new THREE.Mesh(ribbonGeo, ribbonMat);
  ribbon.position.set(0.12, 0.34, 1.2);
  ribbon.rotation.z = 0.06;
  book.add(ribbon);

  // ── light ─────────────────────────────────────────────────────────────────
  const hemi = new THREE.HemisphereLight(new THREE.Color(palette.ice), new THREE.Color("#0a0d12"), 0.7);
  scene.add(hemi);

  const rim = new THREE.DirectionalLight(new THREE.Color(palette.ice), 1.5);
  rim.position.set(-4.2, 3.6, -4.6);
  scene.add(rim);

  const key = new THREE.DirectionalLight(new THREE.Color("#fff3df"), 0.55);
  key.position.set(2.6, 5.2, 3.4);
  scene.add(key);

  const lamp = new THREE.PointLight(new THREE.Color(palette.ember), 4.2, 9, 2);
  lamp.position.set(0, 1.85, 0.25);
  scene.add(lamp);

  const halo = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture(),
      color: new THREE.Color(palette.ember),
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  halo.scale.set(2.4, 2.4, 1);
  halo.position.set(0, 0.72, 0);
  book.add(halo);

  // Reading light: a soft additive cone standing on the spread, so the glow has
  // volume instead of being a flat sprite.
  const coneGeo = new THREE.ConeGeometry(1.55, 2.0, 32, 1, true);
  const conePos = coneGeo.attributes.position;
  const coneColors = [];
  for (let i = 0; i < conePos.count; i += 1) {
    const y = conePos.getY(i);
    // Bright at the base where the light lands on the pages, fading to black
    // at the top: additive blending turns black into transparency.
    const t = Math.max(0, Math.min(1, (y + 1) / 2));
    const c = new THREE.Color(palette.ember);
    coneColors.push(c.r * (0.25 + 0.75 * t), c.g * (0.25 + 0.75 * t), c.b * (0.25 + 0.75 * t));
  }
  coneGeo.setAttribute("color", new THREE.Float32BufferAttribute(coneColors, 3));
  const coneMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(palette.ember),
    vertexColors: true,
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const cone = new THREE.Mesh(coneGeo, coneMat);
  cone.position.set(0, 1.42, 0.2);
  book.add(cone);

  // ── dust motes: ~180 points rising off the open pages ─────────────────────
  const MOTE_COUNT = 180;
  const moteGeo = new THREE.BufferGeometry();
  const motePos = new Float32Array(MOTE_COUNT * 3);
  state.motePhase = new Float32Array(MOTE_COUNT);
  state.moteSpeed = new Float32Array(MOTE_COUNT);
  for (let i = 0; i < MOTE_COUNT; i += 1) {
    motePos[i * 3] = (random() - 0.5) * 5.8;
    motePos[i * 3 + 1] = random() * 3.1;
    motePos[i * 3 + 2] = (random() - 0.5) * 3.4;
    state.motePhase[i] = random() * TAU;
    state.moteSpeed[i] = 0.22 + random() * 0.5;
  }
  moteGeo.setAttribute("position", new THREE.BufferAttribute(motePos, 3));
  const moteMat = new THREE.PointsMaterial({
    color: new THREE.Color(palette.ember),
    size: 0.036,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.6,
    map: glowTexture(),
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const motes = new THREE.Points(moteGeo, moteMat);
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

    // Glow arrives with ignition and settles back on Escape; both the lamp and
    // the paper follow it so the pages are never bright without light on them.
    state.glow += ((state.lit ? 1 : 0) - state.glow) * 0.06;
    const glow = state.glow;
    lamp.intensity = 3.4 + glow * 5.2;
    halo.material.opacity = 0.16 + glow * 0.32;
    halo.scale.setScalar(2.2 + glow * 0.9);
    coneMat.opacity = 0.24 + glow * 0.42;
    cone.scale.set(0.94 + glow * 0.1, 0.94 + glow * 0.12, 0.94 + glow * 0.1);
    for (const mat of sheetMats) mat.emissiveIntensity = 0.04 + glow * 0.1;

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
    draw();
    state.raf = requestAnimationFrame(loop);
  }

  function sample() {
    try {
      // Paint first: without preserveDrawingBuffer the last frame is already
      // presented, so a readPixels outside the draw call comes back empty.
      draw();
      const gl = renderer.getContext();
      const w = 96;
      const h = 96;
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(
        Math.max(0, Math.floor((state.width - w) / 2)),
        Math.max(0, Math.floor((state.height - h) / 2)),
        w,
        h,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        px,
      );
      let painted = 0;
      let warm = 0;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] > 8) {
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
    paperMaps.forEach((map) => map.dispose());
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
