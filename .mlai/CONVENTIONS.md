# Conventions

## Guards (added after a mistake repeated)
- Report a test, build or fix as passing only after running it in the same task; quote the command and its result, and write "Not verified:" otherwise.
- Before calling UI work done, render it in the browser at 390px and 1280px and check overflow, clipped text, overlap and contrast.

## Markup
- Never nest an `<a>` in an `<a>`: the browser hoists the inner one out of the row and the layout breaks. When a row needs a second link (Cinema's "Adapted from"), make the row a `<div class="node-row node-row-link">` and let `.node-title::after` stretch over it; the inner link gets `position: relative; z-index: 1`.
- Anything with a link inside it cannot use `.node-snippet`: that class is a `-webkit-box` line clamp, and it blockifies an inline `<a>` child so the link drops out of the clamped box. Use `.node-adapt` for that line.

## Narrow widths (≤640px)
- Chip rows (`.cinema-pills`, `.cinema-typebar`) and header buttons (`.cinema-head .btn`) must be `white-space: nowrap` with `flex: 0 0 auto`. Without it, labels like "Library tools" and "All 10" wrap to two lines and the browser layout check reports a dozen overlaps.
- Verify Cinema in a temporary probe page that seeds `localStorage` and calls `renderCinema` directly (the real `#/cinema` route sits behind the Firebase sign-in lock, and `www.gstatic.com` is blocked in the sandbox). Add a small geometry self-check that prints "GEOM OK" so overlaps become assertable text; delete the probe before committing.
- Before finishing, stop the servers and background commands you started; long-lived work goes in a job or the preview.
