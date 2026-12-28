import {castChoices,prepareProfile,searchProfiles} from "./model.js";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
export function mountCharacterWorld(root,config={}){
  let data={titles:[],profiles:[],journals:[],references:[],...config};
  let current=null,draft=null,filter={},message="",busy=false;
  let directory;
  const button=(label,act,id="")=>`<button type="button" data-act="${act}" data-id="${esc(id)}">${esc(label)}</button>`;
  const titleName=id=>data.titles.find(t=>String(t.id)===String(id))?.title||"Unknown title";
  const select=(key,items,value,empty)=>`<select data-filter="${key}"><option value="">${empty}</option>${items.map(([id,name])=>`<option value="${esc(id)}" ${String(id)===String(value)?"selected":""}>${esc(name)}</option>`).join("")}</select>`;
  const field=(name,value,multi=false)=>`<label>${name}${multi ? `<textarea name="${name}">${esc(value)}</textarea>` : `<input name="${name}" value="${esc(value)}">`}</label>`;
  function listing(){
    const area=root.querySelector("[data-list]");if(!area)return;
    const rows=searchProfiles(data.profiles,filter);
    if (config.renderDirectory) {
      if (directory) directory.setItems(rows);
      else directory = config.renderDirectory(area, rows);
      return;
    }
    area.innerHTML=rows.map(p=>`<article>${button(p.name,"open",p.id)} <p>${p.favorite?"★ Favorite · ":""}${esc([...new Set(p.portrayals.map(c=>titleName(c.titleId)))].join(", "))}</p></article>`).join("")||"<p>No personal profiles match.</p>";
  }
  function render(){
    if(draft){
      const d=draft, choices=castChoices(data.titles);
      root.innerHTML=`<main class="character-world"><h1>${d.id?"Edit":"Create"} character profile</h1><p role="status">${esc(message)}</p>
      <form data-form><label>Character name <input name="name" required value="${esc(d.name)}"></label>
      <fieldset><legend>Select portrayals for this character</legend>${choices.map(c=>`<label class="cw-check">
        <input type="checkbox" name="portrayal" value="${esc(c.key)}" ${d.portrayalKeys?.includes(c.key)?"checked":""}>
        ${esc(titleName(c.titleId))} · ${esc(c.character)} · ${esc(c.actor)}</label>`).join("")||"No cast credits available."}</fieldset>
      ${field("notes",d.notes,true)}${field("personality",d.personality,true)}${field("arc",d.arc,true)}
      ${field("quotes",d.quotes?.join("\n"),true)}${field("scenes",d.scenes?.join("\n"),true)}
      <label>One quote or scene per line</label>
      <fieldset><legend>Journal links</legend>${data.journals.map(j=>`<label class="cw-check"><input type="checkbox" name="journal" value="${esc(j.id)}" ${d.journalIds?.map(String).includes(String(j.id))?"checked":""}> ${esc(titleName(j.titleId))} · ${esc(j.title||j.text||j.id)}</label>`).join("")}</fieldset>
      <fieldset><legend>Art reference links</legend>${data.references.map(r=>`<label class="cw-check"><input type="checkbox" name="reference" value="${esc(r.id)}" ${d.referenceIds?.map(String).includes(String(r.id))?"checked":""}> ${esc(titleName(r.titleId))} · ${esc(r.title)}</label>`).join("")}</fieldset>
      <label class="cw-check"><input name="favorite" type="checkbox" ${d.favorite?"checked":""}> Favorite character</label>
      <div><button type="submit">Save profile</button> ${button("Cancel","cancel")}</div></form></main>`;
      return;
    }
    const p=data.profiles.find(p=>String(p.id)===String(current));
    if(p){
      root.innerHTML=`<main class="character-world">${button("← Characters","back")}<h1>${esc(p.name)}</h1>
      <p>${p.favorite?"★ Favorite":"Personal profile"}</p><p role="status">${esc(message)}</p>
      ${config.canEdit?.(p) === false ? "" : button("Edit","edit",p.id)}
      ${config.canDelete?.(p) === false ? "" : button("Delete","delete",p.id)}
      <section><h2>Portrayals</h2>${(p.portrayals||[]).map(c=>`<article>
        ${c.missing ? "Missing title" : button(titleName(c.titleId),"title",c.titleId)} · ${esc(c.character)} ·
        ${!c.missing && c.personKey?button(c.actor,"actor",c.personKey):esc(c.actor)}</article>`).join("")}</section>
      ${[["Personal notes",p.notes],["Personality",p.personality],["Story arc",p.arc],["Favorite quotes",p.quotes],["Favorite scenes",p.scenes]].map(([k,v])=>v?.length?`<section><h2>${k}</h2>${(Array.isArray(v)?v:[v]).map(x=>`<p>${esc(x)}</p>`).join("")}</section>`:"").join("")}
      <section><h2>Journal entries</h2>${(p.journalIds||[]).map(id=>button(data.journals.find(j=>String(j.id)===String(id))?.title||"Journal "+id,"journal",id)).join(" ")}</section>
      <section><h2>Art references</h2>${(p.referenceIds||[]).map(id=>button(data.references.find(r=>String(r.id)===String(id))?.title||"Reference "+id,"reference",id)).join(" ")}</section></main>`;
      return;
    }
    const actors=new Map(castChoices(data.titles).filter(c=>c.actorId!=null).map(c=>[c.actorId,c.actor]));
    directory = null;
    root.innerHTML=`<main class="character-world"${config.renderDirectory ? " data-character-directory" : ""}><h1>Characters’ World</h1>${button("Create profile","add")}
    <p role="status">${esc(message)}</p><div class="cw-filters"><label>Search <input data-search value="${esc(filter.query)}"></label>
    <label>Title ${select("titleId",data.titles.map(t=>[t.id,t.title]),filter.titleId,"All titles")}</label>
    <label>Actor ${select("actorId",[...actors],filter.actorId,"All actors")}</label>
    <label><input type="checkbox" data-favorite ${filter.favorites?"checked":""}> Favorites</label></div><div data-list></div></main>`;listing();
  }
  async function run(fn,value,done){
    if(!fn){message="Host action is not connected.";render();return;}
    busy=true;try{await fn(value);done?.();message="Request completed.";}catch(e){message=e.message||"Request failed.";}
    finally{busy=false;render();}
  }
  function click(e){
    const b=e.target.closest("button[data-act]");if(!b||!root.contains(b)||busy)return;
    const id=b.dataset.id,p=data.profiles.find(x=>String(x.id)===id);
    const resolve=(items)=>items.find(x=>String(x.id)===id)?.id ?? id;
    switch(b.dataset.act){
      case "add":draft={name:"",favorite:true,portrayalKeys:[]};message="";render();break;
      case "open":current=p?.id;message="";render();break;
      case "back":current=null;message="";if(config.onBrowse)config.onBrowse();else render();break;
      case "edit":if(p&&config.canEdit?.(p)!==false){draft={...p};message="";render();}break;
      case "cancel":draft=null;message="";render();break;
      case "delete":if(p&&config.canDelete?.(p)!==false&&window.confirm("Delete this personal profile?"))run(config.onDelete,p.id,()=>{current=null;});break;
      case "title":config.onOpenTitle?.(resolve(data.titles));break;
      case "actor":config.onOpenActor?.(id);break;
      case "journal":config.onOpenJournal?.(resolve(data.journals));break;
      case "reference":config.onOpenReference?.(resolve(data.references));break;
    }
  }
  function input(e){
    if(e.target.hasAttribute("data-search"))filter.query=e.target.value;
    else if(e.target.hasAttribute("data-filter"))filter[e.target.dataset.filter]=e.target.value;
    else if(e.target.hasAttribute("data-favorite"))filter.favorites=e.target.checked;
    else return;
    listing();
  }
  function submit(e){
    if(!e.target.matches("[data-form]"))return;
    e.preventDefault();if(busy)return;
    const f=new FormData(e.target);
    draft={...draft,name:f.get("name"),notes:f.get("notes"),personality:f.get("personality"),arc:f.get("arc"),
      quotes:String(f.get("quotes")).split(/\r?\n/),scenes:String(f.get("scenes")).split(/\r?\n/),
      portrayalKeys:f.getAll("portrayal"),journalIds:f.getAll("journal"),referenceIds:f.getAll("reference"),favorite:f.has("favorite")};
    try{
      if (draft.portrayals?.some(p=>!castChoices(data.titles).some(c=>c.key===p.key)) &&
          !window.confirm("Some saved portrayals are no longer available. Save without those links?")) return;
      const p=prepareProfile(draft,data);if(!p.id)p.id=crypto.randomUUID();
      run(config.onSave,p,()=>{draft=null;current=p.id;});
    }catch(err){root.querySelector('[role="status"]').textContent=err.message;}
  }
  root.addEventListener("click",click);root.addEventListener("input",input);root.addEventListener("submit",submit);render();
  return {openProfile(id){if(!data.profiles.some(p=>String(p.id)===String(id)))return false;current=id;draft=null;render();return true;},
    setData(next){data={...data,...next};if(!draft&&!busy)render();},
    destroy(){root.removeEventListener("click",click);root.removeEventListener("input",input);root.removeEventListener("submit",submit);root.replaceChildren();}};
}
