// Reusable Viewing History & Episodic Progress UI component for Second Brain.
//
// Mounts into any host container via `mountViewingHistory(container, config)`.
// Pure calculation and state transitions live in `viewing-engine.js`.

import {
  bulkMarkSeriesWatched,
  createEmptyViewingData,
  deleteViewingSession,
  findLinkedRatings,
  formatDurationMinutes,
  summarizeViewingHistory,
  upsertViewingSession,
} from "./viewing-engine.js";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * Mounts the Viewing History & Episodic Progress component into `container`.
 */
export function mountViewingHistory(container, initialConfig = {}) {
  if (!container) throw new Error("mountViewingHistory requires a target DOM element.");

  let config = { ...initialConfig };
  let viewingData = clone(config.viewingData ?? createEmptyViewingData());
  let ratingData = clone(config.ratingData ?? { version: 1, unfinished: null, viewings: [], seasons: {}, episodes: [] });

  const isSeries = config.kind === "series" || config.episodic === true;

  let editingSessionId = null;
  let pendingDeleteId = null;
  let formScope = isSeries ? "episode" : "movie";
  let formSeason = firstSeasonNumber();
  let formEpisode = 1;
  let formCompleted = true;
  let formDatePrecision = "unknown";
  let formWatchedOn = "";
  let formWatchedYear = "";
  let formDuration = "";
  let formNote = "";
  let expandedSeasons = new Set([formSeason]);
  let feedbackMsg = "";
  let errorMsg = "";

  function firstSeasonNumber() {
    const list = Array.isArray(config.seasons) ? config.seasons : [];
    const regular = list.find((s) => Number(s.seasonNumber) > 0);
    return regular ? Number(regular.seasonNumber) : list[0] ? Number(list[0].seasonNumber) : 1;
  }

  function currentTitleInput() {
    return {
      id: config.titleId ?? null,
      title: config.titleName ?? "Untitled",
      kind: isSeries ? "series" : "movie",
      status: config.status ?? "",
      manualFavorite: config.manualFavorite === true,
      legacy: config.legacy ?? null,
      runtime: config.runtime ?? null,
      episodeRuntime: config.episodeRuntime ?? null,
      seasons: config.seasons ?? [],
      viewingData,
      ratingData,
    };
  }

  function currentSummary() {
    return summarizeViewingHistory(currentTitleInput(), {
      verdictBands: config.verdictBands,
      includeSpecialsInSeriesAverage: config.includeSpecialsInSeriesAverage,
    });
  }

  function resetForm() {
    editingSessionId = null;
    formScope = isSeries ? "episode" : "movie";
    formSeason = firstSeasonNumber();
    formEpisode = 1;
    formCompleted = true;
    formDatePrecision = "unknown";
    formWatchedOn = "";
    formWatchedYear = "";
    formDuration = "";
    formNote = "";
  }

  function loadSessionIntoForm(session) {
    editingSessionId = session.id;
    formScope = session.scope;
    if (session.seasonNumber != null) formSeason = session.seasonNumber;
    if (session.episodeNumber != null) formEpisode = session.episodeNumber;
    formCompleted = session.completed;
    formDatePrecision = session.datePrecision;
    formWatchedOn = session.watchedOn ?? "";
    formWatchedYear = session.watchedYear != null ? String(session.watchedYear) : "";
    formDuration = session.durationMinutes != null ? String(session.durationMinutes) : "";
    formNote = session.note ?? "";
  }

  function knownRuntimeForDraft() {
    if (!isSeries) {
      const n = Number(config.runtime);
      return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    }
    if (formScope === "episode") {
      const s = (config.seasons ?? []).find((item) => Number(item.seasonNumber) === formSeason);
      const ep = (s?.episodes ?? []).find((item) => Number(item.episodeNumber) === formEpisode);
      const epRt = Number(ep?.runtime ?? s?.episodeRuntime ?? config.episodeRuntime);
      return Number.isFinite(epRt) && epRt > 0 ? Math.round(epRt) : null;
    }
    return null;
  }

  function persistViewing(result) {
    try {
      config.persistViewing?.({viewingData: result.viewingData, ratingData: result.ratingData});
      return true;
    } catch (error) {
      feedbackMsg = "";
      errorMsg = error.message || "Could not save viewing history.";
      render();
      return false;
    }
  }

  function emitSave(action, session, summary) {
    config.onSave?.({
      action,
      session,
      viewingData: clone(viewingData),
      ratingData: clone(ratingData),
      viewingSummary: summary,
      ratingSummary: summary.ratingSummary,
    });
  }

  function renderSeasonProgress(summary) {
    if (!isSeries || !summary.series) return "";
    const ser = summary.series;
    const pct = ser.totalKnownEpisodeCount > 0
      ? Math.round((ser.completedEpisodeCount / ser.totalKnownEpisodeCount) * 100)
      : null;
    const episodeProgress = ser.totalKnownEpisodeCount > 0
      ? `${ser.completedEpisodeCount} / ${ser.totalKnownEpisodeCount} distinct regular episodes (${pct}%)`
      : `${ser.completedEpisodeCount} distinct regular episodes · total unknown`;
    const seriesCounts = `Series viewings: ${ser.completedSeriesSessions} · season viewings: ${ser.completedSeasonSessions} · episode viewings: ${ser.completedEpisodeSessions}`;

    return `<section class="sbr-vh-card">
      <div class="sbr-vh-sec-head">
        <div>
          <h2>Episodic Progress</h2>
          <p class="sbr-vh-muted">
            ${episodeProgress}
            · ${ser.completedSeasonCount} / ${ser.totalRegularSeasonCount} regular seasons completed
            · Total episode watches (incl. rewatches): ${ser.totalEpisodeWatches}<br>${seriesCounts}
          </p>
        </div>
        <div class="sbr-vh-actions">
          <button type="button" class="sbr-vh-btn" data-bulk-series="complete-missing">Log Series Viewing</button>
        </div>
      </div>

      <div class="sbr-vh-seasons">
        ${ser.seasons
          .map((season) => {
            const isOpen = expandedSeasons.has(season.seasonNumber);
            const sPct = season.totalEpisodesKnown && season.totalEpisodes > 0
              ? Math.round((season.completedEpisodes / season.totalEpisodes) * 100)
              : null;
            const seasonProgress = season.totalEpisodesKnown
              ? `${season.completedEpisodes} / ${season.totalEpisodes} episodes (${sPct}%)`
              : `${season.completedEpisodes} episodes · total unknown`;
            return `<article class="sbr-vh-season${season.completed ? " is-complete" : ""}">
              <div class="sbr-vh-season-head">
                <button type="button" class="sbr-vh-season-toggle" data-toggle-season="${season.seasonNumber}" aria-expanded="${isOpen}">
                  <strong>${esc(season.name)}</strong>
                  <span class="sbr-vh-pill">${seasonProgress}</span>
                  ${season.completed ? '<span class="sbr-vh-pill sbr-vh-pill-ok">Completed</span>' : ""}
                  ${season.isSpecial ? '<span class="sbr-vh-pill">Specials</span>' : ""}
                  ${season.seasonBulkWatchCount > 0 ? `<span class="sbr-vh-pill">Season bulk watches: ${season.seasonBulkWatchCount}</span>` : ""}
                </button>
                <div class="sbr-vh-actions">
                  <button type="button" class="sbr-vh-btn sbr-vh-btn-sm" data-bulk-season="${season.seasonNumber}" data-bulk-mode="complete-missing">Log Season Viewing</button>
                  ${
                    typeof config.onRateSession === "function"
                      ? `<button type="button" class="sbr-vh-btn sbr-vh-btn-quiet sbr-vh-btn-sm" data-rate-season="${season.seasonNumber}">Rate Season</button>`
                      : ""
                  }
                </div>
              </div>
              ${
                isOpen
                  ? `<ul class="sbr-vh-episodes">
                      ${
                        season.episodes.length
                          ? season.episodes
                              .map(
                                (ep) => `<li class="sbr-vh-episode${ep.completed ? " is-done" : ""}">
                                  <div class="sbr-vh-ep-main">
                                    <strong>${esc(ep.episodeCode)} · ${esc(ep.title)}</strong>
                                    <span class="sbr-vh-muted">
                                      ${ep.runtime ? `${ep.runtime}m · ` : ""}
                                      ${
                                        ep.completed
                                          ? `Watched ${ep.watchCount}x${ep.rewatchCount > 0 ? ` (${ep.rewatchCount} rewatch)` : ""}`
                                          : ep.inProgress
                                            ? `Partial (${ep.partialCount})`
                                            : "Not watched"
                                      }
                                    </span>
                                  </div>
                                  <div class="sbr-vh-actions">
                                    <button type="button" class="sbr-vh-btn sbr-vh-btn-sm" data-quick-ep="${ep.seasonNumber}:${ep.episodeNumber}" data-completed="true">${ep.completed ? "Log Viewing" : "Log Viewing"}</button>
                                    <button type="button" class="sbr-vh-btn sbr-vh-btn-quiet sbr-vh-btn-sm" data-quick-ep="${ep.seasonNumber}:${ep.episodeNumber}" data-completed="false">+ Partial</button>
                                    ${
                                      typeof config.onRateSession === "function"
                                        ? `<button type="button" class="sbr-vh-btn sbr-vh-btn-quiet sbr-vh-btn-sm" data-rate-ep="${ep.seasonNumber}:${ep.episodeNumber}" data-ep-title="${esc(ep.title)}">Rate</button>`
                                        : ""
                                    }
                                  </div>
                                </li>`,
                              )
                              .join("")
                          : '<li class="sbr-vh-muted">No episode count recorded for this season yet.</li>'
                      }
                    </ul>`
                  : ""
              }
            </article>`;
          })
          .join("")}
      </div>
    </section>`;
  }

  function renderSessionRow(session) {
    const scopeLabel =
      session.scope === "episode"
        ? `S${String(session.seasonNumber).padStart(2, "0")}E${String(session.episodeNumber).padStart(2, "0")}`
        : session.scope === "season"
          ? `Season ${session.seasonNumber}${session.episodeNumbers ? ` (eps ${session.episodeNumbers.join(",")})` : " (full season)"}`
          : session.scope === "series"
            ? "Whole Series"
            : "Movie Viewing";

    const isPendingDelete = pendingDeleteId === session.id;
    const isEditing = editingSessionId === session.id;

    const deleteConfirmHtml = isPendingDelete
      ? `<div class="sbr-vh-delete-prompt" role="alert">
          <p>This session is linked to <strong>${session.linkedRatings.length}</strong> rating(s). Choose how to handle linked rating references:</p>
          <div class="sbr-vh-actions">
            <button type="button" class="sbr-vh-btn sbr-vh-btn-sm" data-confirm-delete="${esc(session.id)}" data-policy="unlink">Delete Session &amp; Keep Rating (Unlink)</button>
            <button type="button" class="sbr-vh-btn sbr-vh-btn-danger sbr-vh-btn-sm" data-confirm-delete="${esc(session.id)}" data-policy="delete-ratings">Delete Session &amp; Linked Rating(s)</button>
            <button type="button" class="sbr-vh-btn sbr-vh-btn-quiet sbr-vh-btn-sm" data-cancel-delete>Cancel</button>
          </div>
        </div>`
      : "";

    return `<li class="sbr-vh-session${isEditing ? " is-editing" : ""}">
      <div class="sbr-vh-session-top">
        <div class="sbr-vh-session-meta">
          <strong>${esc(scopeLabel)}</strong>
          <span class="sbr-vh-pill">${esc(session.displayDate)} (${esc(session.datePrecision)})</span>
          <span class="sbr-vh-pill ${session.completed ? "sbr-vh-pill-ok" : "sbr-vh-pill-warn"}">${session.completed ? "Completed" : "Partial"}</span>
          <span class="sbr-vh-pill">${session.displayDuration ? esc(session.displayDuration) : "Duration unknown"}</span>
          ${session.isRewatch ? '<span class="sbr-vh-pill">Rewatch</span>' : ""}
          ${session.hasLinkedRating ? `<span class="sbr-vh-pill sbr-vh-pill-accent">Linked to ${session.linkedRatings.length} rating(s)</span>` : ""}
        </div>
        <div class="sbr-vh-actions">
          ${
            typeof config.onRateSession === "function"
              ? `<button type="button" class="sbr-vh-btn sbr-vh-btn-quiet sbr-vh-btn-sm" data-rate-session="${esc(session.id)}">Rate</button>`
              : ""
          }
          ${!session.completed ? `<button type="button" class="sbr-vh-btn sbr-vh-btn-sm" data-continue-session="${esc(session.id)}">Continue</button>` : ""}
          <button type="button" class="sbr-vh-btn sbr-vh-btn-quiet sbr-vh-btn-sm" data-edit-session="${esc(session.id)}">Edit</button>
          <button type="button" class="sbr-vh-btn sbr-vh-btn-danger sbr-vh-btn-sm" data-delete-session="${esc(session.id)}">Delete</button>
        </div>
      </div>
      <div class="sbr-vh-session-sub">
        <span class="sbr-vh-mono">ID: ${esc(session.id)}</span>
        ${session.note ? ` · <span>${esc(session.note)}</span>` : ""}
      </div>
      ${deleteConfirmHtml}
    </li>`;
  }

  function render() {
    const summary = currentSummary();
    const knownRuntime = knownRuntimeForDraft();
    const ratingBadge = summary.ratingSummary.score != null
      ? `${summary.ratingSummary.displayScore} / 75 (${summary.ratingSummary.verdict})`
      : summary.ratingSummary.isUnfinished
        ? summary.ratingSummary.verdict
        : summary.ratingSummary.legacy.hasLegacy
          ? `${summary.ratingSummary.legacy.displayText} (Legacy)`
          : "Unrated";

    const seasonOptions = (summary.series?.seasons ?? [])
      .map(
        (s) =>
          `<option value="${s.seasonNumber}"${s.seasonNumber === formSeason ? " selected" : ""}>${esc(s.name)}</option>`,
      )
      .join("");

    container.innerHTML = `<div class="sbr-vh">
      <section class="sbr-vh-card sbr-vh-summary">
        <div class="sbr-vh-sec-head">
          <div>
            <span class="sbr-vh-eyebrow">${isSeries ? "Episodic Progress & Viewing History" : "Viewing History"}</span>
            <h1 class="sbr-vh-title">${esc(config.titleName || "Untitled")}</h1>
          </div>
          <span class="sbr-vh-pill sbr-vh-pill-accent">Rating: ${esc(ratingBadge)}</span>
        </div>

        <div class="sbr-vh-metrics">
          <div class="sbr-vh-metric">
            <span>Times Watched</span>
            <strong>${summary.completedWatchCount}</strong>
          </div>
          <div class="sbr-vh-metric">
            <span>Rewatches</span>
            <strong>${summary.rewatchCount}</strong>
          </div>
          <div class="sbr-vh-metric">
            <span>Partial Sessions</span>
            <strong>${summary.partialSessionCount}</strong>
          </div>
          <div class="sbr-vh-metric">
            <span>Latest Viewing</span>
            <strong>${summary.latestViewing ? esc(summary.latestViewing.displayDate) : "Never watched"}</strong>
          </div>
          <div class="sbr-vh-metric">
            <span>Known Watch Time</span>
            <strong>${summary.displayDuration || "0m"}${summary.hasUnknownDuration ? " (+ unknown)" : ""}</strong>
          </div>
        </div>
        ${
          summary.doubleCountPreventedMinutes > 0
            ? `<p class="sbr-vh-muted">Overlap guard prevented ${summary.doubleCountPreventedMinutes} min of double-counting between individual episodes and bulk season/series sessions.</p>`
            : ""
        }
      </section>

      <section class="sbr-vh-card" data-viewing-form>
        <h2>${editingSessionId ? "Continue Viewing" : summary.sessions.length ? "Log Another Viewing" : "Log Viewing"}</h2>
        <div class="sbr-vh-form-grid">
          ${
            isSeries
              ? `<label class="sbr-vh-field">
                  <span>Scope</span>
                  <select class="sbr-vh-select" data-vh-input="scope">
                    <option value="episode"${formScope === "episode" ? " selected" : ""}>Single Episode</option>
                    <option value="season"${formScope === "season" ? " selected" : ""}>Entire Season</option>
                    <option value="series"${formScope === "series" ? " selected" : ""}>Entire Series</option>
                  </select>
                </label>`
              : ""
          }
          ${
            isSeries && (formScope === "episode" || formScope === "season")
              ? `<label class="sbr-vh-field">
                  <span>Season</span>
                  <select class="sbr-vh-select" data-vh-input="seasonNumber">${seasonOptions || `<option value="${formSeason}">Season ${formSeason}</option>`}</select>
                </label>`
              : ""
          }
          ${
            isSeries && formScope === "episode"
              ? `<label class="sbr-vh-field">
                  <span>Episode #</span>
                  <input class="sbr-vh-input" type="number" min="1" value="${formEpisode}" data-vh-input="episodeNumber" />
                </label>`
              : ""
          }
          <label class="sbr-vh-field">
            <span>Completion</span>
            <select class="sbr-vh-select" data-vh-input="completed">
              <option value="true"${formCompleted ? " selected" : ""}>Completed watch</option>
              <option value="false"${!formCompleted ? " selected" : ""}>Partial / unfinished watch</option>
            </select>
          </label>
          <label class="sbr-vh-field">
            <span>Date Precision</span>
            <select class="sbr-vh-select" data-vh-input="datePrecision">
              <option value="exact"${formDatePrecision === "exact" ? " selected" : ""}>Exact date</option>
              <option value="year"${formDatePrecision === "year" ? " selected" : ""}>Year only (retrospective)</option>
              <option value="unknown"${formDatePrecision === "unknown" ? " selected" : ""}>Unknown date</option>
            </select>
          </label>
          ${
            formDatePrecision === "exact"
              ? `<label class="sbr-vh-field">
                  <span>Watched Date</span>
                  <input class="sbr-vh-input" type="date" value="${esc(formWatchedOn)}" data-vh-input="watchedOn" />
                </label>`
              : formDatePrecision === "year"
                ? `<label class="sbr-vh-field">
                    <span>Watched Year</span>
                    <input class="sbr-vh-input" type="number" min="1888" max="2200" placeholder="e.g. 2023" value="${esc(formWatchedYear)}" data-vh-input="watchedYear" />
                  </label>`
                : ""
          }
          <label class="sbr-vh-field">
            <span>Actual Minutes Watched (leave blank if unknown)</span>
            <div class="sbr-vh-inline">
              <input class="sbr-vh-input" type="number" min="0" placeholder="e.g. 42" value="${esc(formDuration)}" data-vh-input="durationMinutes" />
              ${
                formCompleted && knownRuntime
                  ? `<button type="button" class="sbr-vh-btn sbr-vh-btn-quiet sbr-vh-btn-sm" data-fill-runtime="${knownRuntime}">Use ${knownRuntime}m</button>`
                  : ""
              }
            </div>
          </label>
          <label class="sbr-vh-field sbr-vh-field-wide">
            <span>Session Note (optional)</span>
            <input class="sbr-vh-input" type="text" maxlength="240" placeholder="Viewing notes (optional)" value="${esc(formNote)}" data-vh-input="note" />
          </label>
        </div>

        ${errorMsg ? `<p class="sbr-vh-feedback is-error" role="alert">${esc(errorMsg)}</p>` : ""}
        ${feedbackMsg ? `<p class="sbr-vh-feedback is-ok" role="status">${esc(feedbackMsg)}</p>` : ""}

        <div class="sbr-vh-actions">
          <button type="button" class="sbr-vh-btn" data-action="save-session">${editingSessionId ? "Save Viewing" : formScope === "series" ? "Log Series Viewing" : formScope === "season" ? "Log Season Viewing" : "Log Viewing"}</button>
          ${editingSessionId ? '<button type="button" class="sbr-vh-btn sbr-vh-btn-quiet" data-action="cancel-edit">Cancel Edit</button>' : ""}
        </div>
      </section>

      ${renderSeasonProgress(summary)}

      <section class="sbr-vh-card">
        <div class="sbr-vh-sec-head">
          <h2>Viewing Sessions (${summary.sessions.length})</h2>
          <span class="sbr-vh-muted">Separate from ratings. Unknown dates and unknown durations are never fabricated.</span>
        </div>
        ${
          summary.sessions.length
            ? `<ul class="sbr-vh-sessions">${summary.sessions.map(renderSessionRow).join("")}</ul>`
            : '<p class="sbr-vh-muted">No viewing sessions recorded yet.</p>'
        }
      </section>
    </div>`;
  }

  function onInput(event) {
    const key = event.target.dataset?.vhInput;
    if (!key) return;
    if (key === "scope") {
      formScope = event.target.value;
      render();
    } else if (key === "seasonNumber") {
      formSeason = Number(event.target.value);
      render();
    } else if (key === "episodeNumber") {
      formEpisode = Math.max(1, Math.round(Number(event.target.value) || 1));
    } else if (key === "completed") {
      formCompleted = event.target.value === "true";
      render();
    } else if (key === "datePrecision") {
      formDatePrecision = event.target.value;
      render();
    } else if (key === "watchedOn") {
      formWatchedOn = event.target.value;
    } else if (key === "watchedYear") {
      formWatchedYear = event.target.value;
    } else if (key === "durationMinutes") {
      formDuration = event.target.value;
    } else if (key === "note") {
      formNote = event.target.value;
    }
  }

  function performDelete(sessionId, policy) {
    errorMsg = "";
    feedbackMsg = "";
    try {
      const res = deleteViewingSession(viewingData, sessionId, {
        ratingData,
        linkedRatingPolicy: policy,
      });
      if (!res.removed) return;
      if (!persistViewing(res)) return;
      viewingData = res.viewingData;
      if (res.ratingData) ratingData = res.ratingData;
      pendingDeleteId = null;
      if (editingSessionId === sessionId) resetForm();
      const summary = currentSummary();
      feedbackMsg =
        policy === "delete-ratings" && res.affectedRatings.length
          ? `Deleted session and ${res.affectedRatings.length} linked rating(s).`
          : res.affectedRatings.length
            ? `Deleted session; kept ${res.affectedRatings.length} rating(s) unlinked.`
            : "Deleted viewing session.";
      render();
      config.onDelete?.({
        sessionId,
        linkedRatingPolicy: policy,
        viewingData: clone(viewingData),
        ratingData: clone(ratingData),
        viewingSummary: summary,
        ratingSummary: summary.ratingSummary,
      });
    } catch (err) {
      errorMsg = err?.message || "Could not delete viewing session.";
      render();
    }
  }

  function onClick(event) {
    const fillRt = event.target.closest("[data-fill-runtime]");
    if (fillRt) {
      formDuration = fillRt.dataset.fillRuntime;
      render();
      return;
    }

    if (event.target.closest('[data-action="save-session"]')) {
      errorMsg = "";
      feedbackMsg = "";
      try {
        if (formDatePrecision === "exact" && !formWatchedOn) {
          throw new Error("Choose an exact date or switch Date Precision to Year only / Unknown.");
        }
        if (formDatePrecision === "year" && !formWatchedYear) {
          throw new Error("Enter a watched year or switch Date Precision to Unknown.");
        }
        const res = upsertViewingSession(
          viewingData,
          {
            id: editingSessionId || undefined,
            scope: formScope,
            seasonNumber: formScope === "episode" || formScope === "season" ? formSeason : null,
            episodeNumber: formScope === "episode" ? formEpisode : null,
            completed: formCompleted,
            datePrecision: formDatePrecision,
            watchedOn: formDatePrecision === "exact" ? formWatchedOn : null,
            watchedYear: formDatePrecision === "year" ? Number(formWatchedYear) : null,
            durationMinutes: formDuration !== "" ? Number(formDuration) : null,
            note: formNote,
          },
          { kind: isSeries ? "series" : "movie" },
        );
        if (!persistViewing(res)) return;
        viewingData = res.viewingData;
        const wasEdit = Boolean(editingSessionId);
        resetForm();
        const summary = currentSummary();
        feedbackMsg = wasEdit ? "Viewing session updated." : "Viewing session logged.";
        render();
        emitSave(wasEdit ? "edit" : "add", res.session, summary);
      } catch (err) {
        errorMsg = err?.message || "Could not save viewing session.";
        render();
      }
      return;
    }

    if (event.target.closest('[data-action="cancel-edit"]')) {
      resetForm();
      render();
      return;
    }

    const continueSession = event.target.closest("[data-continue-session]");
    if (continueSession) {
      const session = currentSummary().sessions.find(item => item.id === continueSession.dataset.continueSession);
      if (!session) return;
      loadSessionIntoForm(session);
      pendingDeleteId = null;
      feedbackMsg = "Continue this partial session, then mark it completed when finished.";
      render();
      container.querySelector("[data-viewing-form]")?.scrollIntoView?.({block:"nearest"});
      return;
    }

    const toggleSeason = event.target.closest("[data-toggle-season]");
    if (toggleSeason) {
      const sNum = Number(toggleSeason.dataset.toggleSeason);
      if (expandedSeasons.has(sNum)) expandedSeasons.delete(sNum);
      else expandedSeasons.add(sNum);
      render();
      return;
    }

    const bulkSeriesBtn = event.target.closest("[data-bulk-series]");
    if (bulkSeriesBtn) {
      errorMsg = "";
      feedbackMsg = "";
      const mode = bulkSeriesBtn.dataset.bulkSeries;
      const res = bulkMarkSeriesWatched(currentTitleInput(), {
        scope: "series",
        mode,
        datePrecision: "unknown",
        useKnownRuntimes: false,
      });
      if (!persistViewing(res)) return;
      viewingData = res.viewingData;
      const summary = currentSummary();
      feedbackMsg = `Logged series viewing: ${res.createdSessions.length} missing episode viewing(s); skipped ${res.skippedAlreadyWatched} already completed in this viewing cycle.`;
      render();
      config.onBulkUpdate?.({
        scope: "series",
        mode,
        viewingData: clone(viewingData),
        viewingSummary: summary,
      });
      return;
    }

    const bulkSeasonBtn = event.target.closest("[data-bulk-season]");
    if (bulkSeasonBtn) {
      errorMsg = "";
      feedbackMsg = "";
      const seasonNumber = Number(bulkSeasonBtn.dataset.bulkSeason);
      const mode = bulkSeasonBtn.dataset.bulkMode;
      const res = bulkMarkSeriesWatched(currentTitleInput(), {
        scope: "season",
        seasonNumber,
        mode,
        datePrecision: "unknown",
        useKnownRuntimes: false,
      });
      if (!persistViewing(res)) return;
      viewingData = res.viewingData;
      expandedSeasons.add(seasonNumber);
      const summary = currentSummary();
      feedbackMsg = `Logged Season ${seasonNumber} viewing: ${res.createdSessions.length} missing episode viewing(s); skipped ${res.skippedAlreadyWatched} already completed in this viewing cycle.`;
      render();
      config.onBulkUpdate?.({
        scope: "season",
        seasonNumber,
        mode,
        viewingData: clone(viewingData),
        viewingSummary: summary,
      });
      return;
    }

    const quickEpBtn = event.target.closest("[data-quick-ep]");
    if (quickEpBtn) {
      errorMsg = "";
      feedbackMsg = "";
      const [sNum, eNum] = quickEpBtn.dataset.quickEp.split(":").map(Number);
      const completed = quickEpBtn.dataset.completed === "true";
      const sObj = (config.seasons ?? []).find((s) => Number(s.seasonNumber) === sNum);
      const epObj = (sObj?.episodes ?? []).find((ep) => Number(ep.episodeNumber) === eNum);
      const knownEpRt = completed ? (epObj?.runtime ?? sObj?.episodeRuntime ?? config.episodeRuntime ?? null) : null;

      const res = upsertViewingSession(
        viewingData,
        {
          scope: "episode",
          seasonNumber: sNum,
          episodeNumber: eNum,
          completed,
          datePrecision: "exact",
          watchedOn: new Date().toISOString().slice(0, 10),
          durationMinutes: knownEpRt,
        },
        { kind: "series" },
      );
      if (!persistViewing(res)) return;
      viewingData = res.viewingData;
      const summary = currentSummary();
      feedbackMsg = completed
        ? `Logged watch for S${String(sNum).padStart(2, "0")}E${String(eNum).padStart(2, "0")}.`
        : `Logged partial session for S${String(sNum).padStart(2, "0")}E${String(eNum).padStart(2, "0")}.`;
      render();
      emitSave("quick-episode", res.session, summary);
      return;
    }

    const editBtn = event.target.closest("[data-edit-session]");
    if (editBtn) {
      const target = viewingData.sessions.find((s) => s.id === editBtn.dataset.editSession);
      if (target) {
        const sum = currentSummary().sessions.find((s) => s.id === target.id) ?? target;
        loadSessionIntoForm(sum);
        pendingDeleteId = null;
        feedbackMsg = "";
        errorMsg = "";
        render();
      }
      return;
    }

    const delBtn = event.target.closest("[data-delete-session]");
    if (delBtn) {
      const id = delBtn.dataset.deleteSession;
      const linked = findLinkedRatings(id, ratingData);
      if (linked.length > 0) {
        pendingDeleteId = id;
        render();
      } else {
        performDelete(id, "unlink");
      }
      return;
    }

    const confirmDel = event.target.closest("[data-confirm-delete]");
    if (confirmDel) {
      performDelete(confirmDel.dataset.confirmDelete, confirmDel.dataset.policy);
      return;
    }

    if (event.target.closest("[data-cancel-delete]")) {
      pendingDeleteId = null;
      render();
      return;
    }

    const rateSessionBtn = event.target.closest("[data-rate-session]");
    if (rateSessionBtn) {
      const session = viewingData.sessions.find((s) => s.id === rateSessionBtn.dataset.rateSession);
      if (session) {
        const scope = session.scope === "movie" ? "title" : session.scope === "series" ? "season" : session.scope;
        config.onRateSession?.({
          titleId: config.titleId ?? null,
          scope,
          targetRef: {
            viewingId: session.id,
            seasonNumber: session.seasonNumber ?? 1,
            episodeNumber: session.episodeNumber ?? 1,
          },
          session,
        });
      }
      return;
    }

    const rateSeasonBtn = event.target.closest("[data-rate-season]");
    if (rateSeasonBtn) {
      config.onRateSession?.({
        titleId: config.titleId ?? null,
        scope: "season",
        targetRef: { seasonNumber: Number(rateSeasonBtn.dataset.rateSeason) },
        session: null,
      });
      return;
    }

    const rateEpBtn = event.target.closest("[data-rate-ep]");
    if (rateEpBtn) {
      const [sNum, eNum] = rateEpBtn.dataset.rateEp.split(":").map(Number);
      config.onRateSession?.({
        titleId: config.titleId ?? null,
        scope: "episode",
        targetRef: {
          seasonNumber: sNum,
          episodeNumber: eNum,
          episodeTitle: rateEpBtn.dataset.epTitle || "",
        },
        session: null,
      });
    }
  }

  container.addEventListener("input", onInput);
  container.addEventListener("change", onInput);
  container.addEventListener("click", onClick);
  render();

  return {
    update(nextConfig = {}) {
      config = { ...config, ...nextConfig };
      if (nextConfig.viewingData !== undefined) {
        viewingData = clone(nextConfig.viewingData ?? createEmptyViewingData());
      }
      if (nextConfig.ratingData !== undefined) {
        ratingData = clone(nextConfig.ratingData ?? { version: 1, unfinished: null, viewings: [], seasons: {}, episodes: [] });
      }
      render();
    },
    getSummary() {
      return currentSummary();
    },
    destroy() {
      container.removeEventListener("input", onInput);
      container.removeEventListener("change", onInput);
      container.removeEventListener("click", onClick);
      container.innerHTML = "";
    },
  };
}
