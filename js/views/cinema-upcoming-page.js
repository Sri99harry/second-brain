import { cinemaRecords as all } from "../cinema/metadata.js";
// Glue for Cinema Upcoming (js/cinema/upcoming/view.js + model.js). The tracker
// is mounted inside the Cinema view (no new entrance category); followed series,
// release dates, season details and provider snapshots come from the volatile
// preview overlay in js/cinema/ratings/preview-store.js. No scheduling, network
// requests, notification delivery or persistence happens here.
import { go } from "../util.js";
import { mountCinemaUpcoming } from "../cinema/upcoming/view.js";
import { DEFAULT_REGION, providerState } from "../cinema/upcoming/model.js";
import { getPreviewUpcomingState, setPreviewUpcomingState } from "../cinema/ratings/preview-store.js";

function cinemaTitles() {
  return all().filter((node) => node.type === "movie" || node.type === "series");
}

// Regions already seen in stored or synthetic snapshots, so the filter lists
// where availability data actually exists.
function snapshotRegions(snapshots) {
  const out = [];
  for (const s of snapshots || []) {
    const region = String(s?.region || s?.watchProviders?.region || "").toUpperCase();
    if (region && !out.includes(region)) out.push(region);
  }
  return out;
}

export function upcomingData() {
  const titles = cinemaTitles();
  const state = getPreviewUpcomingState();
  return {
    titles,
    followedSeriesIds: [...state.followedSeriesIds],
    releaseDatesByTitle: { ...state.releaseDatesByTitle },
    seasonDetailsByTitle: { ...state.seasonDetailsByTitle },
    snapshots: [...state.snapshots],
    deliveredKeys: [...state.deliveredKeys],
    watchlistedIds: titles
      .filter((t) => String(t.meta?.status || "").toLowerCase() === "to watch" || String(t.meta?.status || "").toLowerCase() === "yet to watch")
      .map((t) => t.id),
    regions: snapshotRegions(state.snapshots),
    region: DEFAULT_REGION,
  };
}

export function renderCinemaUpcomingPage(view) {
  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
      <div class="section-head"><h2>Upcoming Releases</h2><span class="count">Release calendar &amp; availability</span></div>
    </header>`;
  const host = document.createElement("div");
  view.append(host);
  const banner = document.createElement("div");
  banner.className = "cinema-readonly";
  banner.setAttribute("role", "note");
  banner.textContent =
    "Preview session: followed series, release dates, season details and availability snapshots are kept in memory for this session only. No live scheduling, API refresh or notification delivery happens yet.";
  view.prepend(banner);

  const tracker = mountCinemaUpcoming(host, {
    ...upcomingData(),
    onOpenTitle: ({ titleId } = {}) => {
      if (titleId != null && cinemaTitles().some((n) => String(n.id) === String(titleId))) {
        go(`/cinema/title/${encodeURIComponent(titleId)}`);
      }
    },
    onNotifyCandidate: async (candidate) => {
      const state = getPreviewUpcomingState();
      if (!state.deliveredKeys.includes(candidate.key)) {
        setPreviewUpcomingState({ ...state, deliveredKeys: [...state.deliveredKeys, candidate.key] });
      }
      tracker.setData({ deliveredKeys: [...getPreviewUpcomingState().deliveredKeys] });
    },
  });

  // Preview-only control: append a synthetic provider snapshot for the first
  // watchlisted title so an unavailable -> available change (and its in-app
  // notification candidate) can be exercised without any network refresh.
  const controls = document.createElement("div");
  controls.className = "cu-filters";
  controls.innerHTML =
    '<button type="button" class="btn btn-quiet" data-synthetic-change>Synthetic availability change</button>' +
    '<p role="status" data-synthetic-status></p>';
  view.append(controls);
  let syntheticSeq = 0;
  controls.querySelector("[data-synthetic-change]")?.addEventListener("click", () => {
    const status = controls.querySelector("[data-synthetic-status]");
    const state = getPreviewUpcomingState();
    const target = upcomingData().watchlistedIds[0] ?? cinemaTitles()[0]?.id;
    if (target == null) {
      if (status) status.textContent = "No watchlisted title to update.";
      return;
    }
    const region = DEFAULT_REGION;
    const history = state.snapshots.filter((s) => String(s.titleId) === String(target) && String(s.region || s.watchProviders?.region || "").toUpperCase() === region);
    const latest = history.at(-1) || null;
    const wasAvailable = providerState(latest, region).state === "available";
    syntheticSeq += 1;
    const snapshot = {
      id: `synthetic-snapshot-${Date.now()}-${syntheticSeq}`,
      titleId: target,
      region,
      observedAt: new Date().toISOString(),
      watchProviders: wasAvailable
        ? { region, listed: true, flatrate: [], rent: [], buy: [] }
        : { region, listed: true, flatrate: [{ providerId: 8, name: "Synthetic Preview Provider" }] },
    };
    setPreviewUpcomingState({ ...state, snapshots: [...state.snapshots, snapshot] });
    tracker.setData({ snapshots: [...getPreviewUpcomingState().snapshots] });
    if (status) status.textContent = wasAvailable ? "Synthetic snapshot: providers removed." : "Synthetic snapshot: provider added.";
  });
  return tracker;
}
