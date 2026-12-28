import {DEFAULT_TECHNIQUES,prepareReference,createTechnique,queryReferences,safeImageUrl} from "./model.js";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const newId=()=>crypto.randomUUID();

// Host owns all records. Call setData after successful persistence.
export function mountCinemaArt(root, initial = {}) {
  let data={titles:[],references:[],techniques:DEFAULT_TECHNIQUES,...initial};
  let filter={}, editing=null, message="", busy=false;
  const callbacks=initial;
  const tags=()=>new Map(data.techniques.map(t=>[t.id,t.name]));
  const titleName=id=>data.titles.find(t=>String(t.id)===String(id))?.title || "";
  function results() {
    const names=tags();
    const refs=queryReferences(data.references,filter,data);
    return refs.map(r=>`<article class="art-card">
      ${(r.screenshots||[]).map(s=>safeImageUrl(s)).filter(Boolean).map(s=>`<img class="art-image" src="${esc(s)}" alt="Reference screenshot">`).join("")}
      <div><h2>${esc(r.title)}</h2><p class="art-tags">${(r.techniqueIds||[]).map(id=>esc(names.get(id)||id)).join(" · ")}</p>
      ${r.titleId ? `<button data-act="title" data-id="${esc(r.titleId)}">${esc(titleName(r.titleId)||"Associated title")}</button>` : ""}
      ${r.timestamp ? `<p>Timestamp · ${esc(r.timestamp)}</p>` : ""}
      ${r.notes ? `<p><b>Notes</b> · ${esc(r.notes)}</p>` : ""}
      ${r.observations ? `<p><b>Observations</b> · ${esc(r.observations)}</p>` : ""}
      <div class="art-actions"><button data-act="edit" data-id="${esc(r.id)}">Edit</button>
      <button data-act="delete" data-id="${esc(r.id)}">Delete</button></div></div></article>`).join("") || "<p>No matching references.</p>";
  }
  function renderResults(){
    const area=root.querySelector("[data-results]");
    if(area) area.innerHTML=results();
  }
  function render(){
    if(editing){
      const r=editing;
      root.innerHTML=`<main class="cinema-art"><button data-act="cancel">← Reference library</button>
      <h1>${r.id ? "Edit reference" : "Add reference"}</h1><p role="status">${esc(message)}</p>
      <form data-form="reference">
        <label>Reference title <input name="title" required value="${esc(r.title)}"></label>
        <label>Associated Cinema title <select name="titleId" ${data.requireTitle ? "required" : ""}><option value="">${data.requireTitle ? "Choose a title" : "General reference"}</option>
          ${data.titles.map(t=>`<option value="${esc(t.id)}" ${String(t.id)===String(r.titleId)?"selected":""}>${esc(t.title)}</option>`).join("")}</select></label>
        <fieldset><legend>Techniques</legend><div class="art-checks">${data.techniques.map(t=>`<label><input type="checkbox" name="technique" value="${esc(t.id)}" ${r.techniqueIds?.includes(t.id)?"checked":""}> ${esc(t.name)}</label>`).join("")}</div></fieldset>
        <label>Timestamp <input name="timestamp" placeholder="MM:SS or HH:MM:SS" value="${esc(r.timestamp)}"></label>
        <label>Screenshot URLs, one per line <textarea name="screenshots">${esc((r.screenshots||[]).join("\n"))}</textarea></label>
        <label>Notes <textarea name="notes">${esc(r.notes)}</textarea></label>
        <label>Observations <textarea name="observations">${esc(r.observations)}</textarea></label>
        <button type="submit">Save reference</button> <button type="button" data-act="cancel">Cancel</button>
      </form></main>`;
      return;
    }
    root.innerHTML=`<main class="cinema-art"><header><p>Second Brain · Cinema</p><h1>The Art of Cinema</h1>
      <p>Personal filmmaking reference library</p><button data-act="add">Add reference</button></header>
      <p role="status">${esc(message)}</p>
      <details><summary>Create custom technique</summary><form data-form="technique"><label>Technique name <input name="name" required></label><button type="submit">Create technique</button></form></details>
      <div class="art-filters">
        <label>Search <input data-filter="search" value="${esc(filter.search)}" type="search"></label>
        <label>Technique <select data-filter="techniqueId"><option value="">All techniques</option>${data.techniques.map(t=>`<option value="${esc(t.id)}" ${filter.techniqueId===t.id?"selected":""}>${esc(t.name)}</option>`).join("")}</select></label>
        <label>Title <select data-filter="titleId"><option value="">All titles</option>${data.titles.map(t=>`<option value="${esc(t.id)}" ${String(filter.titleId)===String(t.id)?"selected":""}>${esc(t.title)}</option>`).join("")}</select></label>
        <label>Sort <select data-filter="sort">${[["newest","Newest"],["oldest","Oldest"],["name","Name"]].map(([v,l])=>`<option value="${v}" ${(filter.sort||"newest")===v?"selected":""}>${l}</option>`).join("")}</select></label>
      </div><div class="art-results" data-results>${results()}</div></main>`;
  }
  async function perform(fn, value, success){
    if(busy)return;
    if(!fn){message="This action is not connected to the host.";render();return;}
    busy=true;
    try{await fn(value); success?.(); message="Request completed.";}
    catch(e){message=e.message || "The request failed.";}
    finally{busy=false;render();}
  }
  function click(e){
    const b=e.target.closest("button[data-act]");
    if(!b || !root.contains(b) || busy)return;
    const r=data.references.find(x=>String(x.id)===b.dataset.id);
    switch(b.dataset.act){
      case "add": editing={techniqueIds:[],screenshots:[]};message="";render();break;
      case "edit": if(r){editing={...r};message="";render();}break;
      case "cancel": editing=null;message="";render();break;
      case "title": callbacks.onOpenTitle?.(data.titles.find(t=>String(t.id)===b.dataset.id)?.id);break;
      case "delete": if(r && window.confirm("Delete this reference?")) perform(callbacks.onDelete,r.id);break;
    }
  }
  function change(e){
    const key=e.target.dataset.filter;
    if(key){filter[key]=e.target.value;renderResults();}
  }
  function submit(e){
    e.preventDefault();
    if(busy)return;
    const form=e.target, f=new FormData(form);
    try{
      if(form.dataset.form==="technique"){
        const technique=createTechnique(f.get("name"),data.techniques,newId());
        perform(callbacks.onCreateTechnique,technique);
      }else if(form.dataset.form==="reference"){
        const draft={...editing,title:f.get("title"),titleId:f.get("titleId") || null,
          techniqueIds:f.getAll("technique"),timestamp:f.get("timestamp"),
          screenshots:String(f.get("screenshots")).split(/\r?\n/),notes:f.get("notes"),observations:f.get("observations")};
        const ref=prepareReference(draft,data);
        if(!ref.id){ref.id=newId();ref.createdAt=new Date().toISOString();}
        editing={...ref};
        perform(callbacks.onSave,ref,()=>{editing=null;});
      }
    }catch(err){message=err.message; const status=root.querySelector('[role="status"]');if(status)status.textContent=message;}
  }
  root.addEventListener("click",click);
  root.addEventListener("input",change);
  root.addEventListener("change",change);
  root.addEventListener("submit",submit);
  render();
  return {setData(next){data={...data,...next};if(!busy)render();},
    destroy(){for(const [type,fn] of [["click",click],["input",change],["change",change],["submit",submit]])root.removeEventListener(type,fn);root.replaceChildren();}};
}
