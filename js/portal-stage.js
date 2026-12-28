// ── one portal machine, shared by Cinema and Books ─────────────────────────
// `#/cinema` and `#/books` are the same composition: a rendered object in an
// obsidian void, an invisible hero that takes the click and the drag, and a
// ring of eight worlds that blooms in on ignition (State B) and folds away on
// Escape (State A). This module owns the mechanics so the two rooms cannot
// drift; each view supplies its own renderer, copy and cards.
//
// Filaments are measured, not designed: each card's machine-facing edge is
// joined to its own point on the object's silhouette. The points come from the
// renderer's 3D projection, so the lines stay glued while the object sways,
// tilts and answers the pointer. A slot left empty by a zero-count world draws
// no line at all (`data-empty`), so nothing points at nothing.

function stagePointFor(stage, renderer, canvasEl, point) {
  const stageBox = stage.getBoundingClientRect();
  const canvasBox = (renderer.canvas ?? canvasEl).getBoundingClientRect();
  return { x: canvasBox.left - stageBox.left + point.x, y: canvasBox.top - stageBox.top + point.y, stageBox };
}

function cardAnchor(card, fallback) {
  const raw = card.dataset.anchor;
  return raw === undefined || raw === "" ? fallback : Number(raw);
}

export function drawFilaments(stage, svg, renderer, canvasEl) {
  const { stageBox } = stagePointFor(stage, renderer, canvasEl, { x: 0, y: 0 });
  if (!stageBox.width) return 0;
  const parts = [];
  let i = 0;
  for (const card of stage.querySelectorAll(".portal-node")) {
    const index = cardAnchor(card, i);
    i += 1;
    if (card.dataset.empty === "true") continue;
    const badge = card.querySelector(".portal-node-badge") ?? card;
    const b = badge.getBoundingClientRect();
    const sx = (card.dataset.side === "right" ? b.left : b.right) - stageBox.left;
    const sy = b.top - stageBox.top + b.height / 2;
    const far = stagePointFor(stage, renderer, canvasEl, renderer.anchorPoint(index));
    const cx = sx + (far.x - sx) * 0.58;
    const cy = sy + (far.y - sy) * 0.14;
    parts.push(
      `<path class="portal-filament" style="--i:${index}" data-anchor="${index}" data-sx="${sx.toFixed(1)}" data-sy="${sy.toFixed(1)}" data-cx="${cx.toFixed(1)}" data-cy="${cy.toFixed(1)}" d="M${sx.toFixed(1)} ${sy.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${far.x.toFixed(1)} ${far.y.toFixed(1)}" />`,
    );
  }
  svg.setAttribute("viewBox", `0 0 ${Math.round(stageBox.width)} ${Math.round(stageBox.height)}`);
  svg.innerHTML = parts.join("");
  for (const path of svg.querySelectorAll("path")) {
    path.style.setProperty("--len", `${path.getTotalLength()}`);
    path.classList.add("is-drawn");
  }
  return parts.length;
}

// Cheap per-frame pass: keeps each filament's far end on its own anchor as the
// object breathes, sways and answers the pointer, without rebuilding the paths.
function followAnchors(controller, stage, svg, renderer, canvasEl) {
  if (!controller.live || !controller.lit) {
    controller.anchorRaf = 0;
    return;
  }
  const stageBox = stage.getBoundingClientRect();
  const canvasBox = (renderer.canvas ?? canvasEl).getBoundingClientRect();
  const ox = canvasBox.left - stageBox.left;
  const oy = canvasBox.top - stageBox.top;
  for (const path of svg.querySelectorAll("path")) {
    const anchor = renderer.anchorPoint(Number(path.dataset.anchor) || 0);
    path.setAttribute(
      "d",
      `M${path.dataset.sx} ${path.dataset.sy} Q${path.dataset.cx} ${path.dataset.cy} ${(ox + anchor.x).toFixed(1)} ${(oy + anchor.y).toFixed(1)}`,
    );
  }
  controller.anchorRaf = requestAnimationFrame(() => followAnchors(controller, stage, svg, renderer, canvasEl));
}

// The canvas spans the whole stage so the light can reach past the cards; the
// object itself is framed inside the hero's box, which stays the hit target.
export function fitRenderer(renderer, canvasEl, heroEl) {
  const box = canvasEl.getBoundingClientRect();
  const w = Math.max(1, box.width);
  const h = Math.max(1, box.height);
  let frame = null;
  const hero = heroEl?.getBoundingClientRect();
  if (hero && hero.width > 1 && hero.height > 1) {
    frame = { x: hero.left - box.left, y: hero.top - box.top, w: hero.width, h: hero.height };
  }
  renderer.resize(w, h, frame);
}

// Mounts States A/B over a view that already rendered this markup shape:
//   .portal-stage > canvas + .portal-center(.portal-hero, .portal-hint) +
//   svg.portal-filaments + nav#portal-ring > .portal-node[data-anchor]
export function mountPortal(view, options) {
  const stage = view.querySelector(".portal-stage");
  const heroEl = view.querySelector(".portal-hero");
  const ring = view.querySelector("#portal-ring");
  const hintText = view.querySelector("#portal-hint-text");
  const filaments = view.querySelector(".portal-filaments");
  const canvasEl = view.querySelector(".projector-canvas, .portal-canvas");
  const renderer = options.renderer;
  const idleHint = options.idleHint;
  const litHint = options.litHint;

  const controller = {
    live: true,
    lit: false,
    renderer,
    onKey: null,
    observer: null,
    onMove: null,
    onResize: null,
    anchorRaf: 0,
    onDragMove: null,
    onDragEnd: null,
    stop() {
      if (!controller.live) return;
      controller.live = false;
      if (controller.onKey) window.removeEventListener("keydown", controller.onKey);
      if (controller.onMove) stage.removeEventListener("pointermove", controller.onMove);
      if (controller.onResize) window.removeEventListener("resize", controller.onResize);
      if (controller.onDragMove) window.removeEventListener("pointermove", controller.onDragMove);
      if (controller.onDragEnd) {
        window.removeEventListener("pointerup", controller.onDragEnd);
        window.removeEventListener("pointercancel", controller.onDragEnd);
      }
      if (heroEl) heroEl.removeEventListener("pointerdown", onPointerDown);
      if (controller.observer) controller.observer.disconnect();
      if (controller.anchorRaf) cancelAnimationFrame(controller.anchorRaf);
      renderer.destroy();
    },
  };

  if (canvasEl) {
    canvasEl.__portalRenderer = renderer;
    // Older probes look for this name on the Cinema canvas.
    canvasEl.__cinemaRenderer = renderer;
    canvasEl.__booksRenderer = renderer;
  }

  fitRenderer(renderer, canvasEl, heroEl);
  renderer.start();

  const redraw = () => {
    if (!controller.lit) return;
    drawFilaments(stage, filaments, renderer, canvasEl);
  };

  const setLit = (lit) => {
    controller.lit = lit;
    renderer.setLit(lit);
    if (!lit) renderer.burst();
    heroEl.classList.toggle("is-lit", lit);
    heroEl.setAttribute("aria-pressed", lit ? "true" : "false");
    hintText.innerHTML = lit ? litHint : idleHint;
    ring.setAttribute("aria-hidden", lit ? "false" : "true");
    if (lit) {
      // Reveal first, then flood the state in on the next frame: the cards'
      // opacity/translate transitions only run from a painted starting style.
      ring.hidden = false;
      requestAnimationFrame(() => {
        stage.classList.add("is-lit");
        requestAnimationFrame(redraw);
        if (!controller.anchorRaf) {
          controller.anchorRaf = requestAnimationFrame(() =>
            followAnchors(controller, stage, filaments, renderer, canvasEl),
          );
        }
      });
    } else {
      // Filaments belong to State B only: leaving the paths behind drew stray
      // lines across the whole stage after Escape.
      if (controller.anchorRaf) cancelAnimationFrame(controller.anchorRaf);
      controller.anchorRaf = 0;
      filaments.innerHTML = "";
      stage.classList.remove("is-lit");
      ring.hidden = true;
    }
    options.onLit?.(lit);
  };
  controller.setLit = setLit;

  // The stage changes height in both directions — the cards arrive on ignite
  // and leave on Escape — and the canvas spans it, so every change has to
  // re-fit the object or the picture is stretched.
  controller.observer = new ResizeObserver(() => {
    fitRenderer(renderer, canvasEl, heroEl);
    if (controller.lit) requestAnimationFrame(redraw);
  });
  controller.observer.observe(stage);

  // Pointer tilt: the object answers the hand, and the filaments follow it
  // through the renderer's own projection. Aim is measured inside the hero so
  // the resting pose sits under the pointer wherever the hero lands in the grid.
  controller.onMove = (event) => {
    const box = heroEl.getBoundingClientRect();
    if (!box.width) return;
    const nx = ((event.clientX - box.left) / box.width) * 2 - 1;
    const ny = ((event.clientY - box.top) / box.height) * 2 - 1;
    renderer.aim(Math.max(-1.4, Math.min(1.4, nx)), Math.max(-1.4, Math.min(1.4, ny)));
  };
  controller.onResize = () => fitRenderer(renderer, canvasEl, heroEl);
  stage.addEventListener("pointermove", controller.onMove);
  window.addEventListener("resize", controller.onResize);

  // Drag to orbit: the drag starts on the hero, move and release are tracked on
  // the window so the object keeps following a quick flick, and the click that
  // follows a real drag is swallowed so it does not toggle the state.
  let dragging = false;
  let dragFrom = null;
  let dragTravel = 0;
  let suppressClick = false;

  controller.onDragMove = (event) => {
    if (!dragging || !dragFrom) return;
    const dx = event.clientX - dragFrom.x;
    const dy = event.clientY - dragFrom.y;
    dragTravel += Math.abs(dx) + Math.abs(dy);
    dragFrom = { x: event.clientX, y: event.clientY };
    renderer.drag(dx, dy);
  };
  controller.onDragEnd = () => {
    if (!dragging) return;
    dragging = false;
    dragFrom = null;
    suppressClick = dragTravel > 6;
    heroEl.classList.remove("is-dragging");
    window.removeEventListener("pointermove", controller.onDragMove);
    window.removeEventListener("pointerup", controller.onDragEnd);
    window.removeEventListener("pointercancel", controller.onDragEnd);
  };

  function onPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    if (controller.lit) return;
    dragging = true;
    dragTravel = 0;
    suppressClick = false;
    dragFrom = { x: event.clientX, y: event.clientY };
    heroEl.classList.add("is-dragging");
    window.addEventListener("pointermove", controller.onDragMove);
    window.addEventListener("pointerup", controller.onDragEnd);
    window.addEventListener("pointercancel", controller.onDragEnd);
  }

  heroEl.addEventListener("pointerdown", onPointerDown);
  heroEl.addEventListener("click", () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const lit = !controller.lit;
    setLit(lit);
    if (lit) options.sound?.();
  });
  heroEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      heroEl.click();
    }
  });

  controller.onKey = (event) => {
    if (event.key === "Escape" && controller.lit) {
      setLit(false);
      heroEl.focus();
    }
  };
  window.addEventListener("keydown", controller.onKey);

  return controller;
}
