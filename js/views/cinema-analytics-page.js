import { cinemaRecords as all } from "../cinema/metadata.js";
// Glue for Cinema Analytics (js/cinema/analytics/analytics.js + view.js).
// All calculations stay inside the component's calculateAnalytics; this page
// only feeds it the existing node store through js/cinema/analytics-adapter.js
// (which reuses the viewing and rating engines) and renders the view.
import { getSettings, openCinemaDetails, openCinemaNotebook } from "../store.js";
import { normalizeFormatState } from "../cinema-library-adapter.js";
import { buildAnalyticsData } from "../cinema/analytics-adapter.js";
import { mountCinemaAnalytics } from "../cinema/analytics/view.js";

const FORMAT_SETTING = "cinemaFormats";

export function renderCinemaAnalyticsPage(view) {
  view.innerHTML = "";
  const note = document.createElement("div");
  note.className = "cinema-readonly stage2-preview-note";
  note.setAttribute("role", "note");
  note.textContent =
    "Analytics includes ratings and viewing history saved on this device.";
  const host = document.createElement("div");
  host.className = "stage3-analytics";
  view.append(note, host);

  const formatState = normalizeFormatState(getSettings()[FORMAT_SETTING]);
  const titles=all().filter(node=>node.type==="movie"||node.type==="series");
  const byTitle=Object.fromEntries(titles.map(node=>[node.id,openCinemaDetails(node.id)]));
  const notebook=openCinemaNotebook();
  const data = buildAnalyticsData(titles, formatState, {byTitle,journalEntries:notebook.entries,artReferences:notebook.references});
  const mount = mountCinemaAnalytics(host, data);

  const footer = document.createElement("p");
  footer.className = "stage2-back-row";
  footer.innerHTML = `<a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>`;
  view.append(footer);
  return mount;
}
