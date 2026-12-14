// The landing view: a living point-cloud brain that opens into eight branches.
// Everything here owns its own lifecycle — the renderer, the listeners and the
// store subscription are torn down by leaveBrain() when the router moves on.

import { all, stats, subscribe } from "../store.js";
import { go } from "../router.js";
import { esc } from "../util.js";
import { brainPalette, createBrainRenderer } from "../brain-renderer.js";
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

function countLabel(item) {
  const byType = stats().byType;
  const n = item.count(byType);
  if (n === 0 && item.zero) return item.zero;
  return `${fmt(n)} ${item.unit[n === 1 ? 0 : 1]}`;
}

let active = null;

export function leaveBrain() {
  if (!active) return;
  const { renderer, onResize, onMove, onKey, onUp, unsub } = active;
  active = null;
  window.removeEventListener("resize", onResize);
  window.removeEventListener("pointermove", onMove);
  window.removeEventListener("keydown", onKey);
  if (onUp) {
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
  }
  if (typeof unsub === "function") unsub();
  if (renderer) {
    renderer.stop();
    renderer.destroy();
  }
}

export function brainIsLive() {
  return Boolean(active);
}

// The browser check reads the live canvas through this: paint, then read back.
export function brainSample() {
  return active?.renderer?.sample?.() || null;
}

function computeLayout(w, h) {
  // Matches the CSS breakpoint for the compact card: below 900 the eight cards
  // go two columns wide under the brain, so the brain keeps the width it needs.
  const narrow = w < 900;
  if (narrow) {
    const pad = 12;
    const gap = 10;
    const barH = 64;
    const brainTop = barH + 6;
    // The brain owns the upper 62% of a phone screen: the PHOTON scale needs
    // the height, and the compact cards work at ~67px.
    const brainBottom = Math.max(brainTop + 140, h * 0.62);
    const cy = (brainTop + brainBottom) / 2 + 6;
    // The orbiting knot's widest measured projection is ~1.7 x scale, so
    // `scale` is bounded by the phone's width first (1.8 keeps a margin at any
    // attitude) and the brain band's height second.
    const scale = Math.min((w - 24) / 1.8, (brainBottom - brainTop) * 0.55);
    const areaTop = brainBottom + 12;
    const areaBottom = h - pad;
    const rows = 4;
    const cardW = (w - pad * 2 - gap) / 2;
    const cardH = Math.max(44, Math.min(80, (areaBottom - areaTop - gap * (rows - 1)) / rows));
    const targets = DESTINATIONS.map((_, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      return {
        x: pad + col * (cardW + gap) + cardW / 2,
        y: areaTop + row * (cardH + gap) + cardH / 2,
      };
    });
    return { narrow, pad, cx: w / 2, cy, scale, targets, cardW, cardH: Math.round(cardH), barH };
  }
  const pad = 32;
  const barH = 72;
  const cx = w / 2;
  const cy = h * 0.53;
  const gap = 20;
  // Cards shrink to 196 and pin to the outer edge, which is what buys the
  // brain its height. `scale` is the brain's radius in CSS pixels; a 3/4 view
  // of these ribbons measures ~1.42 x scale wide and ~1.08 x scale tall.
  const cardW = Math.max(150, Math.min(196, w / 2 - pad - gap - 20));
  const scale = Math.max(90, Math.min(h * 0.49, w / 2 - pad - cardW - gap));
  const targets = DESTINATIONS.map((_, i) => {
    const left = i < 4;
    const row = i % 4;
    const bandTop = barH + 34;
    const bandBottom = h - 44;
    const y = bandTop + ((row + 0.5) * (bandBottom - bandTop)) / 4;
    return {
      x: left ? pad + cardW / 2 : w - pad - cardW / 2,
      y: Math.max(barH + 28, Math.min(h - 32, y)),
    };
  });
  return { narrow, pad, cx, cy, scale, targets, cardW, cardH: 0, barH };
}

export function renderBrain(view, route) {
  leaveBrain();
  const nodes = DESTINATIONS.map((item, i) => `
    <a class="brain-node" href="${esc(item.href)}" data-brain-node="${esc(item.key)}" data-i="${i}" style="--i:${i}">
      <span class="brain-node-orbit" aria-hidden="true"></span>
      <span class="brain-node-icon" aria-hidden="true">${ICONS[item.key]}</span>
      <span class="brain-node-text">
        <span class="brain-node-num">${esc(item.num)}</span>
        <span class="brain-node-title">${esc(item.title)}</span>
        <span class="brain-node-kicker">${esc(item.kicker)}</span>
        <span class="brain-node-count">${esc(countLabel(item))}</span>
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

  let layout = computeLayout(window.innerWidth, window.innerHeight);
  let entered = false;
  let drag = null;
  let dragged = false;

  function applyLayout() {
    const { w, h } = { w: window.innerWidth, h: window.innerHeight };
    layout = computeLayout(w, h);
    renderer.resize(w, h);
    renderer.setViewport(layout.cx, layout.cy, layout.scale);
    renderer.setTargets(layout.targets);
    root.style.setProperty("--brain-card-w", `${Math.round(layout.cardW)}px`);
    if (layout.cardH) root.style.setProperty("--brain-card-h", `${layout.cardH}px`);
    nodeEls.forEach((el, i) => {
      const t = layout.targets[i];
      el.style.transform = `translate(${Math.round(t.x)}px, ${Math.round(t.y)}px) translate(-50%, -50%)`;
    });
  }

  function updateCounts() {
    DESTINATIONS.forEach((item, i) => {
      if (countEls[i]) countEls[i].textContent = countLabel(item);
    });
  }

  function enter() {
    if (entered) return;
    entered = true;
    root.dataset.state = "bloom";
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
    // A drag ends in a click: only a tap that never moved enters.
    if (dragged) {
      dragged = false;
      return;
    }
    if (!entered) enter();
  });
  stage.addEventListener("pointerdown", (event) => {
    if (event.target.closest("[data-brain-node]")) return;
    if (event.button != null && event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0 };
    dragged = false;
  });

  nodeEls.forEach((el, i) => {
    el.addEventListener("pointerenter", () => {
      if (!entered) return;
      renderer.setHover(i);
      el.classList.add("is-lit");
      hoverSound();
    });
    el.addEventListener("pointerleave", () => {
      renderer.setHover(-1);
      el.classList.remove("is-lit");
    });
    el.addEventListener("focus", () => {
      renderer.setHover(i);
      el.classList.add("is-lit");
    });
    el.addEventListener("blur", () => {
      renderer.setHover(-1);
      el.classList.remove("is-lit");
    });
    el.addEventListener("click", () => {
      clickSound();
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
    renderer.aim((event.clientX / w) * 2 - 1, (event.clientY / h) * 2 - 1);
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    drag.moved += Math.hypot(dx, dy);
    if (drag.moved > 6) {
      dragged = true;
      stage.classList.add("is-dragging");
      renderer.drag(dx, dy);
    }
  };
  const onUp = (event) => {
    if (!drag) return;
    if (event && event.pointerId != null && event.pointerId !== drag.id) return;
    drag = null;
    stage.classList.remove("is-dragging");
  };
  const onKey = (event) => {
    if (event.key === "Escape" && entered) settle();
  };

  window.addEventListener("resize", onResize);
  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  window.addEventListener("keydown", onKey);
  const unsub = subscribe(updateCounts);

  paintSound();
  applyLayout();
  renderer.start();

  active = { renderer, onResize, onMove, onKey, onUp, unsub, settle };

  if (route && route.query.get("open") === "1") enter();
}
