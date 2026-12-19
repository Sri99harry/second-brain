'use strict';
// Reusable title-library view, configured by format. Owns no data of its own:
// records come from the shared catalog, preferences from the library store.
function createTitleLibrary(opts) {
  const L = globalThis.CinemaLibrary
  const catalog = opts.catalog
  const escape = opts.escape
  const repaint = opts.repaint
  const store = opts.store || L.createLibraryStore((function () {
    try { if (typeof localStorage !== 'undefined') return localStorage } catch { /* unavailable */ }
    return null
  })())
  let format = null, state = null
  const transient = {
    drawerOpen: false, openGroup: '', groupQuery: {},
    presetsOpen: false, presetName: '', notice: '', pickId: null,
    focusSel: null, focusCheck: null
  }

  function openFormat(f) {
    if (!format || format.id !== f.id) {
      transient.pickId = null
      transient.notice = ''
      transient.presetName = ''
      transient.drawerOpen = false
      transient.openGroup = ''
      transient.groupQuery = {}
    }
    format = f
    state = store.getState(f.id)
  }

  function persist() { store.setState(format.id, state) }

  function mutate(next, focusSel) {
    state = L.normalizeFilters(Object.assign({}, state, next))
    persist()
    transient.pickId = null
    if (focusSel) transient.focusSel = focusSel
    repaint()
  }

  function titles() { return catalog.library(format.id).map(L.normalizeTitle) }

  function tabCounts(all) {
    const counts = {}
    for (const tab of L.tabsFor(format)) counts[tab.id] = all.filter(t => L.matchesTab(t, tab.id)).length
    return counts
  }

  function hue(id) {
    let h = 0
    for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360
    return h
  }

  function poster(t, size) {
    const initials = t.name.split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase()
    const status = (L.STATUSES.find(s => s.id === t.status) || { label: t.status }).label
    return `<span class="lib-poster lib-poster-${size}" style="--h:${hue(t.id)}" aria-hidden="true"><span class="lib-poster-letters">${escape(initials)}</span><span class="lib-badge" data-status="${escape(t.status)}">${escape(status)}</span>${t.favorite ? '<span class="lib-fav" title="Favorite">★</span>' : ''}</span>`
  }

  function metaLine(t) {
    const bits = []
    if (t.year != null) bits.push(escape(t.year))
    if (t.runtime != null) bits.push(escape(t.runtime) + ' min')
    if (t.language) bits.push(escape(t.language))
    return bits.join(' · ')
  }

  function card(t) {
    const rating = t.rating != null ? escape(t.rating) + '/75' : 'Unrated'
    const verdict = t.verdict ? ' · ' + escape(t.verdict) : ''
    return `<li class="lib-card"><div class="lib-card-inner">
      ${poster(t, 'grid')}
      <div class="lib-card-body">
        <h3>${escape(t.name)}</h3>
        <p class="lib-meta">${metaLine(t)}</p>
        <p class="lib-tags">${escape(t.genres.join(', '))}</p>
        <p class="lib-people">${t.director ? 'Dir. ' + escape(t.director) : ''}${t.rating != null || t.verdict ? ' · ' + rating + verdict : ''}</p>
      </div>
    </div></li>`
  }

  function row(t) {
    const status = (L.STATUSES.find(s => s.id === t.status) || { label: t.status }).label
    return `<li class="lib-row"><div class="lib-row-inner">
      ${poster(t, 'list')}
      <div class="lib-row-body"><h3>${escape(t.name)}</h3>
        <p class="lib-meta">${metaLine(t)}</p></div>
      <div class="lib-row-side"><span class="lib-badge" data-status="${escape(t.status)}">${escape(status)}</span>
        <span class="lib-tags">${escape(t.genres.join(', '))}</span></div>
    </div></li>`
  }

  function groupSummary(key, picked) {
    if (!picked.length) return 'Any'
    if (picked.length === 1) return L.displayValue(key, picked[0])
    return picked.length + ' selected'
  }

  function multiSelect(key, options) {
    const sel = state.groups[key]
    const label = L.GROUPS[key].label
    const open = transient.openGroup === key
    const rawQuery = transient.groupQuery[key] || ''
    const q = rawQuery.trim().toLowerCase()
    const picked = sel.values
    const summary = groupSummary(key, picked)
    let panel = ''
    if (open) {
      const visible = options.filter(o => !q ||
        String(L.displayValue(key, o)).toLowerCase().includes(q) ||
        String(o).toLowerCase().includes(q))
      const list = visible.length
        ? visible.map(o => `<label class="lib-ms-opt"><input type="checkbox" data-lib-group="${key}" value="${escape(o)}" ${picked.includes(o) ? 'checked' : ''}><span>${escape(L.displayValue(key, o))}</span></label>`).join('')
        : `<p class="lib-ms-empty">No options match "${escape(rawQuery)}".</p>`
      panel = `<div class="lib-ms-panel">
        <div class="lib-ms-top">
          <input type="search" data-lib-group-search="${key}" value="${escape(rawQuery)}" placeholder="Search ${escape(label.toLowerCase())}…" aria-label="Search ${escape(label)}" autocomplete="off">
          <label class="lib-mode">Match <select data-lib-mode="${key}" aria-label="${escape(label)} match mode"><option value="any" ${sel.mode === 'any' ? 'selected' : ''}>Any</option><option value="all" ${sel.mode === 'all' ? 'selected' : ''}>All</option></select></label>
        </div>
        <div class="lib-ms-list" role="group" aria-label="${escape(label)} options">${list}</div>
        ${picked.length ? `<button type="button" class="lib-ms-clear" data-lib-action="clear-group" data-group="${key}">Clear ${escape(label.toLowerCase())} (${picked.length})</button>` : ''}
      </div>`
    }
    return `<div class="lib-ms${open ? ' is-open' : ''}" data-lib-dropdown="${key}">
      <button type="button" class="lib-ms-trigger" data-lib-action="toggle-dropdown" data-group="${key}" aria-expanded="${open}" aria-haspopup="true">
        <span class="lib-ms-label">${escape(label)}</span>
        <span class="lib-ms-value${picked.length ? ' has-value' : ''}">${escape(summary)}</span>
        <span class="lib-ms-caret" aria-hidden="true">▾</span>
      </button>
      ${panel}
    </div>`
  }

  function scalar(id, label, type, value, extra) {
    return `<label class="lib-field" for="lib-${id}"><span>${label}</span><input id="lib-${id}" data-lib-field="${id}" type="${type}" value="${value == null ? '' : escape(value)}"${extra || ''}></label>`
  }

  function html(f) {
    openFormat(f)
    const all = titles()
    const tabs = L.tabsFor(f)
    const counts = tabCounts(all)
    const results = L.sortTitles(L.filterTitles(all, state), state.sort)
    const chips = L.activeChips(state)
    const pool = L.randomPool(results, state.includeAllStatuses)
    const presets = store.presets(f.id)
    const decades = [...new Set(all.filter(t => t.year != null).map(t => Math.floor(t.year / 10) * 10))].sort((a, b) => a - b)
    const basic = Object.keys(L.GROUPS).filter(k => L.GROUPS[k].basic)
    const advanced = Object.keys(L.GROUPS).filter(k => !L.GROUPS[k].basic)
    const liveCount = `Showing ${results.length} of ${all.length} ${escape(format.name)}`

    const tabbar = `<div class="lib-tabs" role="tablist" aria-label="Status tabs">${tabs.map(t =>
      `<button type="button" role="tab" aria-selected="${state.tab === t.id}" data-lib-tab="${t.id}" ${state.tab === t.id ? 'data-active' : ''}>${escape(t.label)} <span class="lib-count-pill">${counts[t.id]}</span></button>`).join('')}</div>`

    const presetList = presets.length ? `<ul class="lib-preset-list">${presets.map(p =>
      `<li><button type="button" data-lib-action="apply-preset" data-id="${escape(p.id)}">${escape(p.name)}</button>
        <button type="button" class="lib-preset-del" data-lib-action="delete-preset" data-id="${escape(p.id)}" aria-label="Delete ${escape(p.name)}">Delete</button></li>`).join('')}</ul>` : ''
    const presetsBlock = `<details class="lib-presets" data-lib-presets ${transient.presetsOpen ? 'open' : ''}><summary class="lib-btn">Saved combinations (${presets.length})</summary>
      <div class="lib-presets-panel">
        <form class="lib-preset-form" data-lib-preset-form>
          <label for="libPresetName">Save current filters</label>
          <div class="lib-preset-row">
            <input id="libPresetName" data-lib-preset-name maxlength="48" value="${escape(transient.presetName)}" placeholder="Korean crime, short" autocomplete="off">
            <button type="submit">Save</button>
          </div>
        </form>
        ${transient.notice ? `<p class="lib-notice" role="status">${escape(transient.notice)}</p>` : ''}
        ${presetList || '<p class="lib-note">No saved combinations yet.</p>'}
      </div></details>`

    const toolbar = `<div class="lib-toolbar">
      <label class="lib-search" for="libSearch"><span class="lib-visually-hidden">Search</span>
        <input id="libSearch" data-lib-search type="search" placeholder="Search titles, people, genres…" value="${escape(state.q)}" autocomplete="off"></label>
      <button type="button" class="lib-btn lib-filters-btn" data-lib-action="open-drawer" data-lib-filters-btn aria-haspopup="dialog" aria-expanded="${transient.drawerOpen}">Filters${chips.length ? ` <span class="lib-filter-count">${chips.length}</span>` : ''}</button>
      <label class="lib-sort" for="libSort"><span class="lib-visually-hidden">Sort</span>
        <select id="libSort" data-lib-field="sort" aria-label="Sort">${L.SORTS.map(s => `<option value="${s.id}" ${state.sort === s.id ? 'selected' : ''}>${escape(s.label)}</option>`).join('')}</select></label>
      <span class="lib-views" role="group" aria-label="View">
        <button type="button" data-lib-view="grid" aria-pressed="${state.view === 'grid'}">Poster grid</button>
        <button type="button" data-lib-view="list" aria-pressed="${state.view === 'list'}">List</button></span>
      ${presetsBlock}
      <button type="button" class="lib-random" data-lib-action="random" ${pool.length ? '' : 'disabled'}>Random To Watch pick (${pool.length})</button>
      <label class="lib-check lib-check-toolbar"><input type="checkbox" data-lib-field="includeAllStatuses" ${state.includeAllStatuses ? 'checked' : ''}> Pick from any status</label>
    </div>`

    const basicBlock = `<div class="lib-drawer-section">
      <h3>Basic filters</h3>
      <div class="lib-ms-grid">${basic.map(k => multiSelect(k, L.availableOptions(all, k))).join('')}</div>
      <label class="lib-check"><input type="checkbox" data-lib-field="favorite" ${state.favorite ? 'checked' : ''}> Favorites only</label>
    </div>`

    const advGroups = advanced.map(k => multiSelect(k, L.availableOptions(all, k))).join('')
    const advScalars = `<div class="lib-scalars">
      ${scalar('yearFrom', 'Year from', 'number', state.yearFrom, ' min="1900" max="2100"')}
      ${scalar('yearTo', 'Year to', 'number', state.yearTo, ' min="1900" max="2100"')}
      <label class="lib-field" for="lib-decade"><span>Decade</span><select id="lib-decade" data-lib-field="decade"><option value=""></option>${decades.map(d => `<option value="${d}" ${state.decade === d ? 'selected' : ''}>${d}s</option>`).join('')}</select></label>
      ${scalar('runtimeMin', 'Runtime min', 'number', state.runtimeMin, ' min="0"')}
      ${scalar('runtimeMax', 'Runtime max', 'number', state.runtimeMax, ' min="0"')}
      ${scalar('ratingMin', 'Personal rating min (0–75)', 'number', state.ratingMin, ' min="0" max="75"')}
      ${scalar('ratingMax', 'Personal rating max (0–75)', 'number', state.ratingMax, ' min="0" max="75"')}
      <label class="lib-field" for="lib-watchHistory"><span>Watch history</span><select id="lib-watchHistory" data-lib-field="watchHistory"><option value=""></option>${L.WATCH_HISTORY.map(w => `<option value="${w.id}" ${state.watchHistory === w.id ? 'selected' : ''}>${w.label}</option>`).join('')}</select></label>
      ${scalar('watchCountMin', 'Watch count min', 'number', state.watchCountMin, ' min="0"')}
      ${scalar('watchCountMax', 'Watch count max', 'number', state.watchCountMax, ' min="0"')}
      ${scalar('lastWatchedFrom', 'Last watched from', 'date', state.lastWatchedFrom, '')}
      ${scalar('lastWatchedTo', 'Last watched to', 'date', state.lastWatchedTo, '')}
      ${scalar('addedFrom', 'Date added from', 'date', state.addedFrom, '')}
      ${scalar('addedTo', 'Date added to', 'date', state.addedTo, '')}
    </div>`
    const advUnsupported = L.UNSUPPORTED.map(u => `<p class="lib-unsupported"><input type="checkbox" disabled> ${escape(u.label)} — ${escape(u.reason)}</p>`).join('')
    const advancedBlock = `<div class="lib-drawer-section">
      <h3>Advanced filters</h3>
      <div class="lib-ms-grid">${advGroups}</div>
      ${advScalars}${advUnsupported}
      <p class="lib-note">Unrated or unknown values are treated as no match while their filter is active, and unrated titles sort last.</p>
    </div>`

    const drawer = `<div class="lib-drawer-layer" ${transient.drawerOpen ? '' : 'hidden'}>
      <div class="lib-drawer-backdrop" data-lib-action="close-drawer"></div>
      <aside class="lib-drawer" data-lib-drawer role="dialog" aria-modal="true" aria-labelledby="libDrawerTitle" tabindex="-1">
        <header class="lib-drawer-head">
          <h2 id="libDrawerTitle">Filters</h2>
          <button type="button" class="lib-drawer-close" data-lib-action="close-drawer" aria-label="Close filters">✕</button>
        </header>
        <div class="lib-drawer-body">
          ${basicBlock}
          ${advancedBlock}
        </div>
        <footer class="lib-drawer-foot">
          <span class="lib-live" role="status">${liveCount}</span>
          <div class="lib-drawer-actions">
            <button type="button" class="lib-btn lib-clear" data-lib-clear>Clear All</button>
            <button type="button" class="lib-btn lib-btn-primary" data-lib-action="apply-drawer">Apply Filters</button>
          </div>
        </footer>
      </aside>
    </div>`

    const chipbar = `<div class="lib-chipbar">
      ${chips.length ? `<button type="button" class="lib-clear" data-lib-clear>Clear all</button>` : ''}
      ${chips.map(c => {
      const attrs = c.patch.key === 'group'
        ? ` data-lib-chip="group" data-group="${escape(c.patch.group)}" data-value="${escape(c.patch.value)}"`
        : ` data-lib-chip="${escape(c.patch.key)}"`
      return `<button type="button" class="lib-chip-x" data-lib-chip-remove${attrs} title="Remove filter">${escape(c.label)} ✕</button>`
    }).join('')}
      <span class="lib-live" role="status">${liveCount}</span>
    </div>`

    const pick = transient.pickId && results.some(t => t.id === transient.pickId)
      ? results.find(t => t.id === transient.pickId)
      : null
    const pickbar = pick ? `<div class="lib-pick" role="status"><strong>Random pick:</strong> ${escape(pick.name)} <span class="lib-meta">${metaLine(pick)}</span>
      <button type="button" data-lib-action="random">Pick again</button>
      <button type="button" data-lib-action="dismiss-pick">Dismiss</button></div>` : ''

    let resultsHtml
    if (!all.length) resultsHtml = '<div class="lib-empty"><h3>No titles yet</h3><p>This library is empty.</p></div>'
    else if (!results.length) resultsHtml = `<div class="lib-empty"><h3>No titles match these filters</h3><p><button type="button" data-lib-clear>Clear all filters</button></p></div>`
    else resultsHtml = state.view === 'grid'
      ? `<ul class="lib-grid">${results.map(card).join('')}</ul>`
      : `<ul class="lib-list">${results.map(row).join('')}</ul>`

    return `<section class="lib" data-library>
      ${tabbar}
      ${toolbar}
      ${chipbar}
      ${pickbar}
      ${resultsHtml}
      ${drawer}
    </section>`
  }

  function results(state1) {
    return L.sortTitles(L.filterTitles(titles(), state1), state1.sort)
  }

  function afterRender(page) {
    if (transient.focusCheck) {
      const { group, value } = transient.focusCheck
      transient.focusCheck = null
      const items = page.querySelectorAll('[data-lib-dropdown="' + group + '"] input[data-lib-group]')
      const hit = [...items].find(i => i.value === value)
      if (hit) hit.focus({ preventScroll: true })
    }
    if (transient.focusSel) {
      const el = page.querySelector(transient.focusSel)
      transient.focusSel = null
      if (el) {
        el.focus({ preventScroll: true })
        if (typeof el.setSelectionRange === 'function' && el.value) el.setSelectionRange(el.value.length, el.value.length)
      }
    }
  }

  function closeDrawer() {
    transient.drawerOpen = false
    transient.openGroup = ''
    transient.focusSel = '[data-lib-filters-btn]'
    repaint()
  }

  function onClick(e) {
    if (!format) return
    const el = e.target
    const tab = el.closest('[data-lib-tab]')
    if (tab) return mutate({ tab: tab.dataset.libTab })
    const view = el.closest('[data-lib-view]')
    if (view) return mutate({ view: view.dataset.libView })
    if (el.closest('[data-lib-clear]')) return mutate(L.clearFilters(state))
    const chip = el.closest('[data-lib-chip-remove]')
    if (chip) {
      const key = chip.dataset.libChip
      const patch = { key }
      if (key === 'group') { patch.group = chip.dataset.group; patch.value = chip.dataset.value }
      return mutate(L.removeChip(state, patch))
    }
    const action = el.closest('[data-lib-action]')
    if (action) {
      const a = action.dataset.libAction
      if (a === 'open-drawer') {
        transient.drawerOpen = true
        transient.openGroup = ''
        transient.focusSel = '[data-lib-drawer]'
        return repaint()
      }
      if (a === 'close-drawer' || a === 'apply-drawer') return closeDrawer()
      if (a === 'toggle-dropdown') {
        const key = action.dataset.group
        const opening = transient.openGroup !== key
        transient.openGroup = opening ? key : ''
        if (opening) transient.groupQuery[key] = ''
        transient.focusSel = opening
          ? '[data-lib-group-search="' + key + '"]'
          : '[data-lib-dropdown="' + key + '"] .lib-ms-trigger'
        return repaint()
      }
      if (a === 'clear-group') {
        const g = action.dataset.group
        return mutate({ groups: Object.assign({}, state.groups, { [g]: { values: [], mode: state.groups[g].mode } }) }, '[data-lib-group-search="' + g + '"]')
      }
      if (a === 'random') {
        const pick = L.pickRandom(results(state), { includeAllStatuses: state.includeAllStatuses })
        if (pick) { transient.pickId = pick.id; transient.notice = '' }
        else transient.notice = 'No matching titles to pick from.'
        return repaint()
      }
      if (a === 'dismiss-pick') { transient.pickId = null; return repaint() }
      if (a === 'apply-preset') {
        try {
          state = L.normalizeFilters(store.applyPreset(action.dataset.id))
          persist()
          transient.pickId = null
          transient.notice = ''
        } catch (err) { transient.notice = err.message }
        return repaint()
      }
      if (a === 'delete-preset') { store.deletePreset(action.dataset.id); return repaint() }
    }
  }

  function onSubmit(e) {
    if (!format || !e.target.closest('[data-lib-preset-form]')) return
    e.preventDefault()
    try {
      const p = store.savePreset(format.id, transient.presetName, state)
      transient.presetName = ''
      transient.presetsOpen = true
      transient.notice = 'Saved "' + p.name + '".'
    } catch (err) { transient.notice = err.message }
    repaint()
  }

  function onInput(e) {
    if (!format) return
    if (e.target.matches('[data-lib-search]')) return mutate({ q: e.target.value }, '[data-lib-search]')
    if (e.target.matches('[data-lib-preset-name]')) { transient.presetName = e.target.value; return }
    if (e.target.matches('[data-lib-group-search]')) {
      const key = e.target.dataset.libGroupSearch
      transient.groupQuery[key] = e.target.value
      transient.focusSel = '[data-lib-group-search="' + key + '"]'
      return repaint()
    }
  }

  function onChange(e) {
    if (!format) return
    const el = e.target
    const group = el.dataset.libGroup
    if (group) {
      const values = new Set(state.groups[group].values)
      if (el.checked) values.add(el.value)
      else values.delete(el.value)
      transient.focusCheck = { group, value: el.value }
      return mutate({ groups: Object.assign({}, state.groups, { [group]: { values: [...values], mode: state.groups[group].mode } }) })
    }
    if (el.matches('[data-lib-mode]')) {
      const g = el.dataset.libMode
      return mutate({ groups: Object.assign({}, state.groups, { [g]: { values: [...state.groups[g].values], mode: el.value } }) }, '[data-lib-mode="' + g + '"]')
    }
    if (el.matches('[data-lib-field]')) {
      const key = el.dataset.libField
      const focus = '[data-lib-field="' + key + '"]'
      if (key === 'sort' || key === 'watchHistory' || key === 'decade') return mutate({ [key]: el.value === '' ? null : el.value }, focus)
      if (key === 'favorite' || key === 'includeAllStatuses') return mutate({ [key]: el.checked }, focus)
      return mutate({ [key]: el.value === '' ? null : Number(el.value) }, focus)
    }
  }

  function onToggle(e) {
    if (!format) return
    if (e.target.matches && e.target.matches('[data-lib-presets]')) transient.presetsOpen = e.target.open
  }

  function onKeyDown(e) {
    if (!format || e.key !== 'Escape') return
    if (transient.openGroup) {
      const key = transient.openGroup
      transient.openGroup = ''
      transient.focusSel = '[data-lib-dropdown="' + key + '"] .lib-ms-trigger'
      e.preventDefault()
      return repaint()
    }
    if (transient.drawerOpen) {
      e.preventDefault()
      return closeDrawer()
    }
  }

  function bind(page) {
    if (page.__libBound) return
    page.__libBound = true
    page.addEventListener('click', onClick)
    page.addEventListener('submit', onSubmit)
    page.addEventListener('input', onInput)
    page.addEventListener('change', onChange)
    page.addEventListener('toggle', onToggle, true)
    page.addEventListener('keydown', onKeyDown)
  }

  return { html, bind, afterRender, results, openFormat }
}
