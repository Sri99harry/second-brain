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

export function getLocalTitleRelationships(titleId) {
  return openCinemaDetails(titleId).relationships;
}
export function saveLocalTitleRelationships(titleId, relationships) {
  openCinemaDetails(titleId).save({ relationships });
}
