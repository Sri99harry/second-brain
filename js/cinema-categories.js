import { portrayalCredits } from "./cinema/characters/model.js";
// Pure derivation for the Genres, Languages and World Cinema pages. Everything
// comes from the stored title records (genres, originalLanguage, spoken
// `languages`, productionCountries and the optional industry/region fields);
// missing metadata is counted as "Not recorded" instead of being guessed.
export const CATEGORY_PALETTES = {
  genres: { name: "Crimson", color: "#9E343D" },
  languages: { name: "Emerald", color: "#28765D" },
  "world-cinema": { name: "Bronze", color: "#A67848" },
  "characters-world": { name: "Violet", color: "#7351A0" },
  adaptations: { name: "Sepia", color: "#94745C" },
};

export const CHARACTER_SECTION = {
  key: "characters",
  label: "Fictional characters",
  note: "Character names stored on titles' cast entries; a title appears once per character and nothing is inferred.",
};

export const ADAPTATION_SCOPES = [
  { key: "source-types", label: "Source types", note: "Source type stored on each title (originals are not adaptations); nothing is inferred." },
  { key: "adapted-from", label: "Adapted from", note: "Adapted-from notes stored on each title, listed exactly as recorded." },
];

export const MISSING_VALUE = "__missing__";

// Curated suggestions for manual film-industry assignment. Being in this list
// never assigns an industry by itself; only stored `meta.industries` counts.
export const FILM_INDUSTRIES = [
  "Hollywood",
  "Bollywood",
  "Tollywood",
  "Kollywood",
  "Mollywood",
  "Sandalwood",
  "Bengali cinema",
  "Marathi cinema",
  "Punjabi cinema",
  "Bhojpuri cinema",
  "Odia cinema",
  "Lollywood",
  "Dhallywood",
  "Sri Lankan cinema",
  "Chinese cinema",
  "Hong Kong cinema",
  "Taiwanese cinema",
  "Japanese cinema",
  "Korean cinema",
  "Thai cinema",
  "Filipino cinema",
  "Indonesian cinema",
  "Vietnamese cinema",
  "Iranian cinema",
  "Turkish cinema",
  "Arab cinema",
  "Israeli cinema",
  "British cinema",
  "French cinema",
  "German cinema",
  "Italian cinema",
  "Spanish cinema",
  "Nordic cinema",
  "Russian cinema",
  "Polish cinema",
  "Nigerian cinema (Nollywood)",
  "Ghanaian cinema",
  "South African cinema",
  "Egyptian cinema",
  "Mexican cinema",
  "Brazilian cinema",
  "Argentine cinema",
  "Latin American cinema",
  "American independent cinema",
  "Canadian cinema",
  "Australian cinema",
  "New Zealand cinema",
];

export const LANGUAGE_SCOPES = [
  {
    key: "languages",
    label: "Languages",
    note: "Original languages and spoken/available languages combined; each language is listed once and a title appears once per language.",
  },
];

export const WORLD_SCOPES = [
  { key: "countries", label: "Production countries", note: "Countries listed by TMDB as production countries." },
  { key: "regions", label: "Regions", note: "Only titles that store a region field are counted here; none are inferred." },
  {
    key: "industries",
    label: "Film industries",
    note: "Film industries assigned by hand on each title (a title can belong to several); never inferred from country or language.",
  },
];

function listOf(value) {
  return [value ?? []]
    .flat()
    .map((item) => String(item ?? "").trim())
    .filter(Boolean);
}

function shelfOf(nodes) {
  return (nodes ?? []).filter((node) => node?.type === "movie" || node?.type === "series");
}

export function categorySlug(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function uniqueValues(values) {
  const seen = new Set();
  const out = [];
  for (const raw of values) {
    const value = String(raw ?? "").trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function cardsFrom(nodes, read, { includeMissing = false } = {}) {
  const counts = new Map();
  let missing = 0;
  for (const node of shelfOf(nodes)) {
    const values = uniqueValues(read(node));
    if (!values.length) {
      missing += 1;
      continue;
    }
    for (const value of values) {
      const key = value.toLowerCase();
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { name: value, count: 1 });
    }
  }
  const cards = [...counts.values()]
    .map(({ name, count }) => ({ name, value: name, slug: categorySlug(name), count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  if (includeMissing && missing > 0) {
    cards.push({ name: "Not recorded", value: MISSING_VALUE, slug: "not-recorded", count: missing, missing: true });
  }
  return cards;
}

function nodeGenres(node) {
  return listOf(node?.meta?.genres);
}
function nodeOriginalLanguage(node) {
  return listOf(node?.meta?.originalLanguage);
}
function nodeSpokenLanguages(node) {
  return listOf(node?.meta?.languages);
}
function nodeCountries(node) {
  return listOf(node?.meta?.productionCountries);
}
function nodeRegions(node) {
  return listOf(node?.meta?.regions ?? node?.meta?.region);
}
function nodeIndustries(node) {
  return listOf(node?.meta?.industries ?? node?.meta?.industry);
}

export function genreCards(nodes) {
  return cardsFrom(nodes, nodeGenres);
}

function nodeLanguages(node) {
  return [...nodeOriginalLanguage(node), ...nodeSpokenLanguages(node)];
}

// One unified list: a language counts once per title even when it is both the
// original language and a spoken one.
export function languageCards(nodes) {
  return cardsFrom(nodes, nodeLanguages, { includeMissing: true });
}

export function worldCards(nodes) {
  return {
    countries: cardsFrom(nodes, nodeCountries, { includeMissing: true }),
    regions: cardsFrom(nodes, nodeRegions),
    industries: cardsFrom(nodes, nodeIndustries),
  };
}

function nodeCharacters(node) {
  const cast = portrayalCredits(node.meta);
  return listOf(cast.map((person) => person?.character));
}

export function characterCards(nodes) {
  return cardsFrom(nodes, nodeCharacters);
}

export function adaptationSource(meta) {
  const saved = String(meta?.sourceType ?? "").trim();
  if (saved) return saved;
  const jobs = new Set((Array.isArray(meta?.crewCredits) ? meta.crewCredits : []).map(c => c?.job));
  if (jobs.has("Original Novel") || jobs.has("Novel")) return "Novel";
  if (jobs.has("Book")) return "Book";
  return jobs.has("Adaptation") ? "Adaptation (credited)" : "";
}

function nodeSourceType(node) {
  const value = adaptationSource(node.meta);
  return value && value.toLowerCase() !== "original" ? [value] : [];
}

function nodeAdaptedFrom(node) {
  return listOf(String(node.meta?.adaptedFrom ?? "").trim());
}

export function adaptationCards(nodes) {
  return {
    "source-types": cardsFrom(nodes, nodeSourceType),
    "adapted-from": cardsFrom(nodes, nodeAdaptedFrom),
  };
}

const SCOPED_KINDS = new Set(["world-cinema", "adaptations"]);

export function categorySections(nodes, kind) {
  if (kind === "genres") {
    return [
      {
        key: "genres",
        label: "Genres",
        note: "Genres stored on titles; a title appears under each of its genres.",
        cards: genreCards(nodes),
      },
    ];
  }
  if (kind === "languages") {
    return [{ ...LANGUAGE_SCOPES[0], cards: languageCards(nodes) }];
  }
  if (kind === "world-cinema") {
    const cards = worldCards(nodes);
    return WORLD_SCOPES.map((scope) => ({ ...scope, cards: cards[scope.key] }));
  }
  if (kind === "characters-world") {
    return [{ ...CHARACTER_SECTION, cards: characterCards(nodes) }];
  }
  if (kind === "adaptations") {
    const cards = adaptationCards(nodes);
    return ADAPTATION_SCOPES.map((scope) => ({ ...scope, cards: cards[scope.key] }));
  }
  return [];
}

export function findCategoryCard(nodes, kind, scope, slug) {
  const sections = categorySections(nodes, kind);
  const section = SCOPED_KINDS.has(kind) ? sections.find((entry) => entry.key === scope) : sections[0];
  if (!section) return null;
  const card = section.cards.find((entry) => entry.slug === slug);
  if (!card) return null;
  return {
    kind,
    scope: SCOPED_KINDS.has(kind) ? scope : null,
    sectionKey: section.key,
    sectionLabel: section.label,
    card,
  };
}

export function categoryHref(kind, scope, slug) {
  if (SCOPED_KINDS.has(kind)) return `#/cinema/${kind}/${scope}/${slug}`;
  return `#/cinema/${kind}/${slug}`;
}

function valuesFor(title, kind, scope) {
  if (kind === "genres") return listOf(title.genres);
  if (kind === "languages") {
    if (scope === "original") return listOf(title.language);
    if (scope === "spoken") return listOf(title.audioLanguages);
    return uniqueValues([...listOf(title.language), ...listOf(title.audioLanguages)]);
  }
  if (kind === "world-cinema") {
    if (scope === "countries") return listOf(title.countries);
    if (scope === "regions") return listOf(title.regions ?? title.region);
    if (scope === "industries") return uniqueValues([...listOf(title.industries), ...listOf(title.industry)]);
  }
  if (kind === "characters-world") return listOf(title.characters);
  if (kind === "adaptations") {
    if (scope === "source-types") {
      const value = String(title.sourceType ?? "").trim();
      return value && value.toLowerCase() !== "original" ? [value] : [];
    }
    if (scope === "adapted-from") return listOf(title.adaptedFrom);
  }
  return [];
}

// Matching against a normalized library title (extra fields such as regions and
// industries are kept by the library's normalizeTitle). Compared
// case-insensitively so the card count and the filtered results always agree.
export function matchesCategoryTitle(title, category) {
  if (!title || !category) return false;
  const values = valuesFor(title, category.kind, category.scope);
  if (category.value === MISSING_VALUE) return values.length === 0;
  const wanted = String(category.value ?? "").trim().toLowerCase();
  return values.some((value) => value.toLowerCase() === wanted);
}

export function libraryDescriptor(kind, scope, card) {
  const id = SCOPED_KINDS.has(kind) ? `cat:${kind}:${scope}:${card.value}` : `cat:${kind}:${card.value}`;
  return {
    id,
    name: card.name,
    episodic: false,
    category: { kind, scope: SCOPED_KINDS.has(kind) ? scope : null, value: card.value },
  };
}
