import { all } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import { MEDIA_CATALOG, MEDIA_TYPES, groupForType } from "../catalog.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";

const CATEGORIES = Object.entries(MEDIA_CATALOG).map(([type, entry]) => ({
  key: type,
  label: entry.plural,
}));

const KINDS = [{ key: "all", label: "All" }, ...CATEGORIES];

const MEDIA = new Set(MEDIA_TYPES);

function entryFor(node) {
  return MEDIA_CATALOG[node.type] ?? null;
}

function artwork(node) {
  const meta = node.meta ?? {};
  const key = entryFor(node)?.artKey;
  return (key && meta[key]) || "";
}

function subtitle(node) {
  const meta = node.meta ?? {};
  const entry = entryFor(node);
  if (node.type === "book") {
    const bits = [meta.author, meta.year].filter(Boolean);
    return bits.length ? bits.join(" · ") : entry?.label ?? "Book";
  }
  if (node.type === "playlist") return meta.provider || entry?.label || "Playlist";
  const bits = [meta.year, (meta.genres ?? [])[0]].filter(Boolean);
  if (bits.length) return bits.join(" · ");
  return entry?.label ?? "Title";
}

function ratingOf(node) {
  const label = String(node.meta?.ratingLabel ?? "").trim();
  if (label) return label;
  const rating = Number(node.meta?.rating);
  return Number.isFinite(rating) && rating >= 1 ? `${rating}<span aria-hidden="true">/10</span>` : "";
}

function card(node) {
  const art = artwork(node);
  const rating = ratingOf(node);
  const variant = entryFor(node)?.artVariant ?? "";
  return `<a class="shelf-card" href="#/node/${esc(node.id)}">
      ${
        art
          ? `<span class="shelf-art ${variant}"><img src="${esc(art)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`
          : `<span class="shelf-art is-blank ${variant}" data-type="${esc(node.type)}"><span class="shelf-mark" aria-hidden="true">${TYPE_MARK[node.type]}</span></span>`
      }
      <span class="shelf-body">
        <span class="shelf-title">${esc(node.title)}</span>
        <span class="shelf-sub">${esc(subtitle(node))}</span>
        <span class="shelf-meta">${
          rating ? `<span class="shelf-rating">${rating}</span>` : ""
        }${node.tags.length ? `<span class="shelf-tag">#${esc(node.tags[0])}</span>` : ""}</span>
      </span>
    </a>`;
}

function emptyCopy(kind, mediaCount) {
  if (kind !== "all") {
    const entry = MEDIA_CATALOG[kind];
    if (entry) return { title: entry.emptyTitle, body: entry.emptyBody, group: entry.group };
  }
  if (!mediaCount) {
    return {
      title: "No shelves yet",
      body: "Tap + Add media and pick a Movie / Web Series, a Book or a Playlist — the poster, cover and player fill themselves in.",
    };
  }
  return { title: "Nothing in this shelf yet", body: "Pick a category above, then add something to it." };
}

export function renderShelves(view, route) {
  const kind = route.query.get("kind") ?? "all";
  const media = all()
    .filter((node) => MEDIA.has(node.type))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const counts = { all: media.length };
  for (const item of CATEGORIES) counts[item.key] = media.filter((node) => node.type === item.key).length;

  const shown = kind === "all" ? media : media.filter((node) => node.type === kind);

  const chips = KINDS.map((item) => {
    const active = item.key === kind;
    return `<a class="chip${active ? " is-active" : ""}" href="#/shelves${
      item.key === "all" ? "" : `?kind=${item.key}`
    }"${active ? ' aria-current="true"' : ""}>${esc(item.label)}<span class="n">${counts[item.key] ?? 0}</span></a>`;
  }).join("");

  const copy = emptyCopy(kind, media.length);

  view.innerHTML = `
    <div class="shelf-head">
      <div class="section-head">
        <h1 class="page-title">Shelves</h1>
        <span class="count">${media.length} ${media.length === 1 ? "item" : "items"}</span>
      </div>
      <button class="btn btn-primary" type="button" data-open-media data-open-media-group="${
        groupForType(kind)?.key ?? ""
      }">+ Add media</button>
    </div>
    <p class="lede">Films, series, books and playlists in one place. Search once and the details fill themselves in.</p>

    <div class="chips" role="group" aria-label="Filter shelves">${chips}</div>

    ${
      shown.length
        ? `<div class="shelf-grid" id="shelf-grid">${shown.map(card).join("")}</div>`
        : `<div id="shelf-grid">${emptyState({
            ...copy,
            actionLabel: "+ Add media",
            actionAttr: `data-open-media${copy.group ? ` data-open-media-group="${esc(copy.group)}"` : ""}`,
          })}</div>`
    }
  `;

  view.querySelectorAll(".shelf-art img").forEach((img) => {
    img.addEventListener("error", () => {
      const art = img.closest(".shelf-art");
      img.remove();
      art?.classList.add("is-blank");
    });
  });
}
