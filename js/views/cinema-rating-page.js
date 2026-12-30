import { cinemaRecords as all } from "../cinema/metadata.js";
import { openCinemaDetails } from "../store.js";
import { esc, go } from "../util.js";
import { mountRatingEditor } from "../cinema/ratings/rating-editor.js";
import { previewOverlay } from "../cinema/ratings/preview-store.js";

function cinemaTitles() {
  return all().filter((node) => node.type === "movie" || node.type === "series");
}

function seasonsFor(node) {
  const meta = node.meta || {};
  if (Array.isArray(meta.seasonDetails) && meta.seasonDetails.length) return meta.seasonDetails;
  if (Array.isArray(meta.seasons)) return meta.seasons;
  return [];
}

function legacyFor(node) {
  const meta = node.meta || {};
  if (meta.ratingLabel == null && meta.rating == null) return null;
  return { rating: meta.rating ?? null, ratingLabel: meta.ratingLabel ?? null };
}

export function ratingEditorConfigFor(node, targetRef = {}) {
  const meta = node.meta || {};
  const overlay = previewOverlay(node.id);
  const viewingSessions = (overlay.viewingData ?? meta.viewingHistory)?.sessions ?? [];
  return {
    titleId: node.id,
    titleName: node.title || "Untitled",
    subtitle: meta.originalTitle || "",
    kind: node.type === "series" ? "series" : "movie",
    episodic: node.type === "series",
    status: meta.status || "",
    manualFavorite: meta.favorite === true || meta.manualFavorite === true,
    legacy: legacyFor(node),
    seasons: seasonsFor(node),
    runtime: meta.runtime ?? null,
    episodeRuntime: meta.episodeRuntime ?? null,
    ratingData: overlay.ratingData ?? meta.cinemaRating ?? null,
    viewingSessions,
    targetRef: {
      ...targetRef,
      viewingId: viewingSessions.find(s => s.id === targetRef.viewingId)?.id,
      episodeStatus: targetRef.episodeNumber != null && viewingSessions.some(s =>
        s.scope === "episode" && s.completed !== false &&
        Number(s.seasonNumber) === Number(targetRef.seasonNumber) &&
        Number(s.episodeNumber) === Number(targetRef.episodeNumber)) ? "Completed" : null,
    },
  };
}

function parseTarget(options) {
  const target = {viewingId: options.viewingId};
  if (options.scope === "season" && Number.isFinite(Number(options.seasonNumber))) {
    target.seasonNumber = Number(options.seasonNumber);
  }
  if (options.scope === "episode" && Number.isFinite(Number(options.episodeNumber))) {
    target.seasonNumber = Number(options.seasonNumber) || 1;
    target.episodeNumber = Number(options.episodeNumber);
  }
  return target;
}

export function renderCinemaRatingPage(view, titleId, options = {}) {
  const node = cinemaTitles().find((n) => n.id === titleId);
  if (!node) {
    view.innerHTML = `
      <header class="cinema-head">
        <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
        <div class="section-head"><h2>Title not found</h2></div>
      </header>
      <div class="section-head"><p>This title is not in the library, so it cannot be rated.</p></div>`;
    return;
  }
  view.innerHTML = "";
  const banner = document.createElement("div");
  banner.className = "cinema-readonly stage2-preview-note";
  banner.setAttribute("role", "note");
  banner.textContent =
    "Advanced ratings sync when Cinema cloud sync is enabled. Your basic rating is preserved.";
  const host = document.createElement("div");
  host.className = "stage2-rating-editor";
  view.append(banner, host);

  let editor = null;
  const backPath = `/cinema/title/${encodeURIComponent(node.id)}`;
  const local = openCinemaDetails(node.id);
  const config = {
    ...ratingEditorConfigFor(node, parseTarget(options)),
    ...(options.scope ? { scope: options.scope } : {}),
    persistRating: ratingData => local.save({ratingData}),
    onCancel: () => go(backPath),
  };
  editor = mountRatingEditor(host, config);

  // Component has its own header/back; keep a persistent link for reliability.
  const footer = document.createElement("p");
  footer.className = "stage2-back-row";
  footer.innerHTML = `<a class="cinema-back" href="#${esc(backPath)}"><span aria-hidden="true">←</span> Back to title</a>`;
  view.append(footer);
  return editor;
}
