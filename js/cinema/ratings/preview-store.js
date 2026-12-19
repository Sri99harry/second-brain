// Volatile Stage 2 overlay for rating and viewing-history edits.
// Nothing here touches the node store or sync: edits made in the rating editor
// and viewing-history panel live in this module's memory for the session only
// and reset on reload. Persisting new ratings/viewing data into title records
// (meta.cinemaRating / meta.viewingHistory) is a later integration stage.
const overlays = new Map();

function entry(titleId) {
  const key = String(titleId ?? "");
  if (!overlays.has(key)) overlays.set(key, { ratingData: null, viewingData: null });
  return overlays.get(key);
}

export function previewOverlay(titleId) {
  const key = String(titleId ?? "");
  return overlays.get(key) ?? { ratingData: null, viewingData: null };
}

export function savePreviewRating(titleId, ratingData) {
  entry(titleId).ratingData = ratingData ?? null;
}

export function savePreviewViewing(titleId, viewingData, ratingData) {
  const slot = entry(titleId);
  slot.viewingData = viewingData ?? null;
  if (ratingData !== undefined) slot.ratingData = ratingData ?? null;
}

// Derived node copy carrying the session overlay. The stored node is untouched.
export function withPreviewOverlay(node) {
  const slot = previewOverlay(node.id);
  if (!slot.ratingData && !slot.viewingData) return node;
  const meta = { ...(node.meta || {}) };
  if (slot.ratingData) meta.cinemaRating = slot.ratingData;
  if (slot.viewingData) meta.viewingHistory = slot.viewingData;
  return { ...node, meta };
}

export function hasPreviewOverlay(titleId) {
  const slot = previewOverlay(titleId);
  return Boolean(slot.ratingData || slot.viewingData);
}

// Art of Cinema state (references + custom techniques) lives in the same
// session-only overlay: the Art page reads and writes it through callbacks,
// nothing is saved to title records or synced yet.
let artState = null;

export function getPreviewArtState(initial = {}) {
  if (!artState) {
    artState = {
      techniques: Array.isArray(initial.techniques) ? initial.techniques : null,
      references: Array.isArray(initial.references) ? initial.references : [],
    };
  }
  return artState;
}

export function setPreviewArtState(next) {
  const current = getPreviewArtState();
  artState = {
    techniques: Array.isArray(next.techniques) ? next.techniques : current.techniques,
    references: Array.isArray(next.references) ? next.references : current.references,
  };
  return artState;
}

// Personal Cinema Journal entries live in the same volatile overlay: new and
// edited entries are session-only memory until persistence is approved; the
// node store and sync are never touched by journal writes.
let journalEntries = null;

export function getPreviewJournalEntries() {
  if (!Array.isArray(journalEntries)) journalEntries = [];
  return journalEntries;
}

export function setPreviewJournalEntries(next) {
  journalEntries = Array.isArray(next) ? next : getPreviewJournalEntries();
  return journalEntries;
}

// Cinema Upcoming host state: followed series ids, release dates, season
// details, provider snapshots and delivered notification keys are preview
// session memory until a persistence architecture is approved.
let upcomingState = null;

export function getPreviewUpcomingState() {
  if (!upcomingState) upcomingState = { followedSeriesIds: [], releaseDatesByTitle: {}, seasonDetailsByTitle: {}, snapshots: [], deliveredKeys: [] };
  return upcomingState;
}

export function setPreviewUpcomingState(next) {
  const current = getPreviewUpcomingState();
  upcomingState = {
    followedSeriesIds: Array.isArray(next?.followedSeriesIds) ? next.followedSeriesIds : current.followedSeriesIds,
    releaseDatesByTitle: next?.releaseDatesByTitle && typeof next.releaseDatesByTitle === "object" ? next.releaseDatesByTitle : current.releaseDatesByTitle,
    seasonDetailsByTitle: next?.seasonDetailsByTitle && typeof next.seasonDetailsByTitle === "object" ? next.seasonDetailsByTitle : current.seasonDetailsByTitle,
    snapshots: Array.isArray(next?.snapshots) ? next.snapshots : current.snapshots,
    deliveredKeys: Array.isArray(next?.deliveredKeys) ? next.deliveredKeys : current.deliveredKeys,
  };
  return upcomingState;
}

// Personal Characters: explicit user-created profiles live in the same
// volatile overlay. Favorite flags are part of the profile, never stored on
// cast records.
let characterProfiles = null;

export function getPreviewCharacterProfiles() {
  if (!Array.isArray(characterProfiles)) characterProfiles = [];
  return characterProfiles;
}

export function setPreviewCharacterProfiles(next) {
  characterProfiles = Array.isArray(next) ? next : getPreviewCharacterProfiles();
  return characterProfiles;
}

// Cross-module relationships: typed relationship edits over Cinema titles and
// Literature, Music, Notes and Projects records stay in this volatile session
// overlay. Existing node links are read from the store and never rewritten.
let relationshipOverlay = null;

export function getPreviewRelationships() {
  if (!Array.isArray(relationshipOverlay)) relationshipOverlay = [];
  return relationshipOverlay;
}

export function togglePreviewArtistFavorite(personKey) {
  const info = getPreviewArtistInfo();
  const current = info[personKey] || { favorite: false, notes: "" };
  info[personKey] = { ...current, favorite: !current.favorite };
  setPreviewArtistInfo({ ...info });
  return info[personKey];
}

export function setPreviewRelationships(next) {
  relationshipOverlay = Array.isArray(next) ? next : getPreviewRelationships();
  return relationshipOverlay;
}

// Artist contribution overlay: personal artist info (favorite, notes) keyed by
// person key and individual contribution assessments. Both stay in memory for
// this preview session only; title records are never written.
let artistInfoOverlay = null;
let artistAssessments = null;

export function getPreviewArtistInfo() {
  if (!artistInfoOverlay || typeof artistInfoOverlay !== "object") artistInfoOverlay = {};
  return artistInfoOverlay;
}

export function setPreviewArtistInfo(next) {
  artistInfoOverlay = next && typeof next === "object" && !Array.isArray(next) ? next : getPreviewArtistInfo();
  return artistInfoOverlay;
}

export function getPreviewArtistAssessments() {
  if (!Array.isArray(artistAssessments)) artistAssessments = [];
  return artistAssessments;
}

export function setPreviewArtistAssessments(next) {
  artistAssessments = Array.isArray(next) ? next : getPreviewArtistAssessments();
  return artistAssessments;
}
