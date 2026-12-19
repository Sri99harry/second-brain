import { get, openCinemaNotebook, openCinemaDetails, captureLocalOwner } from "../store.js";
import { esc } from "../util.js";
import { hasTmdbKey, searchTmdbAny } from "../media.js";
import { editable, lists, kindOf, metadataFor, manualUpdate, refreshMetadata } from "../cinema/metadata.js";

const display = v => Array.isArray(v) ? v.join(", ") : String(v ?? "");
export function mountMetadata(root, id, redraw) {
  const original = get(id);
  const current = captureLocalOwner();
  function check() {
    if (!root.isConnected || !current() || get(id) !== original) throw Error("Reopen the title before saving.");
  }
  const data = openCinemaDetails(id).metadata;
  const {node,sources} = metadataFor(original,data);
  const {meta} = node;
  const linked = meta.tmdbId;
  const available = hasTmdbKey();
  const kind = kindOf(node);
  const source = key => sources[key] === "TMDB" ? "TMDB " + (data.updated?.[key]?.slice(0,10) || "") : sources[key];
  const inputs = Object.entries(editable).map(([key,label])=>{
    const value = esc(display(meta[key]));
    const field = key === "overview" ? `<textarea class="input" name="overview">${value}</textarea>` :
      `<input class="input" name="${key}" value="${value}" ${key==="year"?'type="number" min="1870" max="2200"':key==="releaseDate"?'type="date"':""}>`;
    return `<label class="label">${label} · ${esc(source(key))}${field}</label>
      ${sources[key]==="Manual" ? `<label><input type="checkbox" data-reset="${key}"> Remove override</label>` : ""}`;
  }).join("");
  const other = Object.keys(sources).filter(k=>!(k in editable) && sources[k]!=="Unknown")
    .map(k=>esc(k+" · "+source(k))).join(" / ");
  root.innerHTML = `<div class="panel-head"><h2>Title metadata</h2></div>
    <p class="hint">Saved on this device for this account. Existing values and manual corrections are protected. Empty provider responses keep previous details.</p>
    <p class="hint">${linked ? esc("TMDB "+kind+" #"+linked) : "No TMDB match linked"}${data?.checkedAt ? " · Checked "+esc(data.checkedAt.slice(0,10)) : ""}</p>
    ${available ? `<form data-lookup>
      <label class="label">Availability country (two-letter code)<input name="region" class="input" required pattern="[A-Za-z]{2}" maxlength="2" value="${esc(openCinemaNotebook().upcoming.find(r=>r.id==="preferences")?.region || meta.watchProviders?.region || "IN")}"></label>
      ${linked ? "" : `<label class="label">Title to find<input class="input" name="query" required value="${esc(node.title)}"></label>`}
      <button class="btn btn-primary" type="submit">${linked ? "Refresh TMDB" : "Find on TMDB"}</button>
      <div data-matches></div></form>` : '<p class="hint">TMDB lookup is not configured. Manual editing works offline.</p>'}
    <p role="status" aria-live="polite"></p>
    <details data-corrections><summary>Manual corrections and sources</summary>
      <p class="hint">Separate list items with commas. Only changed fields become manual overrides.</p>
      <form data-overrides>${inputs}<p class="hint">${other}</p><button class="btn btn-primary" type="submit">Save corrections</button></form>
    </details>
    <p class="hint">This product uses the TMDB API but is not endorsed or certified by TMDB. Availability data via JustWatch.</p>`;
  const message = root.querySelector("[role=status]");
  const form = root.querySelector("[data-overrides]");
  const lookup = root.querySelector("[data-lookup]");
  const changed = new Set();
  form.oninput = event => changed.add(event.target.name || event.target.dataset.reset);
  form.onsubmit = event => {
    event.preventDefault();
    try {
      check();
      const changes = {};
      const reset = [...form.querySelectorAll("[data-reset]:checked")].map(el=>el.dataset.reset);
      for (const [key,raw] of new FormData(form)) {
        if (!changed.has(key) || reset.includes(key) || raw === display(meta[key])) continue;
        const value = raw.trim();
        changes[key] = lists.has(key) ? [...new Set(value.split(",").map(v=>v.trim()).filter(Boolean))] :
          key==="year" ? Number(value) || null : value;
      }
      const record = openCinemaDetails(id);
      if (JSON.stringify(record.metadata)!==JSON.stringify(data)) throw Error("Metadata changed. Reopen this title.");
      record.save({metadata:manualUpdate(original,data,changes,reset)});
      redraw("Manual corrections saved.");
    } catch(error) { message.textContent=error.message; }
  };
  if (!lookup) return;
  async function run(pick) {
    if (changed.size) { message.textContent="Save your corrections before refreshing."; return; }
    const region = lookup.elements.region.value.toUpperCase();
    if (!lookup.reportValidity()) return;
    const matches = lookup.querySelector("[data-matches]");
    matches.replaceChildren();
    message.textContent="Checking TMDB…";
    for (const field of root.querySelectorAll("button,input,textarea")) field.disabled=true;
    try {
      check();
      if (pick) {
        const result = await refreshMetadata(id,pick,region);
        check();
        redraw(result.watchProviders ? "TMDB details saved." : "Details saved. Availability lookup incomplete. Previous listings retained.");
      } else {
        const hits = (await searchTmdbAny(lookup.elements.query.value.trim())).filter(p=>p.mediaType===kind);
        check();
        message.textContent=hits.length ? "Choose the exact title to link." : "No matches for this format.";
        for (const hit of hits.slice(0,12)) {
          const button = document.createElement("button");
          button.type="button";
          button.className="btn btn-quiet";
          button.textContent=[hit.title,hit.year || "Unknown year",hit.mediaType,"#"+hit.tmdbId].join(" · ");
          if (hit.thumb) {
            const img = document.createElement("img");
            img.src=hit.thumb;
            img.width=36;
            img.alt="";
            img.referrerPolicy="no-referrer";
            button.prepend(img);
          }
          button.onclick=()=>run(hit);
          matches.append(button);
        }
      }
    } catch(error) { message.textContent=error.message || "Could not load metadata."; }
    finally { for (const field of root.querySelectorAll("button,input,textarea")) field.disabled=false; }
  }
  lookup.onsubmit = event => {
    event.preventDefault();
    run(linked ? {mediaType:kind,tmdbId:linked} : null);
  };
}
