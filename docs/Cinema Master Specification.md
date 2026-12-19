# Absolute Cinema — Master Specification

**Second Brain | v1.0 | 17 December 2026 | Planning baseline**

This is the living product specification for the Cinema module. It consolidates the recovered questionnaire decisions (Q1–59, Q60 paused), subsequent visual prototypes and the latest library discussion. It is not a claim that these features have been implemented. The original questionnaire is not available as a complete verbatim transcript; this is a best-effort reconstruction from the available conversation and project context.

**Decision labels:** REQUIRED = confirmed direction; PROPOSED = implementation suggestion or provisional decision; OPEN = not finalized; FUTURE = planned but outside the immediate build. New decisions should be recorded here rather than silently inferred by a coding agent.

## 1. Product vision and entrance

REQUIRED — A personal cinema library and appreciation space, not a streaming discovery feed or a competitive public ranking platform. Organize what the owner has added; help decide what to watch; preserve personal viewing history; study filmmaking; recognize excellent artistic work. Automation by default, customization by choice. Functionality first, visual refinement later.

REQUIRED — Preserve the approved projector entrance: V2 graphite/titanium projector with ABSOLUTE CINEMA branding, rotating reels, lens beam, dark atmosphere, subtle dust, smooth activation and reversal, existing customization controls. Twelve photographic cards reveal after the projector moves left; use 4 × 3 by default, 6 × 2 as optional. No card numbers or connecting lines. Maintain serif HTML/CSS titles, independently replaceable text-free artwork, CSS bottom gradients and category-specific themes. Clicking a card opens a dedicated page; back returns to the activated entrance. Do not restart the artwork exercise.

| Row | Category | Purpose | Proposed accent |
|---|---|---|---|
| 1 | Formats | Type of picture | #294B70 |
| 1 | Genres | Genres, subgenres, moods | #9E343D |
| 1 | Languages | Original and available languages | #28765D |
| 1 | World Cinema | Country, region, industry | #A67848 |
| 2 | Actors' World | Performers and their work | #792D49 |
| 2 | Directors' World | Direction and filmographies | #607D96 |
| 2 | Writers' World | Story, screenplay, dialogues | #C18A36 |
| 2 | Characters' World | Fictional characters | #7351A0 |
| 3 | Best of Cinema | Automatic artistic recognition | #D4AF37 |
| 3 | The Art of Cinema | Filmmaking study and references | #258D91 |
| 3 | Adaptations | Source material and related works | #94745C |
| 3 | Analytics | Personal viewing insights | #5055A0 |

The twelve categories are approved; hex values are proposed configuration defaults, not a verified extract of prototype assets. Keep them configurable. Music and scores belong in Music, and the cinema Instagram account belongs in Projects. Link them rather than duplicating sections.

## 2. Formats and unified library

REQUIRED — Use a normal, simple responsive grid for Formats now. Default formats: Movies, Web Series, Sitcoms, Miniseries, Documentaries, Documentary Series. Allow custom formats (e.g., Short Films) via Add Format. Support rename, icon selection, reorder, stable IDs, duplicate-name prevention, standalone/episodic classification. Never silently delete associated titles when a format is removed; block deletion of a populated format until a safe explicit reassignment or other approved workflow exists. Custom formats behave like default ones.

REQUIRED — One reusable library component, configured by format. Clicking a format directly opens its collection; do not add an extra status navigation screen. Show every added title by default. Provide search, poster grid/list switching, Add Title, filters, sorting, editing and explicit deletion safeguards. Use familiar controls and restrained visual styling. Provide loading, empty, no-results and error states; maintain useful keyboard/mobile behavior. Presentation and storage must be separable.

| Movie tab | Meaning |
|---|---|
| All Movies | All movie records, regardless of status |
| Watched | Completed movies |
| To Watch | Titles intended for future viewing |
| Favorites | Manual favorites plus automatic Masterpieces |
| Shouldn't Watch | Deliberately skipped titles; not a quality rating |

Unfinished is a separate viewing state, accessible through filtering; its top-level tab placement is not decided. Movies normally use To Watch and Watched/Completed, plus Shouldn't Watch and Unfinished. Do not impose a series-style On Hold or Dropped status on movies. An abandoned movie may be recorded as Worst — Unfinished without forcing a numerical score; count only actual time watched. A Shouldn't Watch title must not be treated as rated or watched. Favorites are independent of viewing status.

REQUIRED — Add Title: search by name, distinguish results by year, format and poster, select correct result, auto-populate supported metadata, choose status and save. Manual creation and editing must work when lookup fails or metadata is missing. Prevent duplicate records for the same external title; allow legitimate distinct works with the same name. Manual overrides survive refresh. Do not make a network service a prerequisite for accessing existing local records.

Metadata: title/original title, synopsis, release date/year, runtime, artwork, genres/subgenres, original and available audio languages, countries/regions/industries, cast/characters, directors, story/screenplay/dialogue credits, composers, editors, cinematographers, producers, related works, external ratings and provider availability where supported. Record source and unknown values distinctly; no invented credits. TMDB is a candidate, not a verified integration. Metadata and availability licensing, credentials, coverage and attribution remain to be checked.

## 3. Search, filters and sorting

REQUIRED — Every library supports filtering across all relevant Cinema dimensions, even though separate category pages also exist. Global search is part of Second Brain; library search is scoped to the selected format. All filters act on the same underlying records and combine with the active status tab. Basic controls remain visible; an advanced panel exposes the full set.

| Filter family | Fields |
|---|---|
| Classification | Genre, subgenre, mood, original language, available audio languages, production country, film industry |
| Release and length | Year, year range, decade, minimum/maximum runtime |
| People and characters | Actor/actress, director, story/screenplay/dialogue writer, fictional character |
| Adaptation | Original, novel, true events, biography, play, comic, remake or other source type |
| Personal evaluation | 75-point rating/range, verdict, excellence in any individual criterion, favorites |
| Viewing history | Never watched, once, rewatched, count, last watched date/year, viewing status |
| Availability and library | Streaming platform, regional availability, date added/range |

REQUIRED — Multi-select with match-any or match-all where meaningful (e.g., Crime AND Thriller vs Crime OR Thriller). Different filter groups combine as constraints. Show active filter chips with individual removal, clear/reset all, live result count, saved named filter combinations, and remembered filter/sort state when returning from details. Random pick from matching To Watch titles, not from the entire database unless explicitly requested. Do not treat unknown metadata as confirmed matches.

Sorting: title A–Z/Z–A, release date newest/oldest, date added newest/oldest, personal rating highest/lowest, runtime shortest/longest, watch count most/least, last watched recent/oldest, external rating highest/lowest. Use stable ordering for ties; handling unrated titles should be explicit. Filters and sorting are independent. Exact default sorting is PROPOSED: recently added.

Example acceptance scenario: select To Watch; Korean; Crime AND Thriller; release year 2010 or later; runtime at most 120 minutes. The result must only contain matching saved movies. Removing language expands the same results without changing other filters. A saved combination can be reapplied later. Returning from a movie page restores filter, sort and view state.

Do not build every advanced filter against fake data as though it were complete. Introduce the reusable filter architecture now, implement fields as their data becomes available, and mark unsupported fields transparently rather than silently returning misleading results.

## 4. Dedicated title detail and personal journal

REQUIRED — Clicking a title opens its own page, not a popup. Watched and unwatched titles use the same page and metadata structure. Keep the header uncluttered; show poster/backdrop, title, original title where different, year, runtime, status, favorite, edit controls and prominent director and writer credits. Link people and classification to their dedicated pages. Director and writing credits must not be buried only in a long crew list.

| Section | Contents |
|---|---|
| Overview | Synopsis, metadata, classification, trailer, availability |
| Cast & Crew | Cast with characters, directors, writing roles, composers, cinematographers, editors, producers, other crew |
| Ratings | Current score/verdict, category breakdown, rating history, dedicated Rate Title action |
| Watch History | Viewing sessions, years/dates, counts, runtime actually watched |
| Journal | Structured prompts plus freeform personal notes, reviews, emotional response, interpretation and viewing context |
| Scenes & Quotes | Favorite scenes, timestamped observations, screenshots/references, memorable dialogue, techniques |
| Related Works | Source material, sequels, prequels, remakes, adaptations, relevant cross-module links |

REQUIRED — Before a title is watched, personal pre-watch notes are allowed; no completed-work rating/review should be forced. Ratings and post-watch evaluation are tied to watched works, not arbitrary metadata. Do not erase pre-watch notes when status changes. Allow manual corrections. Journal is hybrid structured/freeform, not a compulsory form. Save observations about story, acting, cinematography, editing, framing, light, sound, color and emotional impact. Notes should be associated with a title and optionally with a viewing/session or timestamp.

REQUIRED — Cross-links: source books ↔ Literature, composers/scores ↔ Music, creative references ↔ Notes and Projects. Fictional characters have independent profile records linked to portrayals and works. People and titles should link back to one another. Use a single source of truth for all linked views; no duplicate movie records per category.

PROPOSED — The detail page shows the current rating summary, verdict, favorite and watch count near the header. A dedicated rating page opens through Rate Title rather than putting ten sliders directly into the header. Keep initial UI functional rather than designing complex animated hero sections.

FUTURE — An integrated source-independent viewing experience: local or authorized media playback, resume, progress, watch time, scene bookmarks, timestamped notes, episode tracking and rating after completion. Do not integrate unverified/piracy streaming providers into the authenticated app. External player event access and capture capabilities vary. Playback is not required for the initial library.

## 5. Watch history, statuses and episodic content

REQUIRED — Viewing history is distinct from rating history. A rewatch counts even without a new rating; editing or deleting a rating recalculates the score but never deletes the associated viewing. Record actual viewing time, not automatically the full runtime for incomplete sessions. Count completed watch sessions separately from partial time. Support retrospective records by year (e.g., 2021, 2023, 2024, 2025) with multiple viewings in one year. Exact dates are optional; unknown-year handling is OPEN. Never invent a historical date or runtime.

REQUIRED — For episodic formats, use season/episode structure and progress. Support To Watch, Waiting for Show to End, Waiting for New Season, Currently Watching, Completed, On Hold and Dropped; retain a deliberate skip option where applicable (its episodic label is PROPOSED). Replace old Not Found/Downloaded statuses with availability data, not viewing status. Historical Notion statuses require explicit migration mapping; preserve originals if ambiguous.

Track completion and rewatches at episode, season and whole-series level, with individual and bulk actions. One bulk season or series viewing must not double-count the underlying episodes. Partial viewing contributes only actual time. Completed episode counters are distinct from repeated viewings. Do not confuse a new season release with completed historical seasons. Keep season/episode credits and runtime where known.

REQUIRED — Rate completed seasons independently; overall series score is the equal-weight average of rated seasons, not weighted by episode count/runtime. Exclude unrated seasons; update when ratings are edited/deleted. Optional individual episode ratings are independent of season and series scores; do not add extra artist achievement points from episode ratings. Best Episodes is a recognition view using the same core-score qualification as Best of Cinema.

REQUIRED — Where to Watch: selected country (initial India), provider availability by subscription/free/rental/purchase, refresh periodically where feasible. Distinguish no listed availability in the selected region from failed lookup; never assert worldwide unavailability from one country's data. Notify in-app when a watchlisted unavailable title becomes available, subject to later infrastructure feasibility. Upcoming Releases lists personally added upcoming titles and followed seasons, ordered by date, unknown dates separated; not a general discovery feed. Push notification support is FUTURE.

OPEN — Exact unknown-date representation, definition of completion for manual partial sessions, provider refresh frequency, notification infrastructure and handling of special episodes. Preserve historical data without guessing. Scope the first implementation to local/manual history and a reusable model before adding automated playback or network refresh.

## 6. Personal rating and recognition

REQUIRED — Evaluate each work according to its own artistic intentions, not complexity, popularity, celebrity or a public competition. Rate the work on ten criteria; half-point increments permitted. Dedicated editor with category definitions, total and derived verdict. A rating is optional for each viewing. Multiple rated viewings contribute equally to the official average; edit/delete past ratings and recalculate. Unrated viewings do not dilute the average. Keep history intact.

| Core criteria | Max | Supporting criteria | Max |
|---|---:|---|---:|
| Story | 10 | Music & Background Score | 5 |
| Screenplay | 10 | Cinematography | 5 |
| Direction | 10 | Editing | 5 |
| Dialogues | 10 | Visual World & Atmosphere | 5 |
| Acting | 10 | Overall Experience | 5 |
| Core subtotal | 50 | Supporting subtotal | 25 |

Maximum 75. Automatic verdict; no manual override of the numerical verdict. Unfinished is a separate non-numerical exception. Provisional verdict bands from questionnaire: 68–75 Masterpiece; 57–67 Good; 42–56 Watchable; 27–41 Bad; 0–26 Worst. OPEN: precise continuous boundaries for half-point and averaged decimal scores. Proposed interpretation for later approval: [68,75], [57,68), [42,57), [27,42), [0,27). Do not silently finalize these ranges. Keep full precision for qualification; display rounding must not change decisions.

Core score labels agreed: 10 Exceptional; 9 Outstanding; 8 Excellent; 7 Impressive; 6 Competent; 5 Average; 4 Below Average; 3 Poor; 2 Very Poor; 1 Terrible; 0 Complete Failure. Half-point labels and supporting-score rubric remain to be defined; per-criterion helper explanations are proposed.

REQUIRED — Best of Cinema: automatically qualify only when the five core criteria total strictly MORE THAN 45/50 (45 itself does not qualify). Overall verdict and core qualification are different. Individual excellence: strictly more than 9/10 in a core criterion or 4.5/5 in a supporting criterion, regardless of total verdict. Apply same strict core rule to Best Episodes. Recognition updates when relevant ratings change; no manually forced Best of Cinema qualification. Multiple works can qualify in any year. No annual winner, award ceremony or exclusive rank.

Favorites: manually selected favorites plus automatic Masterpieces. OPEN: confirm whether an automatically favorited movie loses that status when downgraded (proposal: yes unless independently manually starred). Track manual and automatic sources separately. A favorite is not necessarily Best of Cinema; a Best of Cinema title need not have the highest overall score.

## 7. People, artistic achievement and characters

REQUIRED — One person identity may hold multiple roles; dedicated profiles for Actors' World, Directors' World and Writers' World. Include biography, portrait, filmography, work contributions, collaborators, personal notes and role-specific achievements. One person working as actor and director has separate role-based recognition but a unified identity. Writers' World has separate story, screenplay and dialogue categories; distinguish available credits from manually verified corrections. Creators/showrunners are distinct from individual episode writing/direction credits. Producers are factual credits only. Composers link to Music; cinematographers/editors remain available as credits and Art of Cinema references rather than separate entrance worlds.

REQUIRED — Judge a person's contributions to works, not the celebrity as a person. Quality and sustained excellence matter; quantity alone does not define greatness. Use weighted averages with sample-size fairness. Each rated standalone work and rated season counts once per relevant role; rewatches update that work's average rather than increasing evaluated-work count. Individual episode ratings do not add achievement points. Explicit contribution assessments can account for a standout or weak contribution relative to overall work; don't impose screen-time restrictions on explicitly assessed performances. Preserve the underlying work/contribution evidence.

REQUIRED — At least five evaluated works for overall achievement tier; 1–4 are Yet to Be Judged. Tiers are automatic, dynamic and recognition-based, not competitive rankings. Multiple people can share a tier; no yearly awards. Q60 was paused: common role-independent tier names vs role-specific names vs numerical-only display is OPEN. Proposed names (not approved): Legendary, Exceptional, Excellent, Good, Average, Below Average, Yet to Be Judged.

APPROVED DESIGN DIRECTION (Q60, documented only; the artist achievement formula is NOT implemented in Stage 6): the foundation is the individual contribution average; added to it are an outstanding performance consistency bonus, an outstanding performance count bonus, an artistic growth bonus, and a cinematic impact bonus for outstanding contributions to masterpieces. Thresholds: legendary 8.5; outstanding contribution 9. Numerical weights are provisional pending further discussion.

OPEN — Exact weighted formula, prior/sample-size adjustment, tier thresholds and role-specific mapping from ratings. Earlier provisional verdict points were 4/3/2/1/0; reconcile them with individual criterion averages and explicit performance adjustments before coding. The Q60 bonuses above are directional only; their numerical weights remain provisional pending further discussion and are not to be hardcoded yet. Do not hardcode arbitrary artist scoring or treat a proposal as final. Distinguish absence of credit, unrated work and rated work with low score.

REQUIRED — Characters' World is a personal curated view of fictional characters admired or studied, rather than an automated celebrity leaderboard. Link character identity to works, portrayals and actors. Keep personal notes, personality, character arc, memorable dialogue and favorites. No automatic character rating formula has been approved. Characters can also be searched from title libraries. Manual favorite characters are independent of movie scores.

## 8. Category views beyond Formats

All views query the same central title and person records. Do not maintain independent copies of the catalog.

| Category | Required direction |
|---|---|
| Genres | Explore genre and subgenre combinations; moods/secondary tags as available; filter shared title library |
| Languages | Explore original languages; separately support available audio languages; multilingual works can appear in more than one relevant view |
| World Cinema | Explore countries, regions, industries and film movements; compare viewing patterns and learn how different countries make cinema; international co-productions appear under relevant countries without duplicate records |
| Actors' World | Performers, characters, filmographies and role achievements |
| Directors' World | Directors, filmographies, direction contributions and achievements |
| Writers' World | Writers, story/screenplay/dialogue recognition and credits |
| Characters' World | Curated characters, arcs, portrayals and notes |
| Best of Cinema | Automatically recognized works, individual criterion excellence, Best Episodes |
| The Art of Cinema | Filmmaking reference library: editing, color grading, lighting, framing, cinematography, sound, scenes and techniques; link to titles and editing/creative projects |
| Adaptations | Source types, relationships, links to books and other works; preserve source provenance |
| Analytics | Titles watched, rewatches, actual viewing hours, rating distributions, year/format/language/country trends, personal patterns |

REQUIRED — Analytics reflects actual personal activity, not external popularity. A title counted in multiple genre/country views must not inflate the global unique-title count or watch hours. Separate distinct works, viewing sessions, completed sessions and actual hours. Never fabricate watch hours from unknown sessions. Year filters support year-only historical records; exclude or separate unknown year appropriately when decided. No annual awards or exclusive winners. External industry awards may be factual metadata, not the owner's recognition system.

REQUIRED — Adaptations link source and resulting works both ways. Avoid duplicating Literature records. Film music remains within Music with cross-links. Film-analysis Instagram work is a Project; creative references can be linked from Cinema rather than duplicated. Manual thematic collections were previously rejected in favor of automatic criterion/genre filters; saved filter combinations are now approved and should remain reusable queries, not copied title lists.

PROPOSED — Each category inherits its accent from centralized theme configuration; use simple functional layouts initially. Design improvements can be done after the shared catalog and relationships work. Exact category layout, country map/industry grouping, film movement taxonomy and cross-module integration details remain later design work.

## 9. Data model and build boundaries

REQUIRED — One canonical title record per distinct work, with stable internal ID and external provider ID when available. Formats, status, metadata and relations are not separate copies of titles. Maintain stable person IDs, credits/roles, character links, source work relationships, seasons and episodes. Metadata refresh may update provider-sourced fields but cannot overwrite explicit user edits or personal data. Never store API secrets in public client assets.

PROPOSED conceptual entities (not a mandate to redesign the existing store): Format, Title, Person, Credit, Character, Portrayal, Season, Episode, ViewingSession, Rating, PersonalNote, SceneReference, AdaptationLink, AvailabilitySnapshot, SavedFilter, CategoryTheme. A central record can own related collections rather than a single giant database document. Define IDs and relationships before integrating with the actual existing storage. Separate derived aggregates from authoritative records; derive or safely recalculate ratings, verdicts, favorites, artist recognition and analytics when source records change.

Existing development foundation must be reused, not bypassed. Preserve data-integrity work and regression protections; no production Firebase access. At the last tracked checkpoint development was 569f8014 and production main frozen at 482b2b3c; these are historical references, not freshly verified branch heads. R03 was accepted closed; M02, H04, M01 and M03 remain pre-deployment tracking requirements unless independently updated. Do not infer production readiness from successful prototype tests.

Reported current prototype files (Codex, not independently inspected): cinema-formats-prototype.html; cinema-formats-demo/catalog.js; cinema-formats-demo/formats.js; cinema-formats-demo/formats.css. Codex reports six defaults, custom creation/rename/icon/reorder, stable IDs, deletion protections, standalone/episodic kinds, local persistence, sample titles and dedicated library navigation. This is isolated prototype work; no live data integration reported. Verify actual local paths and baseline when starting the next task, not by assuming the prototype is the production app.

REQUIRED — Scope/usage policy: functionality first; reuse components, styles and schemas; minimum necessary implementation; one focused verification pass for routine changes; no repeated screenshots or redundant testing. Essential validation and protection remain mandatory. Deep verification for persistence, synchronization, security and possible data loss. Concise reports. No concurrent coding agents modifying same workspace. No commits, pushes, deployments or production Firebase without explicit approval. No delegation without permission. Preserve current approved entrance and earlier prototypes.

## 10. Incremental implementation roadmap

This order is a PROPOSED delivery plan, not authorization to implement every stage at once. Give Codex the relevant slice, not the whole document as an implementation request.

| Stage | Scope / completion target |
|---|---|
| 0 | Entrance artwork and theme baseline; Formats management prototype (reported complete) |
| 1 — NEXT | Reusable library: all titles, status tabs, search, grid/list, sorting and initial working metadata-backed filters; existing format navigation; isolated sample data |
| 2 | Add/Edit Title: simple search, manual fallback, duplicate guards, provider/manual metadata provenance; no live credentials without approval |
| 3 | Dedicated title detail: prominent directors/writers, cast/crew, metadata, status, favorites, notes and links |
| 4 | Viewing sessions, rewatches, historical years, episodic progress, actual-time accounting |
| 5 | Dedicated 75-point rating editor, history, derived scores/verdicts and Best of Cinema; settle decimal boundaries first |
| 6 | Connected people/character pages, genre/language/world views, adaptations and Art of Cinema; settle achievement formula before enabling tiers |
| 7 | Analytics, saved filter extensions, upcoming releases, availability and notification feasibility |
| 8 | Integrate with actual store after safety review; migration, end-to-end checks and deployment gates; later polish and playback |

Stages 1–3 should not depend on resolving artist formulas, notification infrastructure or visual refinements. Advanced filters are a committed feature even if implemented in later slices. Each stage should state what is functional, what is deferred, files touched, and a concise verification result. Do not repeat already completed prototype work.

### Open decisions register

- Q60 artist tier naming; exact achievement formula, thresholds and contribution weighting.
- Continuous verdict boundaries, display precision, supporting and half-point rubric, and exact averaging implementation.
- Automatic favorite downgrade behavior; Unfinished tab placement; episodic Shouldn't Watch label.
- Unknown viewing year/time, partial viewing completion semantics, season specials and legacy mapping.
- Metadata/provider licensing, availability coverage, API architecture and notification scheduling.
- Specific layouts for remaining categories, theme implementation details, cross-module storage/migration and eventual playback.

### Acceptance of this specification

This document records the product direction as of 17 December 2026. The complete question-by-question transcript was not recovered, and this is not a verbatim answer register. Any uncertain detail is deliberately marked proposed/open rather than promoted to confirmed. No source code, repository, Notion page or production data has been changed by preparing it. Update this living specification as decisions are approved.
