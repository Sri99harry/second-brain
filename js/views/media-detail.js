import { backlinksOf, get, save, storageStatus } from "../store.js";
import { BOOK_STATUS_GROUPS, CINEMA_STATUS_DEFAULT, CINEMA_STATUS_GROUPS, isCinemaType } from "../catalog.js";
import { TYPE_LABEL } from "../parser.js";
import { esc, hueOf, posterPair } from "../util.js";

// A detail sheet for one title: art, status and rating you can change in place,
// the synopsis and cast that came in with the import, and the note itself. It
// opens over the shelf instead of a full page, so you can settle a shelf and
// keep going. Everything it writes goes through save(), the same path the node
// page uses.

const KINDS = {
  movie: "cinema",
  "tv series": "cinema",
  sitcom: "cinema",
  miniseries: "cinema",
  docuseries: "cinema",
  documentary: "cinema",
  "short film": "cinema",
  special: "cinema",
  book: "book",
};

const layerId = "media-detail-layer";
let openState = null;

function statusGroupsFor(node) {
  return KINDS[String(node.type ?? "").toLowerCase()] === "book"
    ? BOOK_STATUS_GROUPS
    : CINEMA_STATUS_GROUPS;
}

function artHtml(node) {
  const art = String((node.type === "book" ? node.meta?.cover : node.meta?.poster) ?? "").trim();
  const genre = [node.meta?.genres ?? []].flat().filter(Boolean)[0] || node.type;
  const tint = hueOf(genre);
  if (art) {
    const { full, small } = posterPair(art);
    const veil =
      small && small !== full
        ? `<span class="blur-veil" style="background-image:url('${esc(small)}')" aria-hidden="true"></span>`
        : "";
    return `<span class="detail-poster blur-up" style="--tint:${tint}">${veil}<img src="${esc(
      full,
    )}" alt="" decoding="async" referrerpolicy="no-referrer" /></span>`;
  }
  const letter = String(node.title ?? "?").trim().charAt(0).toUpperCase() || "?";
  return `<span class="detail-poster is-blank" style="--tint:${tint}"><span class="cover-monogram" aria-hidden="true">${esc(
    letter,
  )}</span></span>`;
}

function statusSelect(node) {
  const current = String(node.meta?.status ?? "").trim() || (isCinemaType(node.type) ? CINEMA_STATUS_DEFAULT : "");
  const groups = statusGroupsFor(node);
  const known = groups.some((group) => group.statuses.includes(current));
  const empty = known
    ? ""
    : `<option value="${esc(current)}" selected>${esc(current || "No status yet")}</option>`;
  return `<select class="select" id="detail-status" data-detail-field="status">${empty}${groups
    .map(
      (group) =>
        `<optgroup label="${esc(group.label)}">${group.statuses
          .map(
            (status) =>
              `<option value="${esc(status)}"${status === current ? " selected" : ""}>${esc(
                status,
              )}</option>`,
          )
          .join("")}</optgroup>`,
    )
    .join("")}</select>`;
}

function ratingSelect(node) {
  // Older and imported titles carry a "9/10" label but no numeric rating, so
  // read the label before falling back to "Not rated".
  const fromLabel = Number(/^(\d+(?:\.\d+)?)/.exec(String(node.meta?.ratingLabel ?? "").trim())?.[1] ?? NaN);
  const score = Number(node.meta?.rating ?? 0) || (Number.isFinite(fromLabel) ? Math.round(fromLabel) : 0);
  const current = Math.min(10, Math.max(0, score));
  const options = ['<option value="">Not rated</option>'];
  for (let score = 1; score <= 10; score += 1) {
    options.push(`<option value="${score}"${score === current ? " selected" : ""}>${score}/10</option>`);
  }
  return `<select class="select" id="detail-rating" data-detail-field="rating">${options.join("")}</select>`;
}

function chips(values) {
  return values.length
    ? `<ul class="detail-cast">${values
        .map((value) => `<li>${esc(value)}</li>`)
        .join("")}</ul>`
    : "";
}

function listOf(value) {
  return [value ?? []]
    .flat()
    .map((item) => String(item ?? "").trim())
    .filter(Boolean);
}

function peopleNames(entries) {
  return listOf(entries.map((entry) => (typeof entry === "string" ? entry : entry?.name)));
}

function factHtml(label, text) {
  const value = String(text ?? "").trim();
  return value ? `<p class="detail-fact"><span>${esc(label)}</span> ${esc(value)}</p>` : "";
}

function writersLines(writers) {
  if (!writers || typeof writers !== "object") return [];
  const labels = [
    ["story", "Story"],
    ["screenplay", "Screenplay"],
    ["dialogue", "Dialogue"],
    ["other", "Writer"],
  ];
  return labels
    .map(([key, label]) => {
      const names = peopleNames(Array.isArray(writers[key]) ? writers[key] : []);
      return names.length ? `${label}: ${names.join(", ")}` : "";
    })
    .filter(Boolean);
}

function seasonsText(meta) {
  const seasons = Array.isArray(meta.seasonDetails) ? meta.seasonDetails : [];
  return seasons
    .map((season) => {
      const bits = [season.name || `Season ${season.seasonNumber}`];
      if (season.episodeCount != null) bits.push(`${season.episodeCount} episodes`);
      if (season.airDate) bits.push(season.airDate);
      return bits.join(" · ");
    })
    .join(" | ");
}

function trailersHtml(trailers) {
  const items = (Array.isArray(trailers) ? trailers : []).filter((item) => item && item.key);
  if (!items.length) return "";
  return `<p class="detail-fact"><span>Trailers</span></p><ul class="detail-cast">${items
    .map(
      (item) =>
        `<li><a href="https://www.youtube.com/watch?v=${encodeURIComponent(item.key)}" target="_blank" rel="noopener noreferrer">${esc(
          item.name || item.type || "Trailer",
        )}</a></li>`,
    )
    .join("")}</ul>`;
}

const PROVIDER_GROUPS = [
  ["flatrate", "Stream"],
  ["free", "Free"],
  ["ads", "With ads"],
  ["rent", "Rent"],
  ["buy", "Buy"],
];

function providersHtml(providers) {
  if (!providers || typeof providers !== "object" || !providers.region) return "";
  const label = `Where to watch (${providers.region})`;
  if (providers.listed === false) return factHtml(label, "No TMDB listing for this region");
  const parts = PROVIDER_GROUPS.map(([key, name]) => {
    const names = peopleNames(Array.isArray(providers[key]) ? providers[key] : []);
    return names.length ? `${name}: ${names.join(", ")}` : "";
  }).filter(Boolean);
  const link = /^https?:\/\//i.test(String(providers.link ?? ""))
    ? ` <a href="${esc(providers.link)}" target="_blank" rel="noopener noreferrer">TMDB availability</a>`
    : "";
  return `<p class="detail-fact"><span>${esc(label)}</span> ${esc(
    parts.length ? parts.join(" · ") : "No providers listed for this region",
  )}</p>${link}`;
}

function tmdbRatingHtml(meta) {
  const rating = Number(meta.tmdbRating);
  const votes = Number(meta.tmdbVoteCount);
  if (meta.tmdbRating == null || !Number.isFinite(rating)) return "";
  const voteText = meta.tmdbVoteCount != null && Number.isFinite(votes) ? ` from ${votes} votes` : "";
  return factHtml("TMDB rating", `${rating.toFixed(1)}/10${voteText}`);
}

function bodyHtml(node) {
  const meta = node.meta ?? {};
  const isBook = String(node.type).toLowerCase() === "book";
  const kicker = [TYPE_LABEL[node.type] ?? node.type, meta.year, meta.runtime]
    .filter(Boolean)
    .join(" · ");
  const synopsis = String(meta.overview ?? meta.description ?? "").trim();
  const cast = isBook
    ? listOf(meta.authors ?? meta.author)
    : Array.isArray(meta.cast) && meta.cast.length
      ? meta.cast.map((person) =>
          person?.character ? `${person.name} as ${person.character}` : String(person?.name ?? ""),
        )
      : listOf(meta.actors);
  const people = cast;
  const peopleLabel = isBook ? "Written by" : "Cast";
  const episodes = isBook ? "" : String(meta.episodes ?? "").trim();
  const linkCount = backlinksOf(node).length;
  const originalTitle = String(meta.originalTitle ?? "").trim();
  const writerLines = isBook ? [] : writersLines(meta.writers);
  const seasonText = isBook ? "" : seasonsText(meta);

  return `<div class="detail-grid">
      <div class="detail-art">${artHtml(node)}</div>
      <div class="detail-main">
        <p class="detail-kicker">${esc(kicker)}</p>
        <h2 id="media-detail-title">${esc(node.title)}</h2>
        <div class="detail-fields">
          <label class="detail-field" for="detail-status">Status</label>
          ${statusSelect(node)}
          <label class="detail-field" for="detail-rating">Rating</label>
          ${ratingSelect(node)}
        </div>
        ${isBook ? "" : tmdbRatingHtml(meta)}
        ${
          !isBook && originalTitle && originalTitle !== String(node.title ?? "").trim()
            ? factHtml("Original title", originalTitle)
            : ""
        }
        ${isBook ? "" : factHtml("Original language", meta.originalLanguage)}
        ${isBook ? "" : factHtml("Production countries", listOf(meta.productionCountries).join(", "))}
        ${isBook ? "" : factHtml("Directors", listOf(meta.directors).join(", "))}
        ${isBook ? "" : factHtml("Creators", listOf(meta.creators).join(", "))}
        ${isBook ? "" : factHtml("Cinematographers", listOf(meta.cinematographers).join(", "))}
        ${isBook ? "" : factHtml("Editors", listOf(meta.editors).join(", "))}
        ${isBook ? "" : factHtml("Composers", listOf(meta.composers).join(", "))}
        ${isBook ? "" : factHtml("Writers", writerLines.join(" · "))}
        ${synopsis ? `<p class="detail-synopsis">${esc(synopsis)}</p>` : ""}
        ${episodes ? `<p class="detail-fact"><span>Episodes</span> ${esc(episodes)}</p>` : ""}
        ${seasonText ? factHtml("Seasons", seasonText) : ""}
        ${
          people.length
            ? `<p class="detail-fact"><span>${peopleLabel}</span></p>${chips(people)}`
            : ""
        }
        ${isBook ? "" : trailersHtml(meta.trailers)}
        ${isBook ? "" : providersHtml(meta.watchProviders)}
        <div class="detail-actions">
          <a class="btn" href="#/node/${esc(node.id)}" data-detail-goto>Open full page</a>
          ${
            linkCount
              ? `<span class="detail-links">${linkCount} linked from</span>`
              : `<span class="detail-links">Nothing links here yet</span>`
          }
        </div>
        <p class="detail-state" role="status" aria-live="polite"></p>
      </div>
    </div>`;
}

function focusables(sheet) {
  return Array.from(
    sheet.querySelectorAll(
      'a[href], button:not([disabled]), select:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.offsetParent !== null);
}

function onKeydown(event) {
  if (!openState) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeDetail();
    return;
  }
  if (event.key !== "Tab") return;
  const items = focusables(openState.sheet);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function closeDetail() {
  if (!openState) return;
  const { layer, trigger } = openState;
  // Removing the layer outright, not waiting on a transition: a repaint of the
  // shelf behind it must never be able to strand a dark scrim over the page.
  layer.remove();
  document.body.style.overflow = "";
  document.removeEventListener("keydown", onKeydown);
  openState = null;
  if (trigger?.isConnected) trigger.focus({ preventScroll: true });
}

function writeField(id, field, value) {
  // The sheet stays open while saves and remote changes replace the stored node.
  const node = get(id);
  if (!node) return null;
  const meta = { ...(node.meta ?? {}) };
  if (field === "status") {
    meta.status = value || meta.status || "";
  } else if (field === "rating") {
    meta.rating = value ? Number(value) : 0;
    meta.ratingLabel = value ? `${value}/10` : "";
  } else return null;
  // null: nothing to save (closed elsewhere); false: save refused or not
  // persisted, retryable.
  if (!save({ id, meta })) return false;
  return storageStatus() === "ok" ? true : false;
}

export function openDetail(id, trigger) {
  const node = get(id);
  if (!node) return false;
  closeDetail();

  document.getElementById(layerId)?.remove();
  const layer = document.createElement("div");
  layer.className = "sheet-layer detail-layer";
  layer.id = layerId;
  layer.innerHTML = `<div class="sheet-backdrop" data-detail-close></div>
    <div class="sheet detail-sheet" role="dialog" aria-modal="true" aria-labelledby="media-detail-title">
      <div class="sheet-grab" aria-hidden="true"></div>
      <div class="sheet-head">
        <span class="detail-eyebrow">Library</span>
        <button class="icon-btn" type="button" data-detail-close aria-label="Close details">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>
      <div class="detail-body">${bodyHtml(node)}</div>
    </div>`;

  document.body.appendChild(layer);
  document.body.style.overflow = "hidden";
  const sheet = layer.querySelector(".detail-sheet");
  openState = { layer, sheet, trigger, node };

  layer.addEventListener("click", (event) => {
    if (event.target.closest("[data-detail-close]")) {
      closeDetail();
      return;
    }
    if (event.target.closest("[data-detail-goto]")) closeDetail();
  });

  layer.addEventListener("change", (event) => {
    const field = event.target.closest("[data-detail-field]");
    if (!field) return;
    const outcome = writeField(id, field.dataset.detailField, field.value);
    if (outcome === null) {
      closeDetail();
      return;
    }
    const state = layer.querySelector(".detail-state");
    if (!outcome) {
      // Storage refused the write: keep the sheet open, show a retryable
      // error and revert the control to the stored value.
      if (state) state.textContent = "Couldn't save — storage is full or blocked. Try again.";
      const current = get(id);
      if (current) {
        field.value = field.dataset.detailField === "rating"
          ? (current.meta?.rating || "")
          : (current.meta?.status || "");
      }
      return;
    }
    if (state) {
      state.textContent =
        field.dataset.detailField === "rating" ? "Rating saved" : "Status saved";
    }
  });

  document.addEventListener("keydown", onKeydown);
  sheet.querySelector("[data-detail-close]")?.focus({ preventScroll: true });
  return true;
}

export function installMediaDetail() {
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.("[data-media-open]");
    if (!link) return;
    const id = link.dataset.mediaOpen;
    if (!id) return;
    if (openDetail(id, link)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });

  // Any navigation away from the shelf tears the sheet down, so a route change
  // can never leave it (or its scrim) floating over the next view.
  window.addEventListener("hashchange", () => closeDetail());
}
