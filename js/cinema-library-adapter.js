// Bridge from the existing cinema nodes to the title-library engine. Existing
// stored title data (status, types, genres, poster, rating, review, …) is
// never rewritten: status and content-type mapping happens on derived view
// objects. The one stored change this module makes is adding/clearing an
// optional `meta.formatId` on a movie/series node — the synced per-field node
// merge covers `meta.*`, so assignments follow the existing node sync, and
// clearing the key returns the title to its inferred format. Format definitions
// stay in the device-local `cinemaFormats` setting for now; syncing them needs
// a synced home (reported in DEVELOPMENT_LOG.md, not added here).
import { cinemaContentType, cinemaSubtypeOf, runtimeMinutes } from "./catalog.js";
import { adaptationSource } from "./cinema-categories.js";
import { portrayalCredits } from "./cinema/characters/model.js";

// Node meta key holding a manual format assignment. Empty or absent means the
// format is inferred from the stored content types, as before.
export const ASSIGNMENT_META_KEY = "formatId";

export const DEFAULT_FORMATS = [
  { id: "movies", name: "Movies", icon: "Film", episodic: false },
  { id: "web-series", name: "Web Series", icon: "Screen", episodic: true },
  { id: "sitcoms", name: "Sitcoms", icon: "Comedy", episodic: true },
  { id: "miniseries", name: "Miniseries", icon: "Layers", episodic: true },
  { id: "documentaries", name: "Documentaries", icon: "Globe", episodic: false },
  { id: "documentary-series", name: "Documentary Series", icon: "Camera", episodic: true },
];

export const FORMAT_IDS = DEFAULT_FORMATS.map((format) => format.id);

export const FORMAT_ICONS = {
  Film: { label: "Film strip", path: "M3 3h18v18H3zM7 3v18M17 3v18M3 9h4m10 0h4M3 15h4m10 0h4M7 12h10" },
  Screen: { label: "Screen", path: "M3 4h18v13H3zM8 21h8m-4-4v4M10 8l4 2.5-4 2.5z" },
  Comedy: { label: "Comedy mask", path: "M3 4q9 4 18 0v7q0 7-9 10-9-3-9-10zM7 10h2m6 0h2M8 14q4 5 8 0" },
  Layers: { label: "Stacked layers", path: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5" },
  Globe: { label: "Globe", path: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20" },
  Camera: { label: "Film camera", path: "M3 6h12v12H3zM15 10l6-4v12l-6-4z" },
  Clapper: { label: "Clapperboard", path: "M3 9h18v11H3zM3 9L2 5l18-3 1 4zM7 5l3 3m3-4 3 3" },
  Play: { label: "Play", path: "M6 3l15 9-15 9z" },
  Star: { label: "Star", path: "M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z" },
  Music: { label: "Music", path: "M9 17V6l11-3v12M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0m11-2a3 3 0 1 1-6 0 3 3 0 1 1 6 0" },
  Book: { label: "Open book", path: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14" },
  Ticket: { label: "Ticket", path: "M2 5h20v5a2 2 0 0 0 0 4v5H2v-5a2 2 0 0 0 0-4zM15 5v3m0 3v2m0 3v3" },
};

export function formatIconSvg(name) {
  const icon = FORMAT_ICONS[name] ?? FORMAT_ICONS.Film;
  return (
    '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + icon.path + '"/></svg>'
  );
}

const cleanFormatName = (name) => String(name ?? "").trim().replace(/\s+/g, " ");

export function formatNameKey(name) {
  return cleanFormatName(name).normalize("NFKC").toLowerCase();
}

function normalizeFormats(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const seenIds = new Set();
  const seenNames = new Set();
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const id = String(entry.id ?? "").trim();
    const name = cleanFormatName(entry.name);
    const key = formatNameKey(name);
    if (!id || !name || name.length > 48 || seenIds.has(id) || seenNames.has(key)) continue;
    seenIds.add(id);
    seenNames.add(key);
    out.push({
      id,
      name,
      icon: FORMAT_ICONS[entry.icon] ? entry.icon : "Film",
      episodic: entry.episodic === true,
    });
  }
  return out.length ? out : DEFAULT_FORMATS.map((format) => ({ ...format }));
}

// Legacy shape note: `assignments` (nodeId → formatId) used to live in the
// device-local settings blob. Browsing reads the fallback without migrating
// records. Explicit new assignments are written to the title node.
export function normalizeFormatState(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const formats = normalizeFormats(source.formats);
  const ids = new Set(formats.map((format) => format.id));
  const assignments = {};
  if (source.assignments && typeof source.assignments === "object") {
    for (const [nodeId, formatId] of Object.entries(source.assignments)) {
      if (nodeId && typeof formatId === "string" && ids.has(formatId)) assignments[nodeId] = formatId;
    }
  }
  return { formats, assignments };
}

const DEFAULT_FORMAT_STATE = normalizeFormatState(null);

function formatStateOf(state) {
  return normalizeFormatState(state);
}

function validateFormatInput(state, input, currentId = null) {
  const name = cleanFormatName(input?.name);
  if (!name || name.length > 48) throw new Error("Enter a name of 1 to 48 characters.");
  const key = formatNameKey(name);
  const duplicate = state.formats.find(
    (format) => format.id !== currentId && formatNameKey(format.name) === key,
  );
  if (duplicate) throw new Error('"' + duplicate.name + '" already exists. Choose a different name.');
  if (!FORMAT_ICONS[input?.icon]) throw new Error("Choose an icon for this format.");
  if (typeof input?.episodic !== "boolean") throw new Error("Choose standalone or episodic content.");
  return { name, icon: input.icon, episodic: input.episodic };
}

function nextFormatId(formats) {
  const taken = new Set(formats.map((format) => format.id));
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const raw = globalThis.crypto?.randomUUID?.() ??
      Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    const id = "fmt-" + raw;
    if (!taken.has(id)) return id;
  }
  throw new Error("Could not create a new format. Try again.");
}

export function addFormat(state, input) {
  const current = formatStateOf(state);
  const clean = validateFormatInput(current, input);
  const format = { id: nextFormatId(current.formats), ...clean };
  return { state: { ...current, formats: [...current.formats, format] }, format };
}

export function updateFormat(state, id, input, { populated = false } = {}) {
  const current = formatStateOf(state);
  const existing = current.formats.find((format) => format.id === id);
  if (!existing) throw new Error("That format is no longer available.");
  const clean = validateFormatInput(current, input, id);
  if (populated && clean.episodic !== existing.episodic) {
    throw new Error("Content type is locked while this format contains titles.");
  }
  const formats = current.formats.map((format) =>
    format.id === id ? { ...format, ...clean } : format,
  );
  return { ...current, formats };
}

export function moveFormat(state, id, delta) {
  const current = formatStateOf(state);
  const index = current.formats.findIndex((format) => format.id === id);
  if (index < 0) return current;
  const target = Math.max(0, Math.min(current.formats.length - 1, index + delta));
  if (target === index) return current;
  const formats = [...current.formats];
  const [item] = formats.splice(index, 1);
  formats.splice(target, 0, item);
  return { ...current, formats };
}

// Delete a format. A populated format needs an explicit target format: every
// title currently in it gets `meta.formatId = targetId` on its own node (the
// only stored field touched; existing metadata and the node id are preserved),
// so the reassignment syncs with the title. Returns the node patches for the
// caller to save.
export function deleteFormat(state, id, { targetId = null, nodes = [] } = {}) {
  const current = formatStateOf(state);
  if (!current.formats.some((format) => format.id === id)) {
    throw new Error("That format is no longer available.");
  }
  const formats = current.formats.filter((format) => format.id !== id);
  if (!formats.length) throw new Error("Keep at least one format before deleting this one.");
  const moved = (nodes ?? [])
    .filter((node) => node.type === "movie" || node.type === "series")
    .filter((node) => formatsForNode(node, current).includes(id));
  const assignments = { ...current.assignments };
  for (const [nodeId, formatId] of Object.entries(assignments)) {
    if (formatId === id) delete assignments[nodeId];
  }
  let updates = [];
  if (moved.length) {
    if (!targetId || targetId === id || !formats.some((format) => format.id === targetId)) {
      throw new Error("Reassign these " + moved.length + " titles to another format first.");
    }
    const next = normalizeFormatState({ formats, assignments });
    updates = moved.map((node) => setTitleFormat(node, targetId, next));
  }
  return { state: normalizeFormatState({ formats, assignments }), moved: moved.length, updates };
}

const unique = (values) =>
  [...new Set(values.map((value) => String(value ?? "").trim()).filter(Boolean))];

function listOf(value) {
  if (Array.isArray(value)) return unique(value);
  return unique(String(value ?? "").split(/[,;\n]/));
}

function writerNames(writers) {
  if (!writers || typeof writers !== "object") return [];
  const out = [];
  for (const entries of Array.isArray(writers) ? [writers] : Object.values(writers)) {
    for (const person of Array.isArray(entries) ? entries : []) {
      const name = String(typeof person === "string" ? person : person?.name ?? "").trim();
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

// Stored statuses keep their original text in the node. The library uses four
// viewing-bucket ids; the original wording is carried along for display.
export const STATUS_MAP = {
  "Yet to Watch": "to-watch",
  "Not Found": "to-watch",
  "Not started": "to-watch",
  Downloaded: "to-watch",
  Done: "watched",
  Watched: "watched",
  Completed: "watched",
  "Not Gonna Watch it Anymore": "shouldnt-watch",
  "Not Gonna Watch It Anymore": "shouldnt-watch",
  Dropped: "shouldnt-watch",
  "Watching": "unfinished",
  "In progress": "unfinished",
  "In Progress": "unfinished",
  "Currently Watching": "unfinished",
  "Waiting for Show to End": "unfinished",
  "Waiting for show to Complete": "unfinished",
  "Waiting for New Season": "unfinished",
  "Waiting for new Season": "unfinished",
  "On Hold": "unfinished",
  Paused: "unfinished",
  Rewatch: "watched",
  Rewatched: "watched",
};

export function libraryStatus(status) {
  const raw = String(status ?? "").trim();
  const lower = raw.toLowerCase();
  if (["to-watch", "to watch"].includes(lower)) return "to-watch";
  if (["watched","unfinished","shouldnt-watch"].includes(lower)) return lower;
  const key = Object.keys(STATUS_MAP).find(k => k.toLowerCase() === lower);
  return key ? STATUS_MAP[key] : "unknown";
}

// Which format a title is manually assigned to, if any. The node's own
// `meta.formatId` wins (this is the synced source of truth); a legacy
// device-local assignment from before the migration is read as a fallback.
export function assignedFormatForNode(node, formatState) {
  const state = formatState ? normalizeFormatState(formatState) : DEFAULT_FORMAT_STATE;
  const has = (id) => typeof id === "string" && state.formats.some((format) => format.id === id);
  const fromNode = String(node?.meta?.[ASSIGNMENT_META_KEY] ?? "").trim();
  if (has(fromNode)) return fromNode;
  const legacy = state.assignments[node?.id];
  return has(legacy) ? legacy : null;
}

// The format inferred from stored content types, ignoring any assignment.
// Returns a format id, or "" when the title has no matching format.
export function inferredFormatForNode(node, formatState) {
  const meta = node?.meta ?? {};
  const base = String(node?.type ?? "");
  if (base !== "movie" && base !== "series") return "";
  const state = formatState ? normalizeFormatState(formatState) : DEFAULT_FORMAT_STATE;
  const declared = unique([...listOf(meta.types).map(cinemaContentType), cinemaSubtypeOf(node)]);
  const has = (name) => declared.some((value) => value.toLowerCase() === name.toLowerCase());
  const doc = has("Documentary") || has("Docuseries");
  let derived;
  if (has("Docuseries") || (base === "series" && doc)) derived = "documentary-series";
  else if (doc) derived = "documentaries";
  else if (has("Sitcom")) derived = "sitcoms";
  else if (has("Miniseries")) derived = "miniseries";
  else if (has("TV Series") || has("Special")) derived = "web-series";
  else if (base === "series") derived = "web-series";
  else derived = "movies";
  return state.formats.some((format) => format.id === derived) ? derived : "";
}

// Which format(s) a record belongs to. An explicit assignment wins; otherwise
// the inferred format is used (a record with several type labels goes to the
// narrowest one).
export function formatsForNode(node, formatState) {
  const base = String(node?.type ?? "");
  if (base !== "movie" && base !== "series") return [];
  const state = formatState ? normalizeFormatState(formatState) : DEFAULT_FORMAT_STATE;
  const assigned = assignedFormatForNode(node, state);
  if (assigned) return [assigned];
  const derived = inferredFormatForNode(node, state);
  return derived ? [derived] : [];
}

// Build the node patch that assigns a title to a format (`formatId` empty or
// null clears the assignment and returns it to the inferred format). Only
// `meta.formatId` changes; every other meta key and the node id are preserved.
export function setTitleFormat(node, formatId, formatState) {
  if (!node?.id) throw new Error("Title not found.");
  if (node.type !== "movie" && node.type !== "series") {
    throw new Error("Only titles can be assigned to a format.");
  }
  const state = formatState ? normalizeFormatState(formatState) : DEFAULT_FORMAT_STATE;
  const meta = { ...(node.meta ?? {}) };
  const target = formatId == null ? "" : String(formatId).trim();
  if (!target) delete meta[ASSIGNMENT_META_KEY];
  else {
    if (!state.formats.some((format) => format.id === target)) {
      throw new Error("That format is no longer available.");
    }
    meta[ASSIGNMENT_META_KEY] = target;
  }
  return { id: node.id, meta };
}

// Manual film-industry memberships are stored on the synced node meta, so they
// follow the title across devices. A title can hold several; an empty list
// clears both the array and the legacy single `industry` string.
export function setTitleIndustries(node, industries) {
  if (!node?.id) throw new Error("Title not found.");
  if (node.type !== "movie" && node.type !== "series") {
    throw new Error("Only titles can be assigned an industry.");
  }
  const meta = { ...(node.meta ?? {}) };
  const seen = new Set();
  const list = [];
  for (const raw of Array.isArray(industries) ? industries : []) {
    const value = String(raw ?? "").trim().slice(0, 60);
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    list.push(value);
    if (list.length >= 12) break;
  }
  if (list.length) meta.industries = list;
  else delete meta.industries;
  delete meta.industry;
  return { id: node.id, meta };
}

// One-time migration of legacy device-local assignments into node meta.
// Returns the node patches to save and the settings state with `assignments`
// emptied; the caller saves the patches first and only then writes the state.
export function planAssignmentMigration(nodes, formatState) {
  const state = formatState ? normalizeFormatState(formatState) : DEFAULT_FORMAT_STATE;
  const byId = new Map((nodes ?? []).map((node) => [node.id, node]));
  const updates = [];
  for (const [nodeId, formatId] of Object.entries(state.assignments)) {
    const node = byId.get(nodeId);
    if (!node || (node.type !== "movie" && node.type !== "series")) continue;
    if (String(node.meta?.[ASSIGNMENT_META_KEY] ?? "").trim()) continue;
    updates.push(setTitleFormat(node, formatId, state));
  }
  return {
    state: normalizeFormatState({ formats: state.formats, assignments: {} }),
    updates,
  };
}

function ratingOf(meta) {
  const numeric = Number(meta.rating);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const fromLabel = Number(/^(\d+(?:\.\d+)?)/.exec(String(meta.ratingLabel ?? "").trim())?.[1] ?? NaN);
  return Number.isFinite(fromLabel) && fromLabel > 0 ? fromLabel : null;
}

function isoDate(value) {
  const raw = String(value ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

export function titleFromNode(node, formatState) {
  const meta = node?.meta ?? {};
  const languages = listOf(meta.languages);
  const providers = meta.watchProviders;
  const streaming = ["flatrate","free","ads"].flatMap(key =>
    Array.isArray(providers?.[key]) ? providers[key].map(p => typeof p === "string" ? p : p?.name) : []);
  const directors = listOf(meta.directors);
  const state = formatState ? normalizeFormatState(formatState) : DEFAULT_FORMAT_STATE;
  const formats = formatsForNode(node, state);
  return {
    id: node.id,
    formatId: formats[0] ?? "",
    formats,
    assignedFormatId: assignedFormatForNode(node, state) ?? "",
    defaultFormatId: inferredFormatForNode(node, state),
    name: String(node.title ?? "").trim() || "Untitled",
    originalName: String(meta.originalTitle ?? "").trim(),
    poster: String(meta.poster ?? "").trim(),
    year: Number.isFinite(Number(meta.year)) && Number(meta.year) > 0 ? Number(meta.year) : null,
    runtime: runtimeMinutes(meta.runTime ?? meta.runtime ?? meta.episodeRuntime),
    genres: listOf(meta.genres),
    subgenres: listOf(meta.subgenres ?? meta.subgenre),
    moods: listOf(meta.moods ?? meta.mood),
    externalRating: meta.tmdbRating != null && String(meta.tmdbRating).trim() && Number.isFinite(Number(meta.tmdbRating))
      ? Number(meta.tmdbRating) : null,
    // `language` is the stored original language only; spoken/available
    // languages stay in `languages` (audioLanguages). Older records without
    // originalLanguage show no original language rather than claiming the
    // first spoken one.
    language: String(meta.originalLanguage ?? "").trim(),
    audioLanguages: languages,
    countries: listOf(meta.productionCountries),
    regions: listOf(meta.regions ?? meta.region),
    region: listOf(meta.regions ?? meta.region)[0] ?? "",
    industries: listOf(meta.industries ?? meta.industry),
    industry: listOf(meta.industries ?? meta.industry)[0] ?? "",
    director: directors.join(", "),
    directors,
    writers: writerNames(meta.writers),
    actors: listOf(meta.actors),
    characters: listOf(portrayalCredits(meta).map((person) => person?.character)),
    sourceType: adaptationSource(meta),
    adaptedFrom: String(meta.adaptedFrom ?? "").trim(),
    platforms: unique([...listOf(meta.whereToWatch), ...listOf(meta.platforms), ...streaming]),
    availabilityRegions: unique([...listOf(meta.availabilityRegions), ...(providers?.listed === false ||
      !["flatrate","free","ads","rent","buy"].some(k => providers?.[k]?.length) ? [] : listOf(providers.region))]),
    status: libraryStatus(meta.status),
    storedStatus: String(meta.status ?? "").trim(),
    favorite: meta.favorite === true,
    rating: ratingOf(meta),
    ratingLabel: String(meta.ratingLabel ?? "").trim(),
    verdict: "",
    watchCount: 0,
    lastWatched: isoDate(meta.watchedOn),
    addedAt: isoDate(node.createdAt),
    review: String(meta.review ?? ""),
    notes: String(meta.notes ?? ""),
    tmdbId: meta.tmdbId ?? null,
    mediaType: meta.mediaType ?? "",
  };
}

export function buildFormats(nodes, formatState) {
  const state = normalizeFormatState(formatState);
  const titles = (nodes ?? [])
    .filter((node) => node.type === "movie" || node.type === "series")
    .map((node) => titleFromNode(node, state));
  const formats = state.formats.map((format) => ({
    ...format,
    count: titles.filter((title) => title.formats.includes(format.id)).length,
  }));
  return { formats, titles };
}

// All library filter families now have a data source.
export const UNSUPPORTED_FIELDS = [];
