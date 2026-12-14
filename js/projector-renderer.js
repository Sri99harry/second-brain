// The Cinema portal's projector: a compact, shaded 35mm machine drawn on a
// bounded canvas (340 × 300 CSS px, never full-screen). Dark-steel body, ice
// highlights, twin perforated reels and a dark film strip between them; the
// ignition lights the lens and casts a soft cone to the right. Colours read
// from the CSS custom properties so canvas and UI re-theme together.

const TAU = Math.PI * 2;

// Fixed stage size the drawing assumes; the canvas is exactly this big.
export const STAGE_W = 340;
export const STAGE_H = 300;

export function projectorPalette(root = typeof document !== "undefined" ? document.documentElement : null) {
  if (!root || typeof getComputedStyle !== "function") {
    return {
      bg1: "#05070b",
      steel: "#141A24",
      steelLight: "#263244",
      silver: "#8FA4BE",
      ivory: "#E8EEF5",
      cyan: "#67b7d1",
      violet: "#8b7ec8",
    };
  }
  const css = getComputedStyle(root);
  const read = (name, fallback) => (css.getPropertyValue(name) || "").trim() || fallback;
  return {
    bg1: read("--brain-bg-1", "#05070b"),
    steel: read("--portal-steel", "#141A24"),
    steelLight: read("--portal-steel-light", "#263244"),
    silver: read("--portal-silver", "#8FA4BE"),
    ivory: read("--brain-ivory", "#E8EEF5"),
    cyan: read("--brain-cyan", "#67b7d1"),
    violet: read("--brain-violet", "#8b7ec8"),
  };
}

export function createProjector(canvas, options = {}) {
  const ctx = canvas.getContext("2d", { alpha: true });
  const palette = options.palette || projectorPalette();
  const reduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const state = {
    w: STAGE_W,
    h: STAGE_H,
    dpr: 1,
    lit: 0,
    litTarget: 0,
    reelAngle: 0,
    running: false,
    raf: 0,
    destroyed: false,
    t: 0,
    motes: Array.from({ length: reduced ? 0 : 26 }, () => ({
      t: Math.random(),
      y: Math.random(),
      speed: 0.015 + Math.random() * 0.05,
      sway: 0.4 + Math.random() * 0.6,
      phase: Math.random() * TAU,
      r: 0.6 + Math.random() * 1.1,
    })),
  };

  function resize() {
    if (state.destroyed) return;
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(STAGE_W * state.dpr);
    canvas.height = Math.round(STAGE_H * state.dpr);
  }

  // ── drawing helpers ──────────────────────────────────────────────────────
  const hexA = (hex, a) => {
    const v = hex.replace("#", "");
    const n = parseInt(v.length === 3 ? v.split("").map((c) => c + c).join("") : v, 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  };

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function metalFill(x, y, w, h, r, vertical = false) {
    const g = ctx.createLinearGradient(x, y, vertical ? x : x + w, vertical ? y + h : y);
    g.addColorStop(0, palette.steelLight);
    g.addColorStop(0.45, palette.steel);
    g.addColorStop(0.55, palette.steel);
    g.addColorStop(1, palette.steelLight);
    roundRect(x, y, w, h, r);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = hexA(palette.silver, 0.35);
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // One reel: rim, hub and circular cutouts, rotating around its own centre.
  function drawReel(cx, cy, r, angle) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    // rim
    const rim = ctx.createLinearGradient(-r, -r, r, r);
    rim.addColorStop(0, palette.silver);
    rim.addColorStop(0.5, palette.steelLight);
    rim.addColorStop(1, palette.steel);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.fillStyle = rim;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, r - 3, 0, TAU);
    ctx.strokeStyle = hexA(palette.ivory, 0.25);
    ctx.lineWidth = 1;
    ctx.stroke();
    // film band between rim and hub
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.62, 0, TAU);
    ctx.fillStyle = hexA(palette.bg1, 0.85);
    ctx.fill();
    // three arc windows (the circular cutouts)
    ctx.fillStyle = hexA(palette.bg1, 0.92);
    for (let i = 0; i < 3; i += 1) {
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, (i / 3) * TAU + 0.28, (i / 3) * TAU + TAU / 3 - 0.28);
      ctx.arc(0, 0, r * 0.66, ((i / 3) * TAU + TAU / 3 - 0.28), (i / 3) * TAU + 0.28, true);
      ctx.closePath();
      ctx.fill();
    }
    // hub
    const hub = ctx.createLinearGradient(-r * 0.3, -r * 0.3, r * 0.3, r * 0.3);
    hub.addColorStop(0, palette.silver);
    hub.addColorStop(1, palette.steelLight);
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.28, 0, TAU);
    ctx.fillStyle = hub;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.09, 0, TAU);
    ctx.fillStyle = hexA(palette.ivory, 0.8);
    ctx.fill();
    ctx.restore();
  }

  // Perforations along the film strip.
  function drawFilmStrip(points, halfWidth) {
    const path = new Path2D();
    path.moveTo(points[0][0], points[0][1]);
    for (const [x, y] of points.slice(1)) path.lineTo(x, y);
    // dark strip
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = hexA(palette.bg1, 0.95);
    ctx.lineWidth = halfWidth * 2;
    ctx.stroke(path);
    ctx.strokeStyle = hexA(palette.silver, 0.4);
    ctx.lineWidth = 1;
    ctx.stroke(path);
    // perforation dots along the top and bottom edges
    let length = 0;
    for (let i = 1; i < points.length; i += 1) {
      const [x0, y0] = points[i - 1];
      const [x1, y1] = points[i];
      length += Math.hypot(x1 - x0, y1 - y0);
    }
    ctx.fillStyle = hexA(palette.silver, 0.75);
    let walked = 6;
    for (let i = 1; i < points.length; i += 1) {
      const [x0, y0] = points[i - 1];
      const [x1, y1] = points[i];
      const seg = Math.hypot(x1 - x0, y1 - y0);
      const ux = (x1 - x0) / seg;
      const uy = (y1 - y0) / seg;
      while (walked <= seg) {
        const px = x0 + ux * walked;
        const py = y0 + uy * walked;
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(px - uy * side * (halfWidth - 2.4), py + ux * side * (halfWidth - 2.4), 1.1, 0, TAU);
          ctx.fill();
        }
        walked += 8;
      }
      walked -= seg;
    }
    ctx.restore();
  }

  function drawFrame() {
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.clearRect(0, 0, STAGE_W, STAGE_H);
    const lit = state.lit;
    const breathe = 0.5 + 0.5 * Math.sin(state.t * 0.8);

    // Geometry (stage 340 × 300): reels top-left, body below, lens to the right.
    const REEL_A = { x: 96, y: 86, r: 62 };
    const REEL_B = { x: 214, y: 66, r: 46 };
    const BODY = { x: 34, y: 138, w: 190, h: 92 };
    const LENS = { x: BODY.x + BODY.w, y: BODY.y + 34, w: 96, h: 30 };

    // ── volumetric beam (behind the machine, to the right) ──
    if (lit > 0.01) {
      const bx = LENS.x + LENS.w - 6;
      const by = LENS.y + LENS.h / 2;
      const reach = 460 * lit;
      const halfAngle = 0.24;
      const spreadY = reach * halfAngle;
      const g = ctx.createLinearGradient(bx, by, bx + reach, by);
      g.addColorStop(0, hexA(palette.ivory, 0.5 * lit));
      g.addColorStop(0.35, hexA(palette.cyan, 0.22 * lit));
      g.addColorStop(1, hexA(palette.cyan, 0));
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(bx, by - 6);
      ctx.lineTo(bx + reach, by - spreadY - 6);
      ctx.quadraticCurveTo(bx + reach + 14, by, bx + reach, by + spreadY + 6);
      ctx.lineTo(bx, by + 6);
      ctx.closePath();
      ctx.fillStyle = g;
      ctx.fill();
      // dust motes drifting inside the cone
      for (const m of state.motes) {
        m.t += m.speed / 60;
        if (m.t > 1) m.t = 0;
        const mx = bx + m.t * reach * 0.98;
        const my = by + Math.sin(m.phase + state.t * 0.6) * spreadY * m.t * m.sway;
        ctx.globalAlpha = 0.5 * lit * (0.4 + 0.6 * Math.sin(state.t * 2 + m.phase)) * (1 - m.t * 0.6);
        ctx.fillStyle = palette.ivory;
        ctx.beginPath();
        ctx.arc(mx, my, m.r, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    }

    // ── film strip: A rim → guide → B rim → gate (drawn before the reels so
    // the strip reads as threaded under them) ──
    drawFilmStrip(
      [
        [REEL_A.x, REEL_A.y - REEL_A.r + 10],
        [REEL_A.x - 20, 122],
        [REEL_B.x - REEL_B.r - 8, REEL_B.y + 30],
        [REEL_B.x, REEL_B.y + REEL_B.r - 6],
        [168, BODY.y + 12],
        [150, BODY.y + 62],
        [LENS.x + 6, LENS.y + LENS.h / 2],
      ],
      7,
    );

    // ── body ──
    metalFill(BODY.x, BODY.y, BODY.w, BODY.h, 12);
    // gear housing on the body
    metalFill(BODY.x + 18, BODY.y + 18, 64, 56, 8, true);
    ctx.fillStyle = hexA(palette.silver, 0.5);
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * TAU + state.reelAngle * 0.6;
      ctx.beginPath();
      ctx.arc(BODY.x + 50 + Math.cos(a) * 20, BODY.y + 46 + Math.sin(a) * 20, 4, 0, TAU);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(BODY.x + 50, BODY.y + 46, 7, 0, TAU);
    ctx.fillStyle = palette.silver;
    ctx.fill();
    // vents on the body
    ctx.strokeStyle = hexA(palette.silver, 0.3);
    ctx.lineWidth = 3;
    for (let i = 0; i < 4; i += 1) {
      ctx.beginPath();
      ctx.moveTo(BODY.x + 100 + i * 12, BODY.y + 22);
      ctx.lineTo(BODY.x + 100 + i * 12, BODY.y + 70);
      ctx.stroke();
    }
    // feet
    ctx.fillStyle = hexA(palette.silver, 0.55);
    ctx.fillRect(BODY.x + 14, BODY.y + BODY.h, 12, 8);
    ctx.fillRect(BODY.x + BODY.w - 26, BODY.y + BODY.h, 12, 8);

    // ── lens barrel ──
    metalFill(LENS.x - 4, LENS.y - 4, LENS.w + 8, LENS.h + 8, 8);
    // glass: dark when dormant, glowing core when lit
    const glass = ctx.createRadialGradient(LENS.x + LENS.w - 4, LENS.y + LENS.h / 2, 1, LENS.x + LENS.w - 4, LENS.y + LENS.h / 2, 16);
    glass.addColorStop(0, hexA(palette.ivory, 0.95));
    glass.addColorStop(0.4, hexA(palette.cyan, 0.35 + 0.55 * lit));
    glass.addColorStop(1, hexA(palette.steelLight, 0.9));
    ctx.beginPath();
    ctx.arc(LENS.x + LENS.w - 10, LENS.y + LENS.h / 2, 11, 0, TAU);
    ctx.fillStyle = glass;
    ctx.fill();
    ctx.strokeStyle = hexA(palette.silver, 0.5);
    ctx.stroke();
    // lens rings
    ctx.strokeStyle = hexA(palette.silver, 0.35);
    ctx.lineWidth = 2;
    for (const rx of [LENS.x + 14, LENS.x + 34, LENS.x + 54]) {
      ctx.beginPath();
      ctx.moveTo(rx, LENS.y - 2);
      ctx.lineTo(rx, LENS.y + LENS.h + 2);
      ctx.stroke();
    }
    // bloom halo when lit
    if (lit > 0.01) {
      const halo = ctx.createRadialGradient(LENS.x + LENS.w - 10, LENS.y + LENS.h / 2, 0, LENS.x + LENS.w - 10, LENS.y + LENS.h / 2, 34 + 8 * breathe);
      halo.addColorStop(0, hexA(palette.ivory, 0.5 * lit));
      halo.addColorStop(1, hexA(palette.ivory, 0));
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(LENS.x + LENS.w - 10, LENS.y + LENS.h / 2, 34 + 8 * breathe, 0, TAU);
      ctx.fill();
    }

    // ── reels (drawn last so they sit over the strip ends) ──
    drawReel(REEL_A.x, REEL_A.y, REEL_A.r, state.reelAngle);
    drawReel(REEL_B.x, REEL_B.y, REEL_B.r, state.reelAngle * 1.35);
  }

  function tick() {
    if (!state.running || state.destroyed) return;
    state.t += 1 / 60;
    state.lit += (state.litTarget - state.lit) * (state.litTarget > state.lit ? 0.06 : 0.09);
    state.reelAngle += 0.012 + state.lit * 0.11;
    drawFrame();
    state.raf = requestAnimationFrame(tick);
  }

  function start() {
    if (state.running || state.destroyed) return;
    state.running = true;
    resize();
    state.raf = requestAnimationFrame(tick);
  }

  function ignite() {
    state.litTarget = 1;
    if (reduced) {
      state.lit = 1;
      drawFrame();
    }
  }

  function extinguish() {
    state.litTarget = 0;
    if (reduced) {
      state.lit = 0;
      drawFrame();
    }
  }

  function destroy() {
    state.destroyed = true;
    state.running = false;
    if (state.raf) cancelAnimationFrame(state.raf);
  }

  resize();
  if (reduced) drawFrame();

  return {
    palette,
    reduced,
    state,
    resize,
    start,
    ignite,
    extinguish,
    destroy,
  };
}
