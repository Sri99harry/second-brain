import { regionalRow } from "../cinema/upcoming/model.js";
import { mountMetadata } from "./cinema-metadata.js";
import { cinemaRecords as all } from "../cinema/metadata.js";
import { openCinemaNotebook, backlinksOf, getSettings, openCinemaDetails } from "../store.js";
import { esc, go } from "../util.js";
import { categoryHref, categorySlug } from "../cinema-categories.js";
import { normalizeFormatState, formatsForNode } from "../cinema-library-adapter.js";
import { mountCinemaDetail } from "../cinema/cinema-detail.js";
import { episodesPending, finishCinemaEpisodes, pendingCinemaEpisodes } from "../cinema/title-creation.js";
import { hasTmdbKey } from "../media.js";
import { mountViewingHistory } from "../cinema/ratings/viewing-history-view.js";
import { getPreviewArtState, getPreviewJournalEntries, previewOverlay, withPreviewOverlay } from "../cinema/ratings/preview-store.js";
import { summarizeTitleRating } from "../cinema/ratings/rating-engine.js";
import { summarizeViewingHistory } from "../cinema/ratings/viewing-engine.js";
import { ratingEditorConfigFor } from "./cinema-rating-page.js";
import { castChoices } from "../cinema/characters/model.js";
import { buildPeople, providerPersonId, creditList } from "../cinema/people.js";
import { mountRelationshipHost, relationshipsSectionHtml } from "./cinema-relationships-page.js";

const FORMAT_SETTING = "cinemaFormats";

function cinemaTitles() {
  return all().filter((node) => node.type === "movie" || node.type === "series");
}

// Legacy ratings stay first-class: a stored "8.5/10" label (imported titles) or
// a numeric meta.rating is displayed as the personal rating, never overwritten.
// The 75-point engine is the single source for which scale applies.
function ratingSummaryOf(node) {
  const summary = summarizeTitleRating(withPreviewOverlay(node));
  const scale = summary?.scoreScale?.scale;
  if (scale === "75-point" && typeof summary.score === "number") {
    return { displayScore: `${summary.displayScore ?? summary.score} / 75`, system: "75-point", verdict: summary.verdict || undefined };
  }
  if (summary?.isUnfinished || summary?.scoreScale?.isUnfinished) {
    return { displayScore: summary.unfinishedNote || "Worst — Unfinished" };
  }
  const legacy = summary?.legacy;
  if (legacy?.hasLegacy) return { displayScore: legacy.displayText };
  return null;
}

// Component image URLs only accept absolute http(s) or "./", "/" relative
// paths; older records and the preview fixture store bare "assets/…" paths.
function assetUrl(value) {
  if (typeof value !== "string" || !value) return value;
  if (/^(https?:|data:|\/|\.\/)/i.test(value)) return value;
  return `./${value}`;
}

function uniqueNames(values) {
  const out = [];
  for (const raw of values) {
    const value = typeof raw === "string" ? raw.trim() : String(raw?.name || "").trim();
    if (value && !out.some((seen) => seen.toLowerCase() === value.toLowerCase())) out.push(value);
  }
  return out;
}

// Art references linked to this title projected into the
// detail component's read-only scenes/screenshots; Art stays the source of truth.
export function adaptArtToDetailExtended(node) {
  const state = getPreviewArtState();
  const techniques = Array.isArray(state.techniques) ? state.techniques : [];
  const techniqueName = (id) => techniques.find((t) => String(t.id) === String(id))?.name || (typeof id === "string" ? id : "");
  const refs = (state.references || []).filter((ref) => String(ref.titleId) === String(node.id));
  const scenes = [];
  const screenshots = [];
  for (const ref of refs) {
    const names = (ref.techniqueIds || []).map(techniqueName).filter(Boolean).join(", ");
    const lead = [ref.timestamp ? `[${ref.timestamp}]` : "", names].filter(Boolean).join(" · ");
    const body = [ref.title, ref.observations || ref.notes].filter(Boolean).join(" — ");
    scenes.push({
      title: ref.title || "Scene",
      text: [lead, body].filter(Boolean).join(" · "),
      date: ref.createdAt ? String(ref.createdAt).slice(0, 10) : "",
    });
    for (const shot of ref.screenshots || []) {
      const raw = typeof shot === "string" ? shot : shot?.url || shot?.src;
      if (raw) screenshots.push({ url: assetUrl(raw), caption: ref.title || "Scene screenshot" });
    }
  }
  return { scenes, screenshots };
}

// Adapt the node's stored fields (including extended TMDB metadata) to the
// component's interface. Nothing is rewritten on the node; this is a derived
// view-only object.
function extendedFor(node) {
  const meta = node.meta || {};
  const extended = {};
  if (meta.recommendations?.length) {
    const records = cinemaTitles();
    extended.related = [...(Array.isArray(meta.related) ? meta.related : []), ...meta.recommendations.map(r => ({
      title:r.title, relation:"TMDB recommendation",
      titleId:records.find(n => Number(n.meta?.tmdbId) === r.tmdbId && (n.type==="series"?"tv":"movie")===r.mediaType)?.id
    }))];
  }
  // `seasons` on extended TMDB records is a *count*; the component needs season
  // objects, which only `seasonDetails` (or an imported array) carries.
  if (Array.isArray(meta.seasonDetails) && meta.seasonDetails.length) extended.seasons = meta.seasonDetails;
  else if (Array.isArray(meta.seasons)) extended.seasons = meta.seasons;
  else extended.seasons = [];
  // Stable TMDB ids for crews when the extended record stored them.
  for (const field of ["directors","creators","composers","cinematographers","editors","producers"]) {
    extended[field]=creditList(meta.crew?.[field],meta[field]);
  }
  // Legacy viewing date (watchedOn) is shown read-only as history; no writes.
  if (!Array.isArray(meta.watchHistory) && meta.watchedOn) {
    extended.watchHistory = [{ label: "Watched", date: String(meta.watchedOn) }];
  }
  // Legacy "Adapted from" / "Based on" notes become related entries so Open can route.
  if (!Array.isArray(meta.adaptations) && (meta.adaptedFrom || meta.basedOn)) {
    const list = [
      ...(Array.isArray(meta.adaptedFrom) ? meta.adaptedFrom : meta.adaptedFrom ? [meta.adaptedFrom] : []),
      ...(Array.isArray(meta.basedOn) ? meta.basedOn : meta.basedOn ? [meta.basedOn] : []),
    ];
    const adaptations = list
      .map((entry) => (typeof entry === "string" ? { title: entry.trim() } : entry))
      .filter((entry) => entry && entry.title)
      .filter((entry, index, all) => all.findIndex((x) => x.title.toLowerCase() === entry.title.toLowerCase()) === index);
    if (adaptations.length) extended.adaptations = adaptations;
  }
  if (typeof meta.poster === "string") extended.poster = assetUrl(meta.poster);
  if (typeof meta.backdrop === "string") extended.backdrop = assetUrl(meta.backdrop);
  // Legacy `whereToWatch` names become the component's provider shape (names
  // only — the legacy field never carried logos or links). A new-style
  // watchProviders object, when present, wins.
  if (!meta.watchProviders && Array.isArray(meta.whereToWatch) && meta.whereToWatch.length) {
    extended.watchProviders = {
      flatrate: meta.whereToWatch.filter((n) => typeof n === "string" && n.trim()).map((n) => ({ name: n.trim() })),
    };
  }
  // Cast fallback: legacy name-only `actors` when no TMDB cast is stored.
  const book=openCinemaNotebook();
  const region=book.upcoming.find(r=>r.id==="preferences")?.region || "IN";
  const row=regionalRow(node,openCinemaDetails(node.id).metadata,region);
  if (row.listing || row.checked || meta.watchProviders?.region) {
    extended.watchProviders={...(row.listing || {listed:false}),region,stale:row.stale,
      updated:row.updated,lookup:row.state};
  }
  const profiles=book.characters;
  const choices=castChoices([node]);
  const storedCast = Array.isArray(meta.cast) ? meta.cast : [];
  extended.cast=storedCast.map((actor,index)=>{
    const choice=choices.find(c=>c.castIndex===index);
    const profile=choice && profiles.find(p=>p.portrayals.some(c=>!c.missing && c.key===choice.key));
    return profile ? {...actor,profileId:profile.id} : actor;
  });
  extended.cast=creditList(extended.cast,meta.actors);

  // Viewing history: the viewing engine's sessions are the source; legacy
  // flags/dates only serve as a read-only fallback when no sessions exist.
  const viewing = summarizeViewingHistory(withPreviewOverlay(node));
  if (viewing.sessions?.length) {
    const episodeName = (seasonNumber, episodeNumber) => {
      const season = (Array.isArray(meta.seasonDetails) ? meta.seasonDetails : []).find((s) => Number(s.seasonNumber) === Number(seasonNumber));
      return (season?.episodes || []).find((e) => Number(e.episodeNumber) === Number(episodeNumber))?.name || "";
    };
    extended.watchHistory = viewing.sessions.map((s) => {
      let label = s.scope === "movie" ? "Watched" : s.scope === "series" ? "Series" : `Season ${s.seasonNumber}`;
      if (s.scope === "episode") {
        const epName = episodeName(s.seasonNumber, s.episodeNumber);
        label = `S${s.seasonNumber}E${s.episodeNumber}${epName ? ` · ${epName}` : ""}`;
      }
      if (s.completed === false) label += " (partial)";
      return { label, date: s.displayDate || "", runtime: s.displayDuration || "" };
    });
  } else if (!Array.isArray(meta.watchHistory)) {
    const legacy = [];
    if (meta.watchedOn) legacy.push({ label: "Watched", date: String(meta.watchedOn) });
    if (meta.rewatch === true || meta.rewatch === "Yes" || meta.rewatch === "true") legacy.push({ label: "Rewatched (legacy flag)" });
    if (meta.seen === true || meta.done === true) legacy.push({ label: "Seen (legacy flag)" });
    if (legacy.length) extended.watchHistory = legacy;
  }

  extended.timesWatched = viewing.completedWatchCount;
  extended.wantToRewatch = openCinemaDetails(node.id).wantToRewatch;

  // Legacy writing is projected read-only; structured journal entries are kept.
  const legacyJournal = [];
  if (typeof meta.review === "string" && meta.review.trim()) legacyJournal.push({ text: `Review (read-only): ${meta.review.trim()}` });
  if (typeof meta.notes === "string" && meta.notes.trim()) legacyJournal.push({ text: `Notes (read-only): ${meta.notes.trim()}` });
  if (typeof node.content === "string" && node.content.trim()) legacyJournal.push({ text: `Page body (read-only): ${node.content.trim().slice(0, 1500)}` });
  for (const entry of getPreviewJournalEntries()) {
    if (String(entry.titleId) !== String(node.id)) continue;
    const parts = [
      entry.quote ? `“${entry.quote}”` : "",
      entry.text || "",
      entry.emotion ? `Emotional impact: ${entry.emotion}` : "",
      entry.context ? `Context: ${entry.context}` : "",
      ...Object.entries(entry.prompts || {}).map(([k, v]) => `${k}: ${v}`),
    ]
      .filter(Boolean)
      .join(" · ");
    if (parts) legacyJournal.push({ text: `${entry.kind}: ${parts}` });
  }
  if (legacyJournal.length) extended.journal = [...(Array.isArray(meta.journal) ? meta.journal : []), ...legacyJournal];

  // TMDB facts, format, tags, industries/regions, awards, franchise, creators' facts.
  if (typeof meta.tmdbRating === "number" && Number.isFinite(meta.tmdbRating)) {
    extended.tmdbRating = meta.tmdbRating;
    extended.tmdbVoteCount = Number.isFinite(Number(meta.tmdbVoteCount)) ? Number(meta.tmdbVoteCount) : null;
  }
  const formatState = normalizeFormatState(getSettings()[FORMAT_SETTING]);
  const formatNames = formatsForNode(node, formatState)
    .map((id) => formatState.formats.find((f) => f.id === id)?.name || "")
    .filter(Boolean);
  if (formatNames.length) extended.format = formatNames;
  const tags = uniqueNames([
    ...(Array.isArray(meta.types) ? meta.types : []),
    meta.seriesType,
    ...(Array.isArray(meta.subgenres) ? meta.subgenres : []),
    ...(Array.isArray(meta.moods) ? meta.moods : []),
    ...(Array.isArray(node.tags) ? node.tags : []),
  ]);
  if (tags.length) extended.tags = tags;
  const industries = uniqueNames([...(Array.isArray(meta.industries) ? meta.industries : []), meta.industry, meta.filmIndustry]);
  if (industries.length) extended.industries = industries;
  const regions = uniqueNames([...(Array.isArray(meta.regions) ? meta.regions : []), meta.region]);
  if (regions.length) extended.regions = regions;
  if (meta.awards) extended.awards = Array.isArray(meta.awards) ? meta.awards : [meta.awards];
  if (meta.movieSeries) extended.movieSeries = Array.isArray(meta.movieSeries) ? meta.movieSeries : [meta.movieSeries];
  if (meta.sourceType) extended.sourceType = meta.sourceType;
  if (meta.link) extended.link = meta.link;
  if (meta.notionId) extended.notionId = meta.notionId;
  if (!meta.overview && meta.description) extended.synopsis = meta.description;
  const backlinks = (backlinksOf(node) || []).map((other) => ({ id: other.id, title: other.title || "Untitled" }));
  if (backlinks.length) extended.backlinks = backlinks;

  // Art references linked to this title.
  const art = adaptArtToDetailExtended(node);
  if (art.scenes.length) extended.scenes = [...(Array.isArray(meta.scenes) ? meta.scenes : []), ...art.scenes];
  if (art.screenshots.length) extended.screenshots = [...(Array.isArray(meta.screenshots) ? meta.screenshots : []), ...art.screenshots];
  return extended;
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

// People identities: a stored TMDB person id maps straight onto the index key;
// a name-only credit resolves against the same derived index the people world
// uses, preferring people who worked on this title. Nothing is invented.
function personHrefFor(value, titleId, scope = null) {
  const name = typeof value === "string" ? value.trim() : String(value?.name || "").trim();
  if (!name) return null;
  const people = buildPeople(scope?.titles ?? cinemaTitles());
  const keys = new Set(people.map((p) => p.key));
  const id = providerPersonId(value?.tmdbId);
  if (id != null && Number.isFinite(Number(id))) {
    const key = `tmdb:${Number(id)}`;
    if (keys.has(key)) return `#/cinema/people/person/${encodeURIComponent(key)}`;
  }
  const lower = name.toLowerCase();
  const inTitle = people.filter((p) => p.works.some((w) => w.title.id === titleId));
  const matching = inTitle.filter(p=>p.name.toLowerCase()===lower);
  const match = matching.length===1 ? matching[0] : null;
  return match ? `#/cinema/people/person/${encodeURIComponent(match.key)}` : null;
}

const VIEWING_SECTION_ID = "stage2-viewing-history";

function rateHref(titleId, { seasonId, episodeId } = {}) {
  const base = `/cinema/title/${encodeURIComponent(titleId)}/rate`;
  if (episodeId != null && Number.isFinite(Number(episodeId))) {
    return `${base}/episode/${seasonId ?? 1}/${Number(episodeId)}`;
  }
  if (seasonId != null && Number.isFinite(Number(seasonId))) return `${base}/season/${Number(seasonId)}`;
  return base;
}

function viewingConfigFor(node) {
  const meta = node.meta || {};
  const overlay = previewOverlay(node.id);
  const base = ratingEditorConfigFor(node);
  return {
    ...base,
    viewingData: overlay.viewingData ?? meta.viewingHistory ?? null,
    ratingData: overlay.ratingData ?? meta.cinemaRating ?? null,
  };
}

function markStage2(view, host) {
  view.querySelector(".cinema-readonly")?.remove();
  const banner = document.createElement("div");
  banner.className = "cinema-readonly";
  banner.setAttribute("role", "note");
  banner.textContent =
    "Ratings, viewing history, journal entries and art references sync when Cinema cloud sync is enabled.";
  view.prepend(banner);
}

export function renderCinemaTitlePage(view, titleId, scope = null, { metadata = false } = {}) {
  let node = cinemaTitles().find((n) => n.id === titleId);
  if (!node) {
    view.innerHTML = `
      <header class="cinema-head">
        <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
        <div class="section-head"><h2>Title not found</h2></div>
      </header>
      <div class="section-head"><p>This title is not in the library. It may have been deleted.</p>
      <p><a href="#/cinema">Back to the Cinema entrance</a></p></div>`;
    return;
  }
  view.innerHTML = "";
  const host = document.createElement("div");
  const episodeStatus = document.createElement("section");
  episodeStatus.className = "panel";
  episodeStatus.hidden = true;
  const metadataPanel = document.createElement("section");
  metadataPanel.className = "panel";
  metadataPanel.id = "cinema-metadata";
  metadataPanel.hidden = true;
  view.append(metadataPanel,host,episodeStatus);
  function showMetadata(message = "") {
    metadataPanel.hidden=false;
    mountMetadata(metadataPanel,node.id,notice => {
      node=cinemaTitles().find(n=>n.id===titleId);
      refreshDetail();
      remountViewing();
      showMetadata(notice);
    });
    metadataPanel.querySelector("[role=status]").textContent=message;
    metadataPanel.scrollIntoView({block:"start"});
  }
  const viewingSection = document.createElement("section");
  viewingSection.id = VIEWING_SECTION_ID;
  viewingSection.className = "stage2-viewing";
  viewingSection.setAttribute("aria-labelledby", "stage2-viewing-heading");
  viewingSection.innerHTML = `<div class="section-head"><h2 id="stage2-viewing-heading">Viewing history &amp; episodic progress</h2></div>`;
  const viewingHost = document.createElement("div");
  viewingSection.append(viewingHost);
  view.append(viewingSection);

  let viewingMount = null;
  const remountViewing = () => {
    viewingHost.innerHTML = "";
    viewingMount?.destroy?.();
    viewingMount = mountViewingHistory(viewingHost, {
      ...viewingConfigFor(node),
      persistViewing: changes => openCinemaDetails(node.id).save(changes),
      onSave: refreshDetail,
      onDelete: refreshDetail,
      onBulkUpdate: refreshDetail,
      onRateSession: ({ scope, targetRef }) => {
        const base = `/cinema/title/${encodeURIComponent(node.id)}/rate`;
        const suffix = targetRef.viewingId ? "?viewing=" + encodeURIComponent(targetRef.viewingId) : "";
        if (scope === "episode") go(`${base}/episode/${targetRef.seasonNumber}/${targetRef.episodeNumber}${suffix}`);
        else if (scope === "season") go(`${base}/season/${targetRef.seasonNumber}${suffix}`);
        else go(base + suffix);
      },
    });
  };
  remountViewing();

  const detailConfig = {
    node,
    onRateTitle: ({ titleId: id, seasonId, episodeId } = {}) => go(rateHref(id || node.id, { seasonId, episodeId })),
    onAction: ({ action, kind, value, titleId: id, item }) => {
      if (action === "metadata") return metadataPanel.hidden ? showMetadata() : void (metadataPanel.hidden=true);
      if (action === "edit") return void go(`/node/${encodeURIComponent(node.id)}?edit=1`);
      if (action === "rewatch-intent") {
        openCinemaDetails(node.id).save({wantToRewatch: value === "true"});
        return refreshDetail();
      }
      if (action === "watch") {
        const cancel = viewingSection.querySelector('[data-action="cancel-edit"]');
        if (cancel) {
          if (!window.confirm("Discard your unsaved viewing edits and start a new viewing?")) return;
          cancel.click();
        }
        const form = viewingSection.querySelector("[data-viewing-form]") || viewingSection;
        form.scrollIntoView({ behavior: "smooth", block: "center" });
        (form.querySelector('[data-vh-input="watchedOn"]') || form.querySelector('select, input'))?.focus({preventScroll:true});
        return;
      }
      if (action === "scene") {
        const path = `art?title=${encodeURIComponent(id || node.id)}&add=1`;
        return void go(scope?.href(path) ?? `/cinema/${path}`);
      }
      if (action === "journal") {
        const path = `journal?title=${encodeURIComponent(id || node.id)}&add=1`;
        return void go(scope?.href(path) ?? `/cinema/${path}`);
      }
      if (action === "entity") {
        const label = typeof value === "string" ? value : String(value?.name || "").trim();
        const openCategory = href => go(scope?.categoryHref(href) ?? href);
        if (kind === "genre" && label) return void openCategory(categoryHref("genres", null, categorySlug(label)));
        if (kind === "language" && label) return void openCategory(categoryHref("languages", null, categorySlug(label)));
        if (kind === "country" && label) return void openCategory(categoryHref("world-cinema", "countries", categorySlug(label)));
        if (kind === "character") return void go(scope?.href("characters-world/profile/"+encodeURIComponent(value.profileId)) ??
          "/cinema/characters-world?profile="+encodeURIComponent(value.profileId));
        if (kind === "person") {
          const href = personHrefFor(value, id || node.id, scope);
          if (href) return void openCategory(href);
          return void notice(
            view,
            "No profile exists for this name-only credit yet. Profiles appear in the people worlds once the credit carries a stable identity.",
          );
        }
        return;
      }
      if (action === "related") {
        const target = item?.titleId || item?.appId || item?.id;
        if (target && cinemaTitles().some((n) => n.id === target)) {
          return void go(`/cinema/title/${encodeURIComponent(target)}`);
        }
        return void notice(view, "That related title is not in the library yet, so it cannot be opened here.");
      }
      notice(view, "This action arrives in a later integration stage.");
    },
  };
  let disposeDetail = null;
  function refreshDetail() {
    disposeDetail?.();
    disposeDetail = mountCinemaDetail(host, {
      ...detailConfig, node, extended: extendedFor(node), ratingSummary: ratingSummaryOf(node),
    });
    markStage2(view, host);
  }
  function showEpisodeRetrieval(work, error = "") {
    if (!episodeStatus.isConnected) return;
    const pending = episodesPending(node.meta?.seasonDetails).length;
    episodeStatus.hidden = !pending && !work;
    episodeStatus.innerHTML = `<p role="status">${esc(work ? "Loading seasons and episode credits…" :
      error || "More season and episode metadata may be available.")}</p>
      ${!work && pending && hasTmdbKey() && node.meta?.tmdbId ? '<button type="button" class="btn btn-quiet">Retry episode metadata</button>' : ""}`;
    episodeStatus.querySelector("button")?.addEventListener("click", () => showEpisodeRetrieval(finishCinemaEpisodes(node.id)));
    work?.then(() => {
      if (!episodeStatus.isConnected) return;
      node = cinemaTitles().find(title => title.id === titleId) ?? node;
      // Refresh the title facts without replacing a viewing form in progress.
      refreshDetail();
      showEpisodeRetrieval();
    }, () => showEpisodeRetrieval(null, "Episode metadata is unavailable. Saved details and viewing progress are still available."));
  }
  const relWrap = document.createElement("div");
  relWrap.innerHTML = relationshipsSectionHtml();
  view.append(relWrap.firstElementChild);
  mountRelationshipHost(view.querySelector("#relationships-host"), node.id);
  refreshDetail();
  showEpisodeRetrieval(pendingCinemaEpisodes(node.id));
  if (metadata) showMetadata();
}
