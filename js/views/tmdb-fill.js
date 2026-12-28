import { esc } from "../util.js";
import { checkTmdbConnection, hasTmdbKey, searchTmdbAny } from "../media.js";
import { enrichmentAudit, enrichmentCandidates, enrichmentFailure, enrichTitles } from "../tmdb-enrichment.js";
import { all, captureLocalOwner, getSettings, openCinemaDetails, openCinemaNotebook, pendingSyncIds } from "../store.js";

const pilot = () => Boolean(document.querySelector('meta[name="sb-tmdb-pilot"]'));
const attributionLogo = "https://www.themoviedb.org/assets/v4/logos/v2/blue_short-8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c.svg";
let state;
function accountRun() {
  if (!state?.current()) {
    state?.controller?.abort();
    state = { current: captureLocalOwner(), controller: null, progress: [], selected: null,
      retryAt: 0, note: "", total: 0, connection: "", reviewed: new Set() };
  }
  return state;
}
export function resetTmdbConnection() {
  if (!state) return;
  state.controller?.abort();
  state.connection = "";
}
const titleLink = (row, review = false) => `<a href="#/cinema/title/${encodeURIComponent(row.id)}${review ? "?metadata=1" : ""}">${esc(row.node.title)}</a>`;
function protectedSnapshot(rows) {
  const { entries, references } = openCinemaNotebook();
  const details = rows.map(({ id }) => {
    const { metadata, save, ...personal } = openCinemaDetails(id);
    return personal;
  });
  return JSON.stringify({
    nodes: all(), formats: getSettings().cinemaFormats, pending: pendingSyncIds(), entries, references, details,
  });
}
const fieldValue = (value, key) => {
  if (value == null || value === "") return "—";
  if (key === "poster" || key === "backdrop") return "Image reference";
  if (key === "seasonDetails") return `${value.length} seasons · ${value.reduce((count, season) => count + (season.episodes?.length ?? 0), 0)} episodes`;
  if (Array.isArray(value)) return value.map(item => typeof item === "object" ? item?.name : item).filter(Boolean).slice(0, 4).join(", ") || "—";
  if (typeof value === "object") return Object.values(value).flat().length + " entries";
  return String(value);
};

function results(audit, run) {
  if (!run.progress.length) return "";
  return `<ol>${run.progress.map(({ row, detail }) => {
    const changed = detail.after ? row.fillable.filter(key =>
      JSON.stringify(detail.after.meta[key]) !== JSON.stringify(row.node.meta[key])) : [];
    const image = pilot() && detail.poster?.startsWith("https://image.tmdb.org/t/p/")
      ? `<figure><img src="${esc(detail.poster)}" alt="" width="82" loading="lazy" referrerpolicy="no-referrer"><figcaption>Checking poster…</figcaption></figure>`
      : "";
    const differences = changed.map(key => `<li>${esc(audit.fields[key])} · ${esc(fieldValue(row.node.meta[key], key))} → ${esc(fieldValue(detail.after.meta[key], key))}</li>`);
    return `<li>${titleLink(row, detail.status !== "Checked")} · ${esc(detail.status)} · ${changed.length} fields added
      ${differences.length || image ? `<details><summary>Before and after</summary><ul>${differences.join("")}</ul>${image}</details>` : ""}</li>`;
  }).join("")}</ol>`;
}

function bodyHtml(audit, run) {
  const { rows, shared } = audit;
  const count = predicate => rows.filter(predicate).length;
  const needsMatching = rows.filter(row => !row.identity);
  const hasKey = hasTmdbKey();
  const busy = Boolean(run.controller);
  const batch = enrichmentCandidates(audit, pilot() ? 10 : 20, { pilot: pilot() });
  const candidates = rows.filter(row => row.identity && !row.shared && row.fillable.length && !row.checked);
  const series = candidates.filter(row => row.fillable.includes("seasonDetails"));
  const knownSeasons = series.reduce((sum, row) => sum + (Array.isArray(row.node.meta.seasonDetails)
    ? row.node.meta.seasonDetails.length : Number(row.node.meta.seasons) || 0), 0);
  const review = row => `<li>${titleLink(row, true)} · ${row.hasId ? "Check saved provider ID or type" : "Find a match in Title metadata"}</li>`;
  return `
    <p class="hint">${pilot() ? "This private pilot checks up to ten existing matches. The backup stays intact and trial changes belong to this tab." :
      "Fill missing provider details on up to 20 linked titles at a time. Provider details are saved on this device."}</p>
    <h3>Metadata audit</h3>
    <ul data-tmdb-audit>
      <li>${rows.length} Cinema titles · ${count(row => row.identity)} usable saved TMDB IDs (local check)</li>
      <li>${needsMatching.length} need matching or ID review · ${count(row => row.hasId && !row.identity)} conflicting or malformed IDs</li>
      <li>${count(row => row.missing.length)} titles with missing metadata</li>
      <li>${count(row => row.poster === "missing")} missing poster references · ${count(row => row.poster === "invalid")} malformed references</li>
      <li>${count(row => row.overrides)} titles with explicit manual overrides recorded in this copy</li>
      <li>${shared.length} shared provider identities across ${count(row => row.shared)} titles</li>
    </ul>
    <p class="hint" data-tmdb-estimate>${candidates.length} detail requests for eligible titles, plus season requests where needed
      (${knownSeasons} seasons recorded across ${series.length} eligible series). Manual matching uses up to three search requests per review. Images load separately.</p>
    ${hasKey ? "" : '<p class="hint">Save a TMDB credential in the Settings field above to make provider requests.</p>'}
    <p class="hint">${!hasKey ? "Disconnected" : run.connection.startsWith("TMDB connection") ? "Connected" : "Credential saved · connection unverified"}</p>
    <div class="fill-actions">
      <button class="btn btn-quiet" type="button" data-tmdb-connect ${!hasKey || busy ? "disabled" : ""}>Test TMDB connection</button>
      <button class="btn btn-primary" type="button" data-tmdb-enrich ${!hasKey || busy || !(batch.length || run.selected?.length) ? "disabled" : ""}>${pilot() ? "Run TMDB pilot" : "Enrich missing metadata"}</button>
      ${pilot() ? "" : `
        <button class="btn btn-quiet" type="button" data-tmdb-match ${!hasKey || busy || !needsMatching.some(row =>
          !row.hasId && row.node.meta?.year && !run.reviewed.has(row.id)) ? "disabled" : ""}>Match unlinked titles</button>
        <button class="btn btn-quiet" type="button" data-tmdb-posters ${!hasKey || busy || !enrichmentCandidates(audit, 1, { postersOnly: true }).length ? "disabled" : ""}>Restore missing posters</button>`}
      ${busy ? '<button class="btn btn-quiet" type="button" data-tmdb-cancel>Cancel</button>' : ""}
    </div>
    <p role="status" data-tmdb-status>${esc(run.connection)} ${esc(run.note)} ${run.total ? `${run.progress.length} of ${run.total} checked.` : ""}</p>
    ${results(audit, run)}
    ${shared.length ? `<details><summary>Review provider conflicts</summary><ul>${shared.map(([key, members]) =>
      `<li>${esc(key)} · ${members.map(row => titleLink(row, true)).join(" / ")}</li>`).join("")}</ul></details>` : ""}
    ${needsMatching.length ? `<details><summary>Review titles needing a match</summary><ul>${needsMatching.map(review).join("")}</ul></details>` : ""}
    <div aria-label="Credits"><h3>Credits</h3>
      ${document.querySelector("#collection-audit, #collection-file") ? "" :
        `<a href="https://www.themoviedb.org" target="_blank" rel="noopener noreferrer"><img src="${attributionLogo}" width="92" alt="TMDB" loading="lazy" referrerpolicy="no-referrer"></a>`}
      <p class="hint">This product uses the TMDB API but is not endorsed or certified by TMDB.</p></div>`;
}

export function fillCardHtml() {
  return `<section class="card tmdb-fill cinema-premium" id="tmdb-fill" aria-labelledby="tmdb-fill-heading">
    <div class="panel-head"><h2 id="tmdb-fill-heading">TMDB Metadata Management</h2></div>
    <div data-fill-body></div>
  </section>`;
}

export function wireFillCard(view) {
  const card = view.querySelector("#tmdb-fill");
  if (!card) return;
  const body = card.querySelector("[data-fill-body]");
  const paint = () => {
    if (!card.isConnected) return;
    body.innerHTML = bodyHtml(enrichmentAudit(), accountRun());
    for (const image of body.querySelectorAll("figure img")) {
      const report = () => image.nextElementSibling.textContent = image.naturalWidth > 0
        ? `TMDB poster loaded · ${image.naturalWidth} × ${image.naturalHeight}` : "TMDB poster unavailable";
      image.onload = report;
      image.onerror = report;
      if (image.complete) report();
    }
  };
  card.addEventListener("tmdb-refresh", paint);
  card.addEventListener("click", async event => {
    const button = event.target.closest("button");
    if (!button) return;
    const run = accountRun();
    if (button.matches("[data-tmdb-cancel]")) {
      run.controller?.abort();
      return;
    }
    if (run.controller || !hasTmdbKey()) return;
    const connecting = button.matches("[data-tmdb-connect]");
    const postersOnly = button.matches("[data-tmdb-posters]");
    const matching = button.matches("[data-tmdb-match]");
    if (!connecting && !postersOnly && !matching && !button.matches("[data-tmdb-enrich]")) return;
    if (Date.now() < run.retryAt) {
      run.note = "TMDB requested a pause. Retry after " + new Date(run.retryAt).toLocaleTimeString() + ".";
      paint();
      return;
    }
    if (!connecting && !pilot() && !window.confirm(matching
      ? "Search up to 10 unlinked titles and link only unambiguous title, year and media type matches?" :
      postersOnly ? "Check for available posters on up to 20 linked titles?" : "Enrich up to 20 existing TMDB matches on this device?")) return;
    const controller = run.controller = new AbortController();
    try {
      run.note = "";
      if (connecting) {
        run.connection = "Checking TMDB configuration and film and TV search…";
        paint();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
        await checkTmdbConnection(signal);
        const films = await searchTmdbAny("The Matrix", { signal });
        const series = await searchTmdbAny("Planet Earth", { signal });
        if (!films.some(item => item.mediaType === "movie") || !series.some(item => item.mediaType === "tv")) {
          throw Error("Search results missing");
        }
        run.connection = "TMDB connection, film search and TV search passed.";
      } else {
        const audit = enrichmentAudit();
        const selected = pilot() && run.selected ? run.selected :
          matching ? audit.rows.filter(row => !row.hasId && row.node.meta?.year && !run.reviewed.has(row.id)).slice(0, 10) :
          enrichmentCandidates(audit, pilot() ? 10 : 20, { pilot: pilot(), postersOnly });
        if (pilot()) run.selected = selected;
        const complete = new Set(pilot() ? run.progress.filter(result => result.detail.status === "Checked").map(result => result.row.id) : []);
        const batch = selected.filter(row => !complete.has(row.id));
        if (!pilot()) run.progress = [];
        else run.progress = run.progress.filter(result => complete.has(result.row.id));
        run.total = selected.length;
        const before = pilot() ? protectedSnapshot(audit.rows) : null;
        paint();
        const result = await enrichTitles(batch, {
          signal: controller.signal,
          progress: (row, detail) => {
            if (!run.current()) return;
            run.progress.push({ row, detail });
            if (matching && ["Review provider matches", "No TMDB search results", "Manual matching needed"].includes(detail.status)) run.reviewed.add(row.id);
            if (detail.status !== "Checked") run.note = detail.status + ".";
            const status = card.querySelector("[data-tmdb-status]");
            if (status) status.textContent = `${run.progress.length} of ${run.total} checked. ${run.note}`;
          },
        });
        if (result.retryAt) run.retryAt = result.retryAt;
        run.note = controller.signal.aborted ? "Cancelled. Checked titles were saved." :
          result.reason ? `Paused. ${run.note}` : run.progress.length
            ? `Run complete. ${run.progress.filter(entry => entry.detail.status !== "Checked").length} need review or retry.`
            : "No eligible titles in this batch.";
        if (before && run.current()) run.note += before === protectedSnapshot(audit.rows)
          ? " Title records, format assignments, personal data and pending sync are unchanged."
          : " Protected records changed during this check. Review before continuing.";
      }
    } catch (error) {
      if (error?.kind === "rate-limit") run.retryAt = Date.now() + Math.max(1000, error.retryAfter || 30000);
      run.connection = controller.signal.aborted ? "Connection check cancelled." : enrichmentFailure(error) + ".";
    } finally {
      run.controller = null;
      if (!run.current()) return;
      const activeView = document.querySelector("#tmdb-fill");
      if (activeView && activeView !== card) wireFillCardRefresh(activeView);
      else paint();
    }
  });
  paint();
}

function wireFillCardRefresh(card) {
  // Settings owns each card's listeners and paint callback.
  card.dispatchEvent(new Event("tmdb-refresh"));
}
