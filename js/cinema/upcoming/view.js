import {DEFAULT_REGION,upcomingReleases,availabilityRows,notificationCandidates} from "./model.js";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const localToday=()=>{const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");};
export function mountCinemaUpcoming(root,config={}){
  let data={titles:[],followedSeriesIds:[],seasonDetailsByTitle:{},snapshots:[],deliveredKeys:[],...config};
  let region=(config.region||DEFAULT_REGION).toUpperCase(), format="", unknown=true, busy=false, message="";
  const regions=[...new Set([DEFAULT_REGION,...(config.regions||[]),region].map(v=>v.toUpperCase()))];
  const button=(label,act,index)=>`<button type="button" data-act="${act}" data-index="${index}">${esc(label)}</button>`;
  let releases=[], candidates=[];
  function render(){
    const today=data.today||localToday();
    releases=upcomingReleases(data,{today,format,includeUnknown:unknown});
    const rows=availabilityRows(data.titles,data.snapshots,region);
    const watched=data.watchlistedIds||data.titles.filter(t=>String(t.meta?.status||"").toLowerCase()==="to watch").map(t=>t.id);
    candidates=notificationCandidates({pairs:rows.filter(r=>r.current&&r.previous).map(r=>({previous:r.previous,current:r.current})),
      watchlistedIds:watched,deliveredKeys:data.deliveredKeys},region);
    const formats=[...new Set(data.titles.map(t=>t.meta?.formatId||t.type).filter(Boolean))];
    const dates=(r)=>r.releaseDate ? `${r.releaseDate} · ${r.days===0?"Today":r.days+" days"}` : "Date unknown";
    const releaseCard=(r,i)=>`<article><b>${esc(r.title)}</b>
      <p>${esc(r.kind==="title"?"Title release":r.name+" · "+r.kind)}</p><p>${esc(dates(r))}</p>${button("Open title","title",i)}</article>`;
    root.innerHTML=`<main class="cinema-upcoming"><h1>Upcoming Releases</h1><p>Personal collection and followed series</p>
      <div class="cu-filters"><label>Format <select data-format><option value="">All formats</option>
      ${formats.map(f=>`<option value="${esc(f)}" ${format===String(f)?"selected":""}>${esc(f)}</option>`).join("")}</select></label>
      <label><input type="checkbox" data-unknown ${unknown?"checked":""}> Include unknown dates</label>
      <label>Availability region <select data-region>${regions.map(r=>`<option ${r===region?"selected":""}>${esc(r)}</option>`).join("")}</select></label></div>
      <p role="status">${esc(message)}</p>
      <section><h2>Release calendar</h2><div class="cu-grid">${releases.filter(r=>r.releaseDate).map(releaseCard).join("")||"<p>No dated upcoming releases.</p>"}</div>
      <h2>Unknown dates</h2><div class="cu-grid">${releases.map((r,i)=>!r.releaseDate?releaseCard(r,i):"").join("")||"<p>No unknown dates.</p>"}</div></section>
      <section><h2>Regional availability · ${esc(region)}</h2><div class="cu-grid">${rows.map((r,i)=>`<article><b>${esc(r.title)}</b>
      <p>${esc(({available:"Providers listed",unavailable:"No providers listed in this region",unknown:"Unknown / no regional listing",failed:"Provider lookup failed"})[r.state])}</p>
      ${r.providers.map(p=>`<p>${esc(p.mode)} · ${esc(p.name)}</p>`).join("")}
      ${r.change ? `<p>Changed · ${r.change.added.length} added, ${r.change.removed.length} removed</p>` : ""}
      ${button("Open title","availability",i)}</article>`).join("") || "<p>No titles.</p>"}</div></section>
      <section><h2>In-app notification candidates</h2>${candidates.map((c,i)=>`<article><p>${esc(data.titles.find(t=>String(t.id)===String(c.titleId))?.title)} is now available in ${esc(c.region)}.</p>
      ${config.onNotifyCandidate ? button("Send to host","notify",i) : ""}</article>`).join("")||"<p>No new candidates.</p>"}</section></main>`;
    // Dated cards retain their original index even when unknown dates are hidden.
    root.querySelectorAll('[data-act="title"]').forEach((b,i)=>{b.dataset.index=String(i);});
  }
  function change(e){
    if(e.target.hasAttribute("data-format"))format=e.target.value;
    else if(e.target.hasAttribute("data-region"))region=e.target.value;
    else if(e.target.hasAttribute("data-unknown"))unknown=e.target.checked;
    else return;
    render();
  }
  async function click(e){
    const b=e.target.closest("button[data-act]");if(!b||!root.contains(b)||busy)return;
    const i=Number(b.dataset.index);
    if(b.dataset.act==="title" && releases[i])config.onOpenTitle?.(releases[i]);
    if(b.dataset.act==="availability" && data.titles[i])config.onOpenTitle?.({titleId:data.titles[i].id,kind:"title"});
    if(b.dataset.act==="notify" && candidates[i] && config.onNotifyCandidate){
      busy=true;
      try{
        const c=candidates[i];await config.onNotifyCandidate(c);
        data.deliveredKeys=[...data.deliveredKeys,c.key];message="Candidate sent to host.";
      }catch(err){message=err.message||"Notification request failed.";}
      finally{busy=false;render();}
    }
  }
  root.addEventListener("change",change);root.addEventListener("click",click);render();
  return {setData(next){data={...data,...next};render();},destroy(){root.removeEventListener("change",change);root.removeEventListener("click",click);root.replaceChildren();}};
}
