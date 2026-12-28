// Pure rubric constants, provisional labels, and configurable verdict bands
// for Second Brain — Absolute Cinema (75-point rating system).
//
// NOTE: Items marked `provisional: true` reflect open/provisional rubric
// details from docs/Cinema Master Specification.md and are kept explicit
// and configurable so they can be updated without changing calculation logic.

export const CORE_CRITERIA = Object.freeze([
  {
    id: "story",
    label: "Story",
    group: "core",
    max: 10,
    step: 0.5,
    excellenceThreshold: 9,
    definition: "Premise, originality, thematic substance, and emotional/intellectual arc.",
    definitionProvisional: true,
  },
  {
    id: "screenplay",
    label: "Screenplay",
    group: "core",
    max: 10,
    step: 0.5,
    excellenceThreshold: 9,
    definition: "Structure, pacing, scene construction, setup/payoff, and dramatic momentum.",
    definitionProvisional: true,
  },
  {
    id: "direction",
    label: "Direction",
    group: "core",
    max: 10,
    step: 0.5,
    excellenceThreshold: 9,
    definition: "Cohesive artistic vision, staging, tone control, and orchestration of departments.",
    definitionProvisional: true,
  },
  {
    id: "dialogues",
    label: "Dialogues",
    group: "core",
    max: 10,
    step: 0.5,
    excellenceThreshold: 9,
    definition: "Voice, subtext, rhythm, clarity, and memorability of spoken lines.",
    definitionProvisional: true,
  },
  {
    id: "acting",
    label: "Acting",
    group: "core",
    max: 10,
    step: 0.5,
    excellenceThreshold: 9,
    definition: "Credibility, depth, nuance, and emotional truth of performances.",
    definitionProvisional: true,
  },
]);

export const SUPPORTING_CRITERIA = Object.freeze([
  {
    id: "music",
    label: "Music & Background Score",
    group: "supporting",
    max: 5,
    step: 0.5,
    excellenceThreshold: 4.5,
    definition: "Score, soundscape, musical cues, and how music serves mood and rhythm.",
    definitionProvisional: true,
  },
  {
    id: "cinematography",
    label: "Cinematography",
    group: "supporting",
    max: 5,
    step: 0.5,
    excellenceThreshold: 4.5,
    definition: "Framing, composition, camera movement, lighting, and visual storytelling.",
    definitionProvisional: true,
  },
  {
    id: "editing",
    label: "Editing",
    group: "supporting",
    max: 5,
    step: 0.5,
    excellenceThreshold: 4.5,
    definition: "Rhythm, cuts, continuity, transitions, and temporal control.",
    definitionProvisional: true,
  },
  {
    id: "visualWorld",
    label: "Visual World & Atmosphere",
    group: "supporting",
    max: 5,
    step: 0.5,
    excellenceThreshold: 4.5,
    definition: "Production design, costume, color, texture, and immersion of the world.",
    definitionProvisional: true,
  },
  {
    id: "overallExperience",
    label: "Overall Experience",
    group: "supporting",
    max: 5,
    step: 0.5,
    excellenceThreshold: 4.5,
    definition: "Resonance, lasting impression, and how the whole work comes together.",
    definitionProvisional: true,
  },
]);

export const ALL_CRITERIA = Object.freeze([...CORE_CRITERIA, ...SUPPORTING_CRITERIA]);

export const CRITERIA_MAP = Object.freeze(
  Object.fromEntries(ALL_CRITERIA.map((criterion) => [criterion.id, criterion])),
);

export const CORE_MAX = 50;
export const SUPPORTING_MAX = 25;
export const TOTAL_MAX = 75;

// Strict qualification thresholds from Cinema Master Specification §6.
export const BEST_OF_CINEMA_CORE_THRESHOLD = 45;
export const CORE_EXCELLENCE_THRESHOLD = 9;
export const SUPPORTING_EXCELLENCE_THRESHOLD = 4.5;

export const UNFINISHED_VERDICT = "Worst — Unfinished";

// Agreed integer core labels (Cinema Master Specification §6).
export const CORE_SCORE_LABELS = Object.freeze({
  10: "Exceptional",
  9: "Outstanding",
  8: "Excellent",
  7: "Impressive",
  6: "Competent",
  5: "Average",
  4: "Below Average",
  3: "Poor",
  2: "Very Poor",
  1: "Terrible",
  0: "Complete Failure",
});

// Provisional half-point labels for core 0–10 criteria (pending approval).
export const PROVISIONAL_CORE_HALF_LABELS = Object.freeze({
  9.5: "Near-Exceptional",
  8.5: "Outstanding–Excellent",
  7.5: "Very Impressive",
  6.5: "Above Competent",
  5.5: "Slightly Above Average",
  4.5: "Mixed / Borderline",
  3.5: "Weak",
  2.5: "Flawed",
  1.5: "Dismal",
  0.5: "Near-Failure",
});

// Provisional supporting 0–5 labels (pending approval).
export const PROVISIONAL_SUPPORTING_LABELS = Object.freeze({
  5: "Exceptional",
  4.5: "Outstanding",
  4: "Excellent",
  3.5: "Very Good",
  3: "Competent",
  2.5: "Average",
  2: "Below Average",
  1.5: "Weak",
  1: "Poor",
  0.5: "Very Poor",
  0: "Complete Failure",
});

// Configurable continuous verdict bands (provisional intervals accepted for
// working implementation: [68,75], [57,68), [42,57), [27,42), [0,27)).
export const DEFAULT_VERDICT_BANDS = Object.freeze([
  { id: "masterpiece", label: "Masterpiece", min: 68, max: 75, minInclusive: true, maxInclusive: true },
  { id: "good", label: "Good", min: 57, max: 68, minInclusive: true, maxInclusive: false },
  { id: "watchable", label: "Watchable", min: 42, max: 57, minInclusive: true, maxInclusive: false },
  { id: "bad", label: "Bad", min: 27, max: 42, minInclusive: true, maxInclusive: false },
  { id: "worst", label: "Worst", min: 0, max: 27, minInclusive: true, maxInclusive: false },
]);

/**
 * Returns the descriptive label for a single criterion score and whether that
 * label is still provisional under the Master Specification.
 */
export function getCriterionScoreLabel(criterionId, score) {
  const criterion = CRITERIA_MAP[criterionId];
  const numeric = Number(score);
  if (!criterion || !Number.isFinite(numeric)) {
    return { label: "", provisional: false };
  }
  if (criterion.group === "core") {
    if (Number.isInteger(numeric) && CORE_SCORE_LABELS[numeric] !== undefined) {
      return { label: CORE_SCORE_LABELS[numeric], provisional: false };
    }
    const halfLabel = PROVISIONAL_CORE_HALF_LABELS[numeric];
    return { label: halfLabel ?? "", provisional: Boolean(halfLabel) };
  }
  const supLabel = PROVISIONAL_SUPPORTING_LABELS[numeric];
  return { label: supLabel ?? "", provisional: Boolean(supLabel) };
}
