const arr = v => Array.isArray(v) ? v : v == null || v === "" ? [] : [v];
const label = v => typeof v === "string" ? v.trim() : String(v?.name || "").trim();
const escape = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const encode = v => encodeURIComponent(String(v));

export function providerPersonId(value) {
  return ["string","number"].includes(typeof value) && /^\d+$/.test(String(value)) &&
    Number.isSafeInteger(Number(value)) && Number(value)>0 ? Number(value) : null;
}

export function personKey(title, entry, role, contribution="", resolved=null) {
  const id=providerPersonId(entry?.tmdbId) ?? providerPersonId(resolved);
  if (id) return "tmdb:"+id;
  // An unverified name is stable within its own title and role, never across titles.
  return ["credit",title.id,title.createdAt || "",role,contribution,label(entry).normalize("NFKC").toLowerCase()].map(encode).join(":");
}

export function creditList(primary, fallback) {
  const rich=arr(primary).filter(p=>label(p) || providerPersonId(p?.tmdbId));
  const names=new Set(rich.map(p=>label(p).toLowerCase()));
  return [...rich,...arr(fallback).filter(p=>!names.has(label(p).toLowerCase()))];
}

// Name-only credits remain separate until an application explicitly resolves identity.
export function buildPeople(titles, { getViewing = defaultViewing, getRating = () => null, resolvePersonId = () => null } = {}) {
  const people = new Map();
  for (const title of titles) {
    if (title?.id == null) continue;
    const m = title.meta || {};
    const add = (entries, role, contribution) => arr(entries).forEach((entry, index) => {
      const id = providerPersonId(entry?.tmdbId) ?? providerPersonId(resolvePersonId({title, entry, role, contribution, index}));
      const name = label(entry) || (id ? "TMDB #"+id : "");
      if (!name) return;
      const key = personKey(title,entry,role,contribution,id);
      if (!people.has(key)) people.set(key, {key, tmdbId:id ?? null, name, roles:new Set(), works:new Map()});
      const person = people.get(key);
      if (person.name==="TMDB #"+id && name) person.name=name;
      person.biography ||= String(entry?.biography || "").trim();
      person.portrait ||= entry?.portrait || entry?.profileUrl || "";
      person.roles.add(role);
      if (!person.works.has(title.id)) person.works.set(title.id, {
        title, viewing:getViewing(title), rating:getRating(title), credits:[]
      });
      const credits = person.works.get(title.id).credits;
      const credit = {role, contribution:contribution || "", character:entry?.character || ""};
      if (role==="writer" && entry?.verified===true) credit.verified=true;
      if (!credits.some(c => JSON.stringify(c) === JSON.stringify(credit))) credits.push(credit);
    });
    add(creditList(m.cast,m.actors), "actor");
    add(creditList(m.crew?.directors,m.directors), "director");
    add(creditList(m.crew?.creators,m.creators), "creator");
    for (const [role, field] of [["editor","editors"],["cinematographer","cinematographers"],["composer","composers"],["producer","producers"]]) {
      add(creditList(m.crew?.[field],m[field]), role);
    }
    if (m.writers && !Array.isArray(m.writers) && typeof m.writers === "object" && !m.writers.name) {
      for (const group of ["story","screenplay","dialogue","other"]) add(m.writers[group], "writer", group);
    } else add(m.writers, "writer", "other");
    if (title.type==="series") for (const credits of Object.values(m.seasonCredits || {})) {
      for (const c of arr(credits)) {
        const id = providerPersonId(c?.tmdbId);
        if (!id || c.verified===false || c.episodeNumber!=null || !["actor","writer","director"].includes(c.role)) continue;
        const name = label(c) || people.get("tmdb:"+id)?.name || "TMDB #"+id;
        add({...c,name},c.role,c.role==="writer" ? c.contribution || "other" : "");
      }
    }
  }
  return [...people.values()].map(p => ({...p, roles:[...p.roles], works:[...p.works.values()]}))
    .sort((a,b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

function defaultViewing(title) {
  const status = String(title.meta?.status || "").trim().toLowerCase();
  if (["watched","completed"].includes(status)) return "watched";
  if (["to watch","shouldn't watch","unwatched","planned"].includes(status)) return "unwatched";
  return "unknown";
}

export function mountPeopleWorld(container, {titles = [], options = {}, initialWorld, onOpenPerson, onOpenTitle, onNote, onFavorite, getPersonInfo = () => ({}), onAchievements, characters=[], onOpenCharacter, onBrowse} = {}) {
  const people = buildPeople(titles, options);
  const labels = {actor:"Actors’ World",director:"Directors’ World",writer:"Writers’ World",creator:"TV creators",editor:"Editors",cinematographer:"Cinematographers",composer:"Composers",producer:"Producers"};
  // Integration hook: an entry card (Actors'/Directors'/Writers' World) can land
  // the world directly on its own index; the default stays the actors world.
  let world = labels[initialWorld] ? initialWorld : "actor", query = "", current = null;
  const button = (text, action, key = "") => `<button type="button" data-action="${action}" data-key="${escape(key)}">${escape(text)}</button>`;
  const counts = p => ["watched","unwatched","unknown"].map(k => [k,p.works.filter(w => w.viewing === k).length]);
  const countText = p => counts(p).filter(([k,n]) => k !== "unknown" || n).map(([k,n]) => `${n} ${k}`).join(" · ");
  const ratingText = r => r == null ? "" : typeof r === "object" ? r.displayScore ?? r.score ?? "" : r;
  function render() {
    const p = people.find(x => x.key === current);
    if (p) {
      const info = getPersonInfo(p.key, p) || {};
      const workIds = new Set(p.works.map(w=>w.title.id));
      const collaborators = people.filter(other=>other.key!==p.key && other.works.some(w=>workIds.has(w.title.id)));
      const profiles = characters.filter(c=>c.portrayals.some(x=>!x.missing && x.personKey===p.key));
      container.innerHTML = `<div class="people-world">
        ${button("← Browse people","back")}<header><p class="pw-label">Person profile</p><h1>${escape(p.name)}</h1>
        ${/^https:\/\/image\.tmdb\.org\//.test(p.portrait) ? `<img width="100" alt="" referrerpolicy="no-referrer" src="${escape(p.portrait)}">` : ""}
        ${p.biography ? `<p>${escape(p.biography)}</p>` : ""}
        ${p.tmdbId==null ? "<small>Unverified credit identity</small>" : ""}
        <p>${escape(p.roles.map(r => labels[r] || r).join(" · "))}</p><p>${escape(countText(p))}</p>
        ${button(info.favorite ? "★ Favorite" : "☆ Favorite","favorite",p.key)} ${button("Personal notes","note",p.key)}
        ${onAchievements ? button("Artist achievements","achievements",p.key) : ""}</header>
        ${info.notes ? `<section><h2>Personal notes</h2><p>${escape(info.notes)}</p></section>` : ""}
        ${p.roles.includes("writer") ? `<section><h2>Writing contributions</h2>
          ${["story","screenplay","dialogue","other"].map(group=>{
            const works=p.works.filter(w=>w.credits.some(c=>c.role==="writer" && c.contribution===group));
            return works.length ? `<div><h3>${group[0].toUpperCase()+group.slice(1)}</h3>${works.map(w=>button(w.title.title || "Untitled","title",w.title.id)).join(" ")}</div>` : "";
          }).join("")}</section>` : ""}
        ${profiles.length ? `<section><h2>Characters</h2>${profiles.map(c=>button(c.name,"character",c.id)).join(" ")}</section>` : ""}
        ${collaborators.length ? `<section><h2>Collaborators</h2>${collaborators.map(c=>button(c.name,"person",c.key)).join(" ")}</section>` : ""}
        <section><h2>Associated titles</h2><div class="pw-list">${p.works.map(w => `<article>
          ${button(w.title.title || "Untitled","title",w.title.id)}
          <p>${escape(w.viewing)} ${ratingText(w.rating) !== "" ? ` · Personal rating ${escape(ratingText(w.rating))}` : ""}</p>
          <p>${escape(w.credits.map(c => [c.role,c.contribution,c.character,c.verified?"Verified":""].filter(Boolean).join(" · ")).join(" | "))}</p>
        </article>`).join("")}</div></section></div>`;
    } else {
      const filtered = people.filter(p => p.roles.includes(world) && p.name.toLowerCase().includes(query.toLowerCase()));
      container.innerHTML = `<div class="people-world"><nav aria-label="People worlds">${Object.entries(labels).map(([k,v]) => `<button type="button" data-action="world" data-key="${k}" aria-pressed="${world === k}">${v}</button>`).join("")}</nav>
      <h1>${labels[world]}</h1><label>Search people <input type="search" data-search value="${escape(query)}"></label>
      <div class="pw-list">${filtered.map(p => `<article>${button((getPersonInfo(p.key)?.favorite ? "\u2605 " : "")+p.name,"person",p.key)}<p>${escape(countText(p))}</p>
      ${p.tmdbId == null ? "<small>Unverified credit identity</small>" : ""}</article>`).join("") || "<p>No matching people.</p>"}</div></div>`;
    }
  }
  function click(e) {
    const b = e.target.closest("button");
    if (!b || !container.contains(b)) return;
    const {action,key} = b.dataset;
    if (action === "world" && labels[key]) { world = key; query = ""; current = null; render(); }
    if (action === "person") { current = key; render(); onOpenPerson?.(key); }
    if (action === "back") { current = null; render(); onBrowse?.(world); }
    if (action === "character") onOpenCharacter?.(key);
    if (action === "title") {
      const title = titles.find(t => String(t.id) === key);
      if (title) onOpenTitle?.(title.id);
    }
    const p = people.find(x => x.key === current);
    if (p && action === "favorite") onFavorite?.(p.key,p);
    if (p && action === "note") onNote?.(p.key,p);
    if (p && action === "achievements") onAchievements?.({person:p, titles:p.works.map(w => w.title), credits:p.works});
  }
  function input(e) {
    if (!e.target.matches("[data-search]")) return;
    query = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const field = container.querySelector("[data-search]");
    field.focus();
    if (pos != null) try { field.setSelectionRange(pos,pos); } catch {}
  }
  container.addEventListener("click",click);
  container.addEventListener("input",input);
  render();
  return {openPerson(key){if (people.some(p => p.key === key)) {current=key; render();}},
    browse(){current=null; render();}, destroy(){container.removeEventListener("click",click); container.removeEventListener("input",input); container.replaceChildren();}};
}
