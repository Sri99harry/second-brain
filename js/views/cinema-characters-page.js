import { cinemaRecords as all } from "../cinema/metadata.js";
import { openCinemaNotebook } from "../store.js";
import { go } from "../util.js";
import { mountCharacterWorld } from "../cinema/characters/characters.js";
import { buildPeople } from "../cinema/people.js";
import { mountCinemaCollection } from "../cinema/landing.js";

function cinemaTitles() {
  return all().filter((node) => node.type === "movie" || node.type === "series");
}

export function characterWorldData(book=openCinemaNotebook(), scope = null) {
  return {
    titles: scope?.titles ?? cinemaTitles(),
    profiles: scope?.characters(book) ?? book.characters,
    journals: (scope?.linked(book.entries) ?? book.entries).map((j) => ({ id: j.id, titleId: j.titleId, title: j.title || j.quote || j.text || j.kind })),
    references: (scope?.linked(book.references) ?? book.references).map((r) => ({ id: r.id, titleId: r.titleId, title: r.title || r.name || "Art reference" })),
  };
}

export function mountPersonalCharacters(host, { directory = false, formatScope } = {}) {
  const book = openCinemaNotebook();
  let snapshot = book;
  const data = characterWorldData(book, formatScope);
  const titles = new Map(data.titles.map(title => [String(title.id), title.title]));
  const directoryState = {};
  const canonical = id => snapshot.characters.find(profile => String(profile.id) === String(id));
  function update(next) {
    snapshot = next;
    world.setData(characterWorldData(next, formatScope));
  }
  function save(profile) {
    const original = formatScope && canonical(profile.id);
    if (!original) return update(book.saveCharacter(profile));
    const projected = formatScope.characters(snapshot).find(item => item.id === profile.id);
    if (!projected || original.portrayals.some(credit => credit.missing)) throw Error("A saved portrayal is unavailable. Review the full profile before editing.");
    const hidden = original.portrayals.filter(credit => !formatScope.hasTitle(credit.titleId))
      .map(({ missing, ...credit }) => credit);
    const keep = key => [...new Set([...profile[key], ...(original[key] || []).filter(value => !projected[key].includes(value))])];
    update(book.saveCharacter({
      ...profile, portrayals: [...profile.portrayals, ...hidden],
      portrayalKeys: [...profile.portrayalKeys, ...hidden.map(credit => credit.key)],
      journalIds: keep("journalIds"), referenceIds: keep("referenceIds"),
    }));
  }
  const world = mountCharacterWorld(host, {
    ...data,
    renderDirectory: directory ? (area, items) => mountCinemaCollection(area, {
      label: "Personal character profiles", items, icon: "Star",
      variant: "library", state: directoryState, defaultSort: "Name A–Z",
      empty: "No personal profiles match.",
      describe: profile => ({
        name: (profile.favorite ? "★ " : "") + profile.name,
        profileId: profile.id, artwork: profile.artwork,
        ...(formatScope ? { key: profile.id, href: formatScope.href(`characters-world/profile/${encodeURIComponent(profile.id)}`) } : {}),
        count: `${profile.portrayals.length} ${profile.portrayals.length === 1 ? "portrayal" : "portrayals"}`,
        note: [...new Set(profile.portrayals.map(credit => titles.get(String(credit.titleId)) || "Unknown title"))].join(", "),
      }),
    }) : undefined,
    onSave: save,
    onDelete: id => update(book.deleteCharacter(id)),
    canEdit: formatScope ? profile => !canonical(profile.id)?.portrayals.some(credit => credit.missing) : undefined,
    canDelete: formatScope ? profile => {
      const original = canonical(profile.id);
      return Boolean(original && original.portrayals.length === profile.portrayals.length &&
        (original.journalIds || []).length === profile.journalIds.length &&
        (original.referenceIds || []).length === profile.referenceIds.length);
    } : undefined,
    onBrowse: formatScope ? () => go(formatScope.href("characters-world")) : undefined,
    onOpenTitle: (id) => {
      if (id != null && titles.has(String(id))) go(`/cinema/title/${encodeURIComponent(id)}`);
    },
    onOpenActor: key => {
      if (buildPeople(data.titles).some((p) => p.key === key)) {
        go(formatScope?.href(`actors/person/${encodeURIComponent(key)}`) ?? `/cinema/people/person/${encodeURIComponent(key)}`);
      }
    },
    onOpenJournal: (id) => {
      const journal = characterWorldData(snapshot, formatScope).journals.find(j => String(j.id) === String(id));
      if (!journal && formatScope) return;
      const target = `journal?title=${encodeURIComponent(journal?.titleId || "")}`;
      go(formatScope?.href(target) ?? `/cinema/${target}`);
    },
    onOpenReference: (id) => {
      const ref = characterWorldData(snapshot, formatScope).references.find(r => String(r.id) === String(id));
      if (ref) {
        const target = `art?reference=${encodeURIComponent(ref.id)}`;
        go(formatScope?.href(target) ?? `/cinema/${target}`);
      }
    },
  });
  return world;
}
