import { cinemaRecords as all } from "../cinema/metadata.js";
import { openCinemaNotebook } from "../store.js";
import { go } from "../util.js";
import { mountCharacterWorld } from "../cinema/characters/characters.js";
import { buildPeople } from "../cinema/people.js";

function cinemaTitles() {
  return all().filter((node) => node.type === "movie" || node.type === "series");
}

export function characterWorldData(book=openCinemaNotebook()) {
  return {
    titles: cinemaTitles(),
    profiles: book.characters,
    journals: book.entries.map((j) => ({ id: j.id, titleId: j.titleId, title: j.title || j.quote || j.text || j.kind })),
    references: book.references.map((r) => ({ id: r.id, titleId: r.titleId, title: r.title || r.name || "Art reference" })),
  };
}

export function mountPersonalCharacters(host) {
  const book = openCinemaNotebook();
  const world = mountCharacterWorld(host, {
    ...characterWorldData(book),
    onSave: profile => world.setData({profiles:book.saveCharacter(profile).characters}),
    onDelete: id => world.setData({profiles:book.deleteCharacter(id).characters}),
    onOpenTitle: (id) => {
      if (id != null && cinemaTitles().some((n) => String(n.id) === String(id))) go(`/cinema/title/${encodeURIComponent(id)}`);
    },
    onOpenActor: key => {
      if (buildPeople(cinemaTitles()).some((p) => p.key === key)) go(`/cinema/people/person/${encodeURIComponent(key)}`);
    },
    onOpenJournal: (id) => go(`/cinema/journal?title=${encodeURIComponent(characterWorldData().journals.find((j) => String(j.id) === String(id))?.titleId || "")}`),
    onOpenReference: (id) => {
      const ref = book.references.find((r) => String(r.id) === String(id));
      if (ref) go(`/cinema/art?reference=${encodeURIComponent(ref.id)}`);
    },
  });
  return world;
}
