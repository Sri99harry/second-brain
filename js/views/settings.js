import {exportSettingsBackup} from "../backup-export.js";
import { previewBackup, recheckBackupPreview, hasPendingPreviewRelease, releasePreviewSuspension, safePreviewError } from "../backup-preview.js";
import { clearAll, getSettings, setSettings, stats, storageStatus } from "../store.js";
import { wireNotionCard } from "./notion-card.js";
import { fillCardHtml, resetTmdbConnection, wireFillCard } from "./tmdb-fill.js";
import { bookFillCardHtml, wireBookFillCard } from "./books-fill.js";
import { hasFirebaseKey } from "../firebase-config.js";
import { cinemaSyncActive, syncEmail, syncStatus } from "../sync.js";
import { auth, signOut } from "../firebase.js";

const SYNC_LABEL = {
  "update-required": "Sync paused — update required to read newer records",
  idle: "Not syncing",
  connecting: "Connecting…",
  syncing: "Syncing…",
  synced: "Synced",
  offline: "Offline — saved here",
  "quota-paused": "Firestore quota exhausted. Changes are saved on this device.",
  "reconnect-paused": "Sync paused after connection failures. Changes are saved on this device.",
  error: "Sync needs attention",
};
const syncCanRetry = state => state === "quota-paused" || state === "reconnect-paused";
const cinemaSyncLabel = () => cinemaSyncActive()
  ? "Cinema cloud sync is connected. Saved personal Cinema changes use this connection."
  : "Cinema cloud sync is disconnected or disabled. Personal Cinema changes stay on this device until it is available.";
import { errorBanner } from "../rows.js";
import { esc, toast } from "../util.js";

const BUILD = document.querySelector('meta[name="sb-build"]')?.content ?? "dev";

async function latestBuild() {
  const response = await fetch(`index.html?_=${Date.now()}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`the server answered ${response.status}`);
  const text = await response.text();
  const match = /name="sb-build"\s+content="([^"]+)"/.exec(text);
  return match ? match[1] : "";
}

function keyState(isSet) {
  return `<span class="key-state${isSet ? " is-set" : ""}">${isSet ? "saved on this device" : "not set"}</span>`;
}

export function renderSettings(view) {
  const settings = getSettings();
  const counts = stats();
  // A brain that already keeps films and books defaults to leaving the export's
  // catalog out: those entries are curated (TMDB / Open Library art and ids).
  const hasMedia = ["movie", "series", "book", "cinema"].some((type) => counts.byType[type]);

  view.innerHTML = `
    <div class="section-head" style="margin-bottom: var(--s4)">
      <h1 class="page-title">Settings</h1>
      <span class="count">Day four</span>
    </div>

    <div class="stack">
      ${
        storageStatus() === "error"
          ? errorBanner(
              "This browser refused to save. Storage may be full or blocked (private mode) — export a backup before adding more.",
            )
          : ""
      }

      <section class="card" aria-labelledby="keys-heading">
        <h2 id="keys-heading">API keys</h2>
        <p>
          Paste your own free keys. They are stored in this browser's localStorage only — never in the code. The
          media shelves read the TMDB key on this device; the Brain Agent reads the Gemini key.
        </p>

        <div class="field">
          <label class="label" for="gemini-key">Gemini API key</label>
          <input class="input" id="gemini-key" type="password" autocomplete="off" spellcheck="false" placeholder="AIza…" value="${esc(settings.geminiKey)}" />
          <div class="row" style="justify-content: space-between">
            ${keyState(Boolean(settings.geminiKey))}
            <span class="hint">Powers the Brain Agent bar on Home.</span>
          </div>
        </div>

        <div class="field">
          <label class="label" for="tmdb-key">TMDB API key</label>
          <input class="input" id="tmdb-key" type="password" autocomplete="off" spellcheck="false" placeholder="TMDB v3 key" value="${esc(settings.tmdbKey)}" />
          <div class="row" style="justify-content: space-between">
            ${keyState(Boolean(settings.tmdbKey))}
            <span class="hint">Used to auto-fill movie and series shelves.</span>
          </div>
        </div>

        <div class="field">
          <label class="label" for="youtube-key">YouTube Data API key</label>
          <input class="input" id="youtube-key" type="password" autocomplete="off" spellcheck="false" placeholder="AIza…" value="${esc(settings.youtubeKey)}" />
          <div class="row" style="justify-content: space-between">
            ${keyState(Boolean(settings.youtubeKey))}
            <span class="hint">Reads playlist names and tracklists for Playlists.</span>
          </div>
        </div>

        <div class="row">
          <button class="btn btn-primary" type="button" id="save-keys">Save keys</button>
          <button class="btn btn-quiet" type="button" id="clear-keys">Clear keys</button>
        </div>
      </section>

      ${fillCardHtml()}

      ${bookFillCardHtml()}

      <section class="card" aria-labelledby="backup-heading">
        <h2 id="backup-heading">Backup</h2>
        <p>
          Export every node — titles, bodies, tags, links and type-specific meta — as one JSON file. Keep it somewhere safe, or inspect a backup before any future recovery.
        </p>
        <p class="hint">Exports are device-scoped. SHA-256 checks file integrity; source authenticity and complete account history are unverified. Credentials are excluded.</p>
        <div class="row">
          <button class="btn btn-primary" type="button" id="export-backup">Export full backup (JSON)</button>
          <label class="btn btn-quiet" style="cursor: pointer">
            Preview backup
            <input type="file" id="import-file" accept="application/json,.json" hidden />
          </label>
        </div>
        <p class="hint" id="backup-status">${counts.nodes} nodes ready to export.</p>
        <div id="backup-preview" aria-live="polite"></div>
      </section>

      <section class="card" aria-labelledby="notion-heading" id="notion-card"></section>

      <section class="card" aria-labelledby="sync-heading">
        <h2 id="sync-heading">Private lock &amp; sync</h2>
        <p>
          Signed in as <strong>${esc(syncEmail() || "your Google account")}</strong>. Only that address opens this
          index — the Firestore rule checks it on every read and write, not just here in the browser.
        </p>
        <div class="row" style="justify-content: space-between">
          <span class="sync-pill" id="sync-pill" role="status" data-state="${esc(syncStatus())}">
            ${esc(SYNC_LABEL[syncStatus()] ?? "Not syncing")}
          </span>
          <button class="btn btn-quiet btn-sm" type="button" id="retry-sync-connection"${syncCanRetry(syncStatus()) ? "" : " hidden"}>Retry synchronization</button>
          <button class="btn btn-quiet btn-sm" type="button" id="sign-out">Sign out</button>
        </div>
        <p class="hint">
          Notes live in <code>users/&lt;uid&gt;/nodes</code> in Firestore and are mirrored in this browser, so the phone
          and the laptop read the same index. Local edits queue for synchronization when the connection is ready.
        </p>
        <p class="hint" id="sync-quota-hint"${syncStatus() === "quota-paused" ? "" : " hidden"}>Retry after Firestore's daily quota resets and reads are available again.</p>
        <p class="hint" id="cinema-sync-hint">${esc(cinemaSyncLabel())}</p>
        <hr class="divider" />
        <p class="hint">
          Firebase key on this device: <code>${hasFirebaseKey ? "saved" : "missing"}</code>. The Gemini, TMDB and
          YouTube keys
          above stay in this browser only — notes sync, credentials do not.
        </p>
      </section>

      <section class="card" aria-labelledby="storage-heading">
        <h2 id="storage-heading">Storage</h2>
        <p>
          This device keeps a full copy in <code>localStorage</code>, key <code>sb:v1:nodes</code>, so the app opens
          and captures without a connection. Firestore holds the copy both devices read; a backup file is still the
          copy that survives deleting everything.
        </p>
        <div class="row">
          <span class="meta-text">${counts.nodes} nodes · ${counts.links} links · ${counts.tags} tags</span>
        </div>
        <hr class="divider" />
        <div class="row" style="justify-content: space-between">
          <span class="hint">Build <code>${esc(BUILD)}</code></span>
          <button class="btn btn-quiet btn-sm" type="button" id="check-build">Check for updates</button>
        </div>
        <p class="hint" id="build-status">A device running an older cached build is the usual cause of a button that does nothing.</p>
        <hr class="divider" />
        <div class="row">
          <button class="btn btn-danger" type="button" id="wipe-all">Delete all nodes</button>
          <span class="hint">Export first. This cannot be undone.</span>
        </div>
      </section>

      <section class="card" aria-labelledby="agent-heading">
        <h2 id="agent-heading">Brain Agent</h2>
        <p>
          The bar on Home sends your question to <code>gemini-3.8-flash</code> through the Gemini REST API, directly
          from this browser. Before it calls out, <code>js/agent.js</code> ranks your saved nodes locally and sends
          only the most relevant ones — title, type, rating, tags and a short snippet — so the request stays small as
          the brain grows.
        </p>
        <p class="hint">
          Answers cite nodes as <code>[[Title]]</code> and those citations are links. The key above is the only thing
          that leaves this device; the notes go with the question and nowhere else.
        </p>
      </section>
    </div>
  `;

  const gemini = view.querySelector("#gemini-key");
  const tmdb = view.querySelector("#tmdb-key");
  const youtube = view.querySelector("#youtube-key");

  wireFillCard(view);
  wireBookFillCard(view);

  view.querySelector("#save-keys").addEventListener("click", () => {
    if (settings.tmdbKey !== tmdb.value.trim()) resetTmdbConnection();
    setSettings({ geminiKey: gemini.value.trim(), tmdbKey: tmdb.value.trim(), youtubeKey: youtube.value.trim() });
    renderSettings(view);
    toast("Keys saved to this browser");
  });

  view.querySelector("#clear-keys").addEventListener("click", () => {
    if (!window.confirm("Remove all saved keys from this browser?")) return;
    resetTmdbConnection();
    setSettings({ geminiKey: "", tmdbKey: "", youtubeKey: "" });
    renderSettings(view);
    toast("Keys removed");
  });

  view.querySelector("#check-build").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    const status = view.querySelector("#build-status");
    button.disabled = true;
    status.textContent = "Checking the server…";
    try {
      const live = await latestBuild();
      status.textContent = !live
        ? "Could not read the build stamp on the server."
        : live === BUILD
          ? `Up to date — build ${live} on this device and on the server.`
          : `Build ${live} is available. Save your work and use the update prompt.`;
      if (live && live !== BUILD) window.dispatchEvent(new Event("sb:check-update"));
    } catch (error) {
      status.textContent = `Could not reach the server: ${error.message}.`;
    } finally {
      button.disabled = false;
    }
  });

  view.querySelector("#export-backup").addEventListener("click", async event => {
    const button = event.currentTarget, status = view.querySelector("#backup-status");
    button.disabled = true;
    status.textContent = "Preparing verified local snapshot…";
    try {
      const {json, manifest} = await exportSettingsBackup();
      const url = URL.createObjectURL(new Blob([json], {type:"application/json"}));
      const link = document.createElement("a");
      link.href = url;
      link.download = "second-brain-backup-" + new Date().toISOString().slice(0,10) + ".json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      const cinema = manifest.counts.cinemaRecords == null ? "" :
        " · " + manifest.counts.cinemaRecords + " Cinema records · " + manifest.counts.cinemaDeletes + " Cinema deletions" +
        (manifest.counts.cinemaUnresolved ? " · " + manifest.counts.cinemaUnresolved + " unresolved Cinema versions" : "");
      status.textContent = "Exported " + manifest.counts.nodes + " nodes" + cinema + " · device scope · integrity checked · source unverified.";
      toast("Backup downloaded");
    } catch {
      status.textContent = "Export could not be completed safely. Check ownership, storage and synchronization, then retry.";
    } finally { button.disabled = false; }
  });


  const releaseButton = document.createElement("button");
  releaseButton.type = "button";
  releaseButton.className = "btn btn-quiet";
  releaseButton.textContent = "Retry releasing preview suspension";
  releaseButton.hidden = !hasPendingPreviewRelease();
  view.querySelector("#backup-preview").after(releaseButton);
  releaseButton.addEventListener("click", async () => {
    releaseButton.disabled = true;
    try {
      if (!await releasePreviewSuspension()) throw Error("Synchronization is still unresolved");
      releaseButton.hidden = true;
      view.querySelector("#backup-preview").textContent = "Preview suspension released.";
    } catch (error) { view.querySelector("#backup-preview").textContent = safePreviewError(error); }
    finally { releaseButton.disabled = false; }
  });
  view.querySelector("#import-file").addEventListener("change", async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    const panel = view.querySelector("#backup-preview");
    panel.replaceChildren();
    panel.textContent = "Checking backup and destination…";
    try {
      if (file.size > 20 * 1024 * 1024) throw Error("Backup exceeds the 20 MB preview limit");
      const preview = await previewBackup(file);
      if (!panel.isConnected) return;
      panel.replaceChildren();
      const heading = document.createElement("h3");
      heading.textContent = "Recovery preview";
      panel.append(heading);
      const summary = document.createElement("p");
      summary.textContent = "Potential additions: " + preview.publicationCandidates.length
        + " · Unchanged: " + preview.unchanged.length + " · Conflicts: " + preview.conflicts.length
        + " · Restricted: " + (preview.unsupportedRecords.length + preview.deletionRestrictions.length);
      panel.append(summary);
      if (preview.cinema) {
        const cinema = document.createElement("p");
        cinema.textContent = "Cinema review only · " + preview.cinema.records + " records including " +
          preview.cinema.legacy + " legacy · " + preview.cinema.deletions + " deletions" +
          (preview.cinema.unresolved ? " · " + preview.cinema.unresolved + " unresolved versions" : "") +
          ". No Cinema changes will be applied.";
        panel.append(cinema);
      }
      const details = document.createElement("ul");
      for (const [label, rows] of [["Potential addition",preview.publicationCandidates],
          ["Unchanged",preview.unchanged],["Conflict",preview.conflicts],
          ["Restricted",preview.unsupportedRecords],["Deletion restriction",preview.deletionRestrictions]]) {
        for (const row of rows) {
          const item = document.createElement("li");
          item.textContent = label + ": " + (row.id || "unknown") + " — " + (row.reason || "");
          details.append(item);
        }
      }
      panel.append(details);
      const status = document.createElement("p");
      status.textContent = preview.globalBlockers.length
        ? "Blocked: " + preview.globalBlockers.join(", ")
        : "Preview only. Restore publication is disabled.";
      panel.append(status);
      const recheck = document.createElement("button");
      recheck.type = "button"; recheck.className = "btn btn-quiet";
      recheck.textContent = "Recheck preview";
      recheck.addEventListener("click", async () => {
        recheck.disabled = true;
        try {
          const result = await recheckBackupPreview(preview);
          status.textContent = result.stale || !result.approved
            ? "Preview is blocked or stale: " + result.reasons.join(", ")
            : "Preview remains current. Restore publication is disabled.";
        } catch (error) { status.textContent = "Recheck blocked: " + safePreviewError(error); releaseButton.hidden = !hasPendingPreviewRelease(); }
        finally { recheck.disabled = false; }
      });
      panel.append(recheck);
    } catch (error) { panel.textContent = "Preview unavailable: " + safePreviewError(error); releaseButton.hidden = !hasPendingPreviewRelease(); }
    finally { event.target.value = ""; }
  });

  // The card keeps its plan and its last result in module state, so a repaint
  // after the import's store write shows the result instead of a blank card.
  wireNotionCard(view.querySelector("#notion-card"), { hasMedia });

  view.querySelector("#wipe-all").addEventListener("click", () => {
    if (!window.confirm(`Delete all ${counts.nodes} nodes from this device and from Firestore?`)) return;
    if (clearAll() === false) return toast("Update required. Protected records were kept.");
    renderSettings(view);
    toast("All nodes deleted");
  });

  view.querySelector("#retry-sync-connection")?.addEventListener("click", () => {
    if (navigator.onLine === false) {
      toast("Connect to the internet before retrying synchronization.");
      return;
    }
    window.dispatchEvent(new Event("sb:retry-sync-connection"));
  });
  view.querySelector("#sign-out")?.addEventListener("click", async () => {
    const button = view.querySelector("#sign-out");
    if (button) button.disabled = true;
    try {
      await signOut(auth);
    } catch {
      /* the reload below still locks the screen */
    }
    location.reload();
  });
}

window.addEventListener("sb:sync", () => {
  const pill = document.getElementById("sync-pill");
  if (!pill) return;
  const state = syncStatus();
  pill.dataset.state = state;
  pill.textContent = SYNC_LABEL[state] ?? "Not syncing";
  const cinemaHint = document.getElementById("cinema-sync-hint");
  if (cinemaHint) cinemaHint.textContent = cinemaSyncLabel();
  document.getElementById("retry-sync-connection")?.toggleAttribute("hidden", !syncCanRetry(state));
  document.getElementById("sync-quota-hint")?.toggleAttribute("hidden", state !== "quota-paused");
});

