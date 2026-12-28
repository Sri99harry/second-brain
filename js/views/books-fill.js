import { all, save } from "../store.js";
import { esc, toast } from "../util.js";
import { bookDetail, searchBooksAny } from "../media.js";
import {
  bookFill,
  bookFillSnapshot,
  bookPatchFor,
  onBookFillChange,
  pauseBookFill,
  pendingBookFill,
  resetBookFill,
  startBookFill,
  unmatchedBooks,
} from "../books-bulk.js";

// The Books half of Settings' auto-fill, plus the "Find this book online" control
// the book editor mounts. Both paint from the run state in books-bulk.js, so a
// repaint never loses the progress bar.

function unmatchedTitles() {
  const live = bookFillSnapshot().unmatched;
  if (live.length) return live;
  return unmatchedBooks(all()).map((node) => node.title);
}

function bodyHtml() {
  const state = bookFill;
  const pending = pendingBookFill(all()).length;
  const unmatched = unmatchedTitles();
  const parts = [];

  if (state.total || state.running || state.finished || state.paused) {
    const share = (count) => (state.total ? Math.round((count / state.total) * 1000) / 10 : 0);
    const matched = Math.min(state.matched, state.total);
    const left = Math.min(unmatched.length, Math.max(0, state.total - matched));
    const failed = Math.min(state.failed, Math.max(0, state.total - matched - left));
    const segments = [
      { key: "matched", count: matched },
      { key: "unmatched", count: left },
      { key: "failed", count: failed },
    ]
      .map((segment) => `<span class="fill-seg is-${segment.key}" style="--w: ${share(segment.count)}%"></span>`)
      .join("");
    parts.push(`<div class="fill-progress">
        <p class="fill-count" role="status">${state.done} / ${state.total} · Matched ${state.matched} · Unmatched ${unmatched.length}${
          state.failed ? ` · Left for a retry ${state.failed}` : ""
        }</p>
        <div class="fill-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${state.total}" aria-valuenow="${state.done}" aria-valuetext="${state.done} of ${state.total} processed, ${state.matched} matched" aria-label="Book auto-fill progress">${segments}</div>
        <ul class="fill-legend">
          <li><span class="fill-key is-matched" aria-hidden="true"></span>Matched ${matched}</li>
          <li><span class="fill-key is-unmatched" aria-hidden="true"></span>Unmatched ${left}</li>
          ${failed ? `<li><span class="fill-key is-failed" aria-hidden="true"></span>Left for a retry ${failed}</li>` : ""}
        </ul>
        ${state.running && state.current ? `<p class="hint fill-current">Matching ${esc(state.current)}…</p>` : ""}
        ${state.paused ? `<p class="hint">Paused at ${state.done} of ${state.total}. Start again to carry on.</p>` : ""}
        ${state.error ? `<p class="hint" data-kind="error">${esc(state.error)}</p>` : ""}
      </div>`);
  } else {
    parts.push(
      `<p class="hint">Looks up every book missing a cover, year, genres or languages on Open Library, with Google Books as the fallback. The Type, Status, Rating, read dates and notes you already have are never overwritten.</p>`,
    );
  }

  const actions = [];
  if (state.running) {
    actions.push(`<button class="btn btn-quiet btn-sm" type="button" data-book-fill-pause>Pause</button>`);
  } else {
    actions.push(
      `<button class="btn btn-primary btn-sm" type="button" data-book-fill-start${!pending ? " disabled" : ""}>${
        state.paused ? "Resume" : "Start"
      }</button>`,
    );
  }
  if (!state.running && unmatched.length) {
    actions.push(`<button class="btn btn-quiet btn-sm" type="button" data-book-fill-retry>Retry unmatched</button>`);
  }
  if (!state.running && state.finished) {
    actions.push(`<button class="btn btn-quiet btn-sm" type="button" data-book-fill-reset>Clear</button>`);
  }
  if (pending) {
    actions.push(`<span class="hint fill-pending">${pending} ${pending === 1 ? "book" : "books"} to fill</span>`);
  }
  parts.push(`<div class="fill-actions">${actions.join("")}</div>`);

  if (!state.running && unmatched.length) {
    parts.push(`<details class="fill-unmatched">
        <summary>${unmatched.length} unmatched ${unmatched.length === 1 ? "book" : "books"}</summary>
        <ul>${unmatched
          .slice(0, 80)
          .map((title) => `<li>${esc(title)}</li>`)
          .join("")}</ul>
        ${unmatched.length > 80 ? `<p class="hint">…and ${unmatched.length - 80} more.</p>` : ""}
      </details>`);
  }

  return parts.join("");
}

export function bookFillCardHtml() {
  return `<section class="card tmdb-fill" id="book-fill" aria-labelledby="book-fill-heading">
      <div class="panel-head">
        <h2 id="book-fill-heading">Auto-fill missing books <span class="fill-brand">Open Library</span></h2>
        <span class="count" data-book-fill-pending>${pendingBookFill(all()).length}</span>
      </div>
      <div data-book-fill-body>${bodyHtml()}</div>
    </section>`;
}

export function wireBookFillCard(view) {
  const card = view.querySelector("#book-fill");
  if (!card) return;
  const body = card.querySelector("[data-book-fill-body]");
  const pendingEl = card.querySelector("[data-book-fill-pending]");

  const paint = () => {
    if (!card.isConnected) {
      off();
      return;
    }
    body.innerHTML = bodyHtml();
    if (pendingEl) pendingEl.textContent = String(pendingBookFill(all()).length);
  };

  const off = onBookFillChange(paint);

  card.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-book-fill-start")) {
      button.disabled = true;
      startBookFill();
      return;
    }
    if (button.hasAttribute("data-book-fill-pause")) {
      pauseBookFill();
      toast("Paused — start again to carry on");
      return;
    }
    if (button.hasAttribute("data-book-fill-retry")) {
      button.disabled = true;
      startBookFill({ retry: true });
      return;
    }
    if (button.hasAttribute("data-book-fill-reset")) resetBookFill();
  });

  paint();
}

// ── Find this book online (the editor's manual picker) ──────────────────────
export function bookPickHtml(node) {
  return `<details class="book-pick">
      <summary>Find this book online</summary>
      <div class="book-pick-body">
        <div class="book-pick-row">
          <input type="search" data-book-pick-q value="${esc(node?.title ?? "")}" aria-label="Book title to search" placeholder="Title or author" />
          <button class="btn btn-quiet btn-sm" type="button" data-book-pick-go>Search</button>
        </div>
        <div class="book-pick-results" data-book-pick-results aria-live="polite"></div>
      </div>
    </details>`;
}

const pickLabel = (pick) => [pick.author, pick.year].filter(Boolean).join(" · ");

export function wireBookPick(scope, node, { after = () => {} } = {}) {
  const root = scope.querySelector(".book-pick");
  if (!root || !node) return;
  const input = root.querySelector("[data-book-pick-q]");
  const go = root.querySelector("[data-book-pick-go]");
  const results = root.querySelector("[data-book-pick-results]");
  let picks = [];
  let busy = false;

  const search = async () => {
    const term = String(input?.value ?? "").trim();
    if (!term || busy) return;
    busy = true;
    go.disabled = true;
    results.innerHTML = `<p class="hint">Searching Open Library…</p>`;
    try {
      picks = await searchBooksAny(term);
      if (!picks.length) {
        results.innerHTML = `<p class="hint">Nothing found for “${esc(term)}”. Try fewer words.</p>`;
        return;
      }
      results.innerHTML = picks
        .map(
          (pick, index) => `<button class="book-pick-item" type="button" data-book-pick-index="${index}">
              <span class="book-pick-art">${
                pick.cover
                  ? `<img src="${esc(pick.cover)}" alt="" loading="lazy" />`
                  : `<span class="book-pick-art-blank" aria-hidden="true"></span>`
              }</span>
              <span class="book-pick-text"><span class="book-pick-title">${esc(pick.title)}</span>${
                pickLabel(pick) ? `<span class="book-pick-sub">${esc(pickLabel(pick))}</span>` : ""
              }</span>
            </button>`,
        )
        .join("");
    } catch (error) {
      results.innerHTML = `<p class="hint" data-kind="error">${esc(error?.message ?? "The search failed.")}</p>`;
    } finally {
      busy = false;
      if (go.isConnected) go.disabled = false;
    }
  };

  go?.addEventListener("click", search);
  input?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      search();
    }
  });

  results?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-book-pick-index]");
    if (!button || busy) return;
    const pick = picks[Number(button.dataset.bookPickIndex)];
    if (!pick) return;
    busy = true;
    button.disabled = true;
    results.querySelectorAll("[data-book-pick-index]").forEach((entry) => {
      entry.disabled = true;
    });
    try {
      const detail = await bookDetail(pick);
      save(bookPatchFor(node, detail, { replace: true }));
      toast(`Filled from ${detail.source === "google" ? "Google Books" : "Open Library"}`);
      after();
    } catch (error) {
      results.insertAdjacentHTML(
        "afterbegin",
        `<p class="hint" data-kind="error">${esc(error?.message ?? "That book could not be loaded.")}</p>`,
      );
      button.disabled = false;
      results.querySelectorAll("[data-book-pick-index]").forEach((entry) => {
        entry.disabled = false;
      });
    } finally {
      busy = false;
    }
  });
}
