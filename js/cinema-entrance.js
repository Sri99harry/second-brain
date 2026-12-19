// The approved Cinema entrance from cinema-projector-v3-2.html, mounted inside
// the app's own Cinema view. Scene geometry, studio lighting, palette, card
// order/artwork, beam settings and layout geometry are kept from that prototype.
// Category cards open the app's existing hash routes (or, where no view exists
// yet, a dialog that links to an existing view); nothing is stored here.

export const CINEMA_ENTRANCE_CATEGORIES = [
  { name: "Formats", palette: "Midnight Blue", color: "#294B70", slug: "formats", image: "assets/cinema-v3-2/formats.png", route: "#/cinema/formats" },
  { name: "Genres", palette: "Crimson", color: "#9E343D", slug: "genres", image: "assets/cinema-v3-2/genres.png", route: "#/cinema/genres" },
  { name: "Languages", palette: "Emerald", color: "#28765D", slug: "languages", image: "assets/cinema-v3-2/languages.png", route: "#/cinema/languages" },
  { name: "World Cinema", palette: "Bronze", color: "#A67848", slug: "world-cinema", image: "assets/cinema-v3-2/world-cinema.png", route: "#/cinema/world-cinema" },
  { name: "Actors' World", palette: "Burgundy", color: "#792D49", slug: "actors-world", image: "assets/cinema-v3-2/actors-world.png", route: "#/cinema/actors" },
  { name: "Directors' World", palette: "Steel Blue", color: "#607D96", slug: "directors-world", image: "assets/cinema-v3-2/directors-world.png", route: "#/cinema/directors" },
  { name: "Writers' World", palette: "Amber", color: "#C18A36", slug: "writers-world", image: "assets/cinema-v3-2/writers-world.png", route: "#/cinema/writers" },
  { name: "Characters' World", palette: "Violet", color: "#7351A0", slug: "characters-world", image: "assets/cinema-v3-2/characters-world.png", route: "#/cinema/characters-world" },
  { name: "Best of Cinema", palette: "Royal Gold", color: "#D4AF37", slug: "best-of-cinema", image: "assets/cinema-v3-2/best-of-cinema.png", route: "#/cinema/best-of-cinema", note: "Opens Best of Cinema, ranked by the 75-point rating engine." },
  { name: "The Art of Cinema", palette: "Teal", color: "#258D91", slug: "the-art-of-cinema", image: "assets/cinema-v3-2/the-art-of-cinema.png", route: "#/cinema/art", note: "Opens your personal filmmaking reference library." },
  { name: "Adaptations", palette: "Sepia", color: "#94745C", slug: "adaptations", image: "assets/cinema-v3-2/adaptations.png", route: "#/cinema/adaptations" },
  { name: "Analytics", palette: "Indigo", color: "#5055A0", slug: "analytics", image: "assets/cinema-v3-2/analytics.png", route: "#/cinema/analytics", note: "Opens Cinema Analytics from your ratings and viewing history." },
];

const MARKUP = `
  <div class="ce">
    <canvas class="ce-stage"></canvas>
    <canvas class="ce-fx" aria-hidden="true"></canvas>
    <header class="ce-head">
      <div class="ce-brand">
        <svg viewBox="0 0 30 30" aria-hidden="true"><rect x="2" y="4" width="26" height="22" rx="4"/><path d="M8 4v22M22 4v22M2 11h6m14 0h6M2 19h6m14 0h6"/><path fill="currentColor" stroke="none" d="M12 10l7 5-7 5z"/></svg>
        CINEMA
      </div>
      <div class="ce-layouts" role="group" aria-label="Poster layout">
        <button type="button" data-cols="4" aria-pressed="true" aria-label="4 columns by 3 rows">4 × 3</button>
        <button type="button" data-cols="6" aria-pressed="false" aria-label="6 columns by 2 rows">6 × 2</button>
      </div>
      <button type="button" class="ce-controls" aria-expanded="false" aria-controls="ce-panel">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 6h3m4 0h9M2 14h9m4 0h3"/><circle cx="7" cy="6" r="2"/><circle cx="13" cy="14" r="2"/></svg>
        Controls
      </button>
    </header>
    <nav class="ce-collection" aria-label="Cinema categories" inert></nav>
    <dialog class="ce-detail" aria-labelledby="ce-title">
      <div class="art"></div>
      <button type="button" class="ce-back">← Back to Cinema</button>
      <figure>
        <div class="art"></div>
        <h1 id="ce-title"></h1>
        <p class="ce-note"></p>
        <a class="ce-browse" href="#/cinema/all">Browse all titles</a>
      </figure>
    </dialog>
    <footer class="ce-foot">
      <button type="button" class="ce-play">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path/></svg>
        <span></span>
      </button>
    </footer>
    <aside hidden class="ce-panel" id="ce-panel">
      <label>Beam color <output class="ce-tone"></output></label>
      <div class="ce-colors"></div>
      <div class="ce-ranges"></div>
      <button type="button" class="ce-reset">Reset defaults</button>
    </aside>
  </div>`;

function artwork(el, item) {
  el.style.setProperty("--category-color", item.color);
  for (const art of el.querySelectorAll(".art")) art.style.backgroundImage = 'url("' + item.image + '")';
}

// Projection state kept between mounts: opening a category tears the canvas
// down, and returning to the entrance must bring back the lit projector with
// its layout and control settings instead of the idle machine. The snapshot is
// cleared when Cinema is left entirely (stop() without keepState).
let savedState = null;

export function captureEntranceState(opt, columns, active) {
  return { opt: { ...opt }, columns, active };
}

export function storeEntranceState(keep, state) {
  savedState = keep && state ? state : null;
  return savedState;
}

export function readEntranceState() {
  return savedState;
}

export function clearEntranceState() {
  savedState = null;
}

export function mountCinemaEntrance(host) {
  host.classList.add("cinema-entrance");
  host.innerHTML = MARKUP;
  const root = host.querySelector(".ce");
  const $ = (selector) => root.querySelector(selector);
  const gallery = $(".ce-collection");
  const detail = $(".ce-detail");
  const note = $(".ce-note");
  const browse = $(".ce-browse");

  for (const item of CINEMA_ENTRANCE_CATEGORIES) {
    const tile = document.createElement("div");
    tile.className = "tile";
    if (item.route) {
      tile.innerHTML =
        '<a class="poster" href="' + item.route + '"><span class="art"></span><b>' + item.name + "</b></a>";
    } else {
      tile.innerHTML =
        '<button type="button" class="poster" aria-haspopup="dialog"><span class="art"></span><b>' +
        item.name +
        "</b></button>";
      tile.querySelector("button").addEventListener("click", () => openDetail(item));
    }
    artwork(tile, item);
    gallery.append(tile);
  }

  function openDetail(item) {
    artwork(detail, item);
    $("#ce-title").textContent = item.name;
    note.textContent = item.note ?? "";
    note.hidden = !item.note;
    browse.hidden = Boolean(item.route);
    detail.classList.toggle("has-note", Boolean(item.note));
    if (!detail.open) detail.showModal();
  }
  function closeDetail() {
    if (detail.open) detail.close();
  }
  $(".ce-back").addEventListener("click", closeDetail);
  detail.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeDetail();
  });

  let stopped = false;
  let teardown = () => {};
  let readLive = () => null;
  const fitHeight = () => {
    const top = host.getBoundingClientRect().top;
    host.style.height = Math.max(320, innerHeight - Math.max(0, top)) + "px";
  };
  fitHeight();

  // A restored projection must show the lit machine and cards on the first
  // paint, before the async scene import resolves: adding .show here means the
  // cascade transitions never fire, because the class is there from the start.
  const pending = readEntranceState();
  if (pending?.active) {
    gallery.inert = false;
    gallery.classList.add("show");
    $(".ce-play span").textContent = "Stop projection";
    $(".ce-play path").setAttribute("d", "M3 3h10v10H3z");
  }

  import("./vendor/three.module.min.js")
    .then((T) => {
      if (!stopped) teardown = startScene(T, host, (reader) => { readLive = reader; });
    })
    .catch(() => {
      gallery.inert = false;
      $(".ce-play").hidden = true;
    });

  return {
    stop(options = {}) {
      storeEntranceState(Boolean(options.keepState), readLive());
      stopped = true;
      teardown();
      closeDetail();
      host.classList.remove("cinema-entrance");
      host.style.height = "";
      host.innerHTML = "";
    },
  };
}

function startScene(T, host, register) {
  const root = host.querySelector(".ce");
  const $ = (selector) => root.querySelector(selector);
  const canvas = $(".ce-fx");
  const ctx = canvas.getContext("2d");
  const tau = Math.PI * 2;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const palette = { Amber: "#ffb45d", White: "#fff9ef", Blue: "#77b6ff", Teal: "#61edcf", Violet: "#bb91ff" };
  const config = [
    ["power", "Beam intensity", 0, 160, 90, "%"],
    ["spread", "Beam spread", 5, 42, 21, "°"],
    ["rpm", "Reel speed", 0, 100, 32, " rpm"],
    ["size", "Projector scale", 55, 125, 100, "%"],
    ["ambient", "Ambient light", 15, 160, 88, "%"],
    ["dust", "Dust intensity", 0, 200, 78, "%"],
    ["duration", "Transition duration", 0.3, 4, 1.7, " s"],
  ];
  const opt = {};
  let active = false;
  let phase = 0;
  let angle = 0;
  let time = 0;
  let last = 0;
  let W;
  let H;
  let D;
  let X;
  let Y;
  let S;

  for (const [k, name, min, max, val, unit] of config) {
    $(".ce-ranges").insertAdjacentHTML(
      "beforeend",
      '<label for="ce-' +
        k +
        '">' +
        name +
        '<output></output></label><input type="range" id="ce-' +
        k +
        '" min="' +
        min +
        '" max="' +
        max +
        '" step="' +
        (k === "duration" ? 0.1 : 1) +
        '">',
    );
    const el = $("#ce-" + k);
    el.addEventListener("input", () => {
      opt[k] = +el.value;
      el.previousElementSibling.lastElementChild.value = el.value + unit;
    });
  }
  for (const [name, color] of Object.entries(palette)) {
    const b = document.createElement("button");
    b.type = "button";
    b.title = name;
    b.setAttribute("aria-label", name);
    b.style.background = color;
    b.addEventListener("click", () => {
      opt.color = color;
      $(".ce-tone").value = name;
      for (const item of $(".ce-colors").children) item.setAttribute("aria-pressed", String(item === b));
    });
    $(".ce-colors").append(b);
  }
  $(".ce-reset").addEventListener("click", () => {
    for (const [k, , , , val] of config) {
      const el = $("#ce-" + k);
      el.value = val;
      el.dispatchEvent(new Event("input"));
    }
    $(".ce-colors button").click();
  });
  $(".ce-reset").click();
  const controls = $(".ce-controls");
  const panel = $(".ce-panel");
  controls.addEventListener("click", () => {
    const open = panel.hidden;
    panel.hidden = !open;
    controls.setAttribute("aria-expanded", String(open));
  });

  // Shared category themes. Replace any image independently in assets/cinema-v3-2/
  const categories = CINEMA_ENTRANCE_CATEGORIES;
  const gallery = $(".ce-collection");
  const detail = $(".ce-detail");
  let columns = 4;
  let shown = false;
  let layoutMix = 0;

  function arrange() {
    const portrait = (W / H < 0.84) || (W < 620 && H > 520);
    const six = columns === 6;
    const gap = Math.max(4, Math.min(18, W * (six ? 0.008 : 0.011), H * 0.016));
    const rows = 12 / columns;
    const top = H <= 480 ? 57 : Math.min(110, Math.max(74, W * 0.03 + 64));
    const bottom = H <= 480 ? 54 : Math.max(77, H * 0.05 + 73);
    const free = Math.max(100, H - top - bottom);
    const maxW = portrait ? W * 0.934 : W * (six ? 0.612 : 0.534);
    const maxH = portrait ? free * (six ? 0.53 : 0.69) : free;
    const card = Math.min((maxW - gap * (columns - 1)) / columns, (maxH - gap * (rows - 1)) / rows * 0.75);
    const height = card * rows * 4 / 3 + gap * (rows - 1);
    const width = columns * card + (columns - 1) * gap;
    const mid = portrait ? top + (free - height) * 0.80 + height / 2 : top + free / 2;
    gallery.style.setProperty("--cols", columns);
    gallery.style.setProperty("--gap", gap + "px");
    gallery.style.width = width + "px";
    gallery.style.left = (portrait ? W / 2 : W * (six ? 0.666 : 0.692)) + "px";
    gallery.style.top = mid + "px";
    gallery.toggleAttribute("data-six", six);
    gallery.style.perspective = "1100px";
    for (const [i, node] of Array.from(gallery.children).entries()) {
      node.style.setProperty("--delay", (i % columns * 68 + Math.floor(i / columns) * 105) + "ms");
    }
    return { portrait, top, room: (free - height) * 0.80, cx: portrait ? W / 2 : W * (six ? 0.666 : 0.692), cy: mid, width, height };
  }
  let composition;

  for (const btn of root.querySelectorAll(".ce-layouts button")) {
    const n = +btn.dataset.cols;
    let icon = '<svg viewBox="0 0 24 18" aria-hidden="true">';
    for (let i = 0; i < 12; i++) {
      icon +=
        '<rect x="' + i % n * 24 / n + '" y="' + (Math.floor(i / n) * 6 + (n === 6 ? 3 : 0)) +
        '" width="' + (24 / n - 1.4) + '" height="4.6" rx=".7"/>';
    }
    btn.insertAdjacentHTML("afterbegin", icon + "</svg>");
    btn.addEventListener("click", () => {
      columns = n;
      for (const other of btn.parentElement.children) other.setAttribute("aria-pressed", String(other === btn));
      composition = arrange();
    });
  }

  function reveal(next) {
    if (shown === next) return;
    shown = next;
    gallery.inert = !next;
    gallery.classList.toggle("show", next);
  }

  function toggle(on) {
    active = on;
    $(".ce-play span").textContent = on ? "Stop projection" : "Start projection";
    $(".ce-play path").setAttribute("d", on ? "M3 3h10v10H3z" : "M3 1L15 8 3 15Z");
  }
  toggle(false);
  $(".ce-play").addEventListener("click", () => toggle(!active));

  // Restore a projection that was running before a category opened it away,
  // without replaying the idle → lit animation or the card cascade.
  const saved = readEntranceState();
  if (saved) {
    for (const [k] of config) {
      if (saved.opt[k] === undefined) continue;
      const el = $("#ce-" + k);
      el.value = saved.opt[k];
      el.dispatchEvent(new Event("input"));
    }
    const tone = Object.entries(palette).find(([, color]) => color === saved.opt.color);
    const toneButton = tone && [...$(".ce-colors").children].find((b) => b.title === tone[0]);
    if (toneButton) toneButton.click();
    const layoutButton = [...root.querySelectorAll(".ce-layouts button")].find(
      (btn) => +btn.dataset.cols === saved.columns,
    );
    if (layoutButton) {
      columns = saved.columns;
      for (const btn of root.querySelectorAll(".ce-layouts button")) {
        btn.setAttribute("aria-pressed", String(btn === layoutButton));
      }
    }
    if (saved.active) {
      toggle(true);
      phase = 1;
      shown = true;
      gallery.inert = false;
      gallery.classList.add("show");
    }
  }

  const stage = $(".ce-stage");
  const scene = new T.Scene();
  const cam = new T.PerspectiveCamera(22, 1, 0.1, 60);
  cam.position.z = 20;
  cam.updateMatrixWorld();
  const gl = stage.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: true });
  const renderer = gl ? new T.WebGLRenderer({ canvas: stage, context: gl, alpha: true, antialias: true }) : null;
  stage.setAttribute("aria-label", gl ? "WebGL 2 projector" : "Software-rendered 3D projector");
  const cpu = gl ? null : stage.getContext("2d");
  stage.style.cssText = "background:transparent;inset:auto;transform-origin:0 0";
  const vec = (...p) => new T.Vector3(...p);
  function group(parent, x = 0, y = 0, z = 0) {
    const g = new T.Group();
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  }
  const sceneRoot = group(scene);
  function mesh(parent, geo, mat, x = 0, y = 0, z = 0) {
    const m = new T.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  const material = (color, metalness, roughness) => new T.MeshStandardMaterial({ color, metalness, roughness });
  const shell = material(0x3b414a, 0.68, 0.39);
  const ink = material(0x171a20, 0.6, 0.32);
  const seal = material(0x090a0d, 0.12, 0.59);
  const ti = material(0x959fae, 0.89, 0.28);
  const silver = material(0xe1e6ee, 0.95, 0.19);
  const slate = material(0x555d67, 0.83, 0.29);
  const film = material(0x221e1e, 0.28, 0.42);
  const glass = material(0x121822, 0.43, 0.11);
  const optic = material(0x302019, 0.43, 0.09);
  const letters = material(0xe3e7ef, 0.63, 0.32);
  letters.emissive.setHex(0x757d86);
  function extrude(shape, d, b, n = 8) {
    return new T.ExtrudeGeometry(shape, {
      depth: d - 2 * b,
      bevelThickness: b,
      bevelSize: b,
      bevelSegments: 3,
      curveSegments: n,
    }).translate(0, 0, b - d / 2);
  }
  function block(p, m, x, y, z, w, h, d, r, b) {
    const s = new T.Shape();
    const a = w / 2 - b;
    const k = h / 2 - b;
    const u = r - b;
    s.moveTo(a - u, k);
    s.lineTo(-a + u, k);
    s.absarc(-a + u, k - u, u, Math.PI / 2, Math.PI);
    s.absarc(-a + u, -k + u, u, Math.PI, Math.PI * 1.5);
    s.absarc(a - u, -k + u, u, Math.PI * 1.5, tau);
    s.absarc(a - u, k - u, u, 0, Math.PI / 2);
    return mesh(p, extrude(s, d, b, 5), m, x, y, z);
  }
  // Turned profiles around the local Z axis. Each pair is radius, axial position.
  function turn(p, m, profile, n = 80) {
    const g = new T.LatheGeometry(profile.map(([r, z]) => new T.Vector2(r, z)), n);
    g.rotateX(Math.PI / 2);
    return mesh(p, g, m);
  }
  function cap(p, m, r, z, d, b = 0.012) {
    return turn(p, m, [[0, z], [r - b, z], [r, z + b], [r, z + d - b], [r - b, z + d], [0, z + d]]);
  }
  function ring(p, m, r, z, b = 0.01) {
    return mesh(p, new T.TorusGeometry(r, b, 4, 72), m, 0, 0, z);
  }
  const body = group(sceneRoot, -0.39, -1.22);
  block(body, ink, 0, 0, -0.07, 4.04, 2.37, 1.52, 0.37, 0.12);
  block(body, seal, 0, 0, 0.661, 3.99, 2.32, 0.12, 0.34, 0.035);
  block(body, slate, 0, 0, 0.732, 4, 2.33, 0.058, 0.35, 0.022);
  block(body, shell, 0, 0, 0.796, 4, 2.33, 0.12, 0.35, 0.047);
  // Recessed smoked-glass strip and single flush power indicator
  block(body, seal, 0, -0.746, 0.855, 3.43, 0.145, 0.022, 0.071, 0.008);
  block(body, glass, 0, -0.746, 0.868, 3.39, 0.111, 0.012, 0.054, 0.004);

  if (gl) {
    const label = document.createElement("canvas");
    label.width = 1536;
    label.height = 180;
    const pen = label.getContext("2d");
    pen.font = "600 103px Segoe UI,Arial,sans-serif";
    pen.textAlign = "center";
    pen.textBaseline = "middle";
    pen.letterSpacing = "16px";
    pen.fillStyle = "white";
    pen.fillText("ABSOLUTE CINEMA", 768, 90, 1500);
    const textMap = new T.CanvasTexture(label);
    textMap.anisotropy = 4;
    letters.map = textMap;
    letters.bumpMap = textMap;
    letters.bumpScale = 0.002;
    letters.transparent = true;
    const logo = mesh(body, new T.PlaneGeometry(2.69, 0.315), letters, 0, 0.056, 0.857);
    logo.castShadow = false;
  }
  const led = material(0xf9dfb6, 0.3, 0.23);
  block(body, led, 1.43, -0.746, 0.878, 0.235, 0.029, 0.009, 0.014, 0.003);
  block(body, seal, 0, -1.218, 0, 3.6, 0.23, 1.39, 0.11, 0.05);
  block(body, slate, 0, -1.365, 0, 4, 0.105, 1.64, 0.05, 0.032);
  block(body, ink, 0, -1.493, 0, 4.05, 0.23, 1.69, 0.105, 0.06);
  for (const x of [-1.53, 1.53]) {
    block(body, seal, x, -1.681, 0, 0.51, 0.19, 1.32, 0.08, 0.04);
    block(body, slate, x, -1.604, 0, 0.5, 0.052, 1.32, 0.025, 0.013);
  }
  // Reel flanges with seven rounded radial windows
  const flange = new T.Shape();
  flange.absarc(0, 0, 1.34, 0, tau);
  for (let j = 0; j < 7; j++) {
    const a = tau * j / 7;
    const hole = new T.Path();
    const points = [];
    for (let i = 0; i < 48; i++) {
      const q = tau * i / 48;
      const dx = 0.365 * Math.cos(q);
      const dy = 0.319 * Math.sin(q) * (1 + 0.23 * Math.cos(q));
      points.push(new T.Vector2(0.817 + dx, dy).rotateAround(new T.Vector2(), a));
    }
    hole.setFromPoints(points);
    hole.closePath();
    flange.holes.push(hole);
  }
  const plate = extrude(flange, 0.064, 0.016, 50);
  const brushedMetal = material(0x78818c, 0.92, 0.31);
  function finish(mat, code) {
    mat.customProgramCacheKey = () => code;
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <opaque_fragment>",
        code + "\n#include <opaque_fragment>",
      );
    };
  }
  finish(brushedMetal, `
 vec2 face = vViewPosition.xy;
 float sweep = dot(face,vec2(.49,-.78)) + normal.x*3.0;
 float grain = fract(sin(dot(floor(face*vec2(55.,410.)),vec2(4.237,1.92)))*1357.2);
 float sheen = .48 + .29*cos(sweep*2.8) + .19*cos(sweep*4.5) + grain*.047;
 outgoingLight *= mix(1.,sheen,smoothstep(.65,.88,normal.z));
`);
  finish(shell, `
 float shade = .74+.25*sin(dot(vViewPosition.xy,vec2(.83,-1.2))+.3);
 outgoingLight *= shade;
`);
  function reel(x, fill) {
    const arm = group(sceneRoot, x * 0.78, 0.69, -0.235);
    block(arm, slate, 0, 0, 0, 0.38, 1.94, 0.26, 0.18, 0.055).rotation.z = -Math.sign(x + 0.3) * 0.42;
    const spindle = group(sceneRoot, x, 1.535, -0.23);
    cap(spindle, ink, 0.247, -0.08, 0.65);
    const g = group(sceneRoot, x, 1.535, 0.17);
    for (const z of [-0.24, 0.24]) {
      mesh(g, plate, brushedMetal, 0, 0, z);
      ring(g, silver, 1.339, z + 0.018, 0.014);
    }
    cap(g, film, fill, -0.19, 0.38);
    for (let i = 0; i < 14; i++) ring(g, seal, fill - i * 0.048, 0.191, 0.004);
    ring(g, slate, 1.283, 0.273, 0.009);
    cap(g, ink, 0.368, 0.264, 0.058);
    cap(g, slate, 0.322, 0.32, 0.045);
    ring(g, silver, 0.309, 0.364, 0.009);
    cap(g, seal, 0.215, 0.362, 0.031);
    cap(g, ti, 0.165, 0.386, 0.064);
    cap(g, ink, 0.086, 0.448, 0.016, 0.004);
    return g;
  }
  const feed = reel(-1.91, 1.237);
  const take = reel(1.128, 1.074);
  const lens = group(sceneRoot, 1.57, -1.074, 0);
  lens.rotation.y = Math.PI / 2;
  cap(lens, slate, 0.715, 0, 0.159, 0.035);
  cap(lens, seal, 0.638, 0.151, 0.215);
  cap(lens, shell, 0.59, 0.343, 0.367, 0.031);
  cap(lens, silver, 0.596, 0.673, 0.036, 0.008);
  cap(lens, ink, 0.617, 0.71, 0.416, 0.024);
  for (let i = 0; i < 13; i++) ring(lens, shell, 0.618, 0.77 + i * 0.024, 0.006);
  cap(lens, slate, 0.596, 1.122, 0.149);
  turn(lens, ink, [[0.55, 1.247], [0.635, 1.317], [0.646, 1.342], [0.646, 1.618], [0.628, 1.64], [0.527, 1.64], [0.469, 1.53], [0.469, 1.27], [0.55, 1.247]]);
  ring(lens, silver, 0.626, 1.637, 0.012);
  ring(lens, slate, 0.533, 1.638, 0.009);
  ring(lens, seal, 0.497, 1.574, 0.026);
  turn(lens, optic, [[0, 1.36], [0.48, 1.36], [0.48, 1.52], [0.35, 1.564], [0.19, 1.59], [0, 1.6]]);

  // Studio softboxes in a linear HDR panorama shared by both renderers
  function studio(x, y, z) {
    const strip = (a, b) => Math.exp(-a * a / b);
    return 0.09 + 0.23 * Math.max(0, y) +
      4.3 * strip(y - 0.73, 0.027) * strip(x + 0.18, 0.55) +
      3.8 * strip(x + 0.76, 0.019) * strip(y - 0.21, 0.45) * Math.max(0, z) +
      5.2 * strip(z + 0.52, 0.012) * strip(y - 0.43, 0.28) +
      2.6 * strip(y + 0.51, 0.006) * strip(x - 0.22, 0.46) +
      1.5 * strip(x - 0.91, 0.008) * strip(y - 0.08, 0.16);
  }
  if (gl) {
    const pixels = new Float32Array(512 * 256 * 4);
    for (let j = 0; j < 256; j++) {
      for (let i = 0; i < 512; i++) {
        const a = tau * (i / 512 - 0.5);
        const b = Math.PI * (j / 256 - 0.5);
        const l = studio(Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b));
        pixels.set([l * 0.94, l, l * 1.075, 1], 4 * (j * 512 + i));
      }
    }
    const env = new T.DataTexture(pixels, 512, 256, T.RGBAFormat, T.FloatType);
    env.mapping = T.EquirectangularReflectionMapping;
    env.needsUpdate = true;
    scene.environment = env;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    renderer.toneMapping = T.ACESFilmicToneMapping;
  }
  const key = new T.DirectionalLight(0xfff7ec, 2.6);
  const rim = new T.DirectionalLight(0xcadfff, 3.5);
  const spill = new T.PointLight(0xffac65, 0, 6);
  key.position.set(-4, 7, 5);
  rim.position.set(3, 4, -4);
  spill.position.set(4, -0.5, 1.8);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.normalBias = 0.012;
  scene.add(key, rim);
  sceneRoot.add(spill);

  // Software triangle pipeline for WebGL-disabled viewers. Shared camera, meshes
  // and materials, with prefiltered normal-space lighting and a depth buffer.
  const tables = new Map();
  function lut(m) {
    if (tables.has(m)) return tables.get(m);
    const data = new Float32Array(128 * 128 * 3);
    const rough = m.roughness;
    const metal = m.metalness;
    const rgb = m.color.toArray();
    for (let j = 0; j < 128; j++) {
      for (let i = 0; i < 128; i++) {
        const x = i / 63.5 - 1;
        const y = j / 63.5 - 1;
        const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
        const diff = 0.29 + 1.34 * Math.max(0, -0.46 * x + 0.74 * y + 0.5 * z) + 0.8 * Math.max(0, 0.7 * x + 0.6 * y - 0.4 * z);
        const spec = studio(2 * x * z, 2 * y * z, 2 * z * z - 1) * (1 - rough) + rough * 0.42;
        for (let k = 0; k < 3; k++) {
          let f = 0.04 * (1 - metal) + rgb[k] * metal;
          f += (1 - f) * (1 - z) ** 5;
          const l = diff * rgb[k] * (1 - metal * 0.79) + spec * f * (0.88 + k * 0.08);
          data[(i + j * 128) * 3 + k] = 255 * Math.sqrt(l / (1 + l));
        }
      }
    }
    tables.set(m, data);
    return data;
  }
  let image;
  let depth;
  let side;
  const buffer = document.createElement("canvas");
  const bc = buffer.getContext("2d");
  const vp = new T.Matrix4();
  const mv = new T.Matrix4();
  function raster(n, t) {
    if (n !== side) {
      side = buffer.width = buffer.height = n;
      image = bc.createImageData(n, n);
      depth = new Float32Array(n * n);
    }
    const pixels = image.data;
    pixels.fill(0);
    depth.fill(0);
    vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const gain = Math.sqrt(opt.ambient / 88);
    const warm = new T.Color(opt.color).toArray();
    sceneRoot.traverse((o) => {
      if (!o.isMesh) return;
      const geo = o.geometry;
      const mat = o.material;
      const table = lut(mat);
      const pos = geo.attributes.position.array;
      const norm = geo.attributes.normal.array;
      const idx = geo.index && geo.index.array;
      const a = mv.multiplyMatrices(vp, o.matrixWorld).elements;
      const b = o.matrixWorld.elements;
      const v = (geo.userData.screen ||= new Float32Array(pos.length * 2));
      for (let i = 0, j = 0; i < pos.length; i += 3, j += 6) {
        const x = pos[i];
        const y = pos[i + 1];
        const z = pos[i + 2];
        const w = 1 / (a[3] * x + a[7] * y + a[11] * z + a[15]);
        const u = (a[0] * x + a[4] * y + a[8] * z + a[12]) * w;
        const h = (a[1] * x + a[5] * y + a[9] * z + a[13]) * w;
        v[j] = (1 + u) * n * 0.5;
        v[j + 1] = (1 - h) * n * 0.5;
        v[j + 2] = w;
        const p = norm[i];
        const q = norm[i + 1];
        const r = norm[i + 2];
        const nx = b[0] * p + b[4] * q + b[8] * r;
        const ny = b[1] * p + b[5] * q + b[9] * r;
        const ix = Math.max(0, Math.min(127, (64 + 63 * nx - 11 * u) | 0));
        const iy = Math.max(0, Math.min(127, (64 + 63 * ny - 12 * h) | 0));
        const off = 3 * (ix + iy * 128);
        const light = gain * (0.94 + 0.26 * h - 0.1 * u);
        const bounce = t * opt.power * 0.28 * Math.max(0, u + 0.25) * Math.max(0, nx);
        for (let k = 0; k < 3; k++) v[j + 3 + k] = mat === led ? 210 : table[off + k] * light + bounce * warm[k];
      }
      const satin = geo === plate;
      const casework = mat === shell;
      const brushed = mat === ti;
      const count = idx ? idx.length : pos.length / 3;
      for (let i = 0; i < count; i += 3) {
        const A = 6 * (idx ? idx[i] : i);
        const B = 6 * (idx ? idx[i + 1] : i + 1);
        const C = 6 * (idx ? idx[i + 2] : i + 2);
        const x = v[A];
        const y = v[A + 1];
        const bx = v[B] - x;
        const by = v[B + 1] - y;
        const cx = v[C] - x;
        const cy = v[C + 1] - y;
        const det = bx * cy - by * cx;
        if (det >= -0.00001) continue;
        const x0 = Math.max(0, Math.ceil(x + Math.min(0, bx, cx)));
        const x1 = Math.min(n - 1, x + Math.max(0, bx, cx));
        const y0 = Math.max(0, Math.ceil(y + Math.min(0, by, cy)));
        const y1 = Math.min(n - 1, y + Math.max(0, by, cy));
        for (let py = y0; py <= y1; py++) {
          let lo = x0;
          let hi = x1;
          // Clip each row to triangle edges before shading.
          const yy = py - y;
          if (cy > 0) hi = Math.min(hi, x + cx * yy / cy);
          else if (cy < 0) lo = Math.max(lo, x + cx * yy / cy);
          if (by > 0) lo = Math.max(lo, x + bx * yy / by);
          else if (by < 0) hi = Math.min(hi, x + bx * yy / by);
          if (cy > by) lo = Math.max(lo, x + bx + (cx - bx) * (yy - by) / (cy - by));
          else if (cy < by) hi = Math.min(hi, x + bx + (cx - bx) * (yy - by) / (cy - by));
          for (let px = Math.ceil(lo); px <= hi; px++) {
            const l = ((px - x) * cy - yy * cx) / det;
            const m = (bx * yy - by * (px - x)) / det;
            const f = 1 - l - m;
            if (l < -0.0001 || m < -0.0001 || f < -0.0001) continue;
            const d = v[A + 2] * f + v[B + 2] * l + v[C + 2] * m;
            const k = py * n + px;
            if (depth[k] >= d) continue;
            depth[k] = d;

            let factor = 1;
            if (satin || casework || brushed) {
              const u = px / n;
              const h = py / n;
              const s = u * 0.67 + h;
              const grain = ((Math.imul(py, 12689) ^ Math.imul(px >> 3, 837)) & 31) / 1200;
              if (satin) {
                factor = 0.43 + 0.28 * Math.cos(12 * s - 1) + 0.38 * Math.exp(-((s - 0.76) ** 2) * 85) +
                  0.35 * Math.exp(-((s - 0.33) ** 2) * 150) + grain;
              } else {
                factor = 0.76 + 0.17 * Math.cos(8 * s - 6.7) + grain;
              }
            }
            for (let ch = 0; ch < 3; ch++) {
              pixels[k * 4 + ch] = (v[A + 3 + ch] * f + v[B + 3 + ch] * l + v[C + 3 + ch] * m) * factor;
            }
            pixels[k * 4 + 3] = 255;
          }
        }
      }
    });
    bc.putImageData(image, 0, 0);
    cpu.clearRect(0, 0, stage.width, stage.height);
    cpu.drawImage(buffer, 0, 0, stage.width, stage.height);
  }
  const dust = Array.from({ length: 420 }, () => [Math.random(), Math.random(), Math.random(), Math.random() * tau]);
  function glow(x, y, w, h, color, alpha = 1) {
    c.save();
    c.translate(x, y);
    c.scale(w, h);
    c.globalAlpha *= alpha;
    disc(0, 0, 1, radial(0, 0, 1, color, color + "66", color + "00"));
    c.restore();
  }
  // Cache a forward ray field. Cropping the narrow end to the physical
  // aperture keeps the beam attached to the lens at every spread setting.
  const cone = document.createElement("canvas");
  cone.width = 768;
  cone.height = 512;
  function beamTexture(color) {
    if (cone.key === color) return;
    const buf = cone.getContext("2d");
    const img = buf.createImageData(768, 512);
    const n = parseInt(color.slice(1), 16);
    for (let x = 0; x < 768; x++) {
      const u = (x + 0.5) / 768;
      const falloff = (1 - u ** 3) ** 2 / (1 + 4.1 * u);
      for (let y = 0; y < 512; y++) {
        const v = (y - 255.5) / (167 * u);
        const i = 4 * (768 * y + x);
        const rays = 1 + 0.044 * Math.sin(28 * v) + 0.019 * Math.sin(77 * v + 1) + 0.028 * Math.cos(13 * v);
        img.data[i] = n >> 16;
        img.data[i + 1] = (n >> 8) & 255;
        img.data[i + 2] = n & 255;
        img.data[i + 3] = 255 * falloff * rays * Math.exp(-1.15 * v ** 4 - 0.46 * v * v);
      }
    }
    buf.putImageData(img, 0, 0);
    cone.key = color;
  }
  function beam(t) {
    const color = opt.color;
    const p = t * opt.power / 100;
    const lx = origin.x;
    const ly = origin.y;
    const { portrait, cx, cy, width, height } = composition;
    // Keep the optical axis nearly horizontal, even when the cards stack below.
    const far = portrait ? W - lx : Math.max(W * 0.32, cx + width / 2 - lx);
    const tilt = portrait ? 0 : Math.max(-0.085, Math.min(0.085, (cy - ly) / far));
    const aperture = 34 * S;
    const maxRadius = portrait ? Math.min(W * 0.24, H * 0.13) : height * 0.53;
    const opening = Math.tan(opt.spread * Math.PI / 180);
    // Ease the outer part of the spread range into the gallery bounds.
    const limit = Math.max(0.05, (maxRadius - aperture) / far);
    const knee = 0.72 * limit;
    const slope = opening <= knee ? opening : knee + 0.32 * limit * Math.log1p((opening - knee) / (0.32 * limit));
    const reach = far * 1.22 * Math.min(1, t * 1.35);
    const radius = aperture + reach * slope;
    const cut = aperture / radius;
    c.save();
    c.translate(lx, ly);
    c.globalCompositeOperation = "lighter";
    if (p > 0 && reach > 0) {
      beamTexture(color);
      c.save();
      c.transform(1, tilt, 0, 1, 0, 0);
      c.globalAlpha = Math.min(1, p * 0.78 * (1 + 2.8 * cut));
      c.drawImage(cone, 768 * cut, 0, 768 * (1 - cut), 512, 0, -radius * 256 / 167, reach, radius * 512 / 167);
      c.restore();
      glow(62 * S, 0, 158 * S, 67 * S, color, 0.12 * p);
      glow(0, 0, 27 * S, 52 * S, "#fff1cb", 0.54 * p);
    }
    glow(0, 0, 84 * S, 100 * S, color, 0.11 + p * 0.11);
    c.restore();
    for (const [u, v, r, b] of dust) {
      const x = ((u + time * 0.003 * (1 + r)) % 1) * W;
      const y = ((v + 1 - time * 0.009 * (0.4 + r) % 1) % 1) * H + 6 * Math.sin(time * 0.6 + b);
      const d = x - lx;
      const h = y - ly - d * tilt;
      let light = 0;
      if (d > 0 && d < reach) {
        const offset = h / (aperture + d * slope);
        const f = d / reach;
        light = p * Math.exp(-1.7 * offset ** 2) * (1 - f * f) / (1 + 1.5 * f);
      }
      c.globalAlpha = Math.min(1, opt.dust * 0.01 * r * (0.11 + light) * (0.8 + 0.2 * Math.sin(b + time)));
      disc(x, y, 0.3 + r * 1.05, light ? color : "#fbe6c9");
    }
    c.globalAlpha = 1;
  }
  const c = ctx;
  function radial(x, y, r, ...colors) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    colors.forEach((s, i) => g.addColorStop(i / (colors.length - 1), s));
    return g;
  }
  function disc(x, y, r, f) {
    c.beginPath();
    c.arc(x, y, r, 0, tau);
    c.fillStyle = f;
    c.fill();
  }
  let origin;
  let px = 0;
  let py = 0;
  let dx = 0;
  let dy = 0;
  let previous = "";
  const floor = document.createElement("div");
  floor.className = "ce-floor";
  floor.style.cssText = "position:absolute;background:radial-gradient(ellipse,#000 12%,#000b 35%,#0000 70%);pointer-events:none";
  stage.before(floor);
  function project(obj, x, y, z) {
    const v = vec(x, y, z).applyMatrix4(obj.matrixWorld).project(cam);
    return { x: X + v.x * S * 388.76, y: Y - v.y * S * 388.76 };
  }
  function surfaceFrame(obj, x, y, z, ax) {
    const o = project(obj, x, y, z);
    const u = project(obj, x + ax, y, z + ax - 1);
    const v = project(obj, x, y - 1, z);
    c.translate(o.x, o.y);
    c.transform((u.x - o.x) / 100, (u.y - o.y) / 100, (v.x - o.x) / 100, (v.y - o.y) / 100, 0, 0);
  }
  function details(t) {
    if (!gl) {
      c.save();
      surfaceFrame(body, 0, 0.056, 0.858, 1);
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.font = '600 18px "Segoe UI", Arial, sans-serif';
      c.letterSpacing = "3px";
      const name = "ABSOLUTE CINEMA";
      c.fillStyle = "#020308";
      c.fillText(name, 0, -1.3);
      const g = c.createLinearGradient(0, -8, 0, 8);
      g.addColorStop(0, "#f3f6fb");
      g.addColorStop(0.61, "#b7c0cc");
      g.addColorStop(1, "#8793a2");
      c.fillStyle = g;
      c.fillText(name, 0, 0);
      c.restore();
    }
    origin = project(lens, 0, 0, 1.62);
    c.save();
    surfaceFrame(lens, 0, 0, 1.616, 1);
    disc(0, 0, 46, radial(0, 0, 46, "#ffeeda", "#ffb863", "#a85220", "#391c14", "#101018"));
    disc(0, 0, 46, radial(-16, -23, 57, "#b8d9ff66", "#49567922", "#0000"));
    c.rotate(-0.38);
    c.scale(0.78, 0.32);
    disc(-12, -86, 15, "#ffffff80");
    c.restore();
    beam(t);
  }
  function resize() {
    const top = host.getBoundingClientRect().top;
    const height = Math.max(320, innerHeight - Math.max(0, top));
    host.style.height = height + "px";
    W = host.clientWidth;
    H = host.clientHeight;
    composition = arrange();
    D = Math.min(devicePixelRatio, 2, 2600 / Math.max(W, H));
    canvas.width = W * D;
    canvas.height = H * D;
    const n = Math.min(1550, Math.ceil(Math.min(W, H) * D * 1.25));
    if (gl) renderer.setSize(n, n, false);
    else stage.width = stage.height = n;
    previous = "";
  }
  let frame = 0;
  function draw(now) {
    const dt = Math.min(0.15, (now - last) / 1000);
    last = now;
    phase = motion.matches ? +active : Math.max(0, Math.min(1, phase + (active ? 1 : -1) * dt / opt.duration));
    const t = phase * phase * (3 - 2 * phase);
    const small = W / H < 1;
    if (!motion.matches) {
      angle += dt * t * opt.rpm * tau / 60;
      time += dt;
      dx += (px - dx) * (1 - Math.exp(-dt * 5));
      dy += (py - dy) * (1 - Math.exp(-dt * 5));
    } else dx = dy = 0;
    reveal(active && phase > 0.69);
    layoutMix += ((columns === 6 ? 1 : 0) - layoutMix) * (motion.matches ? 1 : 1 - Math.exp(-dt * 8));
    let idle = Math.min(W / 881, H / 974, Math.max(120, H - 119) / 762);
    let running = Math.min(W / (small ? 1510 : 1710), H / 1100);
    const { portrait, room, top } = composition;
    if (portrait) running = Math.min(W / 1250, room / 732);
    else running = Math.min(running, W / (1910 + layoutMix * 385));
    const scale = opt.size / 100;
    const limit = portrait ? Math.min(W / 1210, room / 708) : W / (1630 + layoutMix * 330);
    // Reserve headroom for every slider step when the grid limits available space.
    const fitted = Math.min(running, limit * 0.90);
    const projected = scale <= 1 ? fitted * scale : fitted + (scale - 1) * Math.min(fitted, 4 * (limit - fitted));
    S = idle * scale * (1 - t) + t * projected;
    X = W * 0.5 * (1 - t) + t * W * (portrait ? 0.29 : 0.208 - layoutMix * 0.035) + S * (-9);
    Y = H * 0.472 * (1 - t) + t * (portrait ? top + room * 0.48 : H * 0.472);
    const w = S * 777.52;
    stage.style.width = stage.style.height = w + "px";
    stage.style.left = X - w / 2 + "px";
    stage.style.top = Y - w / 2 + "px";
    floor.style.width = S * 681 + "px";
    floor.style.height = S * 104 + "px";
    floor.style.left = X - 358 * S + "px";
    floor.style.top = Y + 253 * S + "px";
    sceneRoot.rotation.set(0.14 + dy * 0.048, -0.46 + dx * 0.11, 0, "XYZ");
    feed.rotation.z = angle;
    take.rotation.z = angle * 1.1 + 0.3;
    sceneRoot.updateMatrixWorld(true);
    const state = [dx.toFixed(3), dy.toFixed(3), angle, t, opt.ambient, opt.color, opt.power, opt.size].join();
    if (state !== previous) {
      previous = state;
      if (gl) {
        renderer.toneMappingExposure = opt.ambient / 92;
        spill.color.set(opt.color);
        spill.intensity = t * opt.power * 0.135;
        led.emissive.set(opt.color).multiplyScalar(0.4 + t);
        renderer.render(scene, cam);
      } else {
        raster(Math.min(t || Math.abs(dx - px) > 0.01 || Math.abs(dy - py) > 0.01 ? 688 : 1280, Math.ceil(w * D * 1.55 / 32) * 32), t);
      }
    }
    c.setTransform(D, 0, 0, D, 0, 0);
    c.clearRect(0, 0, W, H);
    details(t);
    frame = requestAnimationFrame(draw);
  }
  function hit(e) {
    const rect = host.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (const r of [feed, take]) {
      const o = project(r, 0, 0, 0);
      if (Math.hypot(x - o.x, y - o.y) < 145 * S) return true;
    }
    return (x > X - 254 * S && x < X + 191 * S && y > Y - 29 * S && y < Y + 312 * S) ||
      (x > X + 114 * S && x < origin.x + 38 * S && Math.abs(y - origin.y) < 73 * S);
  }
  canvas.onpointermove = (e) => {
    const rect = host.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    canvas.style.cursor = hit(e) ? "pointer" : "default";
    if (e.pointerType === "mouse") {
      px = 2 * x / W - 1;
      py = 2 * y / H - 1;
    }
  };
  canvas.onpointerleave = () => {
    px = py = 0;
  };
  canvas.onclick = (e) => {
    if (hit(e)) toggle(!active);
    else if (!panel.hidden) controls.click();
  };
  const onResize = () => resize();
  addEventListener("resize", onResize);
  resize();
  frame = requestAnimationFrame((now) => {
    last = now;
    draw(now);
  });

  register(() => captureEntranceState(opt, columns, active));

  return function teardown() {
    cancelAnimationFrame(frame);
    removeEventListener("resize", onResize);
    if (renderer) renderer.dispose();
  };
}
