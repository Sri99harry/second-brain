import { cinemaRecords as all } from "../cinema/metadata.js";
// Glue between the existing node store and the supplied people-world component
// (js/cinema/people.js). The index is derived on the fly from stored title
// records; nothing about a title or a person is written here. Favorites, notes
// and achievements are personal-data writes and are left for later stages.
import { esc, go } from "../util.js";
import { mountPeopleWorld } from "../cinema/people.js";
import { getPreviewArtistInfo, togglePreviewArtistFavorite } from "../cinema/ratings/preview-store.js";

const WORLD_FOR_HEAD = { people: undefined, actors: "actor", directors: "director", writers: "writer" };
const HEAD_LABEL = {
  people: "People",
  actors: "Actors' World",
  directors: "Directors' World",
  writers: "Writers' World",
};

const titleCount = (count) => (count === 1 ? "1 title indexed" : `${count} titles indexed`);

// Read-only viewing recognition over the store's own status vocabulary.
function viewingOf(node) {
  const status = node.meta?.status;
  if (!status) return "unknown";
  if (["Done", "Completed", "Finished", "Rewatch"].includes(status)) return "watched";
  if (["Yet to Watch", "To Watch", "Not started", "Not Found"].includes(status)) return "unwatched";
  return "unknown";
}

// Same legacy rating read as the title page: label first, then numeric /10.
function ratingSummaryOf(node) {
  const meta = node.meta || {};
  if (typeof meta.ratingLabel === "string" && meta.ratingLabel.trim()) {
    return { displayScore: meta.ratingLabel.trim() };
  }
  if (meta.rating != null && Number.isFinite(Number(meta.rating))) {
    return { score: Number(meta.rating), maxScore: 10 };
  }
  return null;
}

function notice(view, message) {
  view.querySelector(".cd-notice")?.remove();
  const el = document.createElement("div");
  el.className = "error-banner cd-notice";
  el.setAttribute("role", "status");
  el.innerHTML = `<span aria-hidden="true">i</span><span>${esc(message)}</span>`;
  view.prepend(el);
  setTimeout(() => el.remove(), 5000);
}

export function renderCinemaPeoplePage(view, route) {
  const head = route.segments[1] || "people";
  const titles = all().filter((node) => node.type === "movie" || node.type === "series");
  const personKey = head === "people" && route.segments[2] === "person" ? route.segments[3] : null;

  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
      <div class="section-head">
        <h2>${esc(HEAD_LABEL[head] || "People")}</h2>
        <span class="count">${esc(titleCount(titles.length))}</span>
      </div>
    </header>`;
  const host = document.createElement("div");
  view.append(host);
  const banner = document.createElement("div");
  banner.className = "cinema-readonly";
  banner.setAttribute("role", "note");
  banner.textContent =
    "Preview session: people and titles are derived from stored title records. Favorite toggles, personal notes and contribution assessments stay in this preview session and are not saved to records yet.";

  const achievementsHref = (key) => `#/cinema/achievements?person=${encodeURIComponent(key)}`;
  const world = mountPeopleWorld(host, {
    titles,
    initialWorld: WORLD_FOR_HEAD[head],
    options: { getViewing: viewingOf, getRating: ratingSummaryOf },
    // Favorites and notes live in the volatile preview overlay only.
    getPersonInfo: (key) => getPreviewArtistInfo()[key] || { favorite: false, notes: "" },
    onOpenTitle: (id) => go(`#/cinema/title/${encodeURIComponent(id)}`),
    onNote: (key) => go(achievementsHref(key)),
    onFavorite: (key) => {
      togglePreviewArtistFavorite(key);
      world.openPerson(key);
    },
    onAchievements: (key) => go(achievementsHref(key)),
    onOpenPerson: (key) => {
      // Keep the URL on the open profile without re-rendering; browser back
      // still leaves the people world the way it came in.
      history.replaceState(null, "", `#/cinema/people/person/${encodeURIComponent(key)}`);
    },
  });

  if (personKey) world.openPerson(personKey);
}
