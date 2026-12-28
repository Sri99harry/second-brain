import { get, openCinemaDetails, saveDetailed } from "../store.js";
import { seasonNeedsEpisodes, tmdbEpisodeDetails } from "../media.js";
import { manualUpdate, metadataFor, providerUpdate, refreshMetadata } from "./metadata.js";

export const episodesPending = seasons => (Array.isArray(seasons) ? seasons : []).filter(seasonNeedsEpisodes);

const activeEpisodes = new Map();
export function finishCinemaEpisodes(id) {
  const existing = activeEpisodes.get(id);
  if (existing) return existing;
  const node = get(id);
  if (!node || node.type !== "series") return Promise.resolve();
  const { meta } = metadataFor(node, openCinemaDetails(id).metadata).node;
  const seasons = episodesPending(meta.seasonDetails);
  if (!meta.tmdbId || !seasons.length) return Promise.resolve();
  const pick = { tmdbId: Number(meta.tmdbId), mediaType: "tv" };
  const signal = AbortSignal.timeout(45000);
  const work = refreshMetadata(id, pick, "IN", async (_, guard) => {
    const seasonDetails = await tmdbEpisodeDetails(pick.tmdbId, seasons, guard, { strict: true });
    return { ...pick, title: node.title, seasonDetails };
  }, { signal, missingOnly: ["seasonDetails"], enrichment: false }).finally(() => activeEpisodes.delete(id));
  activeEpisodes.set(id, work);
  return work;
}

export function pendingCinemaEpisodes(id) { return activeEpisodes.get(id); }

export function possibleCinemaMatches(records, details) {
  const name = details.title.trim().toLowerCase();
  return records.filter(node => node.type === details.type && !node.meta?.tmdbId &&
    node.title.trim().toLowerCase() === name &&
    (!node.meta?.year || !details.year || Number(node.meta.year) === Number(details.year)));
}

export function saveNewCinemaTitle(input, { details, year, draftId } = {}) {
  const result = saveDetailed(input, { draftId });
  if (!result.node || !result.ok) return result;
  let sourceWarning = "";
  try {
    if (details || year) {
      const metadata = details
        ? providerUpdate(result.node, undefined, details, true)
        : manualUpdate(result.node, undefined, { year });
      openCinemaDetails(result.node.id).save({ metadata });
    }
  } catch {
    sourceWarning = details
      ? "Title saved. Source tracking failed. Existing fields remain protected."
      : "Title saved. The existing year remains protected.";
  }
  if (details?.mediaType === "tv" && episodesPending(details.seasonDetails).length) {
    // This is optional provider work. The canonical save above is already complete.
    try { finishCinemaEpisodes(result.node.id).catch(() => {}); } catch { /* Retry from title details. */ }
  }
  return { ...result, sourceWarning };
}
