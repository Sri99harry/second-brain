import { cinemaRecords as all } from "../cinema/metadata.js";
// Glue for Personal Characters (js/cinema/characters/characters.js + model.js),
// mounted inside the existing Characters' World page below the derived cast
// browsing. Profiles are created only by explicit user selection and live in
// the volatile preview overlay (js/cinema/ratings/preview-store.js); cast
// records, character browsing and journal/Art records are never duplicated.
import { go } from "../util.js";
import { mountCharacterWorld } from "../cinema/characters/characters.js";
import { buildPeople } from "../cinema/people.js";
import { getPreviewCharacterProfiles, getPreviewJournalEntries, getPreviewArtState, setPreviewCharacterProfiles } from "../cinema/ratings/preview-store.js";

function cinemaTitles() {
  return all().filter((node) => node.type === "movie" || node.type === "series");
}

export function characterWorldData() {
  return {
    titles: cinemaTitles(),
    profiles: [...getPreviewCharacterProfiles()],
    journals: getPreviewJournalEntries().map((j) => ({ id: j.id, titleId: j.titleId, title: j.title || j.quote || j.text || j.kind })),
    references: (getPreviewArtState().references || []).map((r) => ({ id: r.id, titleId: r.titleId, title: r.title || r.name || "Art reference" })),
  };
}

export function mountPersonalCharacters(host) {
  const world = mountCharacterWorld(host, {
    ...characterWorldData(),
    onSave: (profile) => {
      const current = getPreviewCharacterProfiles();
      const exists = current.some((p) => String(p.id) === String(profile.id));
      setPreviewCharacterProfiles(exists ? current.map((p) => (String(p.id) === String(profile.id) ? profile : p)) : [...current, profile]);
      world.setData({ profiles: [...getPreviewCharacterProfiles()] });
    },
    onDelete: (id) => {
      setPreviewCharacterProfiles(getPreviewCharacterProfiles().filter((p) => String(p.id) !== String(id)));
      world.setData({ profiles: [...getPreviewCharacterProfiles()] });
    },
    onOpenTitle: (id) => {
      if (id != null && cinemaTitles().some((n) => String(n.id) === String(id))) go(`/cinema/title/${encodeURIComponent(id)}`);
    },
    onOpenActor: (tmdbPersonId) => {
      if (tmdbPersonId == null || !Number.isFinite(Number(tmdbPersonId))) return;
      const key = `tmdb:${Number(tmdbPersonId)}`;
      if (buildPeople(cinemaTitles()).some((p) => p.key === key)) go(`/cinema/people/person/${encodeURIComponent(key)}`);
    },
    onOpenJournal: (id) => go(`/cinema/journal?title=${encodeURIComponent(characterWorldData().journals.find((j) => String(j.id) === String(id))?.titleId || "")}`),
    onOpenReference: (id) => {
      const ref = (getPreviewArtState().references || []).find((r) => String(r.id) === String(id));
      if (ref) go(`/cinema/art?reference=${encodeURIComponent(ref.id)}`);
    },
  });
  return world;
}
