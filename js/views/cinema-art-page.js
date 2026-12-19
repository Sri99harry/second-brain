// Glue for the Art of Cinema component (js/cinema/art/art.js + model.js).
// The host owns records: here they live in the volatile preview overlay
// (js/cinema/ratings/preview-store.js) for the session only; nothing is
// written to title records or synced yet.
import { all } from "../store.js";
import { esc, go } from "../util.js";
import { mountCinemaArt } from "../cinema/art/art.js";
import { DEFAULT_TECHNIQUES } from "../cinema/art/model.js";
import { getPreviewArtState, setPreviewArtState } from "../cinema/ratings/preview-store.js";

function artTitles() {
  return all()
    .filter((node) => node.type === "movie" || node.type === "series")
    .map((node) => ({ id: node.id, title: node.title || "Untitled" }));
}

export function renderCinemaArtPage(view, query) {
  view.innerHTML = "";
  const note = document.createElement("div");
  note.className = "cinema-readonly stage2-preview-note";
  note.setAttribute("role", "note");
  note.textContent =
    "Session-only preview: references and custom techniques you add here are kept in memory for this session and are not saved to your collection or synced yet.";
  const host = document.createElement("div");
  host.className = "stage3-art";
  view.append(note, host);

  const state = getPreviewArtState({ techniques: DEFAULT_TECHNIQUES, references: [] });
  if (!Array.isArray(state.techniques) || !state.techniques.length) {
    state.techniques = DEFAULT_TECHNIQUES.map((t) => ({ ...t }));
    setPreviewArtState(state);
  }
  let mount = null;
  const sync = () => mount?.setData({ references: [...state.references], techniques: [...state.techniques] });

  const preTitle = query?.get?.("title") || null;
  mount = mountCinemaArt(host, {
    titles: artTitles(),
    references: [...state.references],
    techniques: [...state.techniques],
    onCreateTechnique: (technique) => {
      state.techniques = [...state.techniques, technique];
      setPreviewArtState(state);
      sync();
    },
    onSave: (ref) => {
      const index = state.references.findIndex((r) => String(r.id) === String(ref.id));
      state.references =
        index >= 0
          ? state.references.map((r, i) => (i === index ? { ...ref } : r))
          : [...state.references, { ...ref }];
      setPreviewArtState(state);
      sync();
    },
    onDelete: (id) => {
      state.references = state.references.filter((r) => String(r.id) !== String(id));
      setPreviewArtState(state);
      sync();
    },
    onOpenTitle: (id) => {
      if (id == null || id === "") {
        // Reference points at a title that was deleted or no longer resolves.
        const status = host.querySelector('[role="status"]');
        if (status) status.textContent = "That associated title is no longer in the library.";
        return;
      }
      go(`/cinema/title/${encodeURIComponent(id)}`);
    },
  });

  if (preTitle) {
    const addBtn = host.querySelector('[data-act="add"]');
    if (addBtn) addBtn.click();
    const select = host.querySelector('select[name="titleId"]');
    if (select) {
      const exists = Array.from(select.options || []).some((o) => String(o.value) === String(preTitle));
      if (exists) select.value = preTitle;
    }
  }

  const footer = document.createElement("p");
  footer.className = "stage2-back-row";
  footer.innerHTML = `<a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>`;
  view.append(footer);
  return mount;
}
