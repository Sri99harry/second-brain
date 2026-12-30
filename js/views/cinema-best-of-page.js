import { cinemaRecords as all } from "../cinema/metadata.js";
// Glue for Antigravity's Best of Cinema view (js/cinema/ratings/best-of-cinema-view.js).
// Derives its catalog from the existing node store through the same read-only
// adapter the libraries use; no record is written.
import { getSettings } from "../store.js";
import { go } from "../util.js";
import { normalizeFormatState } from "../cinema-library-adapter.js";
import { mountBestOfCinema } from "../cinema/ratings/best-of-cinema-view.js";
import { withPreviewOverlay } from "../cinema/ratings/preview-store.js";

const FORMAT_SETTING = "cinemaFormats";

function formatList() {
  const state = normalizeFormatState(getSettings()[FORMAT_SETTING]);
  return Array.isArray(state.formats) ? state.formats.map((f) => ({ id: f.id, name: f.name })) : [];
}

function titleNodes() {
  return all()
    .filter((node) => node.type === "movie" || node.type === "series")
    .map(withPreviewOverlay);
}

export function renderCinemaBestOfPage(view, scope = null) {
  view.innerHTML = "";
  const note = document.createElement("div");
  note.className = "cinema-readonly stage2-preview-note";
  note.setAttribute("role", "note");
  note.textContent =
    "Rankings use the 75-point ratings available in this library.";
  const host = document.createElement("div");
  host.className = "stage2-best-of";
  view.append(note, host);

  const mount = mountBestOfCinema(host, {
    titles: scope ? scope.titles.map(node => ({ ...withPreviewOverlay(node), formatId: scope.id, formatName: scope.name })) : titleNodes(),
    formats: scope ? [{ id: scope.id, name: scope.name }] : formatList(),
    onBack: () => go(scope?.href() ?? "/cinema"),
    onOpenTitle: ({ titleId }) => {
      if (titleId != null) go(`/cinema/title/${encodeURIComponent(titleId)}`);
    },
    onOpenEpisode: ({ titleId }) => {
      if (titleId != null) go(`/cinema/title/${encodeURIComponent(titleId)}`);
    },
    onRateTitle: ({ titleId, targetRef }) => {
      if (titleId == null) return;
      const base = `/cinema/title/${encodeURIComponent(titleId)}/rate`;
      if (targetRef?.seasonNumber != null && targetRef?.episodeNumber != null) {
        go(`${base}/episode/${targetRef.seasonNumber}/${targetRef.episodeNumber}`);
      } else if (targetRef?.seasonNumber != null) {
        go(`${base}/season/${targetRef.seasonNumber}`);
      } else {
        go(base);
      }
    },
  });
  return mount;
}
