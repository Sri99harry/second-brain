const ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ENTITIES[ch]);
}

export function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function fmtDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// Calendar dates are stored as YYYY-MM-DD. Parsed as a bare date they would land
// on UTC midnight and read as "yesterday" west of Greenwich, so pin them to local
// midnight first.
export function fmtDay(iso) {
  const raw = String(iso ?? "");
  if (!raw) return "—";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00`) : new Date(raw);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function fmtRelative(iso) {
  const d = new Date(iso).getTime();
  if (Number.isNaN(d)) return "—";
  const diff = Date.now() - d;
  const min = Math.round(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return fmtDate(iso);
}

export function go(hash) {
  if (location.hash === hash) {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    return;
  }
  location.hash = hash;
}

let toastTimer = null;

export function toast(message, action) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.innerHTML = `<span class="toast-dot" aria-hidden="true"></span><span>${esc(message)}</span>`;
  if (action) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = action.label;
    btn.addEventListener("click", () => {
      hideToast();
      action.run();
    });
    el.appendChild(btn);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 5200 : 2600);
}

export function hideToast() {
  const el = document.getElementById("toast");
  if (el) el.hidden = true;
}

export function debounce(fn, ms = 150) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export function truncate(text, length = 120) {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}

export function titleKey(title) {
  return String(title).trim().toLowerCase();
}

// Case, punctuation and spacing blind: "Health - Fitness" and "Health & Fitness"
// are the same relation, which is how Notion relation cells arrive from a CSV.
export function relaxedKey(title) {
  return String(title)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function uniqueBy(list, keyFn) {
  const seen = new Set();
  return list.filter((item) => {
    const key = keyFn(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A poster URL as two files: a 185px preview that paints first and the 500px
// original that swaps in when it lands. Anything that is not a TMDB file (an
// imported data URI, a local image) is passed through untouched.
const TMDB_SIZE = /\/t\/p\/(?:w\d+|original)\//;

export function posterPair(url) {
  const value = String(url ?? "").trim();
  if (!value || !TMDB_SIZE.test(value)) return { full: value, small: "" };
  return {
    full: value.replace(TMDB_SIZE, "/t/p/w500/"),
    small: value.replace(TMDB_SIZE, "/t/p/w185/"),
  };
}

// One delegated load listener turns every blur-up cover solid, however often a
// shelf repaints: no per-card wiring to leak when the view is replaced.
let posterWatch = false;

export function watchPosters() {
  if (posterWatch) return;
  posterWatch = true;
  document.addEventListener(
    "load",
    (event) => {
      const img = event.target;
      if (img?.tagName !== "IMG") return;
      img.closest?.(".blur-up")?.classList.add("is-loaded");
    },
    true,
  );
}

// A stable hue per genre, so one genre always wears the same tint and an empty
// cover still says which shelf it belongs to without a single image.
export function hueOf(value) {
  const text = String(value ?? "");
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) % 360;
  }
  return hash;
}
