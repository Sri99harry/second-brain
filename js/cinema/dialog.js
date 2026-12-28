import { esc } from "../util.js";

const paths = {
  close: "m6 6 12 12M18 6 6 18",
  search: "M21 21l-4.4-4.4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z",
  add: "M12 5v14M5 12h14",
  grip: "M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01",
  up: "m6 14 6-6 6 6",
  down: "m6 10 6 6 6-6",
};

export function cinemaDialogIcon(name) {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name === "grip" ? 3 : 1.7}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

export function cinemaDialogHeader(id, title, description) {
  return `<header class="cinema-modal-header">
    <div><h2 id="${esc(id)}">${esc(title)}</h2><p id="${esc(id)}-description">${esc(description)}</p></div>
    <button type="button" class="cinema-modal-icon" data-cinema-modal-close aria-label="Close">${cinemaDialogIcon("close")}</button>
  </header>`;
}

export function showCinemaDialog(dialog, { restoreFocus, onClose } = {}) {
  const listeners = new AbortController();
  const route = location.hash;
  const close = () => { if (dialog.open) dialog.close(); };
  const options = { signal: listeners.signal };
  for (const event of ["hashchange", "sb:account-locked", "sb:before-update"]) {
    window.addEventListener(event, close, options);
  }
  dialog.addEventListener("close", () => {
    listeners.abort();
    onClose?.();
    if (location.hash === route) restoreFocus?.()?.focus({ preventScroll: true });
    Promise.allSettled(dialog.getAnimations().map(animation => animation.finished)).then(() => dialog.remove());
  }, { once: true });
  for (const closed of document.querySelectorAll(".cinema-modal:not([open])")) closed.remove();
  document.body.append(dialog);
  dialog.showModal();
}
