import { all } from "../store.js";
import { TYPE_LABEL, TYPE_MARK } from "../parser.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";

const KINDS = [
  { key: "all", label: "All" },
  { key: "movie", label: "Movies" },
  { key: "book", label: "Books" },
  { key: "playlist", label: "Playlists" },
];

const MEDIA_TYPES = new Set(["movie", "book", "playlist"]);

function artwork(node) {
  const meta = node.meta ?? {};
  if (node.type === "book") return meta.cover || "";
  if (node.type === "playlist") return meta.thumb || "";
  return meta.poster || "";
}

function subtitle(node) {
  const meta = node.meta ?? {};
  if (node.type === "book") {
    const bits = [meta.author, meta.year].filter(Boolean);
    return bits.length ? bits.join(" · ") : "Book";
  }
  if (node.type === "playlist") return meta.provider || "Playlist";
  const bits = [meta.year, (meta.genres ?? [])[0]].filter(Boolean);
  if (bits.length) return bits.join(" · ");
  return meta.mediaType === "tv" ? "Series" : "Film";
}

function ratingOf(node) {
  const rating = Number(node.meta?.rating);
  return Number.isFinite(rating) && rating >= 1 ? rating : 0;
}

function card(node) {
  const art = artwork(node);
  const rating = ratingOf(node);
  return `<a class="shelf-card" href="#/node/${esc(node.id)}">
      ${
        art
          ? `<span class="shelf-art"><img src="${esc(art)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`
          : `<span class="shelf-art is-blank" data-type="${esc(node.type)}"><span class="shelf-mark" aria-hidden="true">${TYPE_MARK[node.type]}</span></span>`
      }
      <span class="shelf-body">
        <span class="shelf-title">${esc(node.title)}</span>
        <span class="shelf-sub">${esc(subtitle(node))}</span>
        <span class="shelf-meta">${
          rating ? `<span class="shelf-rating">${rating}<span aria-hidden="true">/10</span></span>` : ""
        }${node.tags.length ? `<span class="shelf-tag">#${esc(node.tags[0])}</span>` : ""}</span>
      </span>
    </a>`;
}

export function renderShelves(view, route) {
  const kind = route.query.get("kind") ?? "all";
  const nodes = all();
  const media = nodes
    .filter((node) => MEDIA_TYPES.has(node.type))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const counts = {
    all: media.length,
    movie: media.filter((node) => node.type === "movie").length,
    book: media.filter((node) => node.type === "book").length,
    playlist: media.filter((node) => node.type === "playlist").length,
  };

  const shown = kind === "all" ? media : media.filter((node) => node.type === kind);

  const chips = KINDS.map((item) => {
    const active = item.key === kind;
    return `<a class="chip${active ? " is-active" : ""}" href="#/shelves${
      item.key === "all" ? "" : `?kind=${item.key}`
    }"${active ? ' aria-current="true"' : ""}>${esc(item.label)}<span class="n">${counts[item.key]}</span></a>`;
  }).join("");

  const emptyCopy = {
    all: {
      title: "No shelves yet",
      body: "Add a movie, book or playlist from + and it lands here with its poster, cover or player.",
    },
    movie: {
      title: "No films or series yet",
      body: "Open + , pick Movie, then search TMDB to fill the poster, year and genres without typing them.",
    },
    book: {
      title: "No books yet",
      body: "Open + , pick Book, then search Open Library to pull the cover, author and year in one tap.",
    },
    playlist: {
      title: "No playlists yet",
      body: "Open + , pick Playlist, and paste a YouTube or Spotify link to get a player inside the node.",
    },
  }[kind] ?? {};

  view.innerHTML = `
    <div class="section-head" style="margin-bottom: var(--s4)">
      <h1 class="page-title">Shelves</h1>
      <span class="count">${media.length} ${media.length === 1 ? "item" : "items"}</span>
    </div>

    <div class="chips" role="group" aria-label="Filter shelves">${chips}</div>

    ${
      shown.length
        ? `<div class="shelf-grid" id="shelf-grid">${shown.map(card).join("")}</div>`
        : `<div id="shelf-grid">${emptyState({ ...emptyCopy, actionLabel: "Capture something", actionAttr: "data-open-capture" })}</div>`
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
