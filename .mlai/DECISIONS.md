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
