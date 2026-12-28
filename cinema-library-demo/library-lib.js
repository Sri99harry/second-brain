'use strict';
// Pure title-library logic for Absolute Cinema: central title records, status
// tabs, filters (basic + advanced), active chips, sorting, random pick, saved
// combinations and remembered preferences. Presentation and storage live
// elsewhere; this file must stay DOM-free so node --test can exercise it.
(function () {
  const STORE_KEY = 'absolute-cinema.library.v1'

  const STATUSES = [
    { id: 'to-watch', label: 'To Watch' },
    { id: 'watched', label: 'Watched' },
    { id: 'unfinished', label: 'Unfinished' },
    { id: 'shouldnt-watch', label: "Shouldn't Watch" }
  ]
  const SOURCE_TYPES = ['original', 'novel', 'true events', 'biography', 'play', 'comic', 'remake', 'other']
  const VERDICTS = ['Masterpiece', 'Good', 'Watchable', 'Bad', 'Worst', 'Worst — Unfinished']
  const WATCH_HISTORY = [
    { id: 'never', label: 'Never watched' },
    { id: 'once', label: 'Watched once' },
    { id: 'rewatched', label: 'Rewatched (2+)' }
  ]

  const GROUPS = {
    genre: { label: 'Genre', get: t => t.genres, basic: true },
    subgenre: { label: 'Subgenre', get: t => t.subgenres },
    mood: { label: 'Mood', get: t => t.moods },
    language: { label: 'Original language', get: t => t.language ? [t.language] : [], basic: true },
    audioLanguage: { label: 'Audio language', get: t => t.audioLanguages },
    country: { label: 'Production country', get: t => t.countries },
    industry: { label: 'Film industry', get: t => {
      const seen = new Set(), out = []
      for (const value of [...(Array.isArray(t.industries) ? t.industries : []), t.industry]) {
        const key = norm(value)
        if (key && !seen.has(key)) { seen.add(key); out.push(value) }
      }
      return out
    } },
    director: { label: 'Director', get: t => t.director ? [t.director] : [] },
    writer: { label: 'Writer', get: t => t.writers },
    actor: { label: 'Actor / actress', get: t => t.actors },
    character: { label: 'Fictional character', get: t => t.characters },
    sourceType: { label: 'Source type', get: t => t.sourceType ? [t.sourceType] : [] },
    watchedYear: { label: 'Last watched year', get: t => t.lastWatchedYear ? [String(t.lastWatchedYear)] : [] },
    availability: { label: 'Availability region', get: t => t.availabilityRegions || [] },
    excellence: { label: 'Criterion excellence', get: t => t.excellence || [] },
    platform: { label: 'Streaming platform', get: t => t.platforms },
    verdict: { label: 'Verdict', get: t => t.verdict ? [t.verdict] : [] },
    status: { label: 'Viewing status', get: t => t.status ? [t.status] : [] }
  }
  const GROUP_KEYS = Object.keys(GROUPS)

  // Specification fields with no data owner yet, surfaced as disabled controls
  // instead of silently misleading results.
  const UNSUPPORTED = [
    { id: 'excellence', label: 'Excellence in an individual criterion', reason: 'Not yet available — needs the rating module.' }
  ]

  const SORTS = [
    { id: 'added-desc', label: 'Recently added', field: 'addedAt', dir: -1 },
    { id: 'added-asc', label: 'Date added (oldest)', field: 'addedAt', dir: 1 },
    { id: 'title-asc', label: 'Title A–Z', field: 'name', dir: 1 },
    { id: 'title-desc', label: 'Title Z–A', field: 'name', dir: -1 },
    { id: 'year-desc', label: 'Release newest', field: 'year', dir: -1 },
    { id: 'year-asc', label: 'Release oldest', field: 'year', dir: 1 },
    { id: 'score75-desc', label: 'Advanced rating highest /75', field: 'score75', dir: -1 },
    { id: 'score75-asc', label: 'Advanced rating lowest /75', field: 'score75', dir: 1 },
    { id: 'rating-desc', label: 'Personal rating highest', field: 'rating', dir: -1 },
    { id: 'rating-asc', label: 'Personal rating lowest', field: 'rating', dir: 1 },
    { id: 'runtime-asc', label: 'Runtime shortest', field: 'runtime', dir: 1 },
    { id: 'runtime-desc', label: 'Runtime longest', field: 'runtime', dir: -1 },
    { id: 'watchcount-desc', label: 'Watch count most', field: 'watchCount', dir: -1 },
    { id: 'watchcount-asc', label: 'Watch count least', field: 'watchCount', dir: 1 },
    { id: 'lastwatched-desc', label: 'Last watched most recent', field: 'lastWatched', dir: -1 },
    { id: 'lastwatched-asc', label: 'Last watched oldest', field: 'lastWatched', dir: 1 },
    { id: 'external-desc', label: 'External rating highest', field: 'externalRating', dir: -1 },
    { id: 'external-asc', label: 'External rating lowest', field: 'externalRating', dir: 1 }
  ]

  const ARRAY_FIELDS = ['genres', 'subgenres', 'moods', 'audioLanguages', 'countries', 'industries', 'writers', 'actors', 'characters', 'platforms']

  const norm = v => String(v == null ? '' : v).normalize('NFKC').toLowerCase().trim()
  const list = v => Array.isArray(v)
    ? v.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim())
    : typeof v === 'string' && v.trim() ? [v.trim()] : []
  const text = v => typeof v === 'string' ? v.trim() : ''
  const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null
  const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null
  const clone = v => JSON.parse(JSON.stringify(v))

  function normalizeTitle(raw) {
    raw = raw && typeof raw === 'object' ? raw : {}
    const out = Object.assign({}, raw)
    for (const f of ARRAY_FIELDS) out[f] = list(raw[f])
    out.id = text(raw.id)
    out.formatId = text(raw.formatId)
    out.name = text(raw.name)
    out.originalName = text(raw.originalName)
    out.year = num(raw.year)
    out.runtime = num(raw.runtime)
    out.language = text(raw.language)
    out.industry = text(raw.industry)
    out.director = text(raw.director)
    out.sourceType = text(raw.sourceType)
    out.status = STATUSES.some(s => s.id === raw.status) ? raw.status : raw.status === 'unknown' ? 'unknown' : 'to-watch'
    out.favorite = raw.favorite === true
    out.score75 = num(raw.score75)
    out.rating = num(raw.rating)
    out.verdict = text(raw.verdict)
    out.watchCount = Number.isInteger(raw.watchCount) && raw.watchCount >= 0 ? raw.watchCount : raw.watchCount === null ? null : 0
    out.lastWatched = date(raw.lastWatched)
    out.addedAt = date(raw.addedAt)
    out.externalRating = num(raw.externalRating)
    out.region = text(raw.region)
    return out
  }

  // Exactly one central record per title ID; format libraries are views over it.
  function normalizeData(data) {
    data = data && typeof data === 'object' ? data : {}
    const formats = Array.isArray(data.formats) ? data.formats.filter(f => f && text(f.id)) : []
    const seen = new Set()
    const titles = []
    for (const raw of Array.isArray(data.titles) ? data.titles : []) {
      const t = normalizeTitle(raw)
      if (!t.id || !t.name || seen.has(t.id)) continue
      seen.add(t.id)
      titles.push(t)
    }
    return Object.assign({}, data, { formats, titles })
  }

  function defaultGroup() { return { values: [], mode: 'any' } }

  function defaultFilters() {
    const groups = {}
    for (const k of GROUP_KEYS) groups[k] = defaultGroup()
    return {
      q: '', tab: 'all', view: 'grid', sort: 'added-desc', groups,
      yearFrom: null, yearTo: null, decade: null,
      runtimeMin: null, runtimeMax: null,
      ratingMin: null, ratingMax: null, score75Min: null, score75Max: null,
      favorite: false,
      wantToRewatch: false,
      watchHistory: null, watchCountMin: null, watchCountMax: null,
      lastWatchedFrom: null, lastWatchedTo: null,
      addedFrom: null, addedTo: null,
      includeAllStatuses: false
    }
  }

  function toNumOrNull(v) {
    if (v === '' || v == null) return null
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  function toDateOrNull(v) {
    const s = typeof v === 'string' ? v.trim() : ''
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
  }

  function normalizeFilters(raw) {
    const base = defaultFilters()
    if (!raw || typeof raw !== 'object') return base
    base.q = typeof raw.q === 'string' ? raw.q : ''
    if (['all', 'watched', 'to-watch', 'favorites', 'shouldnt-watch'].includes(raw.tab)) base.tab = raw.tab
    if (['grid', 'list'].includes(raw.view)) base.view = raw.view
    if (SORTS.some(s => s.id === raw.sort)) base.sort = raw.sort
    if (raw.groups && typeof raw.groups === 'object') {
      for (const k of GROUP_KEYS) {
        const g = raw.groups[k]
        if (g && typeof g === 'object') {
          base.groups[k] = {
            values: [...new Set(list(g.values))],
            mode: g.mode === 'all' ? 'all' : 'any'
          }
        }
      }
    }
    for (const k of ['yearFrom', 'yearTo', 'decade', 'runtimeMin', 'runtimeMax', 'ratingMin', 'ratingMax', 'score75Min', 'score75Max', 'watchCountMin', 'watchCountMax']) {
      base[k] = toNumOrNull(raw[k])
    }
    for (const k of ['lastWatchedFrom', 'lastWatchedTo', 'addedFrom', 'addedTo']) base[k] = toDateOrNull(raw[k])
    base.favorite = raw.favorite === true
    base.wantToRewatch = raw.wantToRewatch === true
    base.includeAllStatuses = raw.includeAllStatuses === true
    base.watchHistory = WATCH_HISTORY.some(w => w.id === raw.watchHistory) ? raw.watchHistory : null
    return base
  }

  function tabsFor(format) {
    const name = format && format.name ? format.name : 'Titles'
    return [
      { id: 'all', label: name === 'Movies' ? 'All Movies' : 'All ' + name },
      { id: 'watched', label: 'Watched' },
      { id: 'to-watch', label: 'To Watch' },
      { id: 'favorites', label: 'Favorites' },
      { id: 'shouldnt-watch', label: "Shouldn't Watch" }
    ]
  }

  function matchesTab(t, tab) {
    if (tab === 'watched') return t.status === 'watched'
    if (tab === 'to-watch') return t.status === 'to-watch'
    if (tab === 'shouldnt-watch') return t.status === 'shouldnt-watch'
    if (tab === 'favorites') return t.favorite === true
    return true
  }

  function searchText(t) {
    return [
      t.name, t.originalName, t.year, t.director, ...t.writers, ...t.actors, ...t.characters, ...t.genres,
      ...t.subgenres, ...t.moods, t.language, ...t.audioLanguages, ...t.countries, t.industry, ...t.industries,
      t.sourceType, t.adaptedFrom, t.verdict, ...t.platforms
    ].filter(v => v != null && v !== '').join(' ').toLowerCase()
  }

  function inRange(v, min, max) {
    if (min == null && max == null) return true
    if (v == null) return false
    if (min != null && v < min) return false
    if (max != null && v > max) return false
    return true
  }

  function groupMatches(t, key, group) {
    if (!group || !group.values.length) return true
    const have = new Set((GROUPS[key].get(t) || []).map(norm))
    const wanted = group.values.map(norm)
    return group.mode === 'all' ? wanted.every(v => have.has(v)) : wanted.some(v => have.has(v))
  }

  // Unknown metadata never confirms a match: a missing value fails an active filter.
  function matchesFilters(t, f) {
    if (!matchesTab(t, f.tab)) return false
    const q = norm(f.q)
    if (q) {
      const hay = norm(searchText(t))
      if (!q.split(/\s+/).every(tok => hay.includes(tok))) return false
    }
    for (const key of GROUP_KEYS) if (!groupMatches(t, key, f.groups[key])) return false
    if (!inRange(t.year, f.yearFrom, f.yearTo)) return false
    if (f.decade != null && (t.year == null || Math.floor(t.year / 10) * 10 !== f.decade)) return false
    if (!inRange(t.runtime, f.runtimeMin, f.runtimeMax)) return false
    if (!inRange(t.score75, f.score75Min, f.score75Max)) return false
    if (!inRange(t.rating, f.ratingMin, f.ratingMax)) return false
    if (f.favorite && t.favorite !== true) return false
    if (f.wantToRewatch && t.wantToRewatch !== true) return false
    if (f.watchHistory === 'never' && t.watchCount !== 0) return false
    if (f.watchHistory === 'once' && t.watchCount !== 1) return false
    if (f.watchHistory === 'rewatched' && (t.watchCount == null || t.watchCount < 2)) return false
    if (!inRange(t.watchCount, f.watchCountMin, f.watchCountMax)) return false
    if (!inRange(t.lastWatched, f.lastWatchedFrom, f.lastWatchedTo)) return false
    if (!inRange(t.addedAt, f.addedFrom, f.addedTo)) return false
    return true
  }

  function filterTitles(titles, filters) {
    const f = normalizeFilters(filters)
    return titles.filter(t => matchesFilters(t, f))
  }

  function compareValues(a, b) {
    if (typeof a === 'string' && typeof b === 'string') return a.localeCompare(b, undefined, { sensitivity: 'base' })
    return a < b ? -1 : a > b ? 1 : 0
  }

  // Missing values always sort last, in both directions; ties break on title then id.
  function sortTitles(titles, sortId) {
    const sort = SORTS.find(s => s.id === sortId) || SORTS[0]
    const field = sort.field
    return titles.slice().sort((a, b) => {
      const av = a[field], bv = b[field]
      const aMissing = av == null || av === ''
      const bMissing = bv == null || bv === ''
      if (aMissing !== bMissing) return aMissing ? 1 : -1
      if (!aMissing) {
        const c = compareValues(av, bv) * sort.dir
        if (c) return c
      }
      const n = compareValues(a.name, b.name)
      if (n) return n
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
  }

  function availableOptions(titles, key) {
    const seen = new Map()
    for (const t of titles) for (const v of GROUPS[key].get(t) || []) if (v) seen.set(norm(v), v)
    const order = key === 'status' ? STATUSES.map(s => s.id)
      : key === 'sourceType' ? SOURCE_TYPES
      : key === 'verdict' ? VERDICTS : null
    if (order) {
      const rank = new Map(order.map((v, i) => [norm(v), i]))
      return [...seen.values()].sort((a, b) => {
        const ra = rank.has(norm(a)) ? rank.get(norm(a)) : order.length
        const rb = rank.has(norm(b)) ? rank.get(norm(b)) : order.length
        return ra - rb || compareValues(a, b)
      })
    }
    return [...seen.values()].sort(compareValues)
  }

  function displayValue(key, value) {
    if (key === 'status') return (STATUSES.find(s => s.id === value) || { label: value }).label
    if (key === 'sourceType' && value) return value[0].toUpperCase() + value.slice(1)
    return value
  }

  function rangeLabel(label, min, max, unit) {
    const u = unit ? ' ' + unit : ''
    if (min != null && max != null) return label + ': ' + min + '–' + max + u
    if (min != null) return label + ': ≥ ' + min + u
    return label + ': ≤ ' + max + u
  }

  // Chips describe the active filter set only (tab, view and sort are not filters).
  function activeChips(filters, ratingScale = '/ 75') {
    const f = normalizeFilters(filters)
    const chips = []
    const q = f.q.trim()
    if (q) chips.push({ id: 'search', label: 'Search: ' + q, patch: { key: 'q', value: '' } })
    for (const key of GROUP_KEYS) {
      for (const value of f.groups[key].values) {
        chips.push({
          id: 'group:' + key + ':' + norm(value),
          label: GROUPS[key].label + ': ' + displayValue(key, value),
          patch: { key: 'group', group: key, value }
        })
      }
    }
    if (f.yearFrom != null || f.yearTo != null) chips.push({ id: 'year', label: rangeLabel('Year', f.yearFrom, f.yearTo), patch: { key: 'year' } })
    if (f.decade != null) chips.push({ id: 'decade', label: 'Decade: ' + f.decade + 's', patch: { key: 'decade' } })
    if (f.runtimeMin != null || f.runtimeMax != null) chips.push({ id: 'runtime', label: rangeLabel('Runtime', f.runtimeMin, f.runtimeMax, 'min'), patch: { key: 'runtime' } })
    if (f.score75Min != null || f.score75Max != null) chips.push({ id: 'score75', label: rangeLabel('Advanced rating', f.score75Min, f.score75Max, '/ 75'), patch: { key: 'score75' } })
    if (f.ratingMin != null || f.ratingMax != null) chips.push({ id: 'rating', label: rangeLabel('Personal rating', f.ratingMin, f.ratingMax, ratingScale), patch: { key: 'rating' } })
    if (f.favorite) chips.push({ id: 'favorite', label: 'Favorites only', patch: { key: 'favorite' } })
    if (f.wantToRewatch) chips.push({ id: 'wantToRewatch', label: 'Want to rewatch', patch: { key: 'wantToRewatch' } })
    if (f.watchHistory) {
      const w = WATCH_HISTORY.find(x => x.id === f.watchHistory)
      chips.push({ id: 'watchHistory', label: 'Watch history: ' + (w ? w.label : f.watchHistory), patch: { key: 'watchHistory' } })
    }
    if (f.watchCountMin != null || f.watchCountMax != null) chips.push({ id: 'watchCount', label: rangeLabel('Watch count', f.watchCountMin, f.watchCountMax), patch: { key: 'watchCount' } })
    if (f.lastWatchedFrom || f.lastWatchedTo) chips.push({ id: 'lastWatched', label: 'Last watched: ' + (f.lastWatchedFrom || '…') + ' → ' + (f.lastWatchedTo || '…'), patch: { key: 'lastWatched' } })
    if (f.addedFrom || f.addedTo) chips.push({ id: 'added', label: 'Date added: ' + (f.addedFrom || '…') + ' → ' + (f.addedTo || '…'), patch: { key: 'added' } })
    return chips
  }

  function removeChip(filters, patch) {
    const next = normalizeFilters(clone(filters))
    if (patch.key === 'q') next.q = ''
    else if (patch.key === 'group') next.groups[patch.group].values = next.groups[patch.group].values.filter(v => norm(v) !== norm(patch.value))
    else if (patch.key === 'year') { next.yearFrom = null; next.yearTo = null }
    else if (patch.key === 'decade') next.decade = null
    else if (patch.key === 'runtime') { next.runtimeMin = null; next.runtimeMax = null }
    else if (patch.key === 'score75') { next.score75Min = null; next.score75Max = null }
    else if (patch.key === 'rating') { next.ratingMin = null; next.ratingMax = null }
    else if (patch.key === 'favorite') next.favorite = false
    else if (patch.key === 'wantToRewatch') next.wantToRewatch = false
    else if (patch.key === 'watchHistory') next.watchHistory = null
    else if (patch.key === 'watchCount') { next.watchCountMin = null; next.watchCountMax = null }
    else if (patch.key === 'lastWatched') { next.lastWatchedFrom = null; next.lastWatchedTo = null }
    else if (patch.key === 'added') { next.addedFrom = null; next.addedTo = null }
    return next
  }

  function clearFilters(filters) {
    const f = normalizeFilters(filters)
    const base = defaultFilters()
    base.tab = f.tab
    base.view = f.view
    base.sort = f.sort
    base.includeAllStatuses = f.includeAllStatuses
    return base
  }

  function hasActiveFilters(filters) {
    return activeChips(filters).length > 0
  }

  // Random pick draws only from matching To Watch titles unless the user
  // explicitly opts into every status with includeAllStatuses.
  function randomPool(results, includeAllStatuses) {
    return includeAllStatuses === true ? results.slice() : results.filter(t => t.status === 'to-watch')
  }

  function pickRandom(results, opts) {
    opts = opts || {}
    const pool = randomPool(results, opts.includeAllStatuses)
    if (!pool.length) return null
    const rng = typeof opts.rng === 'function' ? opts.rng : Math.random
    const r = Math.min(0.999999, Math.max(0, Number(rng()) || 0))
    return pool[Math.floor(r * pool.length)]
  }

  function createLibraryStore(backend) {
    const memory = { prefs: {}, saved: [] }
    let data = load()
    function clean(raw) {
      const out = { prefs: {}, saved: [] }
      if (!raw || typeof raw !== 'object') return out
      if (raw.prefs && typeof raw.prefs === 'object') {
        for (const [formatId, state] of Object.entries(raw.prefs)) {
          if (typeof formatId === 'string' && formatId) out.prefs[formatId] = normalizeFilters(state)
        }
      }
      if (Array.isArray(raw.saved)) {
        const ids = new Set()
        for (const p of raw.saved) {
          if (!p || typeof p !== 'object') continue
          const id = text(p.id), name = text(p.name), formatId = text(p.formatId)
          if (!id || !name || !formatId || ids.has(id)) continue
          ids.add(id)
          out.saved.push({ id, name: name.slice(0, 48), formatId, filters: normalizeFilters(p.filters) })
        }
      }
      return out
    }
    function load() {
      try {
        const raw = backend && typeof backend.getItem === 'function' ? backend.getItem(STORE_KEY) : null
        if (!raw) return clone(memory)
        return clean(JSON.parse(raw))
      } catch (error) { if (backend?.strict) throw error; return clone(memory) }
    }
    function persist() {
      try {
        if (backend && typeof backend.setItem === 'function') backend.setItem(STORE_KEY, JSON.stringify(data))
        else throw Error('no backend')
      } catch (error) {
        if (backend?.strict) { data = load(); throw error }
        memory.prefs = data.prefs; memory.saved = data.saved
      }
    }
    function requireCurrent() {
      if (backend?.strict && !backend.current()) throw Error('Reopen the library for this account.')
    }
    function newId() {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID()
      return 'preset-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
    }
    return {
      getState(formatId) { requireCurrent(); return clone(data.prefs[formatId] || defaultFilters()) },
      setState(formatId, state) { data.prefs[formatId] = normalizeFilters(state); persist() },
      presets(formatId) { requireCurrent(); return clone(data.saved.filter(p => p.formatId === formatId)) },
      savePreset(formatId, name, state) {
        requireCurrent()
        name = text(name).replace(/\s+/g, ' ')
        if (!name || name.length > 48) throw Error('Enter a name of 1 to 48 characters.')
        if (!formatId) throw Error('Format unavailable.')
        if (data.saved.some(p => p.formatId === formatId && norm(p.name) === norm(name))) throw Error('A saved combination with that name already exists.')
        const preset = { id: newId(), name, formatId, filters: normalizeFilters(state) }
        data.saved.push(preset)
        persist()
        return clone(preset)
      },
      deletePreset(id) {
        data.saved = data.saved.filter(p => p.id !== id)
        persist()
      },
      applyPreset(id) {
        requireCurrent()
        const preset = data.saved.find(p => p.id === id)
        if (!preset) throw Error('Saved combination unavailable.')
        return clone(preset.filters)
      }
    }
  }

  // Prototype sample data, merged over the base catalog's formats so IDs and
  // formats stay consistent with cinema-formats-demo/catalog.js.
  function sampleData() {
    const t = (id, formatId, name, extra) => Object.assign(
      { id, formatId, name, year: null, runtime: null, genres: [], subgenres: [], moods: [], language: '', audioLanguages: [], countries: [], industry: '', industries: [], adaptedFrom: '', director: '', writers: [], actors: [], characters: [], sourceType: 'original', status: 'to-watch', favorite: false, rating: null, verdict: '', watchCount: 0, lastWatched: null, addedAt: null, externalRating: null, platforms: [], region: 'IN' }, extra)
    const titles = [
      t('movies-0', 'movies', 'The Last Ferry', { year: 2019, runtime: 108, genres: ['Drama', 'Mystery'], subgenres: ['Character study'], moods: ['Melancholic', 'Quiet'], language: 'English', audioLanguages: ['English'], countries: ['United Kingdom'], industry: 'British', director: 'Mara Ellison', writers: ['Mara Ellison'], actors: ['Ines Varga', 'Tom Okafor'], characters: ['The Ferryman', 'Nadia'], status: 'watched', favorite: true, rating: 68, verdict: 'Masterpiece', watchCount: 1, lastWatched: '2026-11-08', addedAt: '2026-11-01', externalRating: 7.4, platforms: ['Mubi', 'Prime Video'] }),
      t('movies-1', 'movies', 'A Quiet Meridian', { year: 2022, runtime: 96, genres: ['Drama'], subgenres: ['Slice of life'], moods: ['Gentle', 'Slow burn'], language: 'Japanese', audioLanguages: ['Japanese', 'English'], countries: ['Japan'], industry: 'Japanese', director: 'Yuki Tahara', writers: ['Yuki Tahara', 'Ren Sato'], actors: ['Aoi Mori'], characters: ['Sae'], addedAt: '2026-11-05', externalRating: 7.1, platforms: ['Netflix'] }),
      t('movies-2', 'movies', 'Night Train South', { year: 2015, runtime: 124, genres: ['Thriller', 'Crime'], subgenres: ['Neo-noir'], moods: ['Tense'], language: 'Spanish', audioLanguages: ['Spanish'], countries: ['Spain'], industry: 'Spanish', director: 'Pablo Iriarte', writers: ['Pablo Iriarte'], actors: ['Lucia Ferrer'], characters: ['Inspector Vela'], sourceType: 'novel', status: 'watched', rating: 55, verdict: 'Watchable', watchCount: 2, lastWatched: '2026-09-20', addedAt: '2026-10-14', externalRating: 6.8, platforms: ['Prime Video'] }),
      t('movies-fault-lines', 'movies', 'Fault Lines', { year: 2022, runtime: 110, genres: ['Crime', 'Thriller'], subgenres: ['Procedural'], moods: ['Tense'], language: 'English', audioLanguages: ['English'], countries: ['United States'], industry: 'Hollywood', director: 'Dana Ruiz', writers: ['Dana Ruiz'], actors: ['Tom Okafor'], characters: ['Detective Eaton'], addedAt: '2026-11-15', externalRating: 7.3, platforms: ['HBO Max'] }),
      t('movies-memory-wire', 'movies', 'Memory Wire', { year: 2018, runtime: 112, genres: ['Crime', 'Thriller'], subgenres: ['Conspiracy'], moods: ['Tense', 'Paranoid'], language: 'Korean', audioLanguages: ['Korean'], countries: ['South Korea'], industry: 'Korean', director: 'Park Do-yun', writers: ['Park Do-yun'], actors: ['Kim Hae-ran', 'Lee Jun'], characters: ['Detective Oh', 'The Courier'], addedAt: '2026-11-10', externalRating: 7.6, platforms: ['Netflix'] }),
      t('movies-tide-ledger', 'movies', 'Tide Ledger', { year: 2021, runtime: 118, genres: ['Crime', 'Thriller', 'Drama'], subgenres: ['Financial'], moods: ['Bleak'], language: 'Korean', audioLanguages: ['Korean'], countries: ['South Korea'], industry: 'Korean', director: 'Han Ji-woo', writers: ['Han Ji-woo', 'Seo Min'], actors: ['Yoon Se-ri'], characters: ['Auditor Kang'], sourceType: 'novel', addedAt: '2026-11-12', externalRating: 7.9, platforms: ['Prime Video'] }),
      t('movies-cold-harbour', 'movies', 'Cold Harbour', { year: 2014, runtime: 105, genres: ['Crime'], subgenres: ['Procedural'], moods: ['Bleak'], language: 'Korean', audioLanguages: ['Korean'], countries: ['South Korea'], industry: 'Korean', director: 'Park Do-yun', writers: ['Park Do-yun'], actors: ['Kim Hae-ran'], characters: ['Detective Oh'], addedAt: '2026-11-11', externalRating: 7.0, platforms: ['Mubi'] }),
      t('movies-iron-monsoon', 'movies', 'Iron Monsoon', { year: 2016, runtime: 142, genres: ['Crime', 'Thriller', 'Action'], subgenres: ['Action thriller'], moods: ['Tense'], language: 'Korean', audioLanguages: ['Korean'], countries: ['South Korea'], industry: 'Korean', director: 'Choi Beom', writers: ['Choi Beom'], actors: ['Lee Jun'], characters: ['Agent Ryu'], addedAt: '2026-11-13', externalRating: 6.9, platforms: ['Netflix'] }),
      t('movies-silent-pier', 'movies', 'The Silent Pier', { year: 2004, runtime: 100, genres: ['Crime', 'Thriller'], subgenres: ['Neo-noir'], moods: ['Stark'], language: 'Korean', audioLanguages: ['Korean'], countries: ['South Korea'], industry: 'Korean', director: 'Han Ji-woo', writers: ['Han Ji-woo'], actors: ['Yoon Se-ri'], characters: ['Harbour clerk'], addedAt: '2026-11-14', externalRating: 7.2, platforms: ['Mubi'] }),
      t('movies-paper-lanterns', 'movies', 'Paper Lanterns', { year: 2019, runtime: 108, genres: ['Drama', 'Romance'], subgenres: ['Period'], moods: ['Warm', 'Gentle'], language: 'Korean', audioLanguages: ['Korean'], countries: ['South Korea'], industry: 'Korean', director: 'Seo Min', writers: ['Seo Min'], actors: ['Kim Hae-ran'], characters: ['Mira'], status: 'watched', favorite: true, rating: 72, verdict: 'Masterpiece', watchCount: 1, lastWatched: '2026-10-02', addedAt: '2026-09-01', externalRating: 8.2, platforms: ['Netflix'] }),
      t('movies-hollow-crown', 'movies', 'Hollow Crown', { year: 2020, runtime: 131, genres: ['Crime', 'Drama'], subgenres: ['Legal'], moods: ['Bleak'], language: 'English', audioLanguages: ['English'], countries: ['United States'], industry: 'Hollywood', director: 'Dana Ruiz', writers: ['Dana Ruiz', 'Mara Ellison'], actors: ['Tom Okafor'], characters: ['Judge Halloran'], sourceType: 'true events', status: 'shouldnt-watch', addedAt: '2026-11-04', externalRating: 5.4, platforms: ['HBO Max'] }),
      t('movies-brass-orchard', 'movies', 'Brass Orchard', { year: 2013, runtime: 101, genres: ['Comedy', 'Drama'], subgenres: ['Ensemble'], moods: ['Witty', 'Warm'], language: 'French', audioLanguages: ['French'], countries: ['France'], industry: 'French', director: 'Claire Vasseur', writers: ['Claire Vasseur'], actors: ['Lucie Marchand'], characters: ['Odile'], status: 'watched', rating: 60, verdict: 'Good', watchCount: 1, lastWatched: '2026-08-11', addedAt: '2026-08-01', externalRating: 7.2, platforms: ['Mubi'] }),
      t('movies-tunnel-of-ash', 'movies', 'Tunnel of Ash', { year: 2017, runtime: 137, genres: ['Thriller', 'War'], subgenres: ['Conspiracy'], moods: ['Tense'], language: 'German', audioLanguages: ['German'], countries: ['Germany'], industry: 'German', director: 'Jonas Brandt', writers: ['Jonas Brandt'], actors: ['Erik Voss'], characters: ['Saul'], sourceType: 'novel', status: 'unfinished', verdict: 'Worst — Unfinished', watchCount: 1, lastWatched: '2026-07-03', addedAt: '2026-06-20', externalRating: 6.1, platforms: ['Prime Video'] }),
      t('web-series-0', 'web-series', 'Signal House', { year: 2023, runtime: 42, genres: ['Sci-Fi', 'Thriller'], subgenres: ['Mystery box'], moods: ['Tense'], language: 'English', audioLanguages: ['English'], countries: ['United States'], industry: 'Hollywood', director: 'Nadia Cole', writers: ['Nadia Cole'], actors: ['Priya Raman'], characters: ['Chief Engineer Rao'], status: 'watched', favorite: true, rating: 65, verdict: 'Good', watchCount: 1, lastWatched: '2026-10-19', addedAt: '2026-10-01', externalRating: 8.1, platforms: ['Netflix'] }),
      t('web-series-1', 'web-series', 'The Narrow Road', { year: 2021, runtime: 35, genres: ['Drama'], subgenres: ['Travelogue'], moods: ['Quiet'], language: 'Japanese', audioLanguages: ['Japanese'], countries: ['Japan'], industry: 'Japanese', director: 'Ren Sato', writers: ['Ren Sato'], actors: ['Aoi Mori'], characters: ['Nao'], sourceType: 'novel', addedAt: '2026-11-06', externalRating: 7.8, platforms: ['Netflix'] }),
      t('web-series-2', 'web-series', 'Static Bloom', { year: 2024, runtime: 28, genres: ['Comedy', 'Drama'], subgenres: ['Workplace'], moods: ['Witty'], language: 'English', audioLanguages: ['English'], countries: ['Canada'], industry: 'Canadian', director: 'Mara Ellison', writers: ['Mara Ellison'], actors: ['Ines Varga'], characters: ['Dot'], status: 'unfinished', verdict: 'Worst — Unfinished', watchCount: 1, lastWatched: '2026-11-15', addedAt: '2026-11-02', externalRating: 7.0, platforms: ['YouTube'] }),
      t('sitcoms-0', 'sitcoms', 'Upstairs at Seven', { year: 2018, runtime: 24, genres: ['Comedy'], subgenres: ['Ensemble'], moods: ['Cozy', 'Warm'], language: 'English', audioLanguages: ['English'], countries: ['United Kingdom'], industry: 'British', director: 'Tom Okafor', writers: ['Tom Okafor'], actors: ['Lucie Marchand'], characters: ['Mrs. Pell'], status: 'watched', rating: 52, verdict: 'Watchable', watchCount: 3, lastWatched: '2026-05-30', addedAt: '2026-05-01', externalRating: 7.3, platforms: ['BBC iPlayer'] }),
      t('sitcoms-1', 'sitcoms', 'The Delivery Van', { year: 2020, runtime: 22, genres: ['Comedy'], subgenres: ['Ensemble'], moods: ['Silly', 'Warm'], language: 'English', audioLanguages: ['English'], countries: ['United States'], industry: 'Hollywood', director: 'Dana Ruiz', writers: ['Dana Ruiz'], actors: ['Tom Okafor'], characters: ['Gus'], status: 'shouldnt-watch', addedAt: '2026-11-03', externalRating: 5.9, platforms: ['Hulu'] }),
      t('miniseries-0', 'miniseries', 'Three Days in June', { year: 2022, runtime: 58, genres: ['Drama', 'Thriller'], subgenres: ['Political'], moods: ['Tense'], language: 'English', audioLanguages: ['English'], countries: ['United Kingdom'], industry: 'British', director: 'Mara Ellison', writers: ['Mara Ellison'], actors: ['Ines Varga'], characters: ['June'], sourceType: 'true events', status: 'watched', favorite: true, rating: 70, verdict: 'Masterpiece', watchCount: 1, lastWatched: '2026-09-12', addedAt: '2026-09-05', externalRating: 8.4, platforms: ['BBC iPlayer'] }),
      t('miniseries-1', 'miniseries', 'Salt & Signal', { year: 2023, runtime: 50, genres: ['Mystery', 'Drama'], subgenres: ['Small town'], moods: ['Bleak'], language: 'Icelandic', audioLanguages: ['Icelandic', 'English'], countries: ['Iceland'], industry: 'Nordic', director: 'Jonas Brandt', writers: ['Jonas Brandt'], actors: ['Erik Voss'], characters: ['Sigrun'], sourceType: 'novel', addedAt: '2026-11-08', externalRating: 7.7, platforms: ['Netflix'] }),
      t('documentaries-0', 'documentaries', 'Beyond the Mangroves', { year: 2021, runtime: 88, genres: ['Documentary'], subgenres: ['Nature'], moods: ['Hopeful'], language: 'English', audioLanguages: ['English', 'Hindi'], countries: ['India'], industry: 'Indian', director: 'Ananya Rao', writers: ['Ananya Rao'], status: 'watched', favorite: true, rating: 64, verdict: 'Good', watchCount: 1, lastWatched: '2026-10-25', addedAt: '2026-10-10', externalRating: 7.5, platforms: ['Prime Video'] }),
      t('documentaries-1', 'documentaries', 'The Salt Harvest', { year: 2016, runtime: 74, genres: ['Documentary'], subgenres: ['Observational'], moods: ['Quiet'], language: 'French', audioLanguages: ['French'], countries: ['France'], industry: 'French', director: 'Claire Vasseur', writers: ['Claire Vasseur'], addedAt: '2026-11-07', externalRating: 7.0, platforms: ['Mubi'] }),
      t('documentary-series-0', 'documentary-series', 'Living Coastlines', { year: 2020, runtime: 48, genres: ['Documentary'], subgenres: ['Nature'], moods: ['Hopeful'], language: 'English', audioLanguages: ['English', 'Hindi'], countries: ['United Kingdom', 'India'], industry: 'British', director: 'Ananya Rao', writers: ['Ananya Rao'], actors: ['Priya Raman'], addedAt: '2026-11-09', externalRating: 8.0, platforms: ['Prime Video'] })
    ]
    return {
      formats: [
        { id: 'movies', name: 'Movies', icon: 'Film', episodic: false },
        { id: 'web-series', name: 'Web Series', icon: 'Screen', episodic: true },
        { id: 'sitcoms', name: 'Sitcoms', icon: 'Comedy', episodic: true },
        { id: 'miniseries', name: 'Miniseries', icon: 'Layers', episodic: true },
        { id: 'documentaries', name: 'Documentaries', icon: 'Globe', episodic: false },
        { id: 'documentary-series', name: 'Documentary Series', icon: 'Camera', episodic: true }
      ],
      titles
    }
  }

  globalThis.CinemaLibrary = {
    STORE_KEY, STATUSES, SOURCE_TYPES, VERDICTS, WATCH_HISTORY, GROUPS, GROUP_KEYS, UNSUPPORTED, SORTS,
    normalizeTitle, normalizeData, defaultFilters, normalizeFilters, tabsFor, sampleData,
    matchesTab, matchesFilters, filterTitles, sortTitles, availableOptions, displayValue,
    activeChips, removeChip, clearFilters, hasActiveFilters, randomPool, pickRandom,
    createLibraryStore, clone, norm
  }
})()
