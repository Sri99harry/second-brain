import { cinemaRecords as all } from "../cinema/metadata.js";
import {captureLocalOwner,openCinemaNotebook} from "../store.js";
import {summarizeViewingHistory} from "../cinema/ratings/viewing-engine.js";
import { esc, go } from "../util.js";
import { mountPeopleWorld } from "../cinema/people.js";
import { mountCinemaCollection, themeCinemaLanding } from "../cinema/landing.js";
import { withPreviewOverlay } from "../cinema/ratings/preview-store.js";
import { hasTmdbKey, tmdbPersonDetail } from "../media.js";
import { openCinemaAddTitle } from "../cinema/add-title.js";

const WORLD_FOR_HEAD = { people: undefined, actors: "actor", directors: "director", writers: "writer" };
const HEAD_LABEL = {
  people: "People",
  actors: "Actors' World",
  directors: "Directors' World",
  writers: "Writers' World",
};

const titleCount = (count) => (count === 1 ? "1 title indexed" : `${count} titles indexed`);
const providerCache = "second-brain-tmdb-people-v1";
const profileLifetime = 7 * 24 * 60 * 60 * 1000;
const pendingProfiles = new Map();
const savedProfiles = new Map();
const cacheKey = id => new URL(`./__tmdb_person_cache__/${id}`, document.baseURI).href;
const trustedPortrait = value => /^https:\/\/image\.tmdb\.org\/t\/p\//.test(value ?? "") ? value : null;

function rememberProfile(profile, storedAt) {
  savedProfiles.delete(profile.tmdbId);
  savedProfiles.set(profile.tmdbId, { profile, storedAt });
  if (savedProfiles.size > 40) savedProfiles.delete(savedProfiles.keys().next().value);
}

async function profileCache() {
  // Preview data is tab-local. The normal app caches only public provider fields.
  if (document.querySelector("#collection-audit, #collection-file") || !globalThis.caches) return null;
  return caches.open(providerCache).catch(() => null);
}

function profileRequest(id, cache) {
  if (pendingProfiles.has(id)) return pendingProfiles.get(id);
  const request = tmdbPersonDetail(id, AbortSignal.timeout(12000)).then(async profile => {
    const prior = savedProfiles.get(id)?.profile;
    if (prior) {
      profile = { ...prior, ...Object.fromEntries(Object.entries(profile).filter(([, value]) =>
        value != null && value !== "" && (!Array.isArray(value) || value.length))) };
      if (!profile.filmographyAvailable && prior.filmographyAvailable) profile.filmographyAvailable = true;
    }
    const storedAt = Date.now();
    rememberProfile(profile, storedAt);
    if (cache && profile.filmographyAvailable) {
      try {
        await cache.put(cacheKey(id), Response.json({ profile, storedAt }));
        const keys = await cache.keys();
        await Promise.all(keys.slice(0, Math.max(0, keys.length - 40)).map(key => cache.delete(key)));
      } catch { /* The open profile still has this response. */ }
    }
    return profile;
  }).finally(() => pendingProfiles.delete(id));
  pendingProfiles.set(id, request);
  return request;
}

function providerProfile(area, person, collection, hosts) {
  const { tmdbId: id } = person;
  const owned = captureLocalOwner();
  const current = () => area.isConnected && owned();
  let shown, cache;
  let visibleWorks = 24;
  const text = value => esc(value || "");
  const titleKey = work => `${work.mediaType}:${work.tmdbId}`;
  function paintWorks() {
    const { collection: matches, filmography } = hosts;
    const workIds = new Set(person.works.map(work => work.title.id));
    const works = shown?.works ?? [];
    // The provider supplies a verified person-to-title match even if the local title
    // has not yet imported its cast or crew. This projection writes no title data.
    matches.innerHTML = works.flatMap(work => (collection.get(titleKey(work)) ?? [])
      .filter(title => !workIds.has(title.id)).map(title => {
        const rating = ratingSummaryOf(title, summarizeViewingHistory(withPreviewOverlay(title)));
        const score = typeof rating === "object" ? rating?.displayScore : rating;
        return `<article><a href="#/cinema/title/${encodeURIComponent(title.id)}">${text(title.title)}</a>
          <p>${text(title.meta?.status || "Viewing status not recorded")}${score ? ` · Personal rating ${text(score)}` : ""}</p>
          <p>TMDB credit${work.roles.length ? ` · ${text(work.roles.join(" · "))}` : ""}</p></article>`;
      })).join("");
    filmography.innerHTML = `<h2>TMDB Filmography</h2>${!shown?.filmographyAvailable ? "<p>Filmography unavailable until TMDB details load.</p>" :
      works.length ? `<p>${works.length} credited works</p><div class="pw-list pw-filmography">${works.slice(0, visibleWorks).map((work, index) => {
        const poster = trustedPortrait(work.poster);
        const saved = collection.get(titleKey(work));
        return `<article class="pw-filmography-work">
          ${poster ? `<img src="${text(poster)}" alt="" width="52" height="78" loading="lazy" referrerpolicy="no-referrer">` : ""}
          <div><strong>${text(work.title)}</strong><p>${[work.year || "Year unavailable", ...work.roles].map(text).join(" · ")}</p>
          ${saved?.length ? `<a href="#/cinema/title/${encodeURIComponent(saved[0].id)}">In My Collection</a>` :
            `<button type="button" class="btn btn-quiet" data-add-work="${index}" ${hasTmdbKey() ? "" : "disabled"}>Add Title</button>`}</div></article>`;
      }).join("")}</div>${visibleWorks < works.length ? '<button type="button" class="btn btn-quiet" data-more-works>Show more credits</button>' : ""}` :
        "<p>TMDB returned no film or television credits.</p>"}`;
    for (const add of filmography.querySelectorAll("[data-add-work]")) {
      add.addEventListener("click", () => {
        if (!current() || !hasTmdbKey()) return;
        const work = works[Number(add.dataset.addWork)];
        openCinemaAddTitle(add, { ...work, type: work.mediaType === "tv" ? "series" : "movie" });
      });
    }
    filmography.querySelector("[data-more-works]")?.addEventListener("click", () => {
      visibleWorks += 24;
      paintWorks();
      filmography.querySelector("[data-more-works]")?.focus();
    });
  }
  function paint(status, loading = false) {
    if (!current()) return;
    const facts = shown ? [["Born", shown.birthday || "Not provided"], ["Place of birth", shown.birthplace || "Not provided"], ["Died", shown.deathday],
      ["Known department", shown.department], ["Also known as", shown.aliases.join(", ")],
      ["External IDs", Object.entries(shown.externalIds).map(([key, value]) => `${key} ${value}`).join(" · ")]] : [];
    area.innerHTML = `<h2>TMDB contributor profile</h2>
      <p role="status">${text(status)}</p>
      ${hasTmdbKey() ? `<button type="button" class="btn btn-quiet" ${loading ? "disabled" : ""}>Refresh TMDB profile</button>` : ""}
      ${shown ? `
        ${trustedPortrait(shown.portrait) && !trustedPortrait(person.portrait) ? `<img width="100" alt="" referrerpolicy="no-referrer" src="${text(shown.portrait)}">` : ""}
        <p class="pw-biography">${text(shown.biography || "TMDB has no biography for this contributor.")}</p>
        <dl>${facts.filter(([,value]) => value).map(([label,value]) => `<dt>${label}</dt><dd>${text(value)}</dd>`).join("")}</dl>` : ""}`;
    area.querySelector("button")?.addEventListener("click", refresh);
    paintWorks();
  }
  async function refresh() {
    paint("Loading contributor details from TMDB…", true);
    try {
      const next = await profileRequest(id, cache);
      if (!next.filmographyAvailable && shown?.filmographyAvailable) {
        shown = { ...next, works: shown.works, filmographyAvailable: true };
        paint("Profile checked. Previously saved filmography retained.");
      } else {
        shown = next;
        paint("Profile loaded from TMDB.");
      }
    } catch (error) {
      paint(error?.kind === "key" ? "TMDB rejected the credential. Check Settings." :
        shown ? "TMDB is unavailable. Showing the saved profile." : "TMDB profile unavailable. Try refreshing again.");
    }
  }
  paint("Checking saved profile…", true);
  void (async () => {
    cache = await profileCache();
    let saved = savedProfiles.get(id);
    if (!saved) {
      try { saved = await (await cache?.match(cacheKey(id)))?.json(); } catch { /* Ignore an unusable cache entry. */ }
    }
    if (!current()) return;
    if (saved?.profile?.tmdbId === id && Array.isArray(saved.profile.works)) {
      shown = saved.profile;
      rememberProfile(shown, saved.storedAt);
    }
    if (hasTmdbKey() && navigator.onLine && (!shown || Date.now() - saved.storedAt > profileLifetime)) await refresh();
    else paint(shown ? "Saved TMDB profile." : "A TMDB credential and connection are needed to load this profile.");
  })();
}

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

export function renderCinemaPeoplePage(view, route, scope = null) {
  const head = route.segments[1] || "people";
  const titles = scope?.titles ?? all().filter((node) => node.type === "movie" || node.type === "series");
  const personKey = (scope || head === "people") && route.segments[2] === "person" ? route.segments[3] : null;
  const landing = !personKey && route.segments.length === 2 && WORLD_FOR_HEAD[head];

  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="${scope?.href(personKey ? head : "") ?? "#/cinema"}"><span aria-hidden="true">&larr;</span> ${esc(scope ? personKey ? HEAD_LABEL[head] : scope.name : "Cinema")}</a>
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
  banner.textContent = "Favorites, notes and contribution assessments sync when Cinema cloud sync is enabled.";
  view.insertBefore(banner,host);
  const book=openCinemaNotebook();
  let info=book.people;
  const summaries=new Map(titles.map(t=>[t.id,summarizeViewingHistory(withPreviewOverlay(t))]));
  const collection = new Map();
  for (const title of (scope ? all() : titles).filter(title => title.meta?.tmdbId && ["movie", "series"].includes(title.type))) {
    const kind = title.type === "series" ? "tv" : "movie";
    if (title.meta.mediaType && title.meta.mediaType !== kind) continue;
    const key = `${kind}:${Number(title.meta.tmdbId)}`;
    if (!collection.has(key)) collection.set(key, []);
    collection.get(key).push(title);
  }

  const directoryStates = new Map();
  const achievementsHref = (key) => scope?.href(`achievements?person=${encodeURIComponent(key)}&from=${head}`) ??
    `#/cinema/achievements?person=${encodeURIComponent(key)}`;
  const personHref = key => scope?.href(`${head}/person/${encodeURIComponent(key)}`);
  const world = mountPeopleWorld(host, {
    titles,
    initialWorld: WORLD_FOR_HEAD[head],
    renderDirectory: landing ? (area, items, label, describe) => {
      if (!directoryStates.has(label)) directoryStates.set(label, {});
      return mountCinemaCollection(area, {
        label, items, variant: "library", state: directoryStates.get(label), defaultSort: "Name A–Z",
        icon: { actors: "Star", directors: "Clapper", writers: "Book" }[head],
        empty: "No matching people.",
        describe: person => ({
          ...describe(person), personKey: person.key,
          ...(scope ? { href: personHref(person.key), key: person.key } : {}),
          note: person.tmdbId == null ? "Unverified credit identity" : "",
          artwork: trustedPortrait(savedProfiles.get(person.tmdbId)?.profile.portrait) || trustedPortrait(person.portrait),
        }),
      });
    } : undefined,
    onViewRendered: landing ? (root, browsing) => {
      root.closest(".cinema-landing")?.classList.toggle("lib-formats-page", browsing);
    } : undefined,
    options: {getViewing:t=>viewingOf(t,summaries.get(t.id)),getRating:t=>ratingSummaryOf(t,summaries.get(t.id))},
    getPersonInfo: key => info[key],
    mountProviderProfile: (area, person, hosts) => providerProfile(area, person, collection, hosts),
    characters: scope?.characters(book) ?? book.characters,
    onOpenCharacter:id=>go(scope?.href("characters-world/profile/"+encodeURIComponent(id)) ?? "#/cinema/characters-world?profile="+encodeURIComponent(id)),
    onBrowse:()=>scope ? go(scope.href(head)) : history.replaceState(history.state,"","#/cinema/"+(head==="people"?"people":head)),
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
      if (scope) return go(personHref(key));
      // Keep the URL on the open profile without re-rendering; browser back
      // still leaves the people world the way it came in.
      history.replaceState(history.state, "", `#/cinema/people/person/${encodeURIComponent(key)}`);
    },
  });

  if (personKey && !world.openPerson(personKey) && scope) {
    notice(view, `This person has no recorded credits in ${scope.name}.`);
  }
  if (landing) themeCinemaLanding(view, `${head}-world`, { people: true, palette: scope?.landingPalette });
}
