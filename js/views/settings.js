import { clearAll, exportData, getSettings, importData, setSettings, stats, storageStatus } from "../store.js";
import { wireNotionCard } from "./notion-card.js";
import { fillCardHtml, wireFillCard } from "./tmdb-fill.js";
import { bookFillCardHtml, wireBookFillCard } from "./books-fill.js";
import { hasFirebaseKey } from "../firebase-config.js";
import { syncEmail, syncStatus } from "../sync.js";
import { auth, signOut } from "../firebase.js";

const SYNC_LABEL = {
  idle: "Not syncing",
  connecting: "Connecting…",
  syncing: "Syncing…",
  synced: "Synced",
  offline: "Offline — saved here",
  error: "Sync needs attention",
};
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
          Export every node — titles, bodies, tags, links and type-specific meta — as one JSON file. Import it on
          another device, or keep it somewhere safe.
        </p>
        <label class="check">
          <input type="checkbox" id="include-keys" />
          Include API keys in the file (off by default — a backup file is portable)
        </label>
        <div class="row">
          <button class="btn btn-primary" type="button" id="export-backup">Export full backup (JSON)</button>
          <label class="btn btn-quiet" style="cursor: pointer">
            Import backup
            <input type="file" id="import-file" accept="application/json,.json" hidden />
          </label>
        </div>
        <p class="hint" id="backup-status">${counts.nodes} nodes ready to export.</p>
      </section>

      <section class="card" aria-labelledby="notion-heading" id="notion-card"></section>

      <section class="card" aria-labelledby="sync-heading">
        <h2 id="sync-heading">Private lock &amp; sync</h2>
        <p>
          Signed in as <strong>${esc(syncEmail() || "your Google account")}</strong>. Only that address opens this
          index — the Firestore rule checks it on every read and write, not just here in the browser.
        </p>
        <div class="row" style="justify-content: space-between">
          <span class="sync-pill" id="sync-pill" data-state="${esc(syncStatus())}">
            ${esc(SYNC_LABEL[syncStatus()] ?? "Not syncing")}
          </span>
          <button class="btn btn-quiet btn-sm" type="button" id="sign-out">Sign out</button>
        </div>
        <p class="hint">
          Notes live in <code>users/&lt;uid&gt;/nodes</code> in Firestore and are mirrored in this browser, so the phone
          and the laptop read the same index. A capture made offline waits in IndexedDB and uploads itself.
        </p>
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
    setSettings({ geminiKey: gemini.value.trim(), tmdbKey: tmdb.value.trim(), youtubeKey: youtube.value.trim() });
    renderSettings(view);
    toast("Keys saved to this browser");
  });

  view.querySelector("#clear-keys").addEventListener("click", () => {
    if (!window.confirm("Remove all saved keys from this browser?")) return;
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
          : `A newer build (${live}) is on the server. Reload twice to pick it up.`;
    } catch (error) {
      status.textContent = `Could not reach the server: ${error.message}.`;
    } finally {
      button.disabled = false;
    }
  });

  view.querySelector("#export-backup").addEventListener("click", () => {
    const includeKeys = view.querySelector("#include-keys").checked;
    const payload = exportData({ includeKeys });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 10);
    const link = document.createElement("a");
    link.href = url;
    link.download = `second-brain-backup-${stamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    view.querySelector("#backup-status").textContent = `Exported ${payload.nodes.length} nodes${
      includeKeys ? " with keys" : " without keys"
    }.`;
    toast("Backup downloaded");
  });

  view.querySelector("#import-file").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const count = Array.isArray(payload) ? payload.length : payload?.nodes?.length ?? 0;
      if (!count) throw new Error("That file has no nodes.");
      if (!window.confirm(`Replace this brain with ${count} nodes from “${file.name}”?`)) return;
      const total = importData(payload, { mode: "replace" });
      toast(`Imported ${total} nodes`);
    } catch (error) {
      window.alert(`Import failed: ${error.message}`);
    } finally {
      event.target.value = "";
    }
  });

  // The card keeps its plan and its last result in module state, so a repaint
  // after the import's store write shows the result instead of a blank card.
  wireNotionCard(view.querySelector("#notion-card"), { hasMedia });

  view.querySelector("#wipe-all").addEventListener("click", () => {
    if (!window.confirm(`Delete all ${counts.nodes} nodes from this device and from Firestore?`)) return;
    clearAll();
    renderSettings(view);
    toast("All nodes deleted");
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
});

