import { all } from "../store.js";
import { esc, toast } from "../util.js";
import { hasTmdbKey } from "../media.js";
import {
  fill,
  fillSnapshot,
  onFillChange,
  pauseFill,
  pendingFill,
  resetFill,
  startFill,
  unmatchedNodes,
} from "../tmdb-bulk.js";

// One card, drawn in Settings and — smaller — in Cinema. It paints from the run
// state in tmdb-bulk.js, so a repaint of the page never loses the progress bar.

function unmatchedTitles() {
  const live = fillSnapshot().unmatched;
  if (live.length) return live;
  return unmatchedNodes(all()).map((node) => node.title);
}

function bodyHtml(compact) {
  const state = fill;
  const key = hasTmdbKey();
  const pending = pendingFill(all()).length;
  const unmatched = unmatchedTitles();
  const parts = [];

  if (!key) {
    parts.push(
      `<p class="hint">Save a TMDB API key above first. It is only ever used for TMDB requests from this device.</p>`,
    );
  }

  if (state.total || state.running || state.finished || state.paused) {
    // Three segments of the same total: how much is processed, how much of that
    // matched, and how much was left unmatched. One bar of `done` said "110 of
    // 110" even when nothing had matched, which reads as a finished job.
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
        <div class="fill-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${state.total}" aria-valuenow="${state.done}" aria-valuetext="${state.done} of ${state.total} processed, ${state.matched} matched" aria-label="TMDB auto-fill progress">${segments}</div>
        <ul class="fill-legend">
          <li><span class="fill-key is-matched" aria-hidden="true"></span>Matched ${matched}</li>
          <li><span class="fill-key is-unmatched" aria-hidden="true"></span>Unmatched ${left}</li>
          ${failed ? `<li><span class="fill-key is-failed" aria-hidden="true"></span>Left for a retry ${failed}</li>` : ""}
        </ul>
        ${state.running && state.current ? `<p class="hint fill-current">Matching ${esc(state.current)}…</p>` : ""}
        ${state.paused ? `<p class="hint">Paused at ${state.done} of ${state.total}. Start again to carry on.</p>` : ""}
        ${state.error ? `<p class="hint" data-kind="error">${esc(state.error)}</p>` : ""}
      </div>`);
  } else if (!compact) {
    parts.push(
      `<p class="hint">Scans every film and series missing a poster, year, genres, languages or directors, and detects films against web series with TMDB. The Type, Status, Rating and other Notion properties you already have are never overwritten.</p>`,
    );
  }

  const actions = [];
  if (state.running) {
    actions.push(`<button class="btn btn-quiet btn-sm" type="button" data-fill-pause>Pause</button>`);
  } else {
    actions.push(
      `<button class="btn btn-primary btn-sm" type="button" data-fill-start${!key || !pending ? " disabled" : ""}>${
        state.paused ? "Resume" : "Start"
      }</button>`,
    );
  }
  if (!state.running && unmatched.length) {
    actions.push(`<button class="btn btn-quiet btn-sm" type="button" data-fill-retry>Retry unmatched</button>`);
  }
  if (!state.running && state.finished) {
    actions.push(`<button class="btn btn-quiet btn-sm" type="button" data-fill-reset>Clear</button>`);
  }
  if (pending || !key) {
    actions.push(`<span class="hint fill-pending">${pending} ${pending === 1 ? "title" : "titles"} to fill</span>`);
  }
  parts.push(`<div class="fill-actions">${actions.join("")}</div>`);

  if (!state.running && unmatched.length) {
    parts.push(`<details class="fill-unmatched">
        <summary>${unmatched.length} unmatched ${unmatched.length === 1 ? "title" : "titles"}</summary>
        <ul>${unmatched
          .slice(0, 80)
          .map((title) => `<li>${esc(title)}</li>`)
          .join("")}</ul>
        ${unmatched.length > 80 ? `<p class="hint">…and ${unmatched.length - 80} more.</p>` : ""}
      </details>`);
  }

  return parts.join("");
}

export function fillCardHtml({ compact = false } = {}) {
  const pending = pendingFill(all()).length;
  const unmatched = unmatchedTitles().length;
  if (compact && !pending && !unmatched && !fill.running && !fill.finished) return "";

  return `<section class="card tmdb-fill" id="tmdb-fill" data-compact="${compact ? 1 : 0}" aria-labelledby="tmdb-fill-heading">
      <div class="panel-head">
        <h2 id="tmdb-fill-heading">Auto-fill missing details <span class="fill-brand">TMDB</span></h2>
        <span class="count" data-fill-pending>${pending}</span>
      </div>
      <div data-fill-body>${bodyHtml(compact)}</div>
    </section>`;
}

export function wireFillCard(view) {
  const card = view.querySelector("#tmdb-fill");
  if (!card) return;
  const body = card.querySelector("[data-fill-body]");
  const pendingEl = card.querySelector("[data-fill-pending]");
  const compact = card.dataset.compact === "1";

  const paint = () => {
    if (!card.isConnected) {
      off();
      return;
    }
    body.innerHTML = bodyHtml(compact);
    if (pendingEl) pendingEl.textContent = String(pendingFill(all()).length);
  };

  const off = onFillChange(paint);

  card.addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-fill-start")) {
      if (!hasTmdbKey()) {
        toast("Add a TMDB key in Settings first");
        return;
      }
      button.disabled = true;
      startFill();
      return;
    }
    if (button.hasAttribute("data-fill-pause")) {
      pauseFill();
      toast("Paused — start again to carry on");
      return;
    }
    if (button.hasAttribute("data-fill-retry")) {
      button.disabled = true;
      startFill({ retry: true });
      return;
    }
    if (button.hasAttribute("data-fill-reset")) {
      resetFill();
    }
  });

  paint();
}
