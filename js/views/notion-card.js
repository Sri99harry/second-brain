// The Notion import card: its markup, its module state and its wiring.
// Every store write repaints the whole Settings page, so the plan, the result
// and the last status live out here — a repaint redraws them instead of
// resetting the card the moment "Import" is pressed.
import {
  applyImport,
  breakdownText,
  buildImportPlan,
  duplicateProjectNotes,
  notionViewCleanup,
  summarise,
  unzip,
} from "../notion-import.js";
import { all, flush, remove, save } from "../store.js";
import { esc, toast } from "../util.js";

const state = {
  files: null,
  plan: null,
  result: null,
  status: "Nothing chosen yet.",
  error: "",
  progress: null,
  running: false,
  applied: false,
  skipMedia: false,
};

let root = null;
let initialised = false;

export function notionImportState() {
  return { ...state };
}

function statusText() {
  if (state.running) return state.progress ? `Importing ${state.progress.done} of ${state.progress.total}…` : "Importing…";
  return state.error || state.status;
}

function linkLines(plan) {
  const summary = summarise(plan);
  const lines = [
    `Areas linked to Projects: ${summary.links.areasToProjects}`,
    `Notes linked to Projects: ${summary.links.notesToProjects}`,
    `Notes linked to Areas: ${summary.links.notesToAreas}`,
    `Notebooks linked to Areas: ${summary.links.notebooksToAreas}`,
    `Notes linked to Notebooks: ${summary.links.notesToNotebooks}`,
    `Notes linked to Topics: ${summary.links.notesToTopics}`,
  ];
  if (plan.counts?.folderLinks) lines.push(`Filed by folder: ${plan.counts.folderLinks}`);
  return lines;
}

// A `Key: Value` line the importer does not know stays in the page's prose; it is
// listed here so a property that did not arrive is visible instead of silent.
function unrecognisedLines(entries) {
  if (!entries?.length) return "";
  const total = entries.reduce((sum, entry) => sum + entry.keys.length, 0);
  const items = entries
    .map((entry) => `<li><code>${esc(entry.path)}</code> — ${entry.keys.map(esc).join(", ")}</li>`)
    .join("");
  return `<p class="hint">${total} property line${total === 1 ? "" : "s"} not recognised (kept as prose):</p>
    <ul class="notion-lines">${items}</ul>`;
}

let cleanupCache = { key: "", result: { updates: [], stubs: [] } };

// The cleanup counts walk every page, so they are memoised until the store's
// size or newest write changes — a repaint during an import stays cheap.
function cleanupSummary() {
  const nodes = all();
  const newest = nodes.reduce((latest, node) => (String(node.updatedAt ?? "") > latest ? String(node.updatedAt) : latest), "");
  const key = `${nodes.length}:${newest}`;
  if (cleanupCache.key !== key) cleanupCache = { key, result: notionViewCleanup(nodes) };
  return cleanupCache.result;
}

function maintenanceHtml() {
  const { updates, stubs } = cleanupSummary();
  const notes = updates.length === 1 ? "1 note still carries" : `${updates.length} notes still carry`;
  const stubsText = `${stubs.length} empty Untitled note${stubs.length === 1 ? "" : "s"}`;
  return `<p class="hint" id="notion-clean-line">${esc(`${notes} Notion view blocks · ${stubsText}`)}</p>
    <button class="btn btn-quiet btn-sm" type="button" id="notion-clean" ${
      updates.length || stubs.length ? "" : "disabled"
    }>Clean Notion view blocks</button>`;
}

function summaryHtml(plan, result) {
  const summary = summarise(plan);
  const duplicates = duplicateProjectNotes(all());
  const lines = result
    ? [
        ...linkLines(plan),
        `New nodes added: ${result.created} · Existing nodes updated with links: ${result.updated}`,
        ...(result.cleanedLines
          ? [`Cleaned ${result.cleanedLines} metadata lines in ${result.cleanedNotes} note${result.cleanedNotes === 1 ? "" : "s"}`]
          : []),
      ]
    : [...linkLines(plan), `${summary.created} new · ${summary.updated} existing to update (edited prose is kept)`];
  return `<ul class="notion-lines">${lines.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>
    ${unrecognisedLines(summary.unrecognised)}
    ${
      duplicates.length
        ? `<p class="hint">${duplicates.length} note${duplicates.length === 1 ? " duplicates" : "s duplicate"} a project's own page.</p>
           <button class="btn btn-quiet btn-sm" type="button" id="notion-dedupe">Remove duplicate project notes (${duplicates.length})</button>`
        : `<p class="hint">No duplicate project notes.</p>`
    }`;
}

export function notionCardHtml() {
  const plan = state.plan;
  const planned = Boolean(plan?.nodes?.length);
  const showButton = planned && !state.applied;
  const label = state.running ? "Importing…" : `Import ${plan?.nodes?.length ?? 0} nodes`;
  return `<h2 id="notion-heading">Import from Notion</h2>
    <p>
      Upload the zip Notion sends you (export with “No files or images”). Areas, projects, tasks, notes, resources,
      films, series and books come across with their properties; a relation becomes a real
      <code>[[Title]]</code> link, lookup tables are skipped, and importing the export again updates in place
      instead of duplicating.
    </p>
    <div class="row">
      <label class="btn btn-quiet" style="cursor: pointer">
        Choose Notion .zip
        <input type="file" id="notion-file" accept="application/zip,.zip" hidden />
      </label>
      <button class="btn btn-primary" type="button" id="notion-apply" ${showButton ? "" : "hidden"} ${
        state.running ? "disabled" : ""
      }>${esc(label)}</button>
    </div>
    <p class="hint" id="notion-status">${esc(statusText())}</p>
    <label class="check">
      <input type="checkbox" id="notion-skip-media" ${state.skipMedia ? "checked" : ""} />
      Skip Movies &amp; Books (leave out the films, series and books in the zip; the ones already in this brain stay
      untouched)
    </label>
    <div class="notion-summary" id="notion-summary" ${planned ? "" : "hidden"}>${
      planned ? summaryHtml(plan, state.result) : ""
    }</div>
    <div class="notion-maintenance" id="notion-maintenance">${maintenanceHtml()}</div>
    <details id="notion-breakdown" ${planned ? "open" : "hidden"}>
      <summary>Inspect detected CSVs &amp; folders</summary>
      <div class="notion-report" id="notion-report">${plan ? esc(breakdownText(plan)) : ""}</div>
      <button class="btn btn-quiet btn-sm" type="button" id="notion-copy">Copy</button>
    </details>`;
}

function paintProgress() {
  const status = document.getElementById("notion-status");
  if (status && state.running) status.textContent = statusText();
  const button = document.getElementById("notion-apply");
  if (button && state.running) {
    button.disabled = true;
    button.textContent = "Importing…";
  }
}

function repaint() {
  if (!root) return;
  root.innerHTML = notionCardHtml();
  attach();
}

function planNotion() {
  if (!state.files) return;
  const plan = buildImportPlan({ files: state.files, existing: all(), skipMedia: state.skipMedia });
  const summary = summarise(plan);
  state.plan = plan;
  state.result = null;
  state.applied = false;
  state.error = "";
  state.status = plan.nodes.length
    ? `Found ${summary.text}. Nothing is saved until you import.`
    : `${summary.text} This zip may be one part of a larger export — upload the part that holds your databases.`;
  repaint();
}

function attach() {
  const view = root;
  view.querySelector("#notion-skip-media").addEventListener("change", (event) => {
    state.skipMedia = event.target.checked;
    planNotion();
  });

  view.querySelector("#notion-file").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    state.plan = null;
    state.files = null;
    state.result = null;
    state.applied = false;
    state.error = "";
    state.status = `Reading “${file.name}”…`;
    repaint();
    try {
      state.files = await unzip(new Uint8Array(await file.arrayBuffer()));
      planNotion();
    } catch (error) {
      state.status = "";
      state.error = `Could not read that zip: ${error.message}`;
      repaint();
    } finally {
      event.target.value = "";
    }
  });

  view.querySelector("#notion-copy").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    try {
      await navigator.clipboard.writeText(view.querySelector("#notion-report").textContent);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select the text above to copy";
    }
    setTimeout(() => {
      button.textContent = "Copy";
    }, 2500);
  });

  view.querySelector("#notion-apply").addEventListener("click", async (event) => {
    event.preventDefault();
    if (state.running || !state.plan) return;
    const plan = state.plan;
    state.running = true;
    state.progress = null;
    state.error = "";
    paintProgress();
    try {
      const result = await applyImport(plan, {
        // Silent: one persist and one repaint at the end, not a thousand.
        save: (payload) => {
          if (!save(payload, { silent: true })) throw new Error("Could not stage a page for import");
        },
        onProgress: (done, total) => {
          state.progress = { done, total };
          paintProgress();
        },
      });
      if (!flush()) throw new Error("Could not save the import. Check browser storage and retry");
      state.result = result;
      state.applied = true;
      state.status = `Import complete: ${result.created} added, ${result.updated} updated${
        result.cleanedLines ? `, ${result.cleanedLines} metadata lines cleaned` : ""
      }${result.retyped ? `, ${result.retyped} retyped` : ""}`;
      state.error = "";
      toast(`Imported ${result.total} nodes from Notion`);
    } catch (error) {
      state.status = "";
      state.applied = false;
      state.result = null;
      state.error = `Import stopped: ${error.message}`;
    } finally {
      state.running = false;
      state.progress = null;
      repaint();
    }
  });

  view.querySelector("#notion-summary").addEventListener("click", (event) => {
    const button = event.target.closest("#notion-dedupe");
    if (!button) return;
    const duplicates = duplicateProjectNotes(all());
    if (!duplicates.length) return;
    const names = duplicates.slice(0, 5).map((note) => note.title);
    const more = duplicates.length > names.length ? ` and ${duplicates.length - names.length} more` : "";
    if (
      !window.confirm(
        `Delete ${duplicates.length} note${duplicates.length === 1 ? "" : "s"} that duplicate a project's own page?\n\n${names.join(
          " · ",
        )}${more}\n\nThe projects stay; their notes stay. This cannot be undone.`,
      )
    ) {
      return;
    }
    duplicates.forEach((note) => remove(note.id));
    toast(`Removed ${duplicates.length} duplicate notes`);
    repaint();
  });

  view.querySelector("#notion-maintenance").addEventListener("click", (event) => {
    const button = event.target.closest("#notion-clean");
    if (!button) return;
    const { updates, stubs } = cleanupSummary();
    if (!updates.length && !stubs.length) return;
    const names = [...updates.map((item) => item.title), ...stubs.map((item) => item.title)].filter(Boolean);
    const shown = names.slice(0, 5);
    const more = names.length > shown.length ? ` and ${names.length - shown.length} more` : "";
    const parts = [];
    if (updates.length) parts.push(`strip Notion view blocks from ${updates.length} note${updates.length === 1 ? "" : "s"}`);
    if (stubs.length) parts.push(`delete ${stubs.length} empty Untitled note${stubs.length === 1 ? "" : "s"}`);
    if (!window.confirm(`${parts.join(" and ")}?\n\n${shown.join(" · ")}${more}\n\nProse below the blocks stays as it is.`)) {
      return;
    }
    try {
      for (const update of updates) save({ id: update.id, content: update.content }, { silent: true });
      for (const stub of stubs) remove(stub.id, { silent: true });
      const saved = flush();
      cleanupCache = { key: "", result: { updates: [], stubs: [] } };
      state.status = `Cleaned ${updates.length} note${updates.length === 1 ? "" : "s"}, removed ${stubs.length} empty Untitled note${
        stubs.length === 1 ? "" : "s"
      }`;
      state.error = "";
      if (!saved) toast("Storage is full — the cleanup could not be saved.");
      else toast(state.status);
    } catch (error) {
      state.status = "";
      state.error = `Cleanup stopped: ${error.message}`;
    }
    repaint();
  });
}

// Paints the card into `element` and wires it. Called after every Settings
// render; the clock restarts from the module state, never from blank.
export function wireNotionCard(element, { hasMedia = false } = {}) {
  root = element;
  if (!initialised) {
    state.skipMedia = Boolean(hasMedia);
    initialised = true;
  }
  element.innerHTML = notionCardHtml();
  attach();
}

export function refreshNotionCard() {
  repaint();
}
