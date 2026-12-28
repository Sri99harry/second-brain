// The landing view: a living point-cloud brain that opens into eight branches.
// Everything here owns its own lifecycle — the renderer, the listeners and the
// store subscription are torn down by leaveBrain() when the router moves on.

import { all, stats, subscribe } from "../store.js";
import { go } from "../router.js";
import { esc } from "../util.js";
import { brainPalette, createBrainRenderer, createGlbBrainRenderer, preloadGlbBrainAssets } from "../brain-renderer.js";

// v72: warm the GLB chain at boot — this module is statically imported by
// app.js, so the model fetches during the lock screen and the promise is
// cached for every later entry into the route.
preloadGlbBrainAssets();
import { bloomSound, clickSound, hoverSound, isMuted, toggleMute } from "../audio.js";

const ICONS = {
  cinema:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5.5" width="19" height="13" rx="2"/><path d="M7.5 5.5v13M16.5 5.5v13M2.5 12h19"/></svg>',
  books:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4.5h6a2.5 2.5 0 0 1 2 2v13a2 2 0 0 0-2-1.5H4z"/><path d="M20 4.5h-6a2.5 2.5 0 0 0-2 2v13a2 2 0 0 1 2-1.5h6z"/></svg>',
  music:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V6.5l10-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>',
  projects:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5 12 4l8.5 3.5-8.5 3.5z"/><path d="m3.5 12 8.5 3.5 8.5-3.5"/><path d="m3.5 16.5 8.5 3.5 8.5-3.5"/></svg>',
  research:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
  ideas:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.5.4.8 1 .8 1.6V17h5.4v-1.5c0-.6.3-1.2.8-1.6A6 6 0 0 0 12 3Z"/></svg>',
  notes:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h8L19 8v12.5H6z"/><path d="M13.5 3.5V8H19M9 12h7M9 15.5h5"/></svg>',
  mybook:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4H6.5A2.5 2.5 0 0 0 4 6.5z"/><path d="M8 8.5h8M8 12h5"/></svg>',
};

const DESTINATIONS = [
  {
    key: "cinema",
    num: "01",
    title: "Cinema",
    kicker: "Films · Series · Docuseries",
    href: "#/cinema",
    unit: ["item", "items"],
    count: (byType) => (byType.movie ?? 0) + (byType.series ?? 0),
  },
  {
    key: "books",
    num: "02",
    title: "Literature",
    kicker: "Books · Library",
    href: "#/books",
    unit: ["volume", "volumes"],
    count: (byType) => byType.book ?? 0,
  },
  {
    key: "music",
    num: "03",
    title: "Music",
    kicker: "Albums · Playlists",
    href: "#/playlists",
    unit: ["playlist", "playlists"],
    count: (byType) => byType.playlist ?? 0,
  },
  {
    key: "projects",
    num: "04",
    title: "Projects",
    kicker: "Goals · Active Work",
    href: "#/projects",
    unit: ["project", "projects"],
    count: (byType) => byType.project ?? 0,
  },
  {
    key: "research",
    num: "05",
    title: "Research",
    kicker: "Topics · Findings",
    href: "#/search?type=research",
    unit: ["thread", "threads"],
    count: (byType) => byType.research ?? 0,
  },
  {
    key: "ideas",
    num: "06",
    title: "Ideas",
    kicker: "Quick thoughts · Capture",
    href: "#/search?type=thought",
    unit: ["spark", "sparks"],
    count: (byType) => byType.thought ?? 0,
  },
  {
    key: "notes",
    num: "07",
    title: "Knowledge",
    kicker: "Notes · Journals · Reference",
    href: "#/search?type=note",
    unit: ["note", "notes"],
    count: (byType) => byType.note ?? 0,
  },
  {
    key: "mybook",
    num: "08",
    title: "My Book",
    kicker: "Creative workspace",
    href: "#/search?query=My%20Book",
    unit: ["chapter", "chapters"],
    zero: "Manuscript · Chapters",
    count: () => myBookCount(),
  },
];

const fmt = (n) => Number(n || 0).toLocaleString("en-US");

// "My Book" counts the manuscript itself: pages that link to the My Book hub,
// pages the hub links to, and anything filed under the tag.
function myBookCount() {
  const nodes = all();
  const key = (v) => String(v || "").trim().toLowerCase();
  const hub = nodes.find((n) => /^my book\b/.test(key(n.title)));
  const found = new Set();
  if (hub) {
    const title = key(hub.title);
    const linked = new Set((hub.links || []).map(key));
    for (const n of nodes) {
      if (n.id === hub.id) continue;
      const body = key(n.content);
      if ((n.links || []).some((l) => key(l) === title) || body.includes(`[[${title}]]`)) found.add(n.id);
      if (linked.has(key(n.title))) found.add(n.id);
    }
  }
  for (const n of nodes) {
    const tags = (n.tags || []).map(key);
    if (/my book/.test(key(n.title)) || tags.includes("my book")) found.add(n.id);
  }
  return found.size;
}

function countLabel(item, byType = stats().byType) {
  const n = item.count(byType);
  if (n === 0 && item.zero) return item.zero;
  return `${fmt(n)} ${item.unit[n === 1 ? 0 : 1]}`;
}

let active = null;
let cloudRenderer = null; // The 2D canvas: owns the eight branch filaments.
// The pending card departure (exit fade → route change), so a teardown or a
// second click can cancel it instead of navigating twice.
let activeDepart = null;

// v69: the GLB model renders at 86% of the layout scale — the same 14% of
// breathing room the v66 point cloud had between its rim and the card ring —
// and the filament-only 2D canvas uses the same factor so its lines still
// start tucked behind the model's edge.
const GLB_FIT = 0.86;

// Probe hook: the live renderer's cheap counters, or with pixels:true a
// painted frame read back for the silhouette check.
export function brainSample(options = {}) {
  if (!active || !active.renderer) return null;
  const renderer = active.renderer;
  const base = {
    engine: renderer.engineTag || "2d",
    motion: renderer.reduced ? "still" : "drift",
    particles: renderer.cloud.points.length,
    links: renderer.cloud.links.length,
    folds: renderer.cloud.folds.length,
    filaments: cloudRenderer ? cloudRenderer.state.targets.length : renderer.cloud.links.length,
    // v74 probe hook: the filament index the 2D canvas believes is lit (-1 for
    // none). Hover must reach this canvas, not only the GLB engine.
    hover: cloudRenderer?.state?.hover ?? -1,
    bloom: renderer.state?.bloom ?? 0,
    rotation: {
      yaw: renderer.state.yaw + renderer.state.curAimX * 0.34 + renderer.state.dragYaw,
    },
  };
  if (options.pixels === false) return { ...base, frameMs: 0 };
  return { ...base, ...renderer.sample(), frameMs: 0 };
}

export function leaveBrain() {
  if (!active) return;
  const { renderer, onResize, onMove, onKey, onVisibility, onDragMove, onDragEnd, unsub } = active;
  active = null;
  // A card-driven departure waits 170ms for the fade; if the route changed some
  // other way first, that pending timer would fire into a view it never painted.
  if (activeDepart) {
    window.clearTimeout(activeDepart.timer);
    activeDepart = null;
  }
  window.removeEventListener("resize", onResize);
  window.removeEventListener("pointermove", onMove);
  window.removeEventListener("keydown", onKey);
  document.removeEventListener("visibilitychange", onVisibility);
  if (onDragMove) window.removeEventListener("pointermove", onDragMove);
  if (onDragEnd) {
    window.removeEventListener("pointerup", onDragEnd);
    window.removeEventListener("pointercancel", onDragEnd);
  }
  if (typeof unsub === "function") unsub();
  if (cloudRenderer && cloudRenderer !== renderer) {
    // The 2D filament canvas outlives the GLB swap (active.renderer points at
    // the 3D engine), so without this its rAF loop kept running on every other
    // route — the leak.
    cloudRenderer.stop();
    cloudRenderer.state.destroyed = true;
    cloudRenderer = null;
  }
  if (renderer) {
    if (typeof renderer.destroy === "function" && renderer.engineTag === "glb") {
      // GLB engine: full disposal (geometries, materials, WebGL context).
      renderer.destroy();
    } else {
      renderer.stop();
      renderer.state.destroyed = true;
    }
  }
}

export function brainIsLive() {
  return Boolean(active);
}

function computeLayout(w, h) {
  const narrow = w < 768;
  if (narrow) {
    const pad = 12;
    const gap = 10;
    const barH = 64;
    const brainTop = barH + 6;
    const brainBottom = Math.max(brainTop + 140, h * 0.46);
    const cy = (brainTop + brainBottom) / 2 + 8;
    const scale = Math.min(w * 0.42, (brainBottom - brainTop) * 0.6);
    const areaTop = brainBottom + 12;
    const areaBottom = h - pad;
    const rows = 4;
    // v74: cap the two-column grid so a 600-767px window doesn't stretch each
    // card to half the screen while the desktop branch caps at 268px, and
    // centre it in whatever the cap left over.
    const cardW = Math.min(240, (w - pad * 2 - gap) / 2);
    const gridLeft = (w - (cardW * 2 + gap)) / 2;
    const cardH = Math.max(50, Math.min(84, (areaBottom - areaTop - gap * (rows - 1)) / rows));
    const targets = DESTINATIONS.map((_, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const cxCard = gridLeft + col * (cardW + gap) + cardW / 2;
      const cyCard = areaTop + row * (cardH + gap) + cardH / 2;
      // Filaments anchor on the card's border edge facing the brain; the
      // card centre stays the layout position.
      const side = col === 0 ? 1 : -1;
      return {
        x: cxCard,
        y: cyCard,
        anchor: { x: cxCard + side * (cardW / 2), y: cyCard },
      };
    });
    return { narrow, pad, cx: w / 2, cy, scale, targets, cardW, cardH: Math.round(cardH), barH };
  }
  const pad = 20;
  const barH = 72;
  const bottomPad = 56; // the hint sits above this line
  const cx = w / 2;
  // Centre the brain between the header bar and the hint instead of at a fixed
  // fraction of the viewport: the slot then grows and shrinks evenly.
  const cy = (barH + h - bottomPad) / 2;
  const gap = 18;
  // v74 brain-first composition: the brain takes the height it needs, the
  // cards take the width it left, and the card column steps up with the
  // viewport so the type has room on desktop (232px → 268px on 16:9).
  const cardMin = w >= 900 ? 232 : 168;
  const cardMax = w >= 1400 ? 268 : w >= 1150 ? 252 : w >= 900 ? 236 : 196;
  // The brain's slot radius: half the height between the bar and the hint,
  // capped by the width the cards' minimum still needs beside it.
  const scaleByHeight = (((h - bottomPad - barH) / 2) * 0.92) / 1.12;
  const scaleByWidth = (w / 2 - pad - gap - cardMin) / 1.12;
  const scale = Math.max(72, Math.min(scaleByHeight, scaleByWidth));
  const brainR = scale * 1.12;
  const inner = cx - brainR - gap;
  const cardW = Math.max(cardMin, Math.min(cardMax, w / 2 - pad - gap - brainR));
  const targets = DESTINATIONS.map((_, i) => {
    const left = i < 4;
    const row = i % 4;
    const bandTop = barH + 34;
    const bandBottom = h - 44;
    const y = bandTop + ((row + 0.5) * (bandBottom - bandTop)) / 4;
    const x = left
      ? Math.max(pad + cardW / 2, inner - cardW / 2)
      : Math.min(w - pad - cardW / 2, cx * 2 - inner + cardW / 2);
    // Anchor on the card's border edge facing the brain.
    const side = left ? 1 : -1;
    return {
      x,
      y: Math.max(barH + 28, Math.min(h - 32, y)),
      anchor: { x: x + side * (cardW / 2), y: Math.max(barH + 28, Math.min(h - 32, y)) },
    };
  });
  return { narrow, pad, cx, cy, scale, targets, cardW, cardH: 0, barH };
}

export function renderBrain(view, route) {
  leaveBrain();
  const byType = stats().byType; // one pass for all eight cards, not one per card
  const nodes = DESTINATIONS.map((item, i) => `
    <a class="brain-node" href="${esc(item.href)}" data-brain-node="${esc(item.key)}" data-i="${i}" style="--i:${i}">
      <span class="brain-node-orbit" aria-hidden="true"></span>
      <span class="brain-node-icon" aria-hidden="true">${ICONS[item.key]}</span>
      <span class="brain-node-text">
        <span class="brain-node-num">${esc(item.num)}</span>
        <span class="brain-node-title">${esc(item.title)}</span>
        <span class="brain-node-kicker">${esc(item.kicker)}</span>
        <span class="brain-node-count">${esc(countLabel(item, byType))}</span>
      </span>
    </a>`).join("");

  view.innerHTML = `
    <div class="brain" data-brain data-state="idle">
      <div class="brain-stage" data-brain-stage>
        <canvas class="brain-canvas" data-brain-canvas aria-hidden="true"></canvas>
        <div class="brain-nodes" data-brain-nodes>${nodes}</div>
        <button class="brain-hint" type="button" data-brain-enter>Touch or click the Brain to enter</button>
      </div>
      <header class="brain-bar">
        <button class="brain-brand" type="button" data-brain-reset aria-label="Back to the brain">
          <span class="brain-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 4.5a3 3 0 0 0-3 3 2.6 2.6 0 0 0-1.5 4.4A2.7 2.7 0 0 0 6.5 17a3 3 0 0 0 5 1.6V5.6a3 3 0 0 0-2-1.1Z"/><path d="M14.5 4.5a3 3 0 0 1 3 3 2.6 2.6 0 0 1 1.5 4.4A2.7 2.7 0 0 1 17.5 17a3 3 0 0 1-5 1.6"/></svg>
          </span>
          <span class="brain-wordmark">Second Brain</span>
        </button>
        <div class="brain-bar-actions">
          <button class="brain-search" type="button" data-brain-search>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
            <span>Search</span>
            <kbd>Ctrl K</kbd>
          </button>
          <a class="brain-index" href="#/dashboard">Index</a>
          <button class="brain-add" type="button" data-open-capture>+ Add to Brain</button>
          <button class="brain-sound" type="button" data-brain-sound aria-pressed="false"></button>
        </div>
      </header>
      <p class="sr-only" role="status" data-brain-status></p>
    </div>`;

  const root = view.querySelector("[data-brain]");
  const stage = root.querySelector("[data-brain-stage]");
  const canvas = root.querySelector("[data-brain-canvas]");
  const hint = root.querySelector("[data-brain-enter]");
  const status = root.querySelector("[data-brain-status]");
  const soundBtn = root.querySelector("[data-brain-sound]");
  const nodeEls = [...root.querySelectorAll("[data-brain-node]")];
  const countEls = nodeEls.map((el) => el.querySelector(".brain-node-count"));

  const palette = brainPalette();
  const renderer = createBrainRenderer(canvas, { palette });
  cloudRenderer = renderer;

  let layout = computeLayout(window.innerWidth, window.innerHeight);
  let entered = false;
  let drag = null;
  let lastViewport = null; // Skip applyLayout when the viewport hasn't moved.

  function applyLayout() {
    const { w, h } = { w: window.innerWidth, h: window.innerHeight };
    if (lastViewport && lastViewport.w === w && lastViewport.h === h) return;
    lastViewport = { w, h };
    layout = computeLayout(w, h);
    const live = active?.renderer || renderer;
    live.resize(w, h);
    // The GLB model renders at 86% of the slot (v69): the 14% of breathing
    // room the v66 cloud had between its rim and the card ring. The 2D canvas
    // keeps the full slot so its filaments still start behind the model edge.
    live.setViewport(layout.cx, layout.cy, live.engineTag === "glb" ? layout.scale * GLB_FIT : layout.scale);
    if (live !== renderer) {
      // The 2D canvas keeps painting the eight filaments after the swap, so
      // it tracks every resize too or its lines drift off the card edges.
      renderer.resize(w, h);
      renderer.setViewport(layout.cx, layout.cy, layout.scale * GLB_FIT);
    }
    renderer.setTargets(layout.targets);
    root.style.setProperty("--brain-card-w", `${Math.round(layout.cardW)}px`);
    root.style.setProperty("--brain-card-h", `${layout.cardH || 0}px`);
    // Typography tracks the card width the layout granted, not the window:
    // "wide" cards (≥256px, 16:9 desktops) get the larger display title.
    root.dataset.card = layout.cardW >= 256 ? "wide" : layout.cardW >= 208 ? "mid" : "compact";
    nodeEls.forEach((el, i) => {
      const t = layout.targets[i];
      el.style.transform = `translate(${Math.round(t.x)}px, ${Math.round(t.y)}px) translate(-50%, -50%)`;
    });
  }

  function updateCounts() {
    const byType = stats().byType; // one store pass for all eight cards
    DESTINATIONS.forEach((item, i) => {
      if (countEls[i]) countEls[i].textContent = countLabel(item, byType);
    });
  }

  function enter() {
    if (entered) return;
    entered = true;
    root.dataset.state = "bloom";
    active?.renderer?.burst();
    // v69: after the GLB swap the facade changes; keep the 2D filament canvas
    // ignited too, so the eight pulses play whichever engine owns the frame.
    renderer.burst();
    bloomSound();
    hint.setAttribute("aria-hidden", "true");
    hint.tabIndex = -1;
    status.textContent =
      "Eight branches open around the brain. Use Tab to move through them, Enter to open one.";
    nodeEls[0]?.focus({ preventScroll: true });
  }

  function settle() {
    if (!entered) return;
    entered = false;
    root.dataset.state = "idle";
    active?.renderer?.settle();
    renderer.settle();
    hint.removeAttribute("aria-hidden");
    hint.tabIndex = 0;
    status.textContent = "Branches folded back into the brain.";
    hint.focus({ preventScroll: true });
  }

  function paintSound() {
    const muted = isMuted();
    soundBtn.textContent = muted ? "🔇" : "🔊";
    soundBtn.setAttribute("aria-pressed", muted ? "true" : "false");
    soundBtn.setAttribute("aria-label", muted ? "Sound off — turn interface sound on" : "Sound on — mute interface sound");
  }

  hint.addEventListener("click", enter);
  stage.addEventListener("click", (event) => {
    if (event.target.closest("[data-brain-node]")) return;
    if (!entered) enter();
  });
  stage.addEventListener("pointerdown", (event) => {
    if (!entered) enter();
    if (event.target.closest("[data-brain-node]")) return;
    drag = { x: event.clientX, moved: 0 };
    try {
      stage.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointers (probe fixtures) have no capturable id.
    }
  });
  const onDragMove = (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    drag.x = event.clientX;
    drag.moved += Math.abs(dx);
    active?.renderer?.setDragActive?.(true);
    active?.renderer?.orbit(dx * 0.0055);
  };
  const onDragEnd = () => {
    drag = null;
    active?.renderer?.setDragActive?.(false);
  };
  window.addEventListener("pointermove", onDragMove, { passive: true });
  window.addEventListener("pointerup", onDragEnd);
  window.addEventListener("pointercancel", onDragEnd);

  // v74: both engines hear hover. After the GLB swap `active.renderer` is the
  // 3D engine, and the surviving 2D canvas paints the eight filaments — so
  // forwarding only to `active.renderer` meant the filaments never lit.
  let hovered = -1;
  const setHover = (index) => {
    hovered = index;
    active?.renderer?.setHover?.(index);
    if (cloudRenderer && cloudRenderer !== active?.renderer) cloudRenderer.setHover?.(index);
  };
  // v74: a card leaves through a 170ms fade so the room change reads as one
  // movement. Modified clicks keep the browser's own behaviour, reduced motion
  // goes straight through.
  let departing = false;
  const depart = (href) => {
    if (departing) return;
    departing = true;
    const target = String(href || "").replace(/^#/, "");
    if (!target) {
      departing = false;
      return;
    }
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      go(target);
      return;
    }
    root.classList.add("is-leaving");
    activeDepart = {
      timer: window.setTimeout(() => {
        activeDepart = null;
        go(target);
      }, 170),
    };
  };

  nodeEls.forEach((el, i) => {
    el.addEventListener("pointerenter", () => {
      if (!entered) return;
      setHover(i);
      el.classList.add("is-lit");
      hoverSound();
    });
    el.addEventListener("pointerleave", () => {
      setHover(-1);
      el.classList.remove("is-lit");
    });
    el.addEventListener("focus", () => {
      setHover(i);
      el.classList.add("is-lit");
    });
    el.addEventListener("blur", () => {
      setHover(-1);
      el.classList.remove("is-lit");
    });
    el.addEventListener("click", (event) => {
      clickSound();
      // Keep ⌘/Ctrl/Shift/middle clicks as the browser would have them.
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      depart(el.getAttribute("href"));
    });
  });

  root.querySelector("[data-brain-search]").addEventListener("click", () => {
    clickSound();
    go("/search");
    requestAnimationFrame(() => document.getElementById("search-input")?.focus());
  });

  root.querySelector("[data-brain-reset]").addEventListener("click", () => {
    clickSound();
    settle();
  });

  soundBtn.addEventListener("click", () => {
    const muted = toggleMute();
    paintSound();
    if (!muted) hoverSound();
  });

  const onResize = () => applyLayout();
  const onMove = (event) => {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    active?.renderer?.aim((event.clientX / w) * 2 - 1, (event.clientY / h) * 2 - 1);
  };
  const onKey = (event) => {
    if (event.key === "Escape" && entered) settle();
  };
  // v72: park both engines' rAF loops while the tab is hidden and resume when
  // it comes back; start()/stop() reset their own last-timestamp, so the
  // resumed frame's dt is clamped by the frame() caps (48/64 ms).
  const onVisibility = () => {
    if (!active) return;
    const current = active.renderer;
    const cloud2d = cloudRenderer;
    if (document.hidden) {
      if (current) current.stop();
      if (cloud2d && cloud2d !== current) cloud2d.stop();
    } else {
      if (current) current.start();
      if (cloud2d && cloud2d !== current) cloud2d.start();
    }
  };

  window.addEventListener("resize", onResize);
  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("keydown", onKey);
  document.addEventListener("visibilitychange", onVisibility);
  const unsub = subscribe(updateCounts);

  paintSound();
  applyLayout();
  // v72: the 2D canvas starts in "filaments" mode (set by the renderer), so
  // the 2,200-point silhouette never flashes while the model loads; the GLB
  // crossfade below hands it the silhouette. If the GLB chain fails, the
  // fallback paths below restore "full".
  renderer.start();

  active = { renderer, onResize, onMove, onKey, onVisibility, onDragMove, onDragEnd, unsub, settle };
  if (document.hidden) onVisibility();

  // Try to upgrade to the real 3D model. The point cloud keeps running until
  // the GLB engine is ready; on any failure (no WebGL, fetch error, bad file)
  // it stays as the fallback and the hint element is simply restored.
  const hintIdle = hint.textContent;
  hint.textContent = "Loading the Brain…";
  hint.setAttribute("data-loading", "");
  createGlbBrainRenderer(stage, { palette })
    .then((glb) => {
      if (!glb || !active || active.renderer !== renderer) {
        glb?.destroy();
        // Fallback: the v66 point cloud becomes the visible brain again.
        renderer.setMode("full");
        hint.textContent = hintIdle;
        hint.removeAttribute("data-loading");
        return;
      }
      stage.insertBefore(glb.canvas, canvas);
      // Crossfade: the 2D point cloud has been the visible brain until now;
      // fade the model in over one beat instead of hard-swapping the frame.
      // A forced reflow makes the transition reliably run even on the same
      // task that inserted the canvas.
      glb.canvas.style.opacity = "0";
      glb.canvas.style.transition = "opacity 260ms ease-out";
      void glb.canvas.offsetWidth;
      glb.canvas.style.opacity = "1";
      glb.canvas.addEventListener(
        "transitionend",
        () => {
          glb.canvas.style.transition = "";
        },
        { once: true },
      );
      glb.resize(window.innerWidth, window.innerHeight);
      glb.setViewport(layout.cx, layout.cy, layout.scale * GLB_FIT);
      if (entered) glb.burst();
      glb.start();
      // Hand the silhouette to the model; the 2D canvas keeps only the
      // eight branch filaments. applyLayout() and the pointer handlers now
      // reach the live engine through active.renderer.
      renderer.setMode("filaments");
      active.renderer = glb;
      // v69: the swap above replaced the facade the enter()/settle() handlers
      // captured, so their burst()/settle() reached only the 3D engine and the
      // 2D filament canvas stayed at bloom 0 — no lines, no pulses. Re-fire
      // both engines' ignition so the 8 cobalt-cyan filaments render.
      if (entered) renderer.burst();
      renderer.setTargets(layout.targets);
      // A card already under the pointer when the model lands keeps its light.
      if (hovered >= 0) setHover(hovered);
      hint.textContent = hintIdle;
      hint.removeAttribute("data-loading");
      if (entered) {
        hint.setAttribute("aria-hidden", "true");
        hint.tabIndex = -1;
      }
      applyLayout();
    })
    .catch(() => {
      // Fallback: the v66 point cloud becomes the visible brain again.
      renderer.setMode("full");
      hint.textContent = hintIdle;
      hint.removeAttribute("data-loading");
    });

  if (route && route.query.get("open") === "1") enter();
}
