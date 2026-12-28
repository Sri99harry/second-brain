// Full-page reusable 75-point Rating Editor UI for Second Brain — Absolute Cinema.
//
// Mounts into any host container via `mountRatingEditor(container, config)` and
// communicates exclusively through callbacks (`onSave`, `onDelete`, `onCancel`)
// and pure `rating-engine.js` transitions. Zero store/sync/Firebase imports.

import {
  ALL_CRITERIA,
  BEST_OF_CINEMA_CORE_THRESHOLD,
  CORE_CRITERIA,
  CORE_MAX,
  DEFAULT_VERDICT_BANDS,
  SUPPORTING_CRITERIA,
  SUPPORTING_MAX,
  TOTAL_MAX,
  UNFINISHED_VERDICT,
  getCriterionScoreLabel,
} from "./rating-rubric.js";
import {
  clearUnfinishedException,
  createEmptyRatingData,
  deleteEpisodeRating,
  deleteSeasonRating,
  deleteViewingRating,
  deriveExcellence,
  deriveVerdict,
  formatScore,
  isEligibleForEpisodeRating,
  isEligibleForSeasonRating,
  isEligibleForStructuredRating,
  isShouldntWatchStatus,
  isUnwatchedStatus,
  normalizeCriteriaScores,
  setUnfinishedException,
  summarizeTitleRating,
  upsertEpisodeRating,
  upsertSeasonRating,
  upsertViewingRating,
} from "./rating-engine.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function defaultDraftScores(initialCriteria) {
  const out = {};
  for (const c of ALL_CRITERIA) {
    const raw = initialCriteria?.[c.id];
    const val = raw === "" || raw == null ? NaN : Number(raw);
    out[c.id] = Number.isFinite(val) && val >= 0 && val <= c.max ? val : null;
  }
  return out;
}

function summarizeDraftProgress(scores, verdictBands) {
  let selectedCount = 0;
  let coreSelected = 0;
  let supportingSelected = 0;
  const missing = [];
  for (const c of ALL_CRITERIA) {
    const val = scores[c.id];
    if (typeof val === "number" && Number.isFinite(val)) {
      selectedCount += 1;
      if (c.group === "core") coreSelected += val;
      else supportingSelected += val;
    } else {
      missing.push(c.label);
    }
  }
  const complete = selectedCount === ALL_CRITERIA.length;
  if (!complete) {
    return {
      complete: false,
      selectedCount,
      missing,
      coreTotal: coreSelected,
      supportingTotal: supportingSelected,
      total: null,
      verdict: null,
      bestOfCinema: false,
    };
  }
  const ex = deriveExcellence(scores);
  return {
    complete: true,
    selectedCount,
    missing: [],
    coreTotal: ex.coreTotal,
    supportingTotal: ex.supportingTotal,
    total: ex.total,
    verdict: deriveVerdict(ex.total, verdictBands),
    bestOfCinema: ex.bestOfCinema,
  };
}

function cloneRatingData(raw) {
  if (!raw || typeof raw !== "object") return createEmptyRatingData();
  return JSON.parse(JSON.stringify(raw));
}

function verdictTone(verdict) {
  switch (verdict) {
    case "Masterpiece":
      return "masterpiece";
    case "Good":
      return "good";
    case "Watchable":
      return "watchable";
    case "Bad":
      return "bad";
    case "Worst":
    case UNFINISHED_VERDICT:
      return "worst";
    default:
      return "unrated";
  }
}

function criterionRowHtml(criterion, value) {
  const isSelected = typeof value === "number" && Number.isFinite(value);
  const scoreLabel = isSelected ? getCriterionScoreLabel(criterion.id, value) : { label: "Not selected", provisional: false };
  const isExcellent = isSelected && value > criterion.excellenceThreshold;
  const maxLabel = criterion.max;
  const sliderVal = isSelected ? value : criterion.group === "core" ? 5 : 2.5;
  const stepOptions = [`<option value=""${!isSelected ? " selected" : ""}>—</option>`];
  for (let v = 0; v <= criterion.max + 1e-9; v += 0.5) {
    const rounded = Math.round(v * 2) / 2;
    stepOptions.push(
      `<option value="${rounded}"${isSelected && rounded === value ? " selected" : ""}>${rounded.toFixed(1)}</option>`,
    );
  }

  return `<article class="sbr-criterion${isExcellent ? " is-excellent" : ""}${!isSelected ? " is-unselected" : ""}" data-criterion="${esc(criterion.id)}">
    <div class="sbr-criterion-head">
      <div class="sbr-criterion-title-wrap">
        <div class="sbr-criterion-title-row">
          <h4 class="sbr-criterion-title">${esc(criterion.label)}</h4>
          <span class="sbr-criterion-max">/ ${maxLabel}</span>
          ${isExcellent ? `<span class="sbr-badge sbr-badge-excellence">Excellence (&gt; ${criterion.excellenceThreshold})</span>` : ""}
        </div>
        <p class="sbr-criterion-def">
          ${esc(criterion.definition)}
          ${criterion.definitionProvisional ? '<span class="sbr-provisional-tag" title="Provisional definition pending approval">Provisional</span>' : ""}
        </p>
      </div>
      <div class="sbr-criterion-readout">
        <span class="sbr-score-num" data-score-num="${esc(criterion.id)}">${isSelected ? value.toFixed(1) : "—"}</span>
        <span class="sbr-score-label" data-score-label="${esc(criterion.id)}">
          ${esc(scoreLabel.label)}${scoreLabel.provisional ? ' <span class="sbr-provisional-tag">Provisional</span>' : ""}
        </span>
      </div>
    </div>
    <div class="sbr-criterion-controls">
      <button type="button" class="sbr-step-btn" data-step-delta="-0.5" data-step-for="${esc(criterion.id)}" aria-label="Decrease ${esc(criterion.label)} by 0.5">−0.5</button>
      <input
        class="sbr-slider"
        type="range"
        min="0"
        max="${maxLabel}"
        step="0.5"
        value="${sliderVal}"
        data-slider-for="${esc(criterion.id)}"
        aria-label="${esc(criterion.label)} score out of ${maxLabel}"
      />
      <button type="button" class="sbr-step-btn" data-step-delta="0.5" data-step-for="${esc(criterion.id)}" aria-label="Increase ${esc(criterion.label)} by 0.5">+0.5</button>
      <select class="sbr-select sbr-score-select" data-select-for="${esc(criterion.id)}" aria-label="Exact ${esc(criterion.label)} score">
        ${stepOptions.join("")}
      </select>
    </div>
  </article>`;
}

/**
 * Mounts the dedicated full-page 75-point Rating Editor into `container`.
 *
 * @param {HTMLElement} container
 * @param {object} initialConfig
 * @returns {{ update: (nextConfig: object) => void, destroy: () => void }}
 */
export function mountRatingEditor(container, initialConfig = {}) {
  if (!container) throw new Error("mountRatingEditor requires a target DOM element.");

  let config = { ...initialConfig };
  let ratingData = cloneRatingData(config.ratingData);
  let verdictBands = config.verdictBands ?? DEFAULT_VERDICT_BANDS;

  const isSeries = config.kind === "series" || config.episodic === true;
  let activeScope = normalizeInitialScope(config.scope, isSeries);
  let editingId = config.initialRatingId ?? null;
  let selectedViewingId = config.targetRef?.viewingId ?? "";
  let selectedSeason = Number.isFinite(Number(config.targetRef?.seasonNumber))
    ? Number(config.targetRef.seasonNumber)
    : firstAvailableSeason(config, ratingData);
  let selectedEpisode = Number.isFinite(Number(config.targetRef?.episodeNumber))
    ? Number(config.targetRef.episodeNumber)
    : 1;
  let episodeTitleDraft = String(config.targetRef?.episodeTitle ?? "");
  let watchedOnDraft = "";
  let watchedYearDraft = "";
  let noteDraft = "";
  let unfinishedNoteDraft = ratingData.unfinished?.note ?? "";
  let unfinishedMinutesDraft =
    ratingData.unfinished?.watchedMinutes != null ? String(ratingData.unfinished.watchedMinutes) : "";
  let showUnfinishedPanel = Boolean(config.scope === "unfinished" || ratingData.unfinished?.active);
  let statusMessage = "";
  let errorMessage = "";

  let draftScores = defaultDraftScores(null);

  function normalizeInitialScope(requested, seriesFlag) {
    if (seriesFlag) {
      if (requested === "episode") return "episode";
      if (requested === "season" || requested === "viewing" || requested === "title") return "season";
      return "season";
    }
    if (requested === "viewing" || requested === "title") return "viewing";
    return "viewing";
  }

  function firstAvailableSeason(cfg, data) {
    const listed = Array.isArray(cfg.seasons) ? cfg.seasons : [];
    const regular = listed.find((s) => Number(s.seasonNumber) > 0);
    if (regular) return Number(regular.seasonNumber);
    if (listed.length) return Number(listed[0].seasonNumber);
    const ratedKeys = Object.keys(data?.seasons ?? {})
      .map(Number)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    return ratedKeys.length ? ratedKeys[0] : 1;
  }

  function currentSummary() {
    return summarizeTitleRating(
      {
        id: config.titleId ?? null,
        kind: isSeries ? "series" : "movie",
        status: config.status ?? "",
        manualFavorite: config.manualFavorite === true,
        legacy: config.legacy ?? null,
        ratingData,
      },
      {
        verdictBands,
        includeSpecialsInSeriesAverage: config.includeSpecialsInSeriesAverage === true,
      },
    );
  }

  function loadEntryIntoDraft(entry) {
    if (!entry) {
      editingId = null;
      draftScores = defaultDraftScores(null);
      watchedOnDraft = "";
      watchedYearDraft = "";
      noteDraft = "";
      return;
    }
    editingId = entry.id;
    draftScores = defaultDraftScores(entry.criteria);
    selectedViewingId = entry.viewingId ?? "";
    watchedOnDraft = entry.watchedOn ?? "";
    watchedYearDraft = entry.watchedYear != null ? String(entry.watchedYear) : "";
    noteDraft = entry.note ?? "";
    if (entry.seasonNumber != null) selectedSeason = Number(entry.seasonNumber);
    if (entry.episodeNumber != null) selectedEpisode = Number(entry.episodeNumber);
    if (entry.title != null) episodeTitleDraft = entry.title;
  }

  function syncInitialEntry() {
    if (editingId) {
      const summary = currentSummary();
      if (activeScope === "viewing") {
        const hit = summary.history.find((h) => h.id === editingId);
        if (hit) loadEntryIntoDraft(hit);
      } else if (activeScope === "season") {
        for (const season of summary.series?.seasons ?? []) {
          const hit = season.history.find((h) => h.id === editingId);
          if (hit) {
            selectedSeason = season.seasonNumber;
            loadEntryIntoDraft(hit);
            break;
          }
        }
      } else if (activeScope === "episode") {
        const hit = summary.series?.episodes.find((ep) => ep.id === editingId);
        if (hit) loadEntryIntoDraft(hit);
      }
    } else if (activeScope === "episode") {
      const summary = currentSummary();
      const hit = summary.series?.episodes.find(
        (ep) => ep.seasonNumber === selectedSeason && ep.episodeNumber === selectedEpisode,
      );
      if (hit) loadEntryIntoDraft(hit);
    }
  }

  syncInitialEntry();

  function viewingOptionsHtml() {
    const sessions = Array.isArray(config.viewingSessions) ? config.viewingSessions : [];
    if (!sessions.length) return "";
    const options = ['<option value="">Standalone / new rating entry</option>'];
    for (const session of sessions) {
      const id = String(session.id ?? "");
      const dateBit = session.watchedOn || (session.watchedYear ? String(session.watchedYear) : "Undated");
      const label = session.label ? `${session.label} (${dateBit})` : `Viewing ${dateBit}`;
      options.push(
        `<option value="${esc(id)}"${id === selectedViewingId ? " selected" : ""}>${esc(label)}</option>`,
      );
    }
    return `<label class="sbr-field">
      <span class="sbr-field-label">Viewing session (optional)</span>
      <select class="sbr-select" data-input="viewingId">${options.join("")}</select>
    </label>`;
  }

  function seasonOptionsHtml() {
    const catalogSeasons = Array.isArray(config.seasons) ? config.seasons : [];
    const seen = new Map();
    for (const s of catalogSeasons) {
      const num = Number(s.seasonNumber);
      if (!Number.isFinite(num)) continue;
      seen.set(num, s.name || (num === 0 ? "Specials" : `Season ${num}`));
    }
    for (const key of Object.keys(ratingData.seasons ?? {})) {
      const num = Number(key);
      if (Number.isFinite(num) && !seen.has(num)) {
        seen.set(num, ratingData.seasons[key]?.name || (num === 0 ? "Specials" : `Season ${num}`));
      }
    }
    if (!seen.has(selectedSeason)) {
      seen.set(selectedSeason, selectedSeason === 0 ? "Specials" : `Season ${selectedSeason}`);
    }
    if (!seen.has(0)) seen.set(0, "Specials (Season 0)");

    const sorted = [...seen.entries()].sort((a, b) => a[0] - b[0]);
    return sorted
      .map(([num, name]) => {
        const suffix = num === 0 ? " — excluded from series avg by default" : "";
        return `<option value="${num}"${num === selectedSeason ? " selected" : ""}>${esc(name)}${suffix}</option>`;
      })
      .join("");
  }

  function historyListHtml(summary) {
    let entries = [];
    let emptyLabel = "No structured ratings recorded yet.";
    if (activeScope === "viewing") {
      entries = summary.history;
      emptyLabel = "No rated viewings yet. Save your 10-criterion evaluation to record one.";
    } else if (activeScope === "season") {
      const season = summary.series?.seasons.find((s) => s.seasonNumber === selectedSeason);
      entries = season?.history ?? [];
      emptyLabel = `No ratings recorded for ${selectedSeason === 0 ? "Specials" : `Season ${selectedSeason}`} yet.`;
    } else if (activeScope === "episode") {
      entries = summary.series?.episodes ?? [];
      emptyLabel = "No individual episode ratings recorded yet.";
    }

    if (!entries.length) {
      return `<p class="sbr-empty">${esc(emptyLabel)}</p>`;
    }

    return `<ul class="sbr-history-list">${entries
      .map((entry) => {
        const titlePrefix =
          activeScope === "episode"
            ? `${entry.episodeCode}${entry.title ? ` · ${entry.title}` : ""}`
            : entry.watchedOn || (entry.watchedYear ? `Year ${entry.watchedYear}` : "Rated viewing");
        const activeClass = entry.id === editingId ? " is-editing" : "";
        return `<li class="sbr-history-item${activeClass}">
          <div class="sbr-history-main">
            <div class="sbr-history-top">
              <strong>${esc(titlePrefix)}</strong>
              <span class="sbr-pill sbr-tone-${verdictTone(entry.verdict)}">${esc(entry.displayScore)} / 75 · ${esc(entry.verdict)}</span>
              ${entry.bestOfCinema ? `<span class="sbr-badge sbr-badge-gold">${activeScope === "episode" ? "Best Episode" : "Best of Cinema"}</span>` : ""}
            </div>
            <p class="sbr-history-sub">Core ${formatScore(entry.coreTotal)} / 50 · Supporting ${formatScore(entry.supportingTotal)} / 25${
              entry.criterionExcellence.length
                ? ` · Excellence: ${entry.criterionExcellence.map((e) => e.label).join(", ")}`
                : ""
            }</p>
            ${entry.note ? `<p class="sbr-history-note">${esc(entry.note)}</p>` : ""}
          </div>
          <div class="sbr-history-actions">
            <button type="button" class="sbr-btn sbr-btn-quiet" data-edit-entry="${esc(entry.id)}">Edit</button>
            <button type="button" class="sbr-btn sbr-btn-danger" data-delete-entry="${esc(entry.id)}">Delete</button>
          </div>
        </li>`;
      })
      .join("")}</ul>`;
  }

  function activeSeasonStatus() {
    const seasonObj = (config.seasons ?? []).find((s) => Number(s.seasonNumber) === selectedSeason);
    return seasonObj?.status ?? ratingData.seasons?.[String(selectedSeason)]?.status ?? null;
  }

  function isCurrentScopeEligible() {
    if (!isSeries) return isEligibleForStructuredRating(config.status);
    if (activeScope === "episode") {
      return isEligibleForEpisodeRating(config.status, config.targetRef?.episodeStatus ?? activeSeasonStatus());
    }
    return isEligibleForSeasonRating(config.status, activeSeasonStatus());
  }

  function render() {
    const summary = currentSummary();
    const blockedSkip = isShouldntWatchStatus(config.status);
    const unwatchedNotice = isUnwatchedStatus(config.status);
    const structuredBlocked = !isCurrentScopeEligible();
    const unfinishedAllowed = !blockedSkip && !unwatchedNotice;

    const draft = summarizeDraftProgress(draftScores, verdictBands);

    const legacyBanner = summary.legacy.hasLegacy
      ? `<div class="sbr-notice sbr-notice-legacy" role="note">
          <strong>Historical rating preserved:</strong>
          <span>${esc(summary.legacy.displayText)}</span>
          <span class="sbr-muted">(${esc(summary.scoreScale.isLegacy ? summary.scoreScale.label : "Legacy field")} — kept unmodified alongside structured 75-point ratings)</span>
        </div>`
      : "";

    const statusBanner = blockedSkip
      ? `<div class="sbr-notice sbr-notice-danger" role="alert">
          <strong>Shouldn't Watch:</strong> Titles marked Shouldn't Watch are not treated as watched or rated. Change the viewing status before recording a rating.
        </div>`
      : unwatchedNotice
        ? `<div class="sbr-notice sbr-notice-info" role="alert">
            <strong>Unwatched status (${esc(config.status || "To Watch")}):</strong> Structured 75-point ratings are disabled until this title is marked watched or in progress.
          </div>`
        : structuredBlocked
          ? `<div class="sbr-notice sbr-notice-info" role="note">
              <strong>Status (${esc(config.status)}):</strong> Unfinished titles use the non-numerical <em>Worst — Unfinished</em> exception rather than a 75-point completed rating.
            </div>`
          : "";

    const scopeTabs = isSeries
      ? `<div class="sbr-scope-tabs" role="tablist" aria-label="Rating scope">
          <button type="button" role="tab" aria-selected="${activeScope === "season"}" class="sbr-tab${activeScope === "season" ? " is-active" : ""}" data-switch-scope="season">Season Rating</button>
          <button type="button" role="tab" aria-selected="${activeScope === "episode"}" class="sbr-tab${activeScope === "episode" ? " is-active" : ""}" data-switch-scope="episode">Episode Rating</button>
        </div>`
      : "";

    const targetControls = isSeries
      ? activeScope === "season"
        ? `<div class="sbr-target-grid">
            <label class="sbr-field">
              <span class="sbr-field-label">Season</span>
              <select class="sbr-select" data-input="seasonNumber">${seasonOptionsHtml()}</select>
            </label>
            ${viewingOptionsHtml()}
            <label class="sbr-field">
              <span class="sbr-field-label">Watched date (optional)</span>
              <input class="sbr-input" type="date" value="${esc(watchedOnDraft)}" data-input="watchedOn" />
            </label>
            <label class="sbr-field">
              <span class="sbr-field-label">Watched year (optional)</span>
              <input class="sbr-input" type="number" min="1900" max="2100" placeholder="e.g. 2025" value="${esc(watchedYearDraft)}" data-input="watchedYear" />
            </label>
          </div>`
        : `<div class="sbr-target-grid">
            <label class="sbr-field">
              <span class="sbr-field-label">Season</span>
              <select class="sbr-select" data-input="seasonNumber">${seasonOptionsHtml()}</select>
            </label>
            <label class="sbr-field">
              <span class="sbr-field-label">Episode #</span>
              <input class="sbr-input" type="number" min="1" max="999" value="${selectedEpisode}" data-input="episodeNumber" />
            </label>
            <label class="sbr-field">
              <span class="sbr-field-label">Episode title (optional)</span>
              <input class="sbr-input" type="text" maxlength="120" placeholder="e.g. Ozymandias" value="${esc(episodeTitleDraft)}" data-input="episodeTitle" />
            </label>
            <label class="sbr-field">
              <span class="sbr-field-label">Watched date (optional)</span>
              <input class="sbr-input" type="date" value="${esc(watchedOnDraft)}" data-input="watchedOn" />
            </label>
          </div>
          <p class="sbr-hint">Individual episode ratings are independent of season and series averages. Core total &gt; 45/50 qualifies for Best Episodes.</p>`
      : `<div class="sbr-target-grid">
          ${viewingOptionsHtml()}
          <label class="sbr-field">
            <span class="sbr-field-label">Watched date (optional)</span>
            <input class="sbr-input" type="date" value="${esc(watchedOnDraft)}" data-input="watchedOn" />
          </label>
          <label class="sbr-field">
            <span class="sbr-field-label">Retrospective year (optional)</span>
            <input class="sbr-input" type="number" min="1900" max="2100" placeholder="e.g. 2024" value="${esc(watchedYearDraft)}" data-input="watchedYear" />
          </label>
        </div>`;

    const summaryAggregateCard = `<section class="sbr-card sbr-summary-card" aria-label="Official rating summary">
      <div class="sbr-summary-head">
        <div>
          <span class="sbr-eyebrow">Official Title Summary</span>
          <div class="sbr-summary-score-row">
            <strong class="sbr-summary-score">${
              summary.isUnfinished
                ? UNFINISHED_VERDICT
                : summary.score != null
                  ? `${summary.displayScore} / 75`
                  : summary.legacy.hasLegacy
                    ? summary.legacy.displayText
                    : "Unrated"
            }</strong>
            ${
              summary.verdict && !summary.isUnfinished
                ? `<span class="sbr-pill sbr-tone-${verdictTone(summary.verdict)}">${esc(summary.verdict)}</span>`
                : ""
            }
            <span class="sbr-scale-tag">${esc(summary.scoreScale.label)}</span>
          </div>
        </div>
        <div class="sbr-summary-badges">
          ${summary.bestOfCinema ? '<span class="sbr-badge sbr-badge-gold">Best of Cinema (&gt; 45/50 core)</span>' : ""}
          ${summary.favoriteSources.automatic ? '<span class="sbr-badge sbr-badge-fav">Auto Favorite (Masterpiece)</span>' : ""}
          ${summary.favoriteSources.manual ? '<span class="sbr-badge sbr-badge-fav-manual">Manual Favorite ★</span>' : ""}
        </div>
      </div>
      ${
        summary.score != null
          ? `<div class="sbr-summary-metrics">
              <span>Core avg: <strong>${summary.displayCoreTotal} / ${CORE_MAX}</strong></span>
              <span>Supporting avg: <strong>${summary.displaySupportingTotal} / ${SUPPORTING_MAX}</strong></span>
              <span>${isSeries ? `Rated seasons: <strong>${summary.ratedViewingCount}</strong>` : `Rated viewings: <strong>${summary.ratedViewingCount}</strong>`}</span>
            </div>`
          : ""
      }
      ${
        summary.criterionExcellence.length
          ? `<div class="sbr-excellence-row">
              <span class="sbr-muted">Individual excellence:</span>
              ${summary.criterionExcellence
                .map((item) => `<span class="sbr-badge sbr-badge-excellence">${esc(item.label)} (${esc(item.displayScore)}/${item.max})</span>`)
                .join("")}
            </div>`
          : ""
      }
      ${
        isSeries && summary.series?.seasons.length
          ? `<div class="sbr-season-strip">
              ${summary.series.seasons
                .map(
                  (s) => `<span class="sbr-season-chip${s.isSpecial ? " is-special" : ""}${s.seasonNumber === selectedSeason ? " is-selected" : ""}">
                    ${esc(s.name)}: ${s.displayScore ? `${s.displayScore}/75` : "Unrated"}${s.isSpecial && !s.includedInSeriesAverage ? " (excluded from avg)" : ""}
                  </span>`,
                )
                .join("")}
            </div>`
          : ""
      }
    </section>`;

    const unfinishedSection = !isSeries
      ? `<section class="sbr-card sbr-unfinished-card">
          <div class="sbr-unfinished-head">
            <div>
              <h3>Abandoned / Unfinished Exception</h3>
              <p class="sbr-hint">Record <strong>Worst — Unfinished</strong> without forcing a 75-point numerical score.</p>
            </div>
            <button type="button" class="sbr-btn sbr-btn-quiet" data-toggle-unfinished>
              ${showUnfinishedPanel ? "Hide Unfinished" : summary.isUnfinished ? "Edit Unfinished" : "Mark Worst — Unfinished"}
            </button>
          </div>
          ${
            showUnfinishedPanel
              ? `<div class="sbr-unfinished-body">
                  <div class="sbr-target-grid">
                    <label class="sbr-field">
                      <span class="sbr-field-label">Actual minutes watched (optional)</span>
                      <input class="sbr-input" type="number" min="0" placeholder="e.g. 28" value="${esc(unfinishedMinutesDraft)}" data-input="unfinishedMinutes" />
                    </label>
                    <label class="sbr-field sbr-field-wide">
                      <span class="sbr-field-label">Why abandoned (optional)</span>
                      <input class="sbr-input" type="text" maxlength="300" placeholder="Personal reflection…" value="${esc(unfinishedNoteDraft)}" data-input="unfinishedNote" />
                    </label>
                  </div>
                  <div class="sbr-actions-row">
                    <button type="button" class="sbr-btn sbr-btn-danger" data-save-unfinished ${!unfinishedAllowed ? "disabled" : ""}>Save Worst — Unfinished</button>
                    ${
                      summary.isUnfinished
                        ? '<button type="button" class="sbr-btn sbr-btn-quiet" data-clear-unfinished>Clear Unfinished Status</button>'
                        : ""
                    }
                  </div>
                </div>`
              : ""
          }
        </section>`
      : "";

    container.innerHTML = `<div class="sbr-root">
      <header class="sbr-header">
        <div class="sbr-header-left">
          <button type="button" class="sbr-btn sbr-btn-quiet" data-action="cancel">← Back to Title</button>
          <div class="sbr-title-block">
            <span class="sbr-eyebrow">${isSeries ? "Series & Episode Rating" : "Personal 75-Point Rating"}</span>
            <h1 class="sbr-page-title">${esc(config.titleName || "Untitled")}</h1>
            ${config.subtitle ? `<p class="sbr-subtitle">${esc(config.subtitle)}</p>` : ""}
          </div>
        </div>
        <div class="sbr-live-pill-box">
          <span class="sbr-live-label">Draft Score</span>
          <strong class="sbr-live-total" data-live-total>${draft.complete ? `${formatScore(draft.total)} / ${TOTAL_MAX}` : `${draft.selectedCount} / ${ALL_CRITERIA.length} criteria`}</strong>
          <span class="sbr-pill sbr-tone-${verdictTone(draft.verdict)}" data-live-verdict>${esc(draft.complete ? (draft.verdict ?? "—") : "Select all 10")}</span>
        </div>
      </header>

      ${legacyBanner}
      ${statusBanner}
      ${summaryAggregateCard}

      <section class="sbr-card sbr-editor-card">
        <div class="sbr-editor-top">
          <div>
            <h2>${editingId ? "Edit Rating Entry" : activeScope === "episode" ? "Rate Episode" : activeScope === "season" ? "Rate Season" : "Rate Viewing"}</h2>
            <p class="sbr-hint">Evaluate the work on its own artistic intentions. Half-point increments allowed. Provisional rubric labels are marked accordingly.</p>
          </div>
          ${scopeTabs}
        </div>

        ${targetControls}

        <div class="sbr-draft-bar" aria-live="polite">
          <div class="sbr-draft-subtotals">
            <span>Core: <strong data-live-core>${formatScore(draft.coreTotal)} / ${CORE_MAX}</strong></span>
            <span>Supporting: <strong data-live-supporting>${formatScore(draft.supportingTotal)} / ${SUPPORTING_MAX}</strong></span>
          </div>
          <div class="sbr-draft-flags" data-live-flags>
            ${
              !draft.complete
                ? `<span class="sbr-muted">Select all 10 criteria before saving (${draft.selectedCount}/10 selected)</span>`
                : draft.bestOfCinema
                  ? `<span class="sbr-badge sbr-badge-gold">${activeScope === "episode" ? "Qualifies: Best Episode (&gt; 45/50)" : "Qualifies: Best of Cinema (&gt; 45/50)"}</span>`
                  : `<span class="sbr-muted">Best of Cinema requires core &gt; ${BEST_OF_CINEMA_CORE_THRESHOLD}/50</span>`
            }
          </div>
        </div>

        <div class="sbr-groups">
          <section class="sbr-group">
            <div class="sbr-group-head">
              <h3>Core Criteria</h3>
              <span class="sbr-group-meta">5 criteria · max ${CORE_MAX} · Best of Cinema &gt; ${BEST_OF_CINEMA_CORE_THRESHOLD}</span>
            </div>
            <div class="sbr-criteria-list">
              ${CORE_CRITERIA.map((c) => criterionRowHtml(c, draftScores[c.id])).join("")}
            </div>
          </section>

          <section class="sbr-group">
            <div class="sbr-group-head">
              <h3>Supporting Criteria</h3>
              <span class="sbr-group-meta">5 criteria · max ${SUPPORTING_MAX} · Supporting labels <span class="sbr-provisional-tag">Provisional</span></span>
            </div>
            <div class="sbr-criteria-list">
              ${SUPPORTING_CRITERIA.map((c) => criterionRowHtml(c, draftScores[c.id])).join("")}
            </div>
          </section>
        </div>

        <label class="sbr-field sbr-note-field">
          <span class="sbr-field-label">Rating reflection / justification (optional)</span>
          <textarea class="sbr-textarea" rows="3" placeholder="What earned these scores on this viewing…" data-input="note">${esc(noteDraft)}</textarea>
        </label>

        ${structuredBlocked ? `<p class="sbr-feedback sbr-feedback-error" role="status">${activeScope === "episode" ? "Rate this episode after logging a completed viewing, or change the title or season watch status." : "This rating is unavailable until the title or season watch status permits it."}</p>` : ""}
        ${errorMessage ? `<p class="sbr-feedback sbr-feedback-error" role="alert">${esc(errorMessage)}</p>` : ""}
        ${statusMessage ? `<p class="sbr-feedback sbr-feedback-ok" role="status">${esc(statusMessage)}</p>` : ""}

        <div class="sbr-actions-row">
          <button type="button" class="sbr-btn sbr-btn-primary" data-action="save" ${structuredBlocked ? "disabled" : ""}>
            ${editingId ? "Update Rating" : "Save Rating"}
          </button>
          ${
            editingId
              ? '<button type="button" class="sbr-btn sbr-btn-quiet" data-action="new-entry">Cancel Edit</button>'
              : ""
          }
          <button type="button" class="sbr-btn sbr-btn-quiet" data-action="cancel">Cancel</button>
        </div>
      </section>

      ${unfinishedSection}

      <section class="sbr-card sbr-history-card">
        <div class="sbr-history-head">
          <h3>${activeScope === "episode" ? "Rated Episodes" : activeScope === "season" ? `Rating History — ${selectedSeason === 0 ? "Specials" : `Season ${selectedSeason}`}` : "Rating History"}</h3>
          <span class="sbr-muted">Editing or deleting a rating recalculates averages without deleting viewing sessions.</span>
        </div>
        ${historyListHtml(summary)}
      </section>
    </div>`;
  }

  function updateDraftDomLive(criterionId) {
    const val = draftScores[criterionId];
    const isSelected = typeof val === "number" && Number.isFinite(val);
    const criterion = ALL_CRITERIA.find((c) => c.id === criterionId);
    const card = container.querySelector(`[data-criterion="${criterionId}"]`);
    if (card && criterion) {
      const numEl = card.querySelector(`[data-score-num="${criterionId}"]`);
      const labelEl = card.querySelector(`[data-score-label="${criterionId}"]`);
      const sliderEl = card.querySelector(`[data-slider-for="${criterionId}"]`);
      const selectEl = card.querySelector(`[data-select-for="${criterionId}"]`);
      card.classList.toggle("is-unselected", !isSelected);
      if (numEl) numEl.textContent = isSelected ? val.toFixed(1) : "—";
      if (isSelected && sliderEl && Number(sliderEl.value) !== val) sliderEl.value = String(val);
      if (selectEl) selectEl.value = isSelected ? String(val) : "";
      if (labelEl) {
        const info = isSelected ? getCriterionScoreLabel(criterionId, val) : { label: "Not selected", provisional: false };
        labelEl.innerHTML = `${esc(info.label)}${info.provisional ? ' <span class="sbr-provisional-tag">Provisional</span>' : ""}`;
      }
      const isEx = isSelected && val > criterion.excellenceThreshold;
      card.classList.toggle("is-excellent", isEx);
      const titleRow = card.querySelector(".sbr-criterion-title-row");
      const existingBadge = titleRow?.querySelector(".sbr-badge-excellence");
      if (isEx && !existingBadge && titleRow) {
        const span = document.createElement("span");
        span.className = "sbr-badge sbr-badge-excellence";
        span.textContent = `Excellence (> ${criterion.excellenceThreshold})`;
        titleRow.appendChild(span);
      } else if (!isEx && existingBadge) {
        existingBadge.remove();
      }
    }

    const draft = summarizeDraftProgress(draftScores, verdictBands);
    const totalEl = container.querySelector("[data-live-total]");
    const verdictEl = container.querySelector("[data-live-verdict]");
    const coreEl = container.querySelector("[data-live-core]");
    const supEl = container.querySelector("[data-live-supporting]");
    const flagsEl = container.querySelector("[data-live-flags]");

    if (totalEl) {
      totalEl.textContent = draft.complete
        ? `${formatScore(draft.total)} / ${TOTAL_MAX}`
        : `${draft.selectedCount} / ${ALL_CRITERIA.length} criteria`;
    }
    if (verdictEl) {
      verdictEl.textContent = draft.complete ? (draft.verdict ?? "—") : "Select all 10";
      verdictEl.className = `sbr-pill sbr-tone-${verdictTone(draft.verdict)}`;
    }
    if (coreEl) coreEl.textContent = `${formatScore(draft.coreTotal)} / ${CORE_MAX}`;
    if (supEl) supEl.textContent = `${formatScore(draft.supportingTotal)} / ${SUPPORTING_MAX}`;
    if (flagsEl) {
      flagsEl.innerHTML = !draft.complete
        ? `<span class="sbr-muted">Select all 10 criteria before saving (${draft.selectedCount}/10 selected)</span>`
        : draft.bestOfCinema
          ? `<span class="sbr-badge sbr-badge-gold">${activeScope === "episode" ? "Qualifies: Best Episode (&gt; 45/50)" : "Qualifies: Best of Cinema (&gt; 45/50)"}</span>`
          : `<span class="sbr-muted">Best of Cinema requires core &gt; ${BEST_OF_CINEMA_CORE_THRESHOLD}/50</span>`;
    }
  }

  function handleSave() {
    errorMessage = "";
    statusMessage = "";
    if (!isCurrentScopeEligible()) {
      errorMessage = isShouldntWatchStatus(config.status)
        ? "Shouldn't Watch titles cannot be rated."
        : isUnwatchedStatus(config.status)
          ? "Unwatched titles cannot receive structured ratings until marked watched or in progress."
          : `This ${isSeries ? activeScope : "title"} is not eligible for a completed 75-point rating in its current status.`;
      render();
      return;
    }

    const validation = normalizeCriteriaScores(draftScores);
    if (!validation.valid) {
      errorMessage = `Select scores for all 10 criteria before saving (${validation.errors[0]})`;
      render();
      return;
    }

    try {
      let result;
      let targetRef = {};
      const payload = {
        id: editingId || undefined,
        viewingId: selectedViewingId || null,
        watchedOn: watchedOnDraft || null,
        watchedYear: watchedYearDraft ? Number(watchedYearDraft) : null,
        note: noteDraft,
        criteria: { ...draftScores },
      };

      if (isSeries && activeScope === "episode") {
        const seasonObj = (config.seasons ?? []).find((s) => Number(s.seasonNumber) === selectedSeason);
        result = upsertEpisodeRating(ratingData, {
          ...payload,
          seasonNumber: selectedSeason,
          episodeNumber: selectedEpisode,
          episodeTitle: episodeTitleDraft,
          seasonName: seasonObj?.name,
        });
        targetRef = {
          seasonNumber: selectedSeason,
          episodeNumber: selectedEpisode,
          episodeTitle: episodeTitleDraft,
        };
      } else if (isSeries) {
        const seasonObj = (config.seasons ?? []).find((s) => Number(s.seasonNumber) === selectedSeason);
        result = upsertSeasonRating(ratingData, {
          ...payload,
          seasonNumber: selectedSeason,
          seasonName: seasonObj?.name,
        });
        targetRef = { seasonNumber: selectedSeason };
      } else {
        result = upsertViewingRating(ratingData, payload);
        targetRef = { viewingId: selectedViewingId || null };
      }

      if (!persistRating(result.ratingData)) return;
      ratingData = result.ratingData;
      editingId = result.entry.id;
      const summary = currentSummary();
      statusMessage = editingId ? "Rating saved." : "Rating recorded.";
      render();
      config.onSave?.({
        scope: activeScope,
        targetRef,
        entry: result.entry,
        ratingData: cloneRatingData(ratingData),
        summary,
      });
    } catch (err) {
      errorMessage = err?.message || "Could not save rating.";
      render();
    }
  }

  function persistRating(next) {
    try {
      config.persistRating?.(next);
      return true;
    } catch (error) {
      statusMessage = "";
      errorMessage = error.message || "Could not save this rating.";
      render();
      return false;
    }
  }

  function handleDeleteEntry(entryId) {
    errorMessage = "";
    statusMessage = "";
    let result;
    let targetRef = {};

    if (isSeries && activeScope === "episode") {
      result = deleteEpisodeRating(ratingData, entryId);
      targetRef = { seasonNumber: selectedSeason, episodeNumber: selectedEpisode };
    } else if (isSeries) {
      result = deleteSeasonRating(ratingData, selectedSeason, entryId);
      targetRef = { seasonNumber: selectedSeason };
    } else {
      result = deleteViewingRating(ratingData, entryId);
      targetRef = {};
    }

    if (!result.removed) return;
    if (!persistRating(result.ratingData)) return;
    ratingData = result.ratingData;
    if (editingId === entryId) loadEntryIntoDraft(null);
    const summary = currentSummary();
    statusMessage = "Rating removed; viewing history preserved.";
    render();
    config.onDelete?.({
      scope: activeScope,
      targetRef,
      entryId,
      ratingData: cloneRatingData(ratingData),
      summary,
    });
  }

  function onInput(event) {
    const target = event.target;
    const sliderFor = target.dataset?.sliderFor;
    const selectFor = target.dataset?.selectFor;
    if (sliderFor || selectFor) {
      const id = sliderFor || selectFor;
      const criterion = ALL_CRITERIA.find((c) => c.id === id);
      if (selectFor && target.value === "") {
        draftScores[id] = null;
        updateDraftDomLive(id);
        return;
      }
      const val = target.value === "" ? NaN : Number(target.value);
      if (criterion && Number.isFinite(val)) {
        draftScores[id] = Math.max(0, Math.min(criterion.max, Math.round(val * 2) / 2));
        updateDraftDomLive(id);
      }
      return;
    }

    const inputKey = target.dataset?.input;
    if (!inputKey) return;
    if (inputKey === "viewingId") selectedViewingId = target.value;
    else if (inputKey === "watchedOn") watchedOnDraft = target.value;
    else if (inputKey === "watchedYear") watchedYearDraft = target.value;
    else if (inputKey === "note") noteDraft = target.value;
    else if (inputKey === "episodeTitle") episodeTitleDraft = target.value;
    else if (inputKey === "unfinishedNote") unfinishedNoteDraft = target.value;
    else if (inputKey === "unfinishedMinutes") unfinishedMinutesDraft = target.value;
    else if (inputKey === "episodeNumber") {
      const num = Number(target.value);
      if (Number.isFinite(num) && num >= 1) {
        selectedEpisode = Math.round(num);
        if (event.type === "change") {
          editingId = null;
          loadEntryIntoDraft(null);
          syncInitialEntry();
          render();
        }
      }
    } else if (inputKey === "seasonNumber") {
      selectedSeason = Number(target.value);
      editingId = null;
      loadEntryIntoDraft(null);
      syncInitialEntry();
      render();
    }
  }

  function onClick(event) {
    const stepBtn = event.target.closest("[data-step-for]");
    if (stepBtn) {
      const id = stepBtn.dataset.stepFor;
      const delta = Number(stepBtn.dataset.stepDelta);
      const criterion = ALL_CRITERIA.find((c) => c.id === id);
      if (criterion && Number.isFinite(delta)) {
        const base = typeof draftScores[id] === "number" && Number.isFinite(draftScores[id])
          ? draftScores[id]
          : criterion.group === "core" ? 5 : 2.5;
        const next = Math.max(0, Math.min(criterion.max, Math.round((base + delta) * 2) / 2));
        draftScores[id] = next;
        updateDraftDomLive(id);
      }
      return;
    }

    const scopeBtn = event.target.closest("[data-switch-scope]");
    if (scopeBtn) {
      const nextScope = scopeBtn.dataset.switchScope;
      if (nextScope !== activeScope) {
        activeScope = nextScope;
        editingId = null;
        loadEntryIntoDraft(null);
        syncInitialEntry();
        render();
      }
      return;
    }

    const editBtn = event.target.closest("[data-edit-entry]");
    if (editBtn) {
      const id = editBtn.dataset.editEntry;
      const summary = currentSummary();
      let hit = null;
      if (activeScope === "viewing") hit = summary.history.find((h) => h.id === id);
      else if (activeScope === "season") {
        hit = summary.series?.seasons.find((s) => s.seasonNumber === selectedSeason)?.history.find((h) => h.id === id);
      } else if (activeScope === "episode") {
        hit = summary.series?.episodes.find((ep) => ep.id === id);
      }
      if (hit) {
        loadEntryIntoDraft(hit);
        statusMessage = "";
        errorMessage = "";
        render();
      }
      return;
    }

    const deleteBtn = event.target.closest("[data-delete-entry]");
    if (deleteBtn) {
      handleDeleteEntry(deleteBtn.dataset.deleteEntry);
      return;
    }

    if (event.target.closest("[data-toggle-unfinished]")) {
      showUnfinishedPanel = !showUnfinishedPanel;
      render();
      return;
    }

    if (event.target.closest("[data-save-unfinished]")) {
      if (isShouldntWatchStatus(config.status) || isUnwatchedStatus(config.status)) {
        errorMessage = "Only started or unfinished titles can be recorded as Worst — Unfinished.";
        render();
        return;
      }
      const res = setUnfinishedException(ratingData, {
        note: unfinishedNoteDraft,
        watchedMinutes: unfinishedMinutesDraft ? Number(unfinishedMinutesDraft) : null,
      });
      if (!persistRating(res.ratingData)) return;
      ratingData = res.ratingData;
      const summary = currentSummary();
      statusMessage = "Recorded as Worst — Unfinished.";
      render();
      config.onSave?.({
        scope: "unfinished",
        targetRef: {},
        entry: ratingData.unfinished,
        ratingData: cloneRatingData(ratingData),
        summary,
      });
      return;
    }

    if (event.target.closest("[data-clear-unfinished]")) {
      const res = clearUnfinishedException(ratingData);
      if (!persistRating(res.ratingData)) return;
      ratingData = res.ratingData;
      showUnfinishedPanel = false;
      const summary = currentSummary();
      statusMessage = "Unfinished exception cleared.";
      render();
      config.onDelete?.({
        scope: "unfinished",
        targetRef: {},
        entryId: "unfinished",
        ratingData: cloneRatingData(ratingData),
        summary,
      });
      return;
    }

    const actionBtn = event.target.closest("[data-action]");
    if (!actionBtn) return;
    const action = actionBtn.dataset.action;
    if (action === "save") handleSave();
    else if (action === "new-entry") {
      loadEntryIntoDraft(null);
      statusMessage = "";
      errorMessage = "";
      render();
    } else if (action === "cancel") {
      config.onCancel?.();
    }
  }

  container.addEventListener("input", onInput);
  container.addEventListener("change", onInput);
  container.addEventListener("click", onClick);
  render();

  return {
    update(nextConfig = {}) {
      config = { ...config, ...nextConfig };
      if (nextConfig.ratingData !== undefined) {
        ratingData = cloneRatingData(nextConfig.ratingData);
      }
      if (nextConfig.verdictBands !== undefined) {
        verdictBands = nextConfig.verdictBands ?? DEFAULT_VERDICT_BANDS;
      }
      render();
    },
    destroy() {
      container.removeEventListener("input", onInput);
      container.removeEventListener("change", onInput);
      container.removeEventListener("click", onClick);
      container.innerHTML = "";
    },
  };
}
