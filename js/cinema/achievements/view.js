import {buildArtistContributions,ROLES} from "./model.js";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
export function mountArtistContributions(root,config={}){
  let data={people:[],...config}, key=config.personKey||"", role="", editing=null, message="", busy=false;
  const button=(label,act,id="")=>`<button type="button" data-act="${act}" data-id="${esc(id)}">${esc(label)}</button>`;
  function render(){
    const all=buildArtistContributions(data);
    if(!key)key=all.find(p=>p.person.roles?.includes("actor"))?.person.key||all[0]?.person.key||"";
    const p=all.find(x=>x.person.key===key);
    const available=ROLES.filter(r=>p?.person.roles.includes(r));
    if (!available.includes(role)) role=available[0] || "";
    const r=p?.roles[role];
    const info=data.getPersonInfo?.(key)||{};
    const options=all.map(x=>`<option value="${esc(x.person.key)}" ${x.person.key===key?"selected":""}>${esc(x.person.name)} · ${esc(x.person.key)}</option>`).join("");
    root.innerHTML=`<main class="artist-contributions"><h1>Artist Contributions</h1>
      <label>Person <select data-person><option value="">Choose person</option>${options}</select></label>
      ${available.length?`<label>Role <select data-role>${available.map(v=>`<option ${v===role?"selected":""}>${v}</option>`).join("")}</select></label>`:""}
      <p role="status">${esc(message)}</p>
      ${p?`<h2>${esc(p.person.name)}</h2>${r?`<p data-evaluated>${esc(r.evaluatedCount)} evaluated works in this role</p>
      <p>${r.minimumMet?"Five-work minimum met":r.evaluatedCount?"Yet to Be Judged":"No rated works yet"}</p>`:"<p>Factual credits only. No achievement scoring for this role.</p>"}
      <form data-person-form><label><input type="checkbox" name="favorite" ${info.favorite?"checked":""}> Favorite artist</label>
      <label>Personal notes <textarea name="notes">${esc(info.notes)}</textarea></label><button>Save personal information</button></form>
      ${r?`<section><h3>Rating distribution</h3>${Object.entries(r.distribution).map(([k,n])=>{
        const [scale,score]=JSON.parse(k);return `<p>${esc(scale)} · ${esc(score)} · ${n} works</p>`;
      }).join("")||"<p>No evaluated works.</p>"}</section>
      <section><h3>Work contributions</h3>${r.works.map(w=>`<article>
        ${button(w.title+(w.seasonNumber!=null?" · Season "+w.seasonNumber:""),"title",w.titleId)}
        <p>${w.rating?`Overall work · ${esc(w.rating.score)} · ${esc(w.rating.scale)} · ${esc(w.rating.verdict||"")}`:"Unrated"}</p>
        ${w.credits.filter(c=>c.role===role).map(c=>`<div><b>${esc(c.contribution||c.role)}</b>
          ${c.assessments.map(a=>`<p>Assessment · ${esc(a.value)} · ${esc(a.note)}</p>`).join("")}
          ${button("Assess contribution","assess",c.key)}</div>`).join("")}</article>`).join("")||"<p>No credited works.</p>"}
      ${r.pending.map(x=>`<p>Season ${esc(x.seasonNumber)} · ${esc(x.titleId)} · ${esc(x.reason)}</p>`).join("")}</section>
      ${editing?`<form data-assessment><h3>Contribution assessment</h3>
        <label>Assessment <input name="value" value="${esc(editing.value)}"></label>
        <label>Evidence / notes <textarea name="note">${esc(editing.note)}</textarea></label>
        <button>Save assessment</button> ${button("Cancel","cancel")}</form>`:""}
      ${r.scoring!=null?`<p>Evidence · ${esc(typeof r.scoring==="object"?r.scoring.label||"Available":r.scoring)}</p>`:"<p>Achievement scoring awaits an approved policy.</p>"}
      `:""}`:"<p>No person selected.</p>"}</main>`;
  }
  async function run(fn,value,done){
    if(!fn){message="Host callback not connected.";render();return;}
    busy=true;try{await fn(value);done?.();message="Request completed.";}catch(e){message=e.message||"Request failed.";}
    finally{busy=false;render();}
  }
  function change(e){
    if(e.target.hasAttribute("data-person")){key=e.target.value;role="";}
    else if(e.target.hasAttribute("data-role"))role=e.target.value;
    else return;
    editing=null;message="";render();
  }
  function click(e){
    const b=e.target.closest("button[data-act]");if(!b||!root.contains(b)||busy)return;
    if(b.dataset.act==="title")data.onOpenTitle?.(b.dataset.id);
    if(b.dataset.act==="cancel"){editing=null;render();}
    if(b.dataset.act==="assess"){
      const works=buildArtistContributions(data).find(p=>p.person.key===key)?.roles[role]?.works||[];
      for(const w of works)for(const c of w.credits)if(c.key===b.dataset.id)
        editing={key:c.key,personKey:key,titleId:w.titleId,seasonNumber:w.seasonNumber,role:c.role,contribution:c.contribution,
          ...(c.assessments[0]||{})};
      render();
    }
  }
  function submit(e){
    if(!e.target.matches("[data-person-form],[data-assessment]"))return;
    e.preventDefault();if(busy)return;
    const f=new FormData(e.target);
    if(e.target.hasAttribute("data-person-form"))run(data.onSavePerson,{personKey:key,favorite:f.has("favorite"),notes:f.get("notes")});
    else if(editing)run(data.onSaveAssessment,{...editing,value:f.get("value"),note:f.get("note")},()=>{editing=null;});
  }
  root.addEventListener("change",change);root.addEventListener("click",click);root.addEventListener("submit",submit);render();
  return {setData(next){data={...data,...next};if(!busy)render();},destroy(){root.removeEventListener("change",change);root.removeEventListener("click",click);root.removeEventListener("submit",submit);root.replaceChildren();}};
}
