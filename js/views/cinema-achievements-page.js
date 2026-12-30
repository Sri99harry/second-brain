import { cinemaRecords as all } from "../cinema/metadata.js";
import {openCinemaNotebook} from "../store.js";
import { go } from "../util.js";
import { mountArtistContributions } from "../cinema/achievements/view.js";
import { ROLES, WRITING, assessmentKey } from "../cinema/achievements/model.js";
import { buildPeople, providerPersonId } from "../cinema/people.js";
import { summarizeTitleRating } from "../cinema/ratings/rating-engine.js";
import {withPreviewOverlay} from "../cinema/ratings/preview-store.js";

export const ACHIEVEMENT_POLICY = {
  id: "evidence-only",
  label: "Evidence summary only — no score, weights or tier yet",
  outstandingThreshold: 9,
  legendaryThreshold: 8.5,
};

export function cinemaTitleNodes() {
  return all().filter((node) => node.type === "movie" || node.type === "series");
}

export function achievementsRatingSummary(title) {
  return summarizeTitleRating(withPreviewOverlay(title));
}

// Season-specific credits are only usable when a record stores verified
// credits for that season. Missing credits stay pending in the component.
export function seasonCreditsFor(title, seasonNumber) {
  const raw = title?.meta?.seasonCredits;
  const list = raw && Array.isArray(raw[String(seasonNumber)]) ? raw[String(seasonNumber)] : [];
  return list
    .filter((c) => c && c.verified!==false && c.episodeNumber==null && providerPersonId(c.tmdbId) && ROLES.includes(c.role))
    .map((c) => ({
      personKey: `tmdb:${Number(c.tmdbId)}`,
      role: c.role,
      contribution: c.role === "writer" ? c.contribution || "other" : "",
    }));
}

function releaseYear(titleId, titlesById, seasonNumber) {
  const meta = titlesById.get(String(titleId))?.meta || {};
  if (seasonNumber!=null) {
    const season=meta.seasonDetails?.find?.(s=>s.seasonNumber===seasonNumber);
    return /^\d{4}-/.test(season?.airDate) ? Number(season.airDate.slice(0,4)) : null;
  }
  const year = Number(meta.year);
  if (Number.isFinite(year) && year > 1800) return year;
  const date = meta.releaseDate ? new Date(meta.releaseDate) : null;
  return date && Number.isFinite(date.getTime()) ? date.getFullYear() : null;
}

// Configurable display hook: factual evidence (career average, outstanding
// contributions, chronology) only. No numerical weights, tiers or ranking.
// The Q60 thresholds (outstanding 9, legendary 8.5) live on the 10-point
// personal-rating scale, so they are applied only to 10-point works; 75-point
// works are reported as raw totals until weights are approved.
export function evaluateContributionEvidence(evidence, policy = ACHIEVEMENT_POLICY, titles = cinemaTitleNodes()) {
  const titlesById = new Map(titles.map((t) => [String(t.id), t]));
  const evaluated = (evidence.works || []).filter((w) => w.rating && Number.isFinite(w.rating.score));
  const scored75 = evaluated.filter((w) => w.rating.scale === "75-point");
  const scored10 = evaluated.filter((w) => w.rating.scale === "10-point");
  const average75 = scored75.length
    ? scored75.reduce((sum, w) => sum + w.rating.score, 0) / scored75.length
    : null;
  const average10 = scored10.length
    ? scored10.reduce((sum, w) => sum + w.rating.score, 0) / scored10.length
    : null;
  const outstanding = scored10.filter((w) => w.rating.score >= policy.outstandingThreshold);
  const outstandingPercent = scored10.length ? Math.round((outstanding.length / scored10.length) * 100) : 0;
  const dated = evaluated
    .map((w) => ({ year: releaseYear(w.titleId, titlesById, w.seasonNumber), score: w.rating.score, scale: w.rating.scale }))
    .filter((w) => w.year != null)
    .sort((a, b) => a.year - b.year);
  let progression = "needs two dated rated works";
  if (dated.length >= 2) {
    const first = dated[0];
    const last = dated[dated.length - 1];
    progression = `${first.year}: ${first.score}/${first.scale.split("-")[0]} → ${last.year}: ${last.score}/${last.scale.split("-")[0]}`;
  }
  const parts = [];
  parts.push(
    average75 != null ? `Career average ${average75.toFixed(1)}/75 over ${scored75.length} evaluated` : "No 75-point evaluated works yet"
  );
  if (average10 != null) parts.push(`Legacy average ${average10.toFixed(1)}/10 over ${scored10.length}`);
  parts.push(
    scored10.length
      ? `Outstanding (≥${policy.outstandingThreshold} on /10): ${outstanding.length} of ${scored10.length} (${outstandingPercent}%)`
      : "No /10 works for the outstanding threshold"
  );
  parts.push(`Chronology ${progression}`);
  return {
    policy: policy.id,
    label: `${parts.join(" · ")} · ${policy.label}`,
    careerAverage: average75,
    legacyAverage: average10,
    outstandingCount: outstanding.length,
    outstandingPercent,
    evaluatedCount: evaluated.length,
    chronology: dated,
    pendingCredits: (evidence.pending || []).length,
  };
}

export function saveArtistPerson(payload,book=openCinemaNotebook()) {
  const key = String(payload?.personKey || "");
  if (!key) throw new Error("No person selected.");
  return book.savePerson(key,payload).people[key];
}

export function saveArtistAssessment(payload,book=openCinemaNotebook()) {
  const personKey = String(payload?.personKey || "");
  const titleId = payload?.titleId;
  const role = payload?.role;
  const contribution = role === "writer" ? payload?.contribution || "other" : "";
  const value = String(payload?.value ?? "").trim();
  if (!personKey || titleId == null) throw new Error("Assessment needs a person and a title.");
  if (!ROLES.includes(role)) throw new Error("Unknown role for this assessment.");
  if (!value) throw new Error("Enter an assessment value.");
  const key = assessmentKey(personKey, titleId, payload?.seasonNumber ?? null, role, contribution);
  if (payload.episodeNumber!=null || (role==="writer" && !WRITING.includes(contribution))) {
    throw Error("Select a valid work or season contribution.");
  }
  const record = {
    key,
    personKey,
    titleId,
    seasonNumber: payload?.seasonNumber ?? null,
    role,
    contribution,
    value,
    note: String(payload?.note ?? "").trim(),
  };
  book.saveAssessment(record);
  return record;
}

export function renderCinemaAchievementsPage(view, route = { segments: [] }, scope = null) {
  const titles = scope?.titles ?? cinemaTitleNodes();
  const people = buildPeople(titles, { includeScoped: false });
  const book = openCinemaNotebook();
  let info = book.people;
  const query = route.query?.get ? route.query : null;
  const requestedPerson = query?.get?.("person") || "";
  const from = query?.get?.("from");
  const profile = ["actors", "directors", "writers", "people"].includes(from) && people.some(p => p.key === requestedPerson)
    ? `${from}/person/${encodeURIComponent(requestedPerson)}` : "actors";

  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="${scope?.href(profile) ?? "#/cinema"}"><span aria-hidden="true">&larr;</span> ${scope ? "Back to people" : "Cinema"}</a>
      <div class="section-head">
        <h2>Artist achievements</h2>
        <span class="count">${people.length} people indexed</span>
      </div>
    </header>
    <div class="cinema-readonly" role="note">Favorites, notes and assessments sync when Cinema cloud sync is enabled. Work averages are shown separately by scale. Final scores and tiers await approval.</div>
    <div id="achievements-host"></div>`;
  const host = view.querySelector("#achievements-host");
  const config = {
    people,
    titles,
    getRating: achievementsRatingSummary,
    getSeasonCredits: seasonCreditsFor,
    assessments: scope?.linked(book.assessments) ?? book.assessments,
    getPersonInfo: (key) => info[key] || { favorite: false, notes: "" },
    onSavePerson: payload => {
      const saved=saveArtistPerson(payload,book);
      info={...info,[payload.personKey]:saved};
    },
    onSaveAssessment: payload => {
      const saved=saveArtistAssessment(payload,book);
      config.assessments=[...config.assessments.filter(a=>a.key!==saved.key),saved];
      component.setData({assessments:config.assessments});
    },
    onOpenTitle: (id) => go(`#/cinema/title/${encodeURIComponent(id)}`),
    scoreContribution: (evidence) => evaluateContributionEvidence(evidence, ACHIEVEMENT_POLICY, titles),
  };
  if (people.some((p) => p.key === String(requestedPerson))) config.personKey = String(requestedPerson);
  const component=mountArtistContributions(host, config);
  return component;
}
