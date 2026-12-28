import { CINEMA_STATUS_GROUPS, CINEMA_STATUS_DEFAULT } from "../catalog.js";
import { normalizeFormatState } from "../cinema-library-adapter.js";
import { hasTmdbKey, mediaNodeInput, searchTmdbAny, tmdbDetailFull } from "../media.js";
import { go } from "../router.js";
import { captureLocalOwner, getSettings } from "../store.js";
import { esc, toast } from "../util.js";
import { cinemaDialogHeader, cinemaDialogIcon, showCinemaDialog } from "./dialog.js";
import { cinemaRecords, existingMatch } from "./metadata.js";
import { possibleCinemaMatches, saveNewCinemaTitle } from "./title-creation.js";

const titlePath = node => `/cinema/title/${encodeURIComponent(node.id)}`;
const formatState = () => normalizeFormatState(getSettings().cinemaFormats);
const providerLabel = pick => pick.mediaType === "tv" ? "TV series" : "Film";

function titlePoster(pick) {
  const url = pick.thumb || pick.poster;
  return `<span class="cinema-modal-poster" aria-hidden="true">${esc(pick.title.slice(0, 1))}
    ${url ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ""}
  </span>`;
}

function viewingStatus() {
  return `<label class="cinema-modal-field">Viewing status
    <select name="status" required>${CINEMA_STATUS_GROUPS.map(group => `<optgroup label="${esc(group.label)}">
      ${group.statuses.map(status => `<option${status === CINEMA_STATUS_DEFAULT ? " selected" : ""}>${esc(status)}</option>`).join("")}
    </optgroup>`).join("")}</select>
  </label>`;
}

export function openCinemaAddTitle(trigger, initialPick = null) {
  if (document.querySelector(".cinema-add-title[open]")) return;
  const owner = captureLocalOwner();
  if (!owner()) return;
  const formats = formatState().formats;
  let preferred = formats.find(format => format.id === trigger.dataset.cinemaFormat)?.id ?? "";
  let query = "";
  let results = [];
  let activeRequest;
  let timer;
  const dialog = document.createElement("dialog");
  dialog.className = "cinema-modal cinema-add-title cinema-premium";
  dialog.setAttribute("aria-labelledby", "cinema-add-title-heading");
  dialog.setAttribute("aria-describedby", "cinema-add-title-heading-description");
  dialog.innerHTML = `
    ${cinemaDialogHeader("cinema-add-title-heading", "Add Title", "Discover and add to your Cinema library.")}
    <div class="cinema-modal-stage"></div>`;
  const stage = dialog.querySelector(".cinema-modal-stage");
  const open = () => dialog.open && owner();

  function cancelRequest() {
    clearTimeout(timer);
    activeRequest?.abort();
    activeRequest = undefined;
  }

  function setStage(html) {
    stage.innerHTML = html;
    stage.scrollTop = 0;
  }

  function formatField(selected) {
    return `<label class="cinema-modal-field">Cinema format
      <select name="format" required>
        <option value="" disabled${selected ? "" : " selected"}>Choose a format</option>
        ${formats.map(format => `<option value="${esc(format.id)}"${format.id === selected ? " selected" : ""}>${esc(format.name)}</option>`).join("")}
      </select>
    </label>`;
  }

  function searchPage(focus = true) {
    cancelRequest();
    const configured = hasTmdbKey();
    setStage(`
      <section class="cinema-add-search" data-cinema-modal-page>
        <form class="cinema-add-query" role="search">
          ${cinemaDialogIcon("search")}
          <label class="sr-only" for="cinema-add-query">Search Cinema titles</label>
          <input id="cinema-add-query" name="query" type="search" placeholder="Search movies, series and documentaries..." value="${esc(query)}" autocomplete="off" spellcheck="false"${configured ? "" : " disabled"}>
          <button type="button" data-clear-query class="cinema-modal-icon" aria-label="Clear search" ${query && configured ? "" : "hidden"}>${cinemaDialogIcon("close")}</button>
        </form>
        <div class="cinema-add-formats" role="group" aria-label="Preferred Cinema format">
          ${[{ id: "", name: "All" }, ...formats].map(format =>
            `<button type="button" data-prefer-format="${esc(format.id)}" aria-pressed="${format.id === preferred}">${esc(format.name)}</button>`).join("")}
        </div>
        <div class="cinema-add-results" aria-label="Title search results" role="region">
          <p class="cinema-add-status" role="status"></p>
          <ul class="cinema-add-matches"></ul>
        </div>
        <footer class="cinema-modal-footer cinema-add-footer">
          <p>Can't find your title?</p><button type="button" data-add-manual>Add Manually</button>
        </footer>
      </section>`);
    const form = stage.querySelector(".cinema-add-query");
    const field = form.elements.query;
    const clear = form.querySelector("[data-clear-query]");
    const status = stage.querySelector(".cinema-add-status");
    const list = stage.querySelector(".cinema-add-matches");

    function showResults() {
      const records = cinemaRecords();
      const target = formats.find(format => format.id === preferred);
      const ordered = results.map((pick, index) => ({ pick, index }));
      if (target) ordered.sort((a, b) => Number((b.pick.mediaType === "tv") === target.episodic) -
        Number((a.pick.mediaType === "tv") === target.episodic));
      status.textContent = ordered.length
        ? `${ordered.length} ${ordered.length === 1 ? "match" : "matches"}`
        : "No matching titles. Try a shorter title or add it manually.";
      list.innerHTML = ordered.map(({ pick, index }) => {
        const existing = existingMatch(records, pick);
        const meta = [pick.year, providerLabel(pick), existing ? "In your library" : ""].filter(Boolean).join(" · ");
        return `<li><button type="button" class="cinema-add-result" data-title-result="${index}">
          ${titlePoster(pick)}<span><strong>${esc(pick.title)}</strong><small>${esc(meta)}</small></span>
        </button></li>`;
      }).join("");
    }

    async function search() {
      cancelRequest();
      if (!open()) return;
      const request = new AbortController();
      activeRequest = request;
      try {
        const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12000)]);
        results = await searchTmdbAny(query.trim(), { signal });
        if (!request.signal.aborted && open()) showResults();
      } catch (error) {
        if (request.signal.aborted || !open()) return;
        results = [];
        status.textContent = error?.message || "Search is unavailable. Try again or add a title manually.";
      }
    }

    function updateSearch(delay) {
      cancelRequest();
      query = field.value;
      clear.hidden = !query;
      results = [];
      list.replaceChildren();
      if (!configured) {
        status.innerHTML = 'TMDB is required for title search. <a href="#/settings">Open Settings</a> or add a title manually.';
      } else if (query.trim().length < 2) {
        status.textContent = query.trim() ? "Type at least two characters to search." : "Search by title to discover your next watch.";
      } else {
        status.textContent = "Searching…";
        if (delay) timer = setTimeout(search, delay);
        else search();
      }
    }

    form.addEventListener("submit", event => { event.preventDefault(); updateSearch(0); });
    field.addEventListener("input", () => updateSearch(320));
    clear.addEventListener("click", () => { field.value = ""; updateSearch(0); field.focus(); });
    stage.querySelector(".cinema-add-formats").addEventListener("click", event => {
      const option = event.target.closest("[data-prefer-format]");
      if (!option) return;
      preferred = option.dataset.preferFormat;
      for (const button of stage.querySelectorAll("[data-prefer-format]")) button.setAttribute("aria-pressed", String(button === option));
      if (results.length) showResults();
    });
    list.addEventListener("click", event => {
      const result = event.target.closest("[data-title-result]");
      if (result) selectTitle(results[Number(result.dataset.titleResult)]);
    });
    stage.querySelector("[data-add-manual]").addEventListener("click", manualPage);
    updateSearch(0);
    if (focus) (configured ? field : stage.querySelector("[data-add-manual]")).focus();
  }

  function existingPage(node) {
    setStage(`<section class="cinema-add-review" data-cinema-modal-page>
      <div class="cinema-add-selection"><div><h3>${esc(node.title)}</h3><p>This title is already in your Cinema library.</p></div></div>
      <footer class="cinema-modal-footer">
        <button type="button" data-add-back>Back to Search</button>
        <a class="cinema-modal-primary" href="#${titlePath(node)}">Open Existing Title</a>
      </footer>
    </section>`);
    stage.querySelector("[data-add-back]").addEventListener("click", () => searchPage());
    stage.querySelector("a").focus();
  }

  function review(pick, { loading = false, notice = "" } = {}) {
    const documentary = pick.genres?.includes("Documentary");
    const suggested = preferred || (pick.mediaType === "tv"
      ? (documentary ? "documentary-series" : "web-series") : (documentary ? "documentaries" : "movies"));
    const similar = !loading ? possibleCinemaMatches(cinemaRecords(), pick) : [];
    const selected = formats.some(format => format.id === suggested) ? suggested : "";
    setStage(`<form class="cinema-add-review" data-cinema-modal-page>
      <div class="cinema-add-selection">${titlePoster(pick)}
        <div><h3>${esc(pick.title)}</h3><p>${esc([pick.year, providerLabel(pick), ...(pick.genres ?? [])].filter(Boolean).join(" · "))}</p>
          ${pick.overview ? `<p class="cinema-add-overview">${esc(pick.overview)}</p>` : ""}</div>
      </div>
      ${loading ? '<p class="cinema-add-status" role="status">Loading title details…</p>' : `
        ${notice ? `<p class="cinema-add-status" role="status">${esc(notice)}</p>` : ""}
        <div class="cinema-add-fields">${formatField(selected)}${viewingStatus()}</div>
        ${similar.length ? `<div class="cinema-add-warning">
          <p>Possible match in your library. Open it to link its metadata, or confirm that this is a distinct work.</p>
          <ul>${similar.map(node => `<li><a href="#${titlePath(node)}">${esc(node.title)}${node.meta?.year ? ` (${esc(node.meta.year)})` : ""}</a></li>`).join("")}</ul>
          <label><input name="distinct" type="checkbox" required> This is a distinct work</label>
        </div>` : ""}
        <p class="cinema-modal-error" role="alert"></p>`}
      <footer class="cinema-modal-footer">
        <button type="button" data-add-back>Change Title</button>
        <button class="cinema-modal-primary" type="submit"${loading ? " disabled" : ""}>Add Title</button>
      </footer>
    </form>`);
    const form = stage.querySelector("form");
    const back = form.querySelector("[data-add-back]");
    back.addEventListener("click", () => searchPage());
    if (loading) {
      back.focus();
      form.addEventListener("submit", event => event.preventDefault());
    } else {
      form.elements.format.focus();
      bindSave(form, pick, similar);
    }
  }

  async function selectTitle(pick) {
    if (!pick || !open()) return;
    cancelRequest();
    const existing = existingMatch(cinemaRecords(), pick);
    if (existing) { existingPage(existing); return; }
    const request = new AbortController();
    activeRequest = request;
    review(pick, { loading: true });
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12000)]);
      const full = await tmdbDetailFull(pick, signal, { includeEpisodes: false });
      if (request.signal.aborted || !open()) return;
      const duplicate = existingMatch(cinemaRecords(), full);
      if (duplicate) existingPage(duplicate);
      else review(full);
    } catch {
      if (!request.signal.aborted && open()) review(pick, { notice: "Full details are unavailable. You can add this title using the search information." });
    }
  }

  function manualPage() {
    cancelRequest();
    setStage(`<form class="cinema-add-review" data-cinema-modal-page>
      <div><h3>Add Manually</h3><p>You can add or correct metadata later in the title editor.</p></div>
      <label class="cinema-modal-field" for="cinema-manual-title">Title
        <input id="cinema-manual-title" name="title" required maxlength="200" autocomplete="off">
      </label>
      <div class="cinema-add-fields">
        ${formatField(preferred || (formats.some(format => format.id === "movies") ? "movies" : formats[0]?.id))}
        ${viewingStatus()}
      </div>
      <label class="cinema-modal-field">Release year (optional)
        <input name="year" type="number" min="1870" max="2200" inputmode="numeric">
      </label>
      <p class="cinema-modal-error" role="alert"></p>
      <footer class="cinema-modal-footer">
        <button type="button" data-add-back>Back to Search</button>
        <button class="cinema-modal-primary" type="submit">Add Title</button>
      </footer>
    </form>`);
    const form = stage.querySelector("form");
    form.querySelector("[data-add-back]").addEventListener("click", () => searchPage());
    form.elements.title.focus();
    bindSave(form);
  }

  function bindSave(form, pick, acknowledged = []) {
    let saving = false;
    let draftId;
    const button = form.querySelector('[type="submit"]');
    const error = form.querySelector(".cinema-modal-error");
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (saving || !open()) return;
      error.textContent = "";
      const fields = form.elements;
      const title = pick?.title || fields.title.value.trim();
      if (!title) { error.textContent = "Enter a title."; fields.title.focus(); return; }
      saving = true;
      button.disabled = true;
      button.textContent = "Saving…";
      // Give the status a paint before performing the existing local write.
      requestAnimationFrame(() => setTimeout(() => {
        if (!open() || !form.isConnected) return;
        try {
          const format = formatState().formats.find(item => item.id === fields.format.value);
          if (!format) throw Error("That format is no longer available. Choose another format.");
          const records = cinemaRecords();
          const year = pick?.year ?? (fields.year ? Number(fields.year.value) || null : null);
          const type = pick?.type ?? (format.episodic ? "series" : "movie");
          const duplicate = pick ? existingMatch(records, pick) : records.find(node =>
            node.type === type && node.title.trim().toLowerCase() === title.toLowerCase() &&
            (Number(node.meta?.year) || null) === year);
          if (duplicate) { existingPage(duplicate); return; }
          if (pick && possibleCinemaMatches(records, pick).some(node => !fields.distinct?.checked ||
              !acknowledged.some(previous => previous.id === node.id))) {
            review(pick);
            return;
          }
          const input = pick ? mediaNodeInput(type, pick) : { title, type, content: "", tags: [], meta: { year } };
          Object.assign(input.meta, { formatId: format.id, status: fields.status.value });
          const result = saveNewCinemaTitle(input, { details: pick, year, draftId });
          draftId = result.draftId;
          if (!result.ok) throw Error("Could not save the title. Check local storage and try again.");
          dialog.close();
          go(titlePath(result.node));
          toast(result.sourceWarning || `Added ${result.node.title}`);
        } catch (failure) {
          error.textContent = failure.message || "Could not save the title.";
          saving = false;
          button.disabled = false;
          button.textContent = "Add Title";
        }
      }, 0));
    });
  }

  dialog.addEventListener("click", event => {
    if (event.target.closest("[data-cinema-modal-close]")) dialog.close();
  });
  dialog.addEventListener("error", event => {
    if (event.target.matches(".cinema-modal-poster img")) event.target.remove();
  }, true);
  searchPage(false);
  showCinemaDialog(dialog, {
    restoreFocus: () => trigger.isConnected ? trigger : document.querySelector('#view [data-open-media-group="screen"]'),
    onClose: cancelRequest,
  });
  if (initialPick) void selectTitle(initialPick);
  else (dialog.querySelector("#cinema-add-query:enabled") || dialog.querySelector("[data-add-manual]")).focus();
}
