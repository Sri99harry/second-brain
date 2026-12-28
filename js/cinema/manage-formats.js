import { FORMAT_ICONS, FORMAT_IDS, addFormat, formatIconSvg, moveFormat, updateFormat } from "../cinema-library-adapter.js";
import { esc } from "../util.js";
import { cinemaDialogHeader, cinemaDialogIcon, showCinemaDialog } from "./dialog.js";

export function formatPoster(format) {
  return FORMAT_IDS.includes(format.id)
    ? `<img src="assets/cinema-formats/${esc(format.id)}.webp" width="768" height="1024" alt="" decoding="async">`
    : "";
}

function miniature(format) {
  return `<span class="cinema-modal-poster" aria-hidden="true">${formatIconSvg(format.icon)}${formatPoster(format)}</span>`;
}

const countLabel = count => `${count} ${count === 1 ? "title" : "titles"}`;
const motionAllowed = () => !matchMedia("(prefers-reduced-motion: reduce)").matches;

export function openManageFormats({ read, write, list, remove, restoreFocus }) {
  if (document.querySelector("#format-management[open]")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "format-management";
  dialog.className = "cinema-modal cinema-manage-formats cinema-premium";
  dialog.setAttribute("aria-labelledby", "format-management-heading");
  dialog.setAttribute("aria-describedby", "format-management-heading-description");
  let mode = "list";
  let scrollPosition = 0;
  let editId;
  let drag;

  function status(message, error = false) {
    dialog.querySelector(error ? ".cinema-modal-error" : ".cinema-manage-status").textContent = message;
  }

  function renderList(focus = "") {
    mode = "list";
    const formats = list();
    dialog.innerHTML = `
      ${cinemaDialogHeader("format-management-heading", "Manage Formats", "Personalize your Cinema library.")}
      <section class="cinema-modal-stage cinema-manage-stage" data-cinema-modal-page>
        <ul class="cinema-manage-list">${formats.map((format, index) => `
          <li class="cinema-manage-row" data-format-row="${esc(format.id)}">
            <button class="cinema-modal-icon" type="button" data-format-grip aria-label="Reorder ${esc(format.name)}" aria-describedby="format-reorder-instructions">${cinemaDialogIcon("grip")}</button>
            ${miniature(format)}
            <div class="cinema-manage-name"><strong>${esc(format.name)}</strong><small>${countLabel(format.count)} · ${format.episodic ? "Episodic" : "Standalone"}</small></div>
            <div class="cinema-manage-actions">
              <button class="cinema-modal-icon" type="button" data-format-move="-1" data-format-id="${esc(format.id)}" aria-label="Move ${esc(format.name)} up"${index === 0 ? " disabled" : ""}>${cinemaDialogIcon("up")}</button>
              <button class="cinema-modal-icon" type="button" data-format-move="1" data-format-id="${esc(format.id)}" aria-label="Move ${esc(format.name)} down"${index === formats.length - 1 ? " disabled" : ""}>${cinemaDialogIcon("down")}</button>
              <button type="button" data-format-edit="${esc(format.id)}" aria-label="Edit ${esc(format.name)}">Edit</button>
            </div>
          </li>`).join("")}</ul>
        <button type="button" data-format-add>${cinemaDialogIcon("add")}Add New Format</button>
        <p class="cinema-modal-error" role="alert"></p>
        <p class="sr-only cinema-manage-status" role="status" aria-atomic="true"></p>
      </section>
      <footer class="cinema-modal-footer cinema-manage-footer">
        <p id="format-reorder-instructions">Drag to change display order. <span class="sr-only">On the handle, use the Up and Down arrow keys.</span></p>
        <button type="button" class="cinema-modal-primary" data-format-done>Done</button>
      </footer>`;
    dialog.querySelector(".cinema-manage-stage").scrollTop = scrollPosition;
    if (focus) (rowFor(focus)?.querySelector("[data-format-edit]") ?? dialog.querySelector("[data-format-add]")).focus();
  }

  const rows = () => [...dialog.querySelectorAll("[data-format-row]")];
  const rowFor = id => rows().find(row => row.dataset.formatRow === id);

  function place(row, target, after) {
    const others = rows().filter(item => item !== row);
    const positions = motionAllowed() ? others.map(item => item.getBoundingClientRect().top) : [];
    target.insertAdjacentElement(after ? "afterend" : "beforebegin", row);
    for (const [index, item] of others.entries()) {
      if (!positions.length) break;
      for (const animation of item.getAnimations()) animation.cancel();
      const delta = positions[index] - item.getBoundingClientRect().top;
      if (delta) item.animate([{ translate: `0 ${delta}px` }, { translate: "0 0" }], {
        duration: 180, easing: "cubic-bezier(.22,.68,.26,1)",
      });
    }
  }

  function saveOrder(id, original, focus) {
    const ordered = rows();
    const index = ordered.findIndex(row => row.dataset.formatRow === id);
    const start = original.indexOf(id);
    if (index === start) return;
    const row = ordered[index];
    try {
      const current = read();
      if (current.formats.map(item => item.id).join("\n") !== original.join("\n")) {
        throw Error("The display order changed. Try moving the format again.");
      }
      write(moveFormat(current, id, index - start));
      for (const [position, item] of ordered.entries()) {
        item.querySelector('[data-format-move="-1"]').disabled = position === 0;
        item.querySelector('[data-format-move="1"]').disabled = position === ordered.length - 1;
      }
      status("", true);
      status(`${row.querySelector("strong").textContent} moved to position ${index + 1} of ${ordered.length}.`);
      (focus && !focus.disabled ? focus : row.querySelector("[data-format-grip]")).focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
    } catch (error) {
      scrollPosition = dialog.querySelector(".cinema-manage-stage").scrollTop;
      renderList(id);
      status(error.message || "Could not save the display order.", true);
    }
  }

  function nudge(button, direction) {
    if (drag) return;
    const row = button.closest("[data-format-row]");
    const adjacent = direction < 0 ? row.previousElementSibling : row.nextElementSibling;
    if (!adjacent) return;
    const original = rows().map(item => item.dataset.formatRow);
    place(row, adjacent, direction > 0);
    saveOrder(row.dataset.formatRow, original, button);
  }

  function moveDrag() {
    const { row, y } = drag;
    const ordered = rows();
    const others = ordered.filter(item => item !== row);
    // Layout positions ignore temporary animation transforms on neighboring rows.
    const parentTop = row.parentElement.getBoundingClientRect().top;
    const target = others.find(item => y < parentTop + item.offsetTop + item.offsetHeight / 2);
    const next = target ?? others.at(-1);
    if (next && (target ? row.nextElementSibling !== next : row.previousElementSibling !== next)) {
      place(row, next, !target);
    }
  }

  function scrollDrag() {
    if (!drag?.active) return;
    const stage = dialog.querySelector(".cinema-manage-stage");
    const bounds = stage.getBoundingClientRect();
    const distance = drag.y < bounds.top + 28 ? -12 : drag.y > bounds.bottom - 28 ? 12 : 0;
    const previous = stage.scrollTop;
    if (distance) stage.scrollTop += distance;
    if (stage.scrollTop !== previous) moveDrag();
    drag.frame = requestAnimationFrame(scrollDrag);
  }

  function finishDrag(commit) {
    if (!drag) return;
    const { row, original, active, frame, id, handle } = drag;
    drag = undefined;
    cancelAnimationFrame(frame);
    if (dialog.hasPointerCapture(id)) dialog.releasePointerCapture(id);
    row.removeAttribute("data-dragging");
    if (!active) return;
    if (commit) saveOrder(row.dataset.formatRow, original, handle);
    else {
      const list = row.parentElement;
      for (const key of original) list.append(rowFor(key));
      handle.focus({ preventScroll: true });
    }
  }

  dialog.addEventListener("pointerdown", event => {
    const handle = event.target.closest("[data-format-grip]");
    if (!handle || drag || !event.isPrimary || event.button !== 0) return;
    handle.focus({ preventScroll: true });
    dialog.setPointerCapture(event.pointerId);
    drag = { handle, row: handle.closest("[data-format-row]"), id: event.pointerId,
      y: event.clientY, startY: event.clientY, original: rows().map(row => row.dataset.formatRow) };
  });
  dialog.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.id) return;
    drag.y = event.clientY;
    if (!drag.active) {
      if (Math.abs(drag.y - drag.startY) < 5) return;
      drag.active = true;
      drag.row.setAttribute("data-dragging", "");
      drag.frame = requestAnimationFrame(scrollDrag);
    }
    moveDrag();
  });
  dialog.addEventListener("pointerup", event => { if (event.pointerId === drag?.id) finishDrag(true); });
  dialog.addEventListener("lostpointercapture", event => { if (event.pointerId === drag?.id) finishDrag(false); });
  dialog.addEventListener("pointercancel", event => { if (event.pointerId === drag?.id) finishDrag(false); });
  dialog.addEventListener("keydown", event => {
    const handle = event.target.closest("[data-format-grip]");
    const direction = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (handle && direction) {
      event.preventDefault();
      nudge(handle, direction);
    }
  });

  function renderEditor(format) {
    mode = "edit";
    editId = format?.id ?? "";
    let icon = format?.icon ?? "Clapper";
    const locked = Boolean(format?.count);
    dialog.innerHTML = `
      ${cinemaDialogHeader("format-management-heading", format ? "Edit Format" : "Add Format",
        format ? "Update how this format appears in Cinema." : "Create a format for your Cinema library.")}
      <form class="cinema-modal-stage cinema-format-editor" data-cinema-modal-page>
        <div class="cinema-format-editor-name">${format ? miniature(format) : ""}
          <label class="cinema-modal-field" for="format-name">Format name
            <input id="format-name" name="name" maxlength="48" autocomplete="off" value="${esc(format?.name ?? "")}" placeholder="Short Films" required>
          </label>
        </div>
        <fieldset class="cinema-format-editor-options">
          <legend>Content type</legend>
          <div class="cinema-format-kinds">
            ${[["standalone", "Standalone", "Individual works."], ["episodic", "Episodic", "Works organized into episodes or seasons."]].map(([value, label, description]) => `
              <label>
                <input type="radio" name="kind" value="${value}"${Boolean(format?.episodic) === (value === "episodic") ? " checked" : ""}${locked ? " disabled" : ""}>
                <span><strong>${label}</strong><small>${description}</small></span>
              </label>`).join("")}
          </div>
          ${locked ? '<p>Content type is locked while this format contains titles.</p>' : ""}
        </fieldset>
        <fieldset class="cinema-format-editor-options">
          <legend>${format && FORMAT_IDS.includes(format.id) ? "Fallback icon" : "Icon"}</legend>
          <div class="cinema-format-icons">
            ${Object.entries(FORMAT_ICONS).map(([name, definition]) => `
              <button type="button" class="cinema-modal-icon" data-format-icon="${esc(name)}" aria-pressed="${name === icon}" aria-label="${esc(definition.label)}" title="${esc(definition.label)}">${formatIconSvg(name)}</button>`).join("")}
          </div>
        </fieldset>
        ${format ? '<details class="cinema-format-more"><summary>More options</summary><button type="button" data-format-delete>Delete format</button></details>' : ""}
        <p class="cinema-modal-error format-error" role="alert"></p>
        <footer class="cinema-modal-footer">
          <button type="button" data-format-cancel>Cancel</button>
          <button class="cinema-modal-primary" type="submit">${format ? "Save Changes" : "Add Format"}</button>
        </footer>
      </form>`;
    const form = dialog.querySelector("form");
    form.addEventListener("click", event => {
      const button = event.target.closest("[data-format-icon]");
      if (!button) return;
      icon = button.dataset.formatIcon;
      for (const option of form.querySelectorAll("[data-format-icon]")) option.setAttribute("aria-pressed", String(option === button));
      const miniatureIcon = form.querySelector(".cinema-modal-poster svg");
      if (miniatureIcon) miniatureIcon.outerHTML = formatIconSvg(icon);
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      try {
        const state = read();
        const current = format && list().find(item => item.id === format.id);
        const populated = Boolean(current?.count);
        const input = { name: form.elements.name.value, icon,
          episodic: locked ? format.episodic : form.elements.kind.value === "episodic" };
        if (format) {
          write(updateFormat(state, format.id, input, { populated }));
          renderList(format.id);
        } else {
          const result = addFormat(state, input);
          write(result.state);
          renderList(result.format.id);
        }
      } catch (error) { status(error.message, true); }
    });
    form.elements.name.focus();
  }

  function renderDelete() {
    const formats = list();
    const format = formats.find(item => item.id === editId);
    if (!format) { renderList(); return; }
    mode = "delete";
    const options = formats.filter(item => item.id !== format.id);
    dialog.innerHTML = `
      ${cinemaDialogHeader("format-management-heading", `Delete ${format.name}?`, "Review how this affects the format before continuing.")}
      <form class="cinema-modal-stage cinema-format-editor" data-cinema-modal-page>
        ${!options.length ? "<p>This is the only format. Add another format before deleting it.</p>" : format.count ? `
          <p>Choose a format for ${countLabel(format.count)}. Their content types and title records are preserved.</p>
          <label class="cinema-modal-field">Reassign titles to
            <select name="target" required><option value="">Choose a format…</option>
              ${options.map(item => `<option value="${esc(item.id)}">${esc(item.name)} (${item.count})</option>`).join("")}
            </select>
          </label>` : "<p>This format is empty. Your title records are preserved.</p>"}
        <p class="cinema-modal-error" role="alert"></p>
        <footer class="cinema-modal-footer">
          <button type="button" data-format-cancel>Cancel</button>
          ${options.length ? `<button type="submit">${format.count ? "Reassign and delete" : "Delete format"}</button>` : ""}
        </footer>
      </form>`;
    dialog.querySelector("form").addEventListener("submit", event => {
      event.preventDefault();
      try {
        remove(format.id, event.currentTarget.elements.target?.value);
        renderList();
        dialog.querySelector("[data-format-add]").focus();
      } catch (error) { status(error.message, true); }
    });
    dialog.querySelector("[data-format-cancel]").focus();
  }

  function back() {
    if (mode === "delete") {
      const format = list().find(item => item.id === editId);
      if (format) renderEditor(format);
      else renderList();
    } else renderList(editId || "new");
  }

  dialog.addEventListener("click", event => {
    const target = event.target;
    if (target.closest("[data-cinema-modal-close], [data-format-done]")) { dialog.close(); return; }
    if (target.closest("[data-format-cancel]")) { back(); return; }
    if (target.closest("[data-format-delete]")) { renderDelete(); return; }
    const button = target.closest("[data-format-move]");
    if (button) { nudge(button, Number(button.dataset.formatMove)); return; }
    const edit = target.closest("[data-format-edit]");
    if (edit || target.closest("[data-format-add]")) {
      scrollPosition = dialog.querySelector(".cinema-manage-stage").scrollTop;
      renderEditor(edit ? list().find(item => item.id === edit.dataset.formatEdit) : null);
    }
  });
  dialog.addEventListener("cancel", event => {
    if (!drag && mode === "list") return;
    event.preventDefault();
    if (drag) finishDrag(false);
    else back();
  });
  renderList();
  showCinemaDialog(dialog, { restoreFocus, onClose: () => finishDrag(false) });
  dialog.querySelector("[data-format-done]").focus();
}
