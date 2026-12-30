// Storage-independent Cinema title page.
const list = value => Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
const name = value => typeof value === "string" ? value : value?.name || "";
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
const url = value => {
  if (typeof value !== "string") return "";
  if (/^\.\/[\w./-]+$/.test(value) && !value.includes("..")) return value;
  if (/^\/[^/\\]/.test(value)) return value;
  try { const parsed = new URL(value); return ["https:", "http:"].includes(parsed.protocol) ? parsed.href : ""; }
  catch { return ""; }
};

export function adaptCinemaTitle(node = {}, extended = {}) {
  const m = { ...node.meta, ...extended };
  return {
    id: node.id, title: node.title || m.title || "Untitled",
    type: node.type || m.mediaType || "movie", originalTitle: m.originalTitle,
    releaseDate:m.releaseDate, year: m.year, runtime: m.runTime || m.runtime, status: m.status, favorite: m.favorite,
    poster: m.poster, backdrop: m.backdrop, synopsis: m.overview || m.synopsis,
    genres: list(m.genres), languages: list(m.languages),
    countries: list(m.productionCountries), directors: list(m.directors || m.crew?.directors),
    writers: m.writers, creators: list(m.creators || m.crew?.creators),
    cast: list(m.cast), composers: list(m.composers || m.crew?.composers),
    cinematographers: list(m.cinematographers || m.crew?.cinematographers),
    editors: list(m.editors || m.crew?.editors),
    seasons: list(m.seasonDetails || (Array.isArray(m.seasons) ? m.seasons : [])), trailers: list(m.trailers),
    tmdbTitle: m.tmdbTitle, originalLanguage: m.originalLanguage, alternativeTitles: list(m.alternativeTitles),
    lastAirDate: m.lastAirDate, tagline: m.tagline, productionStatus: m.productionStatus,
    companies: list(m.productionCompanies), networks: list(m.networks), originCountries: list(m.originCountries),
    providerCollection: m.providerCollection?.name, externalIds: m.externalIds,
    alternativeArtwork: m.alternativeArtwork, crewCredits: list(m.crewCredits),
    providers: m.watchProviders, watchHistory: list(m.watchHistory), timesWatched: Number.isFinite(Number(m.timesWatched)) ? Number(m.timesWatched) : 0,
    wantToRewatch: m.wantToRewatch === true,
    journal: list(m.journal), scenes: list(m.scenes), quotes: list(m.quotes),
    screenshots: list(m.screenshots), related: list(m.related), adaptations: list(m.adaptations),
    sourceType: m.sourceType, format: list(m.format), tmdbRating: m.tmdbRating, tmdbVoteCount: m.tmdbVoteCount,
    industries: list(m.industries), regions: list(m.regions), awards: list(m.awards),
    movieSeries: list(m.movieSeries), producers: list(m.producers), backlinks: list(m.backlinks)
  };
}

export function mountCinemaDetail(container, { node, extended, ratingSummary, journalEntries = [], onRateTitle, onAction } = {}) {
  const t = adaptCinemaTitle(node, extended);
  const entities = [];
  const entity = (value, kind) => {
    const label = name(value);
    if (!label) return "";
    const index = entities.push({ kind, value }) - 1;
    return `<button type="button" class="cd-entity" data-action="entity" data-index="${index}">${esc(label)}</button>`;
  };
  const image = (src, cls, alt = "", lazy = false) => url(src) ?
    `<img class="${cls}" src="${esc(url(src))}" alt="${esc(alt)}"${lazy ? ' loading="lazy" decoding="async"' : ""} referrerpolicy="no-referrer">` : "";
  const fact = (label, values, kind = "person") => {
    const links = list(values).map(v => entity(v, kind)).filter(Boolean).join(", ");
    return links ? `<div class="cd-fact"><strong>${label}</strong><span>${links}</span></div>` : "";
  };
  const section = (title, content) => content ? `<section class="cd-section"><h2>${title}</h2>${content}</section>` : "";
  const action = (label, kind, index = "", value = undefined) => `<button type="button" class="cd-button" data-action="${kind}" data-index="${index}"${value === undefined ? "" : ` data-value="${esc(value)}"`}>${label}</button>`;
  const plainFact = (label, values) => {
    const items = list(values).filter(Boolean);
    return items.length ? `<div class="cd-fact"><strong>${label}</strong><span>${items.map(esc).join(", ")}</span></div>` : "";
  };
  const textItems = items => items.map(item => `<article class="cd-item">${esc(typeof item === "string" ? item : item?.text || item?.title || item?.date || "")}${typeof item === "object" && item?.date && item?.text ? `<small>${esc(item.date)}</small>` : ""}</article>`).join("");
  const journal = journalEntries.map(entry => `<article class="cd-item">
      <strong>${esc(entry.title || entry.kind || "Journal entry")}</strong>
      <small>${esc(entry.writtenOn || entry.createdAt?.slice(0, 10))}</small>
      <p>${esc(entry.text || entry.quote || entry.context || entry.emotion || Object.values(entry.prompts || {})[0] || "")}</p>
      ${action("Open", "journal-open", "", entry.id)}
      ${action("Edit", "journal-edit", "", entry.id)}
      ${action("Delete", "journal-delete", "", entry.id)}
    </article>`).join("");
  function writing(writers) {
    const jobs = new Map();
    const buckets = writers && typeof writers === "object" && !Array.isArray(writers) ? Object.entries(writers) : [["other", writers]];
    for (const [key, entries] of buckets) for (const p of list(entries)) {
      const job = p?.job || ({ story:"Story", screenplay:"Screenplay", dialogue:"Dialogue" })[key] || "Writers";
      if (!jobs.has(job)) jobs.set(job, []);
      jobs.get(job).push(p);
    }
    return [...jobs].map(([job, entries]) => fact(esc(job), entries)).join("");
  }
  const credits = writing(t.writers);
  const cast = t.cast.map(p => `<article class="cd-cast-card">
    <div class="cd-portrait">${image(p?.portrait || p?.profileUrl, "cd-face", "", true) || `<span aria-hidden="true">${esc(name(p).slice(0, 1) || "?")}</span>`}</div>
    <div>${entity(p, "person")}${p?.character ? `<small>as ${p.profileId ? entity({name:p.character,profileId:p.profileId},"character") : esc(p.character)}</small>` : ""}</div></article>`);
  const scopedCredits = (record, castLabel, performers) => fact("Directors", record?.crew?.directors) + writing(record?.writers) +
    (list(performers).length ? `<div class="cd-fact"><strong>${castLabel}</strong><span>${performers.map(p =>
      `${entity(p, "person")}${p.character ? ` as ${esc(p.character)}` : ""}`).join(", ")}</span></div>` : "");
  const seasons = t.seasons.map((s, i) => `<details class="cd-item"><summary>${esc(s.name || `Season ${s.seasonNumber ?? i + 1}`)} ${s.episodeCount != null ? `· ${esc(s.episodeCount)} episodes` : ""}</summary>
    ${image(s.poster, "cd-shot", "", true)}${scopedCredits(s, "Season cast", s.cast)}
    ${list(s.episodes).map(e => `<details class="cd-episode-details"><summary>${esc(e.episodeNumber)} · ${esc(e.name)}</summary>
      <div class="cd-episode">${plainFact("Aired", e.airDate)}${plainFact("Runtime", e.runtime ? `${e.runtime} min` : "")}
      <button type="button" class="cd-button" data-rate="episode" data-season="${esc(s.seasonNumber)}" data-episode="${esc(e.episodeNumber)}">Rate episode</button></div>
      ${image(e.still, "cd-shot", "", true)}${e.overview ? `<p>${esc(e.overview)}</p>` : ""}
      ${scopedCredits(e, "Guest cast", e.guestStars)}</details>`).join("")}
    <button type="button" class="cd-button" data-rate="season" data-season="${esc(s.seasonNumber)}">Rate season</button></details>`).join("");
  const trailers = t.trailers.map(v => {
    const link = url(v.url) || (v.key ? `https://www.youtube.com/watch?v=${encodeURIComponent(v.key)}` : "");
    return link ? `<a class="cd-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">▶ ${esc(v.name || "Trailer")}</a>` : "";
  }).join("");
  const providerGroups = t.providers ? [["flatrate","Streaming"],["free","Free"],["ads","With ads"],["rent","Rent"],["buy","Buy"]].map(([k,l]) => {
      const cards = list(t.providers[k]).filter(name).map(p => `<div class="cd-provider">${image(p?.logo || p?.logoUrl, "cd-provider-logo", "")}<span>${esc(name(p))}</span></div>`).join("");
      return cards ? `<div class="cd-provider-group"><strong>${l}</strong><div>${cards}</div></div>` : "";
    }).join("") : "";
  const providers = t.providers ? `<p class="cd-region">${esc(t.providers.region || "")} ${t.providers.stale?"· Stale · last known":""} ${t.providers.updated?"· Updated "+esc(new Date(t.providers.updated).toLocaleString()):""}</p>` +
    (providerGroups || (t.providers.lookup==="failed"?"Provider lookup failed.":t.providers.listed === false ? `<p class="cd-note">Availability unknown for this region.</p>` : `<p class="cd-note">No offers returned for this region.</p>`)) +
    (url(t.providers.link) ? `<a class="cd-link" href="${esc(url(t.providers.link))}" target="_blank" rel="noopener noreferrer">Availability details</a>` : "") : "";
  const summary = ratingSummary;
  const score = summary?.displayScore ?? summary?.score ?? summary?.rating;
  const maximum = summary?.maxScore ?? summary?.scale ?? (summary?.system === "75-point" ? 75 : undefined);
  const rating = score != null ? `<p class="cd-score">${esc(score)}${maximum != null && summary.displayScore == null ? `<span> / ${esc(maximum)}</span>` : ""}${summary.verdict ? `<small>${esc(summary.verdict)}</small>` : ""}</p>` : "<p>Not rated</p>";
  const screenshots = t.screenshots.map(s => image(typeof s === "string" ? s : s.url, "cd-shot", s.caption || "Scene screenshot")).join("");
  const related = [...t.adaptations.map(x => ({ ...x, relation: x.relation || "Adaptation" })), ...t.related];
  container.innerHTML = `<main class="cinema-detail">
    <header class="cd-hero">${image(t.backdrop, "cd-backdrop")}<div class="cd-hero-content">
      ${image(t.poster, "cd-poster", `${t.title} poster`)}
      <div><p class="cd-kicker">Cinema · ${esc(t.type)}${t.format.length ? ` · ${esc(t.format.join(" / "))}` : ""}</p><h1>${esc(t.title)}</h1>
      ${t.originalTitle && t.originalTitle !== t.title ? `<p>${esc(t.originalTitle)}</p>` : ""}
      <p class="cd-meta">${[t.year,t.runtime,t.status,t.favorite ? "★ Favorite" : ""].filter(Boolean).map(esc).join(" · ")}</p>
      ${fact("Directed by",t.directors)}${credits}${fact("Created by",t.creators)}
      <button type="button" class="cd-button cd-primary" data-rate="title">Rate title</button> ${action("Edit title","edit")} ${action("Metadata","metadata")} ${action(t.timesWatched > 0 ? "+ Log Rewatch" : "Log Viewing","watch")}
      </div></div></header>
    <div class="cd-body"><div>
      ${section("Overview", `${t.tagline ? `<p>${esc(t.tagline)}</p>` : ""}<p class="cd-synopsis">${esc(t.synopsis || "No synopsis available.")}</p><div class="cd-metadata">
        ${plainFact("TMDB title",t.tmdbTitle && t.tmdbTitle !== t.title ? t.tmdbTitle : "")}${plainFact("Alternative titles",t.alternativeTitles)}
        ${plainFact(t.type === "series" ? "First aired" : "Released",t.releaseDate)}${plainFact("Last aired",t.lastAirDate)}${plainFact("Production status",t.productionStatus)}
        ${fact("Genres",t.genres,"genre")}${fact("Original language",t.originalLanguage,"language")}${fact("Spoken languages",t.languages,"language")}
        ${fact("Production countries",t.countries,"country")}${plainFact("Origin country codes",t.originCountries)}${plainFact("Production companies",t.companies)}
        ${plainFact("Networks",t.networks)}${plainFact("TMDB collection",t.providerCollection)}
        ${plainFact("External IDs",Object.entries(t.externalIds || {}).map(([key,value]) => `${key} ${value}`))}
        ${plainFact("Format",t.format)}${plainFact("Industries",t.industries)}${plainFact("Regions",t.regions)}${plainFact("Source type",t.sourceType)}
        ${typeof t.tmdbRating === "number" ? `<div class="cd-fact"><strong>TMDB</strong><span>${esc(Number(t.tmdbRating).toFixed(1))}${t.tmdbVoteCount != null ? ` · ${esc(Number(t.tmdbVoteCount).toLocaleString("en-US"))} votes` : ""}</span></div>` : ""}</div>`)}
      ${section("Cast & crew", (cast.length ? `<div class="cd-grid">${cast.slice(0,12).join("")}</div>` : "") +
        (cast.length > 12 ? `<details><summary>More cast · ${cast.length - 12}</summary><div class="cd-grid">${cast.slice(12).join("")}</div></details>` : "") +
        (credits || [t.directors,t.creators,t.composers,t.cinematographers,t.editors,t.producers].some(v => v.length) ? `<div class="cd-credits">${fact("Directors",t.directors) + credits + fact("Creators",t.creators) + fact("Composers",t.composers) + fact("Cinematographers",t.cinematographers) + fact("Editors",t.editors) + fact("Producers",t.producers)}</div>` : "") +
        (t.crewCredits.length ? `<details><summary>All credited crew · ${t.crewCredits.length}</summary><ul>${t.crewCredits.map(p =>
          `<li>${esc(p.name)} · ${esc(p.job)}${p.department ? ` · ${esc(p.department)}` : ""}</li>`).join("")}</ul></details>` : ""))}
      ${list(t.alternativeArtwork?.posters).length || list(t.alternativeArtwork?.backdrops).length ? section("Alternative artwork",
        `<details><summary>Show available alternatives</summary>${[...list(t.alternativeArtwork?.posters),...list(t.alternativeArtwork?.backdrops)].map(src =>
          image(src, "cd-shot", "", true)).join("")}</details>`) : ""}
      ${section("Seasons & episodes", seasons)}
      ${section("Trailers", trailers)}${section("Watch providers", providers + '<p><a class="cd-link" href="#/cinema/upcoming">Upcoming releases and regional availability</a></p>')}
      ${section("Personal journal", journal + textItems(t.journal) + action("Add journal entry","journal"))}
      ${section("Scenes & quotes", textItems(t.scenes) + textItems(t.quotes) + screenshots + action("Add scene or quote","scene"))}
      ${section("Adaptations & related titles", related.map((r,i) => `<article class="cd-item">${esc(name(r) || r.title)} <small>${esc(r.relation || "")}</small>${action("Open","related",i)}</article>`).join(""))}
      ${section("Awards", textItems(t.awards))}
      ${section("Franchise", textItems(t.movieSeries))}
    </div><aside>
      ${section("Personal rating", rating + `<button type="button" class="cd-button" data-rate="title">Rate title</button>`)}
      ${section("Watch history", `<p class="cd-times-watched"><strong>Times Watched</strong><span>${esc(t.timesWatched)}</span></p>` + (t.wantToRewatch ? "<p>On your rewatch list.</p>" : "") + (t.watchHistory.map(w => `<article class="cd-item"><b>${esc(w.label || w.date || "Viewing")}</b><small>${esc([w.date,w.runtime].filter(Boolean).join(" · "))}</small></article>`).join("") || "<p>No viewings recorded.</p>") + action(t.wantToRewatch ? "Remove Want to Rewatch" : "Want to Rewatch","rewatch-intent","", t.wantToRewatch ? false : true) + action(t.timesWatched > 0 ? "Log Rewatch" : "Log Viewing","watch"))}
      ${section("Linked notes", t.backlinks.map(b => `<a class="cd-link" href="#/node/${encodeURIComponent(b.id)}">${esc(b.title || "Untitled")}</a>`).join(""))}
    </aside></div></main>`;
  const handle = event => {
    const button = event.target.closest("button");
    if (!button || !container.contains(button)) return;
    if (button.dataset.rate) {
      const number = v => v === undefined || v === "" ? undefined : Number(v);
      onRateTitle?.({ titleId: t.id, seasonId: number(button.dataset.season), episodeId: number(button.dataset.episode) });
    } else if (button.dataset.action === "entity") {
      const entity = entities[Number(button.dataset.index)];
      if (entity) onAction?.({ action: "entity", titleId: t.id, ...entity });
    } else if (button.dataset.action) {
      onAction?.({ action: button.dataset.action, titleId: t.id, value: button.dataset.value, item: button.dataset.action === "related" ? related[Number(button.dataset.index)] : undefined });
    }
  };
  container.addEventListener("click", handle);
  return () => { container.removeEventListener("click", handle); container.replaceChildren(); };
}
