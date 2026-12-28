// Reusable Best of Cinema view component for Second Brain — Absolute Cinema.
//
// Mounts into any host container via `mountBestOfCinema(container, config)`.
// Derives all recognition dynamically from `config.titles` using
// `best-of-cinema.js` -> `rating-engine.js`, never duplicating title records or
// persisting derived recognition state.

import { CORE_MAX, SUPPORTING_MAX, TOTAL_MAX } from "./rating-rubric.js";
import {
  BEST_OF_CINEMA_SORTS,
  buildBestOfCinemaCatalog,
  criterionBreakdownEntries,
  filterAndSortBestOfCinema,
} from "./best-of-cinema.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function posterHtml(posterUrl, title) {
  if (posterUrl) {
    return `<span class="sbr-boc-poster"><img src="${esc(posterUrl)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`;
  }
  const initial = String(title ?? "?").trim().charAt(0).toUpperCase() || "?";
  return `<span class="sbr-boc-poster is-blank" aria-hidden="true"><span>${esc(initial)}</span></span>`;
}

function criteriaGridHtml(criteriaMap, highlightCriterionId = null) {
  const entries = criterionBreakdownEntries(criteriaMap);
  if (!entries.length) return "";
  return `<ul class="sbr-boc-criteria-mini" aria-label="Criterion scores">
    ${entries
      .map((entry) => {
        const classes = [
          "sbr-boc-crit-chip",
          entry.isExcellent ? "is-excellent" : "",
          highlightCriterionId === entry.id ? "is-focused" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return `<li class="${classes}" title="${esc(entry.label)}: ${esc(entry.displayValue)} / ${entry.max}">
          <span class="sbr-boc-crit-name">${esc(entry.label)}</span>
          <strong class="sbr-boc-crit-val">${esc(entry.displayValue)}/${entry.max}</strong>
        </li>`;
      })
      .join("")}
  </ul>`;
}

function metaLineHtml(item) {
  const bits = [
    item.format,
    item.year,
    item.genres.slice(0, 3).join(", "),
    item.languages.join(", "),
  ].filter(Boolean);
  const credits = item.directors.length
    ? `Dir. ${item.directors.join(", ")}`
    : item.creators.length
      ? `Created by ${item.creators.join(", ")}`
      : "";
  if (credits) bits.push(credits);
  return bits.map((b) => `<span>${esc(b)}</span>`).join("");
}

function titleCardHtml(item, { sourceSection = "best-titles", criterionId = null, allowRate = false } = {}) {
  const honorLine =
    criterionId != null
      ? `<span class="sbr-boc-pill sbr-boc-pill-accent">${esc(item.criterionLabel)}: ${esc(item.displayCriterionScore)} / ${item.criterionMax}</span>`
      : `<span class="sbr-boc-pill sbr-boc-pill-gold">Core ${esc(item.displayCoreTotal)} / ${CORE_MAX}</span>`;

  return `<article class="sbr-boc-card">
    <div class="sbr-boc-card-top">
      ${posterHtml(item.poster, item.title)}
      <div class="sbr-boc-card-head">
        <div class="sbr-boc-title-row">
          <h3 class="sbr-boc-card-title">
            <button
              type="button"
              class="sbr-boc-title-link"
              data-open-title="${esc(item.titleId)}"
              data-section="${esc(sourceSection)}"
              ${criterionId ? `data-criterion-id="${esc(criterionId)}"` : ""}
            >${esc(item.title)}</button>
          </h3>
          ${item.originalTitle && item.originalTitle !== item.title ? `<span class="sbr-boc-orig">${esc(item.originalTitle)}</span>` : ""}
        </div>
        <div class="sbr-boc-meta">${metaLineHtml(item)}</div>
        <div class="sbr-boc-scores">
          ${honorLine}
          <span class="sbr-boc-pill">Overall ${esc(item.displayScore)} / ${TOTAL_MAX}</span>
          <span class="sbr-boc-pill">Supporting ${esc(item.displaySupportingTotal)} / ${SUPPORTING_MAX}</span>
          ${item.verdict ? `<span class="sbr-boc-pill">${esc(item.verdict)}</span>` : ""}
        </div>
      </div>
    </div>
    ${criteriaGridHtml(item.criteriaAverages, criterionId)}
    <div class="sbr-boc-card-actions">
      <button
        type="button"
        class="sbr-boc-btn"
        data-open-title="${esc(item.titleId)}"
        data-section="${esc(sourceSection)}"
        ${criterionId ? `data-criterion-id="${esc(criterionId)}"` : ""}
      >Open Title Detail</button>
      ${
        allowRate
          ? `<button type="button" class="sbr-boc-btn sbr-boc-btn-quiet" data-rate-title="${esc(item.titleId)}">Edit Rating</button>`
          : ""
      }
    </div>
  </article>`;
}

function episodeCardHtml(ep, { allowRate = false } = {}) {
  return `<article class="sbr-boc-card">
    <div class="sbr-boc-card-top">
      ${posterHtml(ep.poster, ep.seriesTitle)}
      <div class="sbr-boc-card-head">
        <div class="sbr-boc-title-row">
          <h3 class="sbr-boc-card-title">
            <button
              type="button"
              class="sbr-boc-title-link"
              data-open-episode="${esc(ep.titleId)}"
              data-season="${ep.seasonNumber}"
              data-episode="${ep.episodeNumber}"
              data-episode-id="${esc(ep.episodeId)}"
            >${esc(ep.episodeCode)} · ${esc(ep.episodeTitle)}</button>
          </h3>
          <span class="sbr-boc-orig">Series: ${esc(ep.seriesTitle)}</span>
        </div>
        <div class="sbr-boc-meta">${metaLineHtml(ep)}</div>
        <div class="sbr-boc-scores">
          <span class="sbr-boc-pill sbr-boc-pill-gold">Core ${esc(ep.displayCoreTotal)} / ${CORE_MAX}</span>
          <span class="sbr-boc-pill">Episode ${esc(ep.displayScore)} / ${TOTAL_MAX}</span>
          <span class="sbr-boc-pill">Supporting ${esc(ep.displaySupportingTotal)} / ${SUPPORTING_MAX}</span>
          ${ep.verdict ? `<span class="sbr-boc-pill">${esc(ep.verdict)}</span>` : ""}
        </div>
      </div>
    </div>
    ${criteriaGridHtml(ep.criteria)}
    <div class="sbr-boc-card-actions">
      <button
        type="button"
        class="sbr-boc-btn"
        data-open-episode="${esc(ep.titleId)}"
        data-season="${ep.seasonNumber}"
        data-episode="${ep.episodeNumber}"
        data-episode-id="${esc(ep.episodeId)}"
      >Open Episode / Series</button>
      ${
        allowRate
          ? `<button type="button" class="sbr-boc-btn sbr-boc-btn-quiet" data-rate-episode="${esc(ep.titleId)}" data-season="${ep.seasonNumber}" data-episode="${ep.episodeNumber}">Edit Episode Rating</button>`
          : ""
      }
    </div>
  </article>`;
}

/**
 * Mounts the Best of Cinema category view into `container`.
 */
export function mountBestOfCinema(container, initialConfig = {}) {
  if (!container) throw new Error("mountBestOfCinema requires a target DOM element.");

  let config = { ...initialConfig };
  let activeTab = config.initialState?.tab ?? "all"; // "all" | "titles" | "criteria" | "episodes"
  let queryState = {
    q: config.initialState?.q ?? "",
    format: config.initialState?.format ?? "",
    genre: config.initialState?.genre ?? "",
    language: config.initialState?.language ?? "",
    year: config.initialState?.year ?? "",
    criterionId: config.initialState?.criterionId ?? "",
    sort: config.initialState?.sort ?? "core-desc",
  };

  let catalog = null;
  let view = null;

  function recompute() {
    catalog = buildBestOfCinemaCatalog(config.titles ?? [], {
      formats: config.formats,
      verdictBands: config.verdictBands,
      includeSpecialsInSeriesAverage: config.includeSpecialsInSeriesAverage,
    });
    view = filterAndSortBestOfCinema(catalog, queryState);
  }

  function hasActiveFilters() {
    return Boolean(
      queryState.q ||
        queryState.format ||
        queryState.genre ||
        queryState.language ||
        queryState.year ||
        queryState.criterionId,
    );
  }

  function render() {
    recompute();
    const allowRate = typeof config.onRateTitle === "function";

    const selectOptions = (values, selected, emptyLabel) => {
      const opts = [`<option value="">${esc(emptyLabel)}</option>`];
      for (const val of values) {
        const str = String(val);
        opts.push(`<option value="${esc(str)}"${String(selected) === str ? " selected" : ""}>${esc(str)}</option>`);
      }
      return opts.join("");
    };

    const showTitles = activeTab === "all" || activeTab === "titles";
    const showCriteria = activeTab === "all" || activeTab === "criteria";
    const showEpisodes = activeTab === "all" || activeTab === "episodes";

    const titlesSectionHtml = showTitles
      ? `<section class="sbr-boc-section" aria-labelledby="sbr-boc-titles-h">
          <div class="sbr-boc-sec-head">
            <div>
              <h2 id="sbr-boc-titles-h">Best of Cinema — Titles</h2>
              <p class="sbr-boc-muted">Automatic qualification strictly when Core subtotal &gt; 45 / 50, independent of overall verdict.</p>
            </div>
            <span class="sbr-boc-count">${view.counts.titles} ${view.counts.titles === 1 ? "title" : "titles"}</span>
          </div>
          ${
            view.titles.length
              ? `<div class="sbr-boc-grid">${view.titles
                  .map((item) => titleCardHtml(item, { sourceSection: "best-titles", allowRate }))
                  .join("")}</div>`
              : `<p class="sbr-boc-empty">No titles match the current Best of Cinema filters.</p>`
          }
        </section>`
      : "";

    const criteriaSectionHtml = showCriteria
      ? `<section class="sbr-boc-section" aria-labelledby="sbr-boc-criteria-h">
          <div class="sbr-boc-sec-head">
            <div>
              <h2 id="sbr-boc-criteria-h">Individual Criterion Excellence (All 10 Criteria)</h2>
              <p class="sbr-boc-muted">Core criteria strictly &gt; 9.0 / 10 · Supporting criteria strictly &gt; 4.5 / 5.0 · Independent of overall verdict.</p>
            </div>
            <span class="sbr-boc-count">${view.counts.criterionHonors} ${view.counts.criterionHonors === 1 ? "honor" : "honors"}</span>
          </div>
          <div class="sbr-boc-criterion-jump">
            <label class="sbr-boc-field">
              <span>Focus criterion</span>
              <select class="sbr-boc-select" data-filter="criterionId">
                <option value="">All 10 criteria</option>
                ${catalog.criterionSections
                  .map(
                    (sec) =>
                      `<option value="${esc(sec.criterionId)}"${queryState.criterionId === sec.criterionId ? " selected" : ""}>${esc(sec.label)} (${sec.items.length})</option>`,
                  )
                  .join("")}
              </select>
            </label>
          </div>
          <div class="sbr-boc-criteria-sections">
            ${view.criterionSections
              .map(
                (sec) => `<section class="sbr-boc-crit-section" data-crit-section="${esc(sec.criterionId)}">
                  <div class="sbr-boc-crit-head">
                    <div>
                      <h3>${esc(sec.label)}</h3>
                      <span class="sbr-boc-muted">${sec.group === "core" ? "Core" : "Supporting"} · Qualifies ${esc(sec.thresholdLabel)}</span>
                    </div>
                    <span class="sbr-boc-count">${sec.items.length}</span>
                  </div>
                  ${
                    sec.items.length
                      ? `<div class="sbr-boc-grid">${sec.items
                          .map((item) =>
                            titleCardHtml(item, {
                              sourceSection: "criterion-excellence",
                              criterionId: sec.criterionId,
                              allowRate,
                            }),
                          )
                          .join("")}</div>`
                      : `<p class="sbr-boc-empty">No qualifying titles for ${esc(sec.label)} (${esc(sec.thresholdLabel)}).</p>`
                  }
                </section>`,
              )
              .join("")}
          </div>
        </section>`
      : "";

    const episodesSectionHtml = showEpisodes
      ? `<section class="sbr-boc-section" aria-labelledby="sbr-boc-episodes-h">
          <div class="sbr-boc-sec-head">
            <div>
              <h2 id="sbr-boc-episodes-h">Best Episodes</h2>
              <p class="sbr-boc-muted">Individual episodes with Core subtotal &gt; 45 / 50, evaluated independently of series verdict or completion.</p>
            </div>
            <span class="sbr-boc-count">${view.counts.episodes} ${view.counts.episodes === 1 ? "episode" : "episodes"}</span>
          </div>
          ${
            view.episodes.length
              ? `<div class="sbr-boc-grid">${view.episodes
                  .map((ep) => episodeCardHtml(ep, { allowRate }))
                  .join("")}</div>`
              : `<p class="sbr-boc-empty">No episodes qualify under the current filters.</p>`
          }
        </section>`
      : "";

    container.innerHTML = `<div class="sbr-boc">
      <header class="sbr-boc-header">
        <div class="sbr-boc-header-main">
          ${typeof config.onBack === "function" ? '<button type="button" class="sbr-boc-btn sbr-boc-btn-quiet" data-action="back">← Back</button>' : ""}
          <div>
            <span class="sbr-boc-eyebrow">Automatic Artistic Recognition</span>
            <h1 class="sbr-boc-title">Best of Cinema</h1>
            <p class="sbr-boc-muted">Derived live from structured 75-point ratings. Legacy 10-point/label records never auto-qualify.</p>
          </div>
        </div>
        <div class="sbr-boc-stats">
          <span><strong>${catalog.stats.bestTitlesCount}</strong> Best Titles</span>
          <span><strong>${catalog.stats.totalCriterionHonors}</strong> Criterion Honors</span>
          <span><strong>${catalog.stats.bestEpisodesCount}</strong> Best Episodes</span>
        </div>
      </header>

      <div class="sbr-boc-toolbar">
        <div class="sbr-boc-tabs" role="tablist" aria-label="Best of Cinema views">
          <button type="button" role="tab" aria-selected="${activeTab === "all"}" class="sbr-boc-tab${activeTab === "all" ? " is-active" : ""}" data-tab="all">All Sections</button>
          <button type="button" role="tab" aria-selected="${activeTab === "titles"}" class="sbr-boc-tab${activeTab === "titles" ? " is-active" : ""}" data-tab="titles">Best Titles (${view.counts.titles})</button>
          <button type="button" role="tab" aria-selected="${activeTab === "criteria"}" class="sbr-boc-tab${activeTab === "criteria" ? " is-active" : ""}" data-tab="criteria">10 Criteria (${view.counts.criterionHonors})</button>
          <button type="button" role="tab" aria-selected="${activeTab === "episodes"}" class="sbr-boc-tab${activeTab === "episodes" ? " is-active" : ""}" data-tab="episodes">Best Episodes (${view.counts.episodes})</button>
        </div>

        <div class="sbr-boc-filters">
          <label class="sbr-boc-field sbr-boc-field-search">
            <span>Search</span>
            <input type="search" class="sbr-boc-input" placeholder="Title, director, genre, episode…" value="${esc(queryState.q)}" data-filter="q" />
          </label>
          <label class="sbr-boc-field">
            <span>Format</span>
            <select class="sbr-boc-select" data-filter="format">${selectOptions(catalog.facets.formats, queryState.format, "All formats")}</select>
          </label>
          <label class="sbr-boc-field">
            <span>Genre</span>
            <select class="sbr-boc-select" data-filter="genre">${selectOptions(catalog.facets.genres, queryState.genre, "All genres")}</select>
          </label>
          <label class="sbr-boc-field">
            <span>Language</span>
            <select class="sbr-boc-select" data-filter="language">${selectOptions(catalog.facets.languages, queryState.language, "All languages")}</select>
          </label>
          <label class="sbr-boc-field">
            <span>Year</span>
            <select class="sbr-boc-select" data-filter="year">${selectOptions(catalog.facets.years, queryState.year, "All years")}</select>
          </label>
          <label class="sbr-boc-field">
            <span>Sort</span>
            <select class="sbr-boc-select" data-filter="sort">
              ${BEST_OF_CINEMA_SORTS.map(
                (s) => `<option value="${esc(s.id)}"${queryState.sort === s.id ? " selected" : ""}>${esc(s.label)}</option>`,
              ).join("")}
            </select>
          </label>
          ${hasActiveFilters() ? '<button type="button" class="sbr-boc-btn sbr-boc-btn-quiet" data-action="clear-filters">Clear</button>' : ""}
        </div>
      </div>

      ${titlesSectionHtml}
      ${criteriaSectionHtml}
      ${episodesSectionHtml}
    </div>`;
  }

  function findItemById(titleId) {
    return (
      catalog.bestTitles.find((t) => String(t.titleId) === String(titleId)) ??
      catalog.criterionSections.flatMap((s) => s.items).find((t) => String(t.titleId) === String(titleId)) ??
      null
    );
  }

  function onInput(event) {
    const key = event.target.dataset?.filter;
    if (!key) return;
    queryState[key] = event.target.value;
    render();
    if (key === "q") {
      const nextInput = container.querySelector('[data-filter="q"]');
      if (nextInput) {
        nextInput.focus();
        const len = nextInput.value.length;
        nextInput.setSelectionRange?.(len, len);
      }
    }
  }

  function onClick(event) {
    const tabBtn = event.target.closest("[data-tab]");
    if (tabBtn) {
      activeTab = tabBtn.dataset.tab;
      render();
      return;
    }

    if (event.target.closest('[data-action="clear-filters"]')) {
      queryState = { ...queryState, q: "", format: "", genre: "", language: "", year: "", criterionId: "" };
      render();
      return;
    }

    if (event.target.closest('[data-action="back"]')) {
      config.onBack?.();
      return;
    }

    const openTitleBtn = event.target.closest("[data-open-title]");
    if (openTitleBtn) {
      const titleId = openTitleBtn.dataset.openTitle;
      const item = findItemById(titleId);
      if (item) {
        config.onOpenTitle?.({
          titleId: item.titleId,
          title: item.titleRef,
          summary: item.summary,
          sourceSection: openTitleBtn.dataset.section || "best-titles",
          criterionId: openTitleBtn.dataset.criterionId || null,
        });
      }
      return;
    }

    const openEpBtn = event.target.closest("[data-open-episode]");
    if (openEpBtn) {
      const titleId = openEpBtn.dataset.openEpisode;
      const seasonNumber = Number(openEpBtn.dataset.season);
      const episodeNumber = Number(openEpBtn.dataset.episode);
      const epItem = catalog.bestEpisodes.find(
        (ep) =>
          String(ep.titleId) === String(titleId) &&
          ep.seasonNumber === seasonNumber &&
          ep.episodeNumber === episodeNumber,
      );
      if (epItem) {
        if (typeof config.onOpenEpisode === "function") {
          config.onOpenEpisode({
            titleId: epItem.titleId,
            title: epItem.titleRef,
            episode: epItem,
            seasonNumber,
            episodeNumber,
            summary: epItem.summary,
          });
        } else {
          config.onOpenTitle?.({
            titleId: epItem.titleId,
            title: epItem.titleRef,
            summary: epItem.summary,
            sourceSection: "best-episodes",
            criterionId: null,
          });
        }
      }
      return;
    }

    const rateBtn = event.target.closest("[data-rate-title]");
    if (rateBtn) {
      const titleId = rateBtn.dataset.rateTitle;
      const item = findItemById(titleId);
      if (item) {
        config.onRateTitle?.({
          titleId: item.titleId,
          title: item.titleRef,
          scope: item.kind === "series" ? "season" : "title",
          targetRef: {},
        });
      }
      return;
    }

    const rateEpBtn = event.target.closest("[data-rate-episode]");
    if (rateEpBtn) {
      const titleId = rateEpBtn.dataset.rateEpisode;
      const seasonNumber = Number(rateEpBtn.dataset.season);
      const episodeNumber = Number(rateEpBtn.dataset.episode);
      const epItem = catalog.bestEpisodes.find(
        (ep) =>
          String(ep.titleId) === String(titleId) &&
          ep.seasonNumber === seasonNumber &&
          ep.episodeNumber === episodeNumber,
      );
      if (epItem) {
        config.onRateTitle?.({
          titleId: epItem.titleId,
          title: epItem.titleRef,
          scope: "episode",
          targetRef: { seasonNumber, episodeNumber, episodeTitle: epItem.episodeTitle },
        });
      }
    }
  }

  container.addEventListener("input", onInput);
  container.addEventListener("change", onInput);
  container.addEventListener("click", onClick);
  render();

  return {
    update(nextConfig = {}) {
      config = { ...config, ...nextConfig };
      render();
    },
    refresh() {
      render();
    },
    getCatalog() {
      return catalog;
    },
    destroy() {
      container.removeEventListener("input", onInput);
      container.removeEventListener("change", onInput);
      container.removeEventListener("click", onClick);
      container.innerHTML = "";
    },
  };
}
