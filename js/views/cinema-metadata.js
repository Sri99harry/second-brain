import { get, openCinemaNotebook, openCinemaDetails, captureLocalOwner } from "../store.js";
import { esc } from "../util.js";
import { hasTmdbKey, searchTmdbAny } from "../media.js";
import { cinemaRecords, editable, existingMatch, lists, kindOf, metadataFor, manualUpdate, refreshMetadata } from "../cinema/metadata.js";
import { titleVariants } from "../tmdb-bulk.js";

const display = v => Array.isArray(v) ? v.join(", ") : String(v ?? "");
const writerGroups = ["story", "screenplay", "dialogue", "other"];
const writerName = person => typeof person === "string" ? person : person?.name || "";
function writerBuckets(value) {
  return Object.fromEntries(writerGroups.map(group => [
    group,
    Array.isArray(value?.[group]) ? value[group] : group === "other" && value && (Array.isArray(value) || typeof value === "string" || value.name)
      ? [].concat(value) : [],
  ]));
}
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
  const writing = writerBuckets(meta.writers);
  const inputs = Object.entries(editable).map(([key,label])=>{
    if (key === "writers") return `<fieldset><legend>Writing credits · ${esc(source(key))}</legend>${writerGroups.map(group =>
      `<label class="label">${group[0].toUpperCase() + group.slice(1)}<input class="input" name="writers.${group}"
        value="${esc([...new Set(writing[group].map(writerName))].join(", "))}"></label>`).join("")}
      ${sources[key]==="Manual" ? '<label><input type="checkbox" data-reset="writers"> Remove writing override</label>' : ""}</fieldset>`;
    const value = esc(display(meta[key]));
    const field = key === "overview" ? `<textarea class="input" name="overview">${value}</textarea>` :
      `<input class="input" name="${key}" value="${value}" ${key==="year"?'type="number" min="1870" max="2200"':key==="releaseDate"?'type="date"':""}>`;
    return `<label class="label">${label} · ${esc(source(key))}${field}</label>
      ${sources[key]==="Manual" ? `<label><input type="checkbox" data-reset="${key}"> Remove override</label>` : ""}`;
  }).join("");
  const other = Object.keys(sources).filter(k=>!(k in editable) && sources[k]!=="Unknown")
    .map(k=>esc(k+" · "+source(k))).join(" / ");
  root.innerHTML = `<div class="panel-head"><h2>Title metadata</h2></div>
    <p class="hint">Manual corrections sync when Cinema cloud sync is enabled. Provider results are cached on this device. Empty provider responses keep previous details.</p>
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
        if (!changed.has(key) || reset.includes(key)) continue;
        const value = raw.trim();
        if (key.startsWith("writers.")) {
          if (reset.includes("writers")) continue;
          const group = key.slice("writers.".length);
          if (!writerGroups.includes(group)) continue;
          const names = [...new Set(value.split(",").map(name=>name.trim()).filter(Boolean))];
          if (names.join(", ") === [...new Set(writing[group].map(writerName))].join(", ")) continue;
          (changes.writers ??= { ...writing })[group] = names.flatMap(name => {
            const existing = writing[group].filter(person => writerName(person) === name);
            return existing.length ? existing : [name];
          });
          continue;
        }
        if (raw === display(meta[key])) continue;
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
        const variants = titleVariants(lookup.elements.query.value).slice(0, 3);
        const hits = [];
        for (const { query } of variants) {
          const results = await searchTmdbAny(query);
          for (const item of results) {
            if (!hits.some(hit => hit.tmdbId === item.tmdbId && hit.mediaType === item.mediaType)) hits.push(item);
          }
          if (hits.some(item => item.mediaType === kind && (!meta.year || Number(meta.year) === item.year))) break;
        }
        check();
        const saved = cinemaRecords();
        message.textContent=hits.length ? "Review the title, year and media type before linking." : "No TMDB results for these spellings.";
        for (const hit of hits.sort((left, right) => Number(right.mediaType === kind) - Number(left.mediaType === kind)).slice(0,12)) {
          const button = document.createElement("button");
          button.type="button";
          button.className="btn btn-quiet";
          const conflict = [
            hit.mediaType !== kind && "Media type differs",
            meta.year && hit.year && Number(meta.year) !== hit.year && "Release year differs",
            existingMatch(saved, hit, id) && "Already linked to another title",
          ].filter(Boolean).join(" · ");
          button.textContent=[hit.title,hit.year || "Unknown year",hit.mediaType,"#"+hit.tmdbId,conflict].filter(Boolean).join(" · ");
          button.disabled = Boolean(conflict);
          button.toggleAttribute("data-conflict", Boolean(conflict));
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
    finally { for (const field of root.querySelectorAll("button,input,textarea")) field.disabled=field.hasAttribute("data-conflict"); }
  }
  lookup.onsubmit = event => {
    event.preventDefault();
    run(linked ? {mediaType:kind,tmdbId:linked} : null);
  };
}
