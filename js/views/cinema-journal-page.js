// Glue for Luna's Personal Cinema Journal component (js/cinema/journal/journal.js
// + model.js). The host owns records: new and edited entries live in the volatile
// preview overlay (js/cinema/ratings/preview-store.js) for the session only;
// nothing is written to the node store or sync. Legacy meta.review / meta.notes
// are projected read-only inside the component. Viewing-session ids come from
// the viewing engine and Art references read the same preview Art store, so no
// records are duplicated.
import { all } from "../store.js";
import { go } from "../util.js";
import { mountCinemaJournal } from "../cinema/journal/journal.js";
import {
  getPreviewArtState,
  getPreviewJournalEntries,
  setPreviewJournalEntries,
  withPreviewOverlay,
} from "../cinema/ratings/preview-store.js";
import { summarizeViewingHistory } from "../cinema/ratings/viewing-engine.js";

function cinemaNodes() {
  return all().filter((node) => node.type === "movie" || node.type === "series");
}

export function journalSessionsFor(nodes) {
  const sessions = [];
  for (const node of nodes || []) {
    let summary = null;
    try {
      summary = summarizeViewingHistory(withPreviewOverlay(node));
    } catch {
      summary = null;
    }
    for (const s of summary?.sessions || []) {
      let label = s.scope === "movie" ? "Watched" : s.scope === "series" ? "Series" : s.scope === "title" ? "Specials" : `Season ${s.seasonNumber}`;
      if (s.scope === "episode") label = `S${s.seasonNumber}E${s.episodeNumber}`;
      if (s.displayDate) label += ` · ${s.displayDate}`;
      sessions.push({ id: s.id, titleId: node.id, label });
    }
  }
  return sessions;
}

export function journalReferences() {
  const state = getPreviewArtState();
  return (state.references || [])
    .filter((ref) => ref && ref.id)
    .map((ref) => ({ id: ref.id, titleId: ref.titleId, title: ref.title || ref.name || "Art reference" }));
}

export function journalData() {
  const nodes = cinemaNodes();
  return {
    titles: nodes.map((node) => ({ id: node.id, title: node.title || "Untitled", meta: node.meta || {} })),
    sessions: journalSessionsFor(nodes),
    references: journalReferences(),
    entries: [...getPreviewJournalEntries()],
  };
}

export function renderCinemaJournalPage(view, query) {
  view.innerHTML = "";
  const root = document.createElement("div");
  view.append(root);
  let mount = null;
  const syncEntries = (next) => {
    setPreviewJournalEntries(next);
    mount?.setData({ entries: [...next] });
  };
  mount = mountCinemaJournal(root, {
    ...journalData(),
    onSave: (entry) => {
      const current = getPreviewJournalEntries();
      const exists = current.some((e) => e.id === entry.id);
      syncEntries(exists ? current.map((e) => (e.id === entry.id ? entry : e)) : [...current, entry]);
    },
    onDelete: (id) => {
      syncEntries(getPreviewJournalEntries().filter((e) => e.id !== id));
    },
    onOpenTitle: (id) => {
      if (id != null && all().some((n) => String(n.id) === String(id))) go(`/cinema/title/${encodeURIComponent(id)}`);
    },
    onOpenReference: (refId) => {
      const ref = (getPreviewArtState().references || []).find((r) => String(r.id) === String(refId));
      if (ref) go(`/cinema/art?title=${encodeURIComponent(ref.titleId)}`);
    },
  });
  const titleId = query?.get?.("title");
  if (titleId) {
    const select = root.querySelector('[data-filter="titleId"]');
    if (select) {
      select.value = titleId;
      if (select.value === titleId) select.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  if (query?.get?.("add")) root.querySelector('[data-act="add"]')?.click();
  return mount;
}
