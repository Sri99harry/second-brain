import { cinemaRecords as all } from "../cinema/metadata.js";
// Legacy reviews and notes remain read-only projections.
import { openCinemaNotebook } from "../store.js";
import { go } from "../util.js";
import { mountCinemaJournal } from "../cinema/journal/journal.js";
import { withPreviewOverlay } from "../cinema/ratings/preview-store.js";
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

export function journalReferences(state = openCinemaNotebook()) {
  return (state.references || [])
    .filter((ref) => ref && ref.id)
    .map((ref) => ({ id: ref.id, titleId: ref.titleId, title: ref.title || ref.name || "Art reference" }));
}

export function journalData(book = openCinemaNotebook(), scope = null) {
  const nodes = scope?.titles ?? cinemaNodes();
  return {
    titles: nodes.map((node) => ({ id: node.id, title: node.title || "Untitled", meta: node.meta || {} })),
    sessions: journalSessionsFor(nodes),
    references: scope?.linked(journalReferences(book)) ?? journalReferences(book),
    entries: scope?.linked(book.entries) ?? book.entries,
  };
}

export function renderCinemaJournalPage(view, query, scope = null) {
  view.innerHTML = "";
  const root = document.createElement("div");
  const note = document.createElement("div");
  note.className = "cinema-readonly stage2-preview-note";
  note.textContent = "Journal entries sync when Cinema cloud sync is enabled.";
  const book = openCinemaNotebook();
  const titleId = query?.get?.("title");
  const entryId = query?.get?.("entry");
  if (titleId) {
    const back = document.createElement("a");
    back.className = "cinema-back";
    back.href = "#/cinema/title/" + encodeURIComponent(titleId);
    back.textContent = "← Back to title";
    view.append(back);
  }
  view.append(note, root);
  const mount = mountCinemaJournal(root, {
    ...journalData(book, scope),
    titleId,
    entryId,
    editEntry: query?.get?.("edit") === "1",
    onSave: entry => {
      if (scope && !scope.hasTitle(entry.titleId)) throw Error(`Choose a title in ${scope.name} for this entry.`);
      mount.setData(journalData(book.saveEntry(entry), scope));
    },
    onDelete: id => mount.setData(journalData(book.deleteEntry(id), scope)),
    onOpenTitle: (id) => {
      if (id != null && all().some((n) => String(n.id) === String(id))) go(`/cinema/title/${encodeURIComponent(id)}`);
    },
    onOpenReference: (refId) => {
      if (refId) go(scope?.href(`art?reference=${encodeURIComponent(refId)}`) ?? `/cinema/art?reference=${encodeURIComponent(refId)}`);
    },
  });
  if (!entryId && query?.get?.("add")) root.querySelector('[data-act="add"]')?.click();
  return mount;
}
