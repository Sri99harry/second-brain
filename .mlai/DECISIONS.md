# Decisions

## Bulk linker: one shared sheet, DOM-free lib (v47)
- `js/link-lib.js` (no storage imports) holds `LINK_HOSTS`, `bulkCandidates`, `bulkMatch`, `bulkLinkUpdates`; `para-check.mjs` covers the batch logic in Node.
- The picker is a `.sheet-layer`/`.sheet` appended to `document.body` (state in a module-level `bulkState` in `js/views/node.js`), so a `renderNode` repaint never tears it down.
- `noteActions()` is shown for project, area, notebook and topic (not resource); area→project linking REPLACES the project's previous area ("one project, one area"), same as the header dropdown.
- Batch write is `save(update, { silent: true })` per node + one `flush()`; `flush()` false ⇒ quota toast, never a silent loss.

## Bulk linker: title-only search and Contents pages (v48)
- `bulkMatch` takes `titleOnly`; the library default stays `false` so the v47 body/tag assertions hold, and only the sheet opens with it ON (with `hideLinked` ON too).
- A Contents source is any non-task page titled `Contents…` or holding 5+ distinct outgoing links; `contentsSources`/`contentsLabel`/`contentsSelection` live in `link-lib.js` and take the node, not the dropdown's wrapper object.
- Generic titles (`Contents`, `Welcome`, `Introduction`, …) get a hint in the option text — the first linked page that resolves — because a Notion export holds several course hubs all named `Contents`.
- Contents selection UNIONS with manual ticks; `Clear` resets both. Links to tasks, media or missing pages count as “not linkable here”.

## Notion view blocks and stubs (v48)
- `stripViewBlocks` recognises `[x](notion.so/…)`, `[Untitled](Untitled.md)` and `[[Untitled]]`, but only when view option lines (`filters:`/`sort:`…) follow; a lone view link is left alone. A dropped block also drops the lone `### Tasks`/`### Resources`/`### Notes` heading above it.
- `notionViewCleanup(nodes)` is the maintenance pass behind Settings → “Clean Notion view blocks”: prose-carrying pages only get their blocks stripped, and an `Untitled` page is deleted only when it is empty, untagged and nothing still links to `[[Untitled]]`.
- `remove(id, { silent: true })` lets that batch run as one write + one `flush()`.

## Media hubs and the detail sheet (v53)
- Books shelves are disjoint: `On Hold` (statuses “On hold”, “On Hold”, “Paused”) is its own card, so `Reading` excludes those spellings and every book sits on exactly one status card. The card is `onlyIfUsed`, so it stays hidden while nothing is paused. Imported statuses are never dropped from the filter — `Rewatch` stays a Cinema shelf.
- `js/views/media-detail.js` reads a stored “8/10” `ratingLabel` when `meta.rating` is absent, because imported titles carry only the label; editing writes both.
- `.hub-selects` wraps and its selects are `max-width: min(160px, 100%)`; at 390px two 160px selects in a 358px row pushed the document to 415px otherwise.
- The probes' `overlaps()` compares rects intersected with every clipping ancestor, so tabs spilling inside the horizontal `.hub-tabs` strip are not reported as clashes with the filters beside it.

## Cinema portal: rendered machine, two states (v57, portal scene rebuilt in v59)
- `#/cinema` renders one `.projector-canvas` inside `.portal-hero`. State A: `#portal-ring` has the `hidden` attribute and `display:none`; State B: `renderPortal` clears `hidden`, then adds `.is-lit` on the next frame so the cards' opacity/transform transitions actually run.
- Desktop (≥900px) turns `.portal-ring` into `display: contents` so its eight cards are placed into the stage grid by `data-side` + `--row` (01/08/07/06 left, 02/03/04/05 right); below 900px the same markup is a 2-column grid and the badges are hidden, because two badges would share each 16px gutter.
- `cinema-probe.html` prints `PORTAL A OK` / `PORTAL B OK` (ring display, visible node count, filament count, lit-pixel count, engine, machine bounding box) so both states are assertable text in the browser check.
- v57's pre-keyed PNG and its `PROJECTOR_ANCHORS` are gone; `js/projector-renderer.js` owns the machine instead (see v59).

## Cinema projector: WebGL engine with a canvas fallback (v59)
- `three@0.187.0` is vendored at `js/vendor/three.module.min.js` (esbuild-minified from `build/three.module.js`, MIT header kept) and precached in `sw.js`. A CDN `import()` was rejected earlier: `cdn.jsdelivr.net` is not on the sandbox allowlist and a CDN URL can never be precached, so offline users would always get the fallback.
- `createProjectorRenderer(canvas)` is a facade. It `import()`s Three, tries a detached probe canvas for WebGL support, then builds `createWebglEngine`; on no support, import failure or a thrown renderer it falls back to the old 2D point cloud (`createCanvasEngine`). The real canvas is never given a `2d` context before WebGL is ruled out — a canvas locked to 2D can never host WebGL.
- Both engines expose the same API (`resize, aim, setLit, project, lensPoint, anchorPoint, sample, start, stop, destroy`), so `js/views/cinema.js` is engine-agnostic. The view reads boxes and points from `renderer.canvas` because a fallback may swap the element.
- Framing: the machine pivots about its own bounding-box centre (`pivot` group), then `autoframe()` solves camera distance and offset from the projected corners of the box. The earlier sphere fit and a lit-pixel measurement both misframed (the dark plinth falls below the pixel threshold and biases the centre upward), so corners, not pixels, drive the fit.
- Eight filaments end on `MACHINE_ANCHORS[i]` projected through the live matrix (`followAnchors`), not all on the lens point; `lensPoint()` is kept for the beam origin.
- Lighting: `HemisphereLight` + cool rim + warm gold key, plus a procedural equirect `PMREMGenerator` environment — `MeshStandardMaterial` at `metalness 0.75 / roughness 0.32` reads black without something to reflect.
- `sample()` renders once and returns `{engine, lit, box}`; the probe uses it because `getContext("2d")` returns null on a WebGL canvas.
