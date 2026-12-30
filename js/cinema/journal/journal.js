import {JOURNAL_KINDS,PROMPTS,prepareEntry,legacyEntries,searchEntries} from "./model.js";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
export function mountCinemaJournal(root,config={}){
  let data={titles:[],sessions:[],references:[],entries:[],...config};
  const filters={titleId:config.titleId || ""};
  let focusedId=config.entryId || "", draft=null, original=null, message="", busy=false;
  if (focusedId && config.editEntry) {
    original=data.entries.find(e=>String(e.id)===focusedId && (!filters.titleId || String(e.titleId)===filters.titleId)) ?? null;
    if (original) draft={...original};
  }
  const all=()=>[...data.entries,...legacyEntries(data.titles).filter(l=>!data.entries.some(e=>e.id===l.id))];
  const titleName=id=>data.titles.find(t=>String(t.id)===String(id))?.title||"Unknown title";
  const button=(label,action,id="")=>`<button type="button" data-act="${action}" data-id="${esc(id)}">${esc(label)}</button>`;
  const options=(items,selected,label)=>`<option value="">${label}</option>`+items.map(([id,name])=>
    `<option value="${esc(id)}" ${String(id)===String(selected)?"selected":""}>${esc(name)}</option>`).join("");
  function linkedOptions(items, key, label) {
    const rows=items.filter(item=>String(item.titleId)===String(draft.titleId))
      .map(item=>[item.id,item.label || item.title || item.id]);
    const saved=draft[key];
    if (saved && !rows.some(([id])=>String(id)===String(saved))) rows.push([saved,label]);
    return options(rows,saved,"None");
  }
  const field=(label,key,value,multi=false)=>`<label>${label}${multi ? `<textarea name="${key}">${esc(value)}</textarea>` : `<input name="${key}" value="${esc(value)}">`}</label>`;
  function results(){
    const target=root.querySelector("[data-results]");
    if(!target)return;
    const entries=focusedId ? data.entries.filter(e=>String(e.id)===focusedId) : all();
    const rows=searchEntries(entries,filters,data.titles);
    target.innerHTML=rows.map(e=>`<article class="cj-card"><h2>${esc(e.title || e.kind)}</h2>
      <p>${button(titleName(e.titleId),"title",e.titleId)} ${e.legacy ? "· Legacy · read only" : esc(e.writtenOn || e.createdAt?.slice(0,10))} ${e.favorite?"★":""}</p>
      ${e.sessionId ? `<p>Viewing session · ${esc(e.sessionId)}</p>` : ""}
      ${e.timestamp ? `<p>Timestamp · ${esc(e.timestamp)}</p>` : ""}
      ${[e.text,e.quote,e.context,e.emotion,...Object.entries(e.prompts||{}).map(([k,v])=>k+": "+v)].filter(Boolean).map(v=>`<p>${esc(v)}</p>`).join("")}
      ${e.referenceId ? button("Open Art reference","reference",e.referenceId) : ""}
      ${button(e.legacy?"Copy to new entry":"Edit","edit",e.id)} ${e.legacy?"":button("Delete","delete",e.id)}
    </article>`).join("") || (focusedId ? "<p>This journal entry is unavailable.</p>" : "<p>No matching entries.</p>");
  }
  function render(){
    if(draft){
      const d=draft;
      root.innerHTML=`<main class="cinema-journal"><h1>${d.id?"Edit entry":"New entry"}</h1>
      <p role="status">${esc(message)}</p><form data-editor>
      <label>Title <select name="titleId" required data-title>${options(data.titles.map(t=>[t.id,t.title]),d.titleId,"Choose title")}</select></label>
      <label>Type <select name="kind">${JOURNAL_KINDS.map(k=>`<option ${k===d.kind?"selected":""}>${k}</option>`).join("")}</select></label>
      <label>Viewing session <select name="sessionId">${linkedOptions(data.sessions,"sessionId","Saved viewing session (unavailable)")}</select></label>
      <label>Art reference <select name="referenceId">${linkedOptions(data.references,"referenceId","Saved art reference (unavailable)")}</select></label>
      <label>Original writing date (optional) <input type="date" name="writtenOn" value="${esc(d.writtenOn)}"></label>
      ${field("Free-form notes","text",d.text,true)}${field("Favorite quote","quote",d.quote,true)}
      ${field("Timestamp","timestamp",d.timestamp)}${field("Viewing context","context",d.context,true)}
      ${field("Emotional impact","emotion",d.emotion,true)}
      <details><summary>Optional structured observations</summary><div class="cj-prompts">
      ${PROMPTS.map(k=>field(k,k,d.prompts?.[k],true)).join("")}</div></details>
      <label><input type="checkbox" name="favorite" ${d.favorite?"checked":""}> Favorite entry</label>
      <div><button type="submit">Save entry</button> ${button("Cancel","cancel")}</div></form></main>`;
    }else{
      root.innerHTML=`<main class="cinema-journal"><h1>Personal Cinema Journal</h1>${button("Add entry","add")}
      <p role="status">${esc(message)}</p>${focusedId ? button("Show all entries for this title","show-title") : `<div class="cj-filters">
      <label>Search <input data-filter="query" value="${esc(filters.query)}"></label>
      <label>Title <select data-filter="titleId">${options(data.titles.map(t=>[t.id,t.title]),filters.titleId,"All titles")}</select></label>
      <label>Type <select data-filter="kind">${options(JOURNAL_KINDS.map(k=>[k,k]),filters.kind,"All types")}</select></label>
      <label>Viewing session <select data-filter="sessionId">${options(data.sessions.map(s=>[s.id,s.label||s.id]),filters.sessionId,"All sessions")}</select></label>
      <label><input type="checkbox" data-filter="favorites" ${filters.favorites?"checked":""}> Favorites</label>
      </div>`}<div data-results></div></main>`;
      results();
    }
  }
  function read(){
    const f=new FormData(root.querySelector("[data-editor]"));
    const fields=Object.fromEntries(["titleId","kind","sessionId","referenceId","writtenOn","text","quote","timestamp","context","emotion"].map(k=>[k,f.get(k)||""]));
    return {...draft,...fields,favorite:f.has("favorite"),
      prompts:Object.fromEntries(PROMPTS.map(k=>[k,f.get(k)||""]))};
  }
  async function run(fn,value,done){
    if(busy)return;
    if(!fn){message="Host action is not connected.";render();return;}
    busy=true;
    try{await fn(value);done?.();message="Request completed.";}
    catch(e){message=e.message||"Request failed.";}
    finally{busy=false;render();}
  }
  function click(e){
    const b=e.target.closest("button[data-act]");
    if(!b || !root.contains(b)||busy)return;
    const id=b.dataset.id, entry=all().find(x=>x.id===id);
    switch(b.dataset.act){
      case "add":original=null;draft={kind:"note",titleId:filters.titleId||data.titles[0]?.id};message="";render();break;
      case "edit":if(entry){original=entry.legacy ? null : entry;draft={...entry};if(entry.legacy){delete draft.id;draft.sourceEntryId=entry.id;delete draft.legacy;}message="";render();}break;
      case "cancel":draft=original=null;message="";render();break;
      case "show-title":focusedId="";render();break;
      case "delete":if(entry&&!entry.legacy&&window.confirm("Delete this journal entry?"))run(config.onDelete,entry.id,()=>{focusedId="";});break;
      case "title":config.onOpenTitle?.(data.titles.find(t=>String(t.id)===id)?.id);break;
      case "reference":config.onOpenReference?.(data.references.find(r=>String(r.id)===id)?.id);break;
    }
  }
  function input(e){
    const key=e.target.dataset.filter;
    if(key){filters[key]=e.target.type==="checkbox"?e.target.checked:e.target.value;results();}
    if(e.target.hasAttribute("data-title")){
      draft={...read(),sessionId:"",referenceId:""};render();
    }
  }
  function submit(e){
    if(!e.target.matches("[data-editor]"))return;
    e.preventDefault();if(busy)return;
    draft=read();
    try{
      const entry=prepareEntry(draft,data,original);
      if(!entry.id){entry.id=crypto.randomUUID();entry.createdAt=new Date().toISOString();}
      run(config.onSave,entry,()=>{draft=original=null;});
    }catch(err){root.querySelector('[role="status"]').textContent=err.message;}
  }
  root.addEventListener("click",click);root.addEventListener("input",input);root.addEventListener("submit",submit);render();
  return {setData(next){data={...data,...next};if(!busy&&!draft)render();},
    destroy(){root.removeEventListener("click",click);root.removeEventListener("input",input);root.removeEventListener("submit",submit);root.replaceChildren();}};
}
