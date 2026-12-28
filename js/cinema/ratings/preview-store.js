// Rating and history projections read the account-owned local record.
import {DEFAULT_TECHNIQUES} from "../art/model.js";
import {openCinemaDetails, openCinemaNotebook} from "../../store.js";

export function previewOverlay(titleId) {
  const {ratingData, viewingData, wantToRewatch, relationships} = openCinemaDetails(titleId);
  return {ratingData, viewingData, wantToRewatch, relationships};
}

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
  return Boolean(slot.ratingData || slot.viewingData || slot.wantToRewatch);
}

export function getPreviewArtState() {
  const {references, techniques} = openCinemaNotebook();
  return {references, techniques:[...DEFAULT_TECHNIQUES, ...techniques]};
}

export function getPreviewJournalEntries() {
  return openCinemaNotebook().entries;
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

// Compatibility for the standalone cinema-entrance-preview.html fixture.
// Integrated pages use the owner-bound notebook and never read this sample data.
let characterProfiles = [];
let artistInfoOverlay = {};
let artistAssessments = [];
export function getPreviewCharacterProfiles() { return characterProfiles; }
export function setPreviewCharacterProfiles(next) {
  if (Array.isArray(next)) characterProfiles = next;
  return characterProfiles;
}
export function getPreviewArtistInfo() { return artistInfoOverlay; }
export function setPreviewArtistInfo(next) {
  if (next && typeof next === "object" && !Array.isArray(next)) artistInfoOverlay = next;
  return artistInfoOverlay;
}
export function togglePreviewArtistFavorite(key) {
  const current = artistInfoOverlay[key] || {notes:"",favorite:false};
  artistInfoOverlay[key] = {...current,favorite:!current.favorite};
  return artistInfoOverlay[key];
}
export function getPreviewArtistAssessments() { return artistAssessments; }
export function setPreviewArtistAssessments(next) {
  if (Array.isArray(next)) artistAssessments = next;
  return artistAssessments;
}

// Cross-module relationships: typed relationship edits over Cinema titles and
// Literature, Music, Notes and Projects records stay in this volatile session
// overlay. Existing node links are read from the store and never rewritten.
let relationshipOverlay = null;

export function getPreviewRelationships() {
  if (!Array.isArray(relationshipOverlay)) relationshipOverlay = [];
  return relationshipOverlay;
}

export function setPreviewRelationships(next) {
  relationshipOverlay = Array.isArray(next) ? next : getPreviewRelationships();
  return relationshipOverlay;
}

export function getLocalTitleRelationships(titleId) {
  return openCinemaDetails(titleId).relationships;
}
export function saveLocalTitleRelationships(titleId, relationships) {
  openCinemaDetails(titleId).save({ relationships });
}
