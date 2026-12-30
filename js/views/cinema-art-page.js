import { cinemaRecords as all } from "../cinema/metadata.js";
import { openCinemaNotebook } from "../store.js";
import { go } from "../util.js";
import { mountCinemaArt } from "../cinema/art/art.js";
import { DEFAULT_TECHNIQUES } from "../cinema/art/model.js";

function artTitles(scope) {
  return (scope?.titles ?? all())
    .filter((node) => node.type === "movie" || node.type === "series")
    .map((node) => ({ id: node.id, title: node.title || "Untitled" }));
}

export function renderCinemaArtPage(view, query, scope = null) {
  view.innerHTML = "";
  const note = document.createElement("div");
  note.className = "cinema-readonly stage2-preview-note";
  note.setAttribute("role", "note");
  note.textContent =
    "References and custom techniques sync when Cinema cloud sync is enabled.";
  const host = document.createElement("div");
  host.className = "stage3-art";
  view.append(note, host);

  const book = openCinemaNotebook();
  const art = ({references, techniques}) => ({
    references: scope?.linked(references) ?? references, techniques: [...DEFAULT_TECHNIQUES, ...techniques],
  });
  const preTitle = query?.get?.("title") || null;
  const mount = mountCinemaArt(host, {
    titles: artTitles(scope),
    requireTitle: Boolean(scope),
    ...art(book),
    onCreateTechnique: technique => mount.setData(art(book.saveTechnique(technique))),
    onSave: ref => {
      if (scope && !scope.hasTitle(ref.titleId)) throw new Error(`Choose a title in ${scope.name} for this reference.`);
      mount.setData(art(book.saveReference(ref)));
    },
    onDelete: id => mount.setData(art(book.deleteReference(id))),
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

  const refId = query?.get?.("reference");
  if (refId) {
    const edit = [...host.querySelectorAll('[data-act="edit"]')].find(b => b.dataset.id === refId);
    if (edit) edit.click();
    else host.querySelector('[role="status"]').textContent = "That reference is unavailable.";
  } else if (preTitle) {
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
  const back = document.createElement("a");
  back.className = "cinema-back";
  back.href = scope?.href() ?? "#/cinema";
  back.textContent = scope ? `← ${scope.name}` : "← Cinema";
  footer.append(back);
  view.append(footer);
  return mount;
}
