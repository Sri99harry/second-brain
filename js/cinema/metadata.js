// Cinema-only read model. Never pass the projected object to store.save().
import { all, get, isPendingDelete, openCinemaDetails, restorationIntent } from "../store.js";
import { observe, regionalHistory, scheduleHistory } from "./upcoming/model.js";
import { tmdbDetailFull } from "../media.js";
import { applyManualTmdbPick, tmdbCoordinator, TMDB_FIELDS } from "../tmdb-refresh-guard.js";

export const editable = {
  originalTitle:"Original title", overview:"Synopsis", year:"Release year", releaseDate:"Release date",
  runTime:"Runtime", genres:"Genres", subgenres:"Subgenres", moods:"Moods",
  originalLanguage:"Original language", languages:"Audio languages", productionCountries:"Countries",
  regions:"Regions", industries:"Industries", directors:"Directors", actors:"Actors",
  creators:"Creators", cinematographers:"Cinematographers", editors:"Editors",
  producers:"Producers", composers:"Composers", sourceType:"Source type", platforms:"Platforms",
  tagline:"Tagline", productionStatus:"Production status", productionCompanies:"Production companies",
  writers:"Writing credits",
};
export const lists = new Set(["genres","subgenres","moods","languages","productionCountries","regions","industries",
  "directors","actors","creators","cinematographers","editors","producers","composers","platforms","productionCompanies"]);
const fields = new Set([...TMDB_FIELDS,...Object.keys(editable)]);
const empty = v => v == null || (typeof v === "string" && !v.trim()) ||
  (typeof v === "object" && Object.values(v).every(empty));
const same = (a,b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const initial = () => ({version:1, manual:{}, provider:{}, base:{}});
export const kindOf = node => node.type === "series" ? "tv" : "movie";
const writingBuckets = ["story", "screenplay", "dialogue", "other"];
const groupedWriting = value => value && typeof value === "object" && !Array.isArray(value) && !value.name;
export const hasWritingGaps = value => groupedWriting(value) && writingBuckets.some(key => empty(value[key]));

function mergeKnown(previous, incoming) {
  if (empty(incoming)) return previous;
  if (Array.isArray(incoming) || typeof incoming !== "object") return incoming;
  const next = {...previous};
  for (const [key,value] of Object.entries(incoming)) {
    if (!empty(value)) next[key] = mergeKnown(previous?.[key],value);
  }
  return next;
}

// Episode numbers are scoped to their season. Partial API results cannot remove
// locally known episodes or replace a numbered record with a conflicting ID.
function mergeNumbers(previous = [], incoming = [], key = "seasonNumber") {
  const result = new Map(previous.map(row => [row[key],row]));
  for (const row of incoming) {
    const number = row[key];
    if (!Number.isInteger(number) || number < (key === "seasonNumber" ? 0 : 1)) continue;
    const old = result.get(number);
    if (old?.tmdbId && row.tmdbId && old.tmdbId !== row.tmdbId) throw Error("Conflicting TMDB season or episode identity.");
    if (row.tmdbId && [...result.values()].some(r => r.tmdbId === row.tmdbId && r[key] !== number)) {
      throw Error("Conflicting TMDB numbering.");
    }
    const merged = mergeKnown(old,row);
    if (key === "seasonNumber" && (old?.episodes || row.episodes)) {
      merged.episodes = mergeNumbers(old?.episodes,row.episodes,"episodeNumber");
      if (merged.episodeCount != null) merged.episodeCount = Math.max(merged.episodeCount,merged.episodes.length);
    }
    result.set(number,merged);
  }
  return [...result.values()].sort((a,b)=>a[key]-b[key]);
}

export function metadataFor(node, data = initial()) {
  const meta = {...node.meta}, sources = {};
  const compatible = !data.tmdbId || (kindOf(node) === data.mediaType &&
    (!meta.tmdbId || Number(meta.tmdbId) === data.tmdbId));
  for (const key of fields) {
    const original = meta[key];
    const unchanged = same(original,data.base[key]);
    sources[key] = empty(original) ? "Unknown" : "Existing (protected)";
    if (compatible && unchanged && Object.hasOwn(data.provider,key)) {
      if (key === "seasonDetails" && data.preserveSeasons) {
        meta[key] = mergeNumbers(data.provider[key],original);
        sources[key] = "Existing + TMDB";
      } else {
        meta[key] = data.provider[key];
        sources[key] = "TMDB";
      }
    }
    if (Object.hasOwn(data.manual,key) && unchanged) {
      meta[key] = data.manual[key];
      sources[key] = "Manual";
    }
  }
  if (compatible && data.tmdbId) {
    meta.tmdbId = data.tmdbId;
    meta.mediaType = data.mediaType;
  }
  // Rich credits must not conceal a different existing/manual list of names.
  for (const key of ["directors","creators","cinematographers","editors","producers","composers"]) {
    if (Array.isArray(meta.crew?.[key]) && Array.isArray(meta[key]) && sources[key] !== "TMDB") {
      const people = meta.crew[key];
      meta.crew = {...meta.crew,[key]:meta[key].map(name=>people.find(p=>p.name===name) || {name})};
    }
  }
  return {node:{...node,meta}, sources};
}

export function cinemaRecords() {
  return all().map(node => {
    if (!["movie","series"].includes(node.type)) return node;
    const data = openCinemaDetails(node.id).metadata;
    return data ? metadataFor(node,data).node : node;
  });
}

export function existingMatch(nodes, pick, except = null) {
  return nodes.find(n => n.id !== except && ["movie","series"].includes(n.type) &&
    (n.meta?.mediaType || kindOf(n)) === pick.mediaType && Number(n.meta?.tmdbId) === Number(pick.tmdbId));
}

export function providerUpdate(node, data = initial(), detail, fromAdd = false, region = detail.watchProviders?.region, { replaceMissingPoster = false } = {}) {
  if (!Number.isSafeInteger(Number(detail.tmdbId)) || Number(detail.tmdbId)<=0 ||
      detail.mediaType !== kindOf(node) || (node.meta?.mediaType && node.meta.mediaType !== detail.mediaType) ||
      [node.meta?.tmdbId,data.tmdbId].some(id=>id && Number(id)!==Number(detail.tmdbId))) {
    throw Error("This provider identity conflicts with the saved title.");
  }
  if (!TMDB_FIELDS.some(key=>!empty(detail[key])) && !detail.title) {
    throw Error("No usable metadata was returned.");
  }
  const next = structuredClone(data);
  const now = new Date().toISOString();
  next.tmdbId = Number(detail.tmdbId);
  next.mediaType = detail.mediaType;
  next.updated = {...data.updated};
  for (const key of TMDB_FIELDS) {
    const stored = node.meta?.[key];
    let value = detail[key];
    const hasLegacyWriting = key === "writers" && hasWritingGaps(stored) && groupedWriting(value) &&
      !Object.hasOwn(next.manual, key);
    if (hasLegacyWriting) {
      const additions = writingBuckets.filter(bucket => empty(stored[bucket]) && !empty(value[bucket]));
      if (!additions.length) continue;
      value = { ...stored, ...Object.fromEntries(additions.map(bucket => [bucket, value[bucket]])) };
    }
    if (empty(value)) continue;
    if (!Object.hasOwn(next.base,key)) {
      if (!empty(stored) && !(fromAdd && same(stored,value)) && !(replaceMissingPoster && key === "poster") && !hasLegacyWriting) {
        if (key !== "seasonDetails" || !Array.isArray(stored) ||
            !stored.every(row=>Number.isInteger(row?.seasonNumber))) continue;
        next.preserveSeasons = true;
      }
      if (key === "runTime" && node.meta?.runtime || key === "overview" && (node.meta?.synopsis || node.meta?.description)) continue;
      next.base[key] = stored ?? null;
    }
    if (!same(stored,next.base[key])) continue;
    if (key === "tmdbVoteCount" && detail.tmdbRating == null && next.provider.tmdbRating != null) continue;
    if (key === "releaseDate" && node.meta?.year && !Object.hasOwn(data.provider,"year") &&
        Number(value.slice(0,4)) !== Number(node.meta.year)) continue;
    if (key === "seasonDetails") {
      next.provider[key] = mergeNumbers(next.provider[key],value);
      if (next.preserveSeasons) mergeNumbers(next.provider[key],stored);
    }
    else if (key === "watchProviders") next.provider[key] = value;
    else next.provider[key] = mergeKnown(next.provider[key],value);
    next.updated[key] = now;
  }
  const before=metadataFor(node,data).node, after=metadataFor(node,next).node;
  next.schedule=scheduleHistory(before.meta,after.meta,detail,data.schedule,now);
  if(region){
    next.regions={...data.regions};
    const prior=before.meta.watchProviders?.region;
    if(prior && !next.regions[prior])next.regions[prior]=regionalHistory(before,data,prior);
    next.regions[region]=observe(before,data,region,detail.watchProviders,now);
  }
  next.checkedAt = now;
  return next;
}

export function manualUpdate(node, data = initial(), changes, reset = []) {
  const next = structuredClone(data);
  for (const key of reset) delete next.manual[key];
  for (const [key,value] of Object.entries(changes)) {
    if (!Object.hasOwn(editable,key)) throw Error("This field is not editable here.");
    if (!same(node.meta?.[key],next.base[key])) delete next.provider[key];
    next.base[key] = node.meta?.[key] ?? null;
    next.manual[key] = value;
  }
  return next;
}

export async function refreshMetadata(id, pick, region = "IN", load = tmdbDetailFull, {
  signal, missingOnly, enrichment = Boolean(missingOnly), replaceMissingPoster = false,
} = {}) {
  const node = get(id), local = openCinemaDetails(id);
  const check = () => {
    if (existingMatch(cinemaRecords(),pick,id)) throw Error("That TMDB title already exists in Cinema.");
  };
  check();
  let response, failure;
  const result = await applyManualTmdbPick({
    titleId:id, pick, replace:false, getNode:get, isDeleted:isPendingDelete, signal,
    restorationIntent, coordinator:tmdbCoordinator,
    detail:async (request,signal) => {
      try {
        response = await load(request,signal,{region,strictSeasons:Boolean(missingOnly),
          includeEpisodes: !missingOnly || missingOnly.includes("seasonDetails"),
          knownSeasons: missingOnly ? metadataFor(node,local.metadata).node.meta.seasonDetails : undefined});
      } catch(error) {
        // A failed check must pass the same ownership, request and revision
        // guards as a successful one. Never establish a link on failure.
        const linked=metadataFor(node,local.metadata).node.meta.tmdbId;
        if(missingOnly || error?.name==="AbortError" || !linked || Number(linked)!==Number(pick.tmdbId)) throw error;
        failure=error;
        return {mediaType:pick.mediaType,tmdbId:pick.tmdbId};
      }
      if (!response || Number(response.tmdbId)!==Number(pick.tmdbId) || response.mediaType!==pick.mediaType) {
        throw Error("TMDB returned conflicting details.");
      }
      return response;
    },
    commit:() => {
      check();
      if(failure){
        const data=local.metadata ?? initial();
        const title=metadataFor(node,data).node;
        const observation=observe(title,data,region,null,new Date().toISOString(),true);
        const schedule=scheduleHistory(title.meta,title.meta,{},data.schedule,observation.latest.observedAt);
        local.save({metadata:{...data,schedule,regions:{...data.regions,[region]:observation}}});
      } else {
        const detail = missingOnly ? {
          tmdbId: response.tmdbId,
          mediaType: response.mediaType,
          title: response.title,
          ...Object.fromEntries(missingOnly.filter(key => TMDB_FIELDS.includes(key) &&
            !Object.hasOwn(local.metadata?.manual ?? {}, key)).map(key => [key, response[key]])),
        } : response;
        const metadata = providerUpdate(node,local.metadata,detail,false,missingOnly ? null : region,{ replaceMissingPoster });
        if (enrichment) {
          metadata.enrichmentCheckedAt = metadata.checkedAt;
          metadata.enrichmentVersion = 2;
        }
        if (missingOnly?.length === 1 && missingOnly[0] === "poster") {
          metadata.posterCheck = { value: node.meta?.poster ?? null, checkedAt: metadata.checkedAt };
        }
        local.save({metadata});
      }
      return node;
    },
  });
  if (!result.applied) throw Error("Metadata was not saved ("+result.reason+"). Reopen the title and try again.");
  if(failure) throw failure;
  return response;
}
