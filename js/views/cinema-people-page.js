import { cinemaRecords as all } from "../cinema/metadata.js";
import {openCinemaNotebook} from "../store.js";
import {summarizeViewingHistory} from "../cinema/ratings/viewing-engine.js";
import { esc, go } from "../util.js";
import { mountPeopleWorld } from "../cinema/people.js";
import { withPreviewOverlay } from "../cinema/ratings/preview-store.js";

const WORLD_FOR_HEAD = { people: undefined, actors: "actor", directors: "director", writers: "writer" };
const HEAD_LABEL = {
  people: "People",
  actors: "Actors' World",
  directors: "Directors' World",
  writers: "Writers' World",
};

const titleCount = (count) => (count === 1 ? "1 title indexed" : `${count} titles indexed`);

// Read-only viewing recognition over the store's own status vocabulary.
function viewingOf(node,summary) {
  if (summary.hasWatched) return "watched";
  const status = node.meta?.status;
  if (!status) return "unknown";
  if (["Done", "Watched", "Completed", "Finished", "Rewatch", "Rewatched"].includes(status)) return "watched";
  if (["Yet to Watch", "To Watch", "Not started", "Not Found"].includes(status)) return "unwatched";
  return "unknown";
}

// Same legacy rating read as the title page: label first, then numeric /10.
function ratingSummaryOf(node,summary) {
  const rating=summary.ratingSummary;
  if(rating.scoreScale.scale==="75-point" && Number.isFinite(rating.score)) return rating.displayScore+" / 75";
  const meta = node.meta || {};
  if (typeof meta.ratingLabel === "string" && meta.ratingLabel.trim()) {
    return { displayScore: meta.ratingLabel.trim() };
  }
  if (meta.rating != null && meta.rating !== "" && Number.isFinite(Number(meta.rating))) {
    return Number(meta.rating)+" / 10";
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
  banner.textContent = "Favorites, notes and contribution assessments save on this device for this account.";
  view.insertBefore(banner,host);
  const book=openCinemaNotebook();
  let info=book.people;
  const summaries=new Map(titles.map(t=>[t.id,summarizeViewingHistory(withPreviewOverlay(t))]));

  const achievementsHref = (key) => `#/cinema/achievements?person=${encodeURIComponent(key)}`;
  const world = mountPeopleWorld(host, {
    titles,
    initialWorld: WORLD_FOR_HEAD[head],
    options: {getViewing:t=>viewingOf(t,summaries.get(t.id)),getRating:t=>ratingSummaryOf(t,summaries.get(t.id))},
    getPersonInfo: key => info[key],
    characters:book.characters,
    onOpenCharacter:id=>go("#/cinema/characters-world?profile="+encodeURIComponent(id)),
    onBrowse:()=>history.replaceState(history.state,"","#/cinema/"+(head==="people"?"people":head)),
    onOpenTitle: (id) => go(`#/cinema/title/${encodeURIComponent(id)}`),
    onNote: (key) => go(achievementsHref(key)),
    onFavorite: (key) => {
      try {
        info=book.savePerson(key,{...info[key],favorite:!info[key]?.favorite}).people;
        world.openPerson(key);
      } catch (error) { notice(view,error.message); }
    },
    onAchievements: ({person}) => go(achievementsHref(person.key)),
    onOpenPerson: (key) => {
      // Keep the URL on the open profile without re-rendering; browser back
      // still leaves the people world the way it came in.
      history.replaceState(history.state, "", `#/cinema/people/person/${encodeURIComponent(key)}`);
    },
  });

  if (personKey) world.openPerson(personKey);
}
