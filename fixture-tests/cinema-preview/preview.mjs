// Refuse a reused origin containing unrelated application data.
const marker = "cinema-synthetic-v1";
if (navigator.serviceWorker?.controller ||
    (!localStorage.getItem(marker) && Object.keys(localStorage).some(k=>k.startsWith("sb:")))) {
  document.body.textContent = "This origin is already in use. Open the demo in a fresh private window.";
} else {
  localStorage.setItem(marker,"1");
  // Keep the auth gate in the synthetic local-only mode after a reload. This
  // is a meaningless fixture sentinel, never a real Firebase credential.
  if (!localStorage.getItem("sb:v1:firebase-key")) {
    localStorage.setItem("sb:v1:firebase-key", "synthetic-preview-only");
  }
  const note = document.createElement("aside");
  note.style.cssText = "position:fixed;bottom:4px;right:8px;z-index:1000;font:11px system-ui;padding:4px 8px;background:#161621eb;color:#eee;border-radius:6px;pointer-events:none";
  note.textContent = "Synthetic library · Local only · Simulated TMDB / no cloud";
  document.body.append(note);
  // Never ask for real keys in a demo.
  const disableKeys = () => {
    for (const field of document.querySelectorAll('input[type="password"]')) {
      field.disabled=true;
      field.placeholder="Disabled in local preview";
    }
  };
  new MutationObserver(disableKeys).observe(document.body,{childList:true,subtree:true});
  await import("/js/app.js");
}
