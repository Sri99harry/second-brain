import {DEFAULT_REGION,upcomingReleases,availabilityRows,watchlisted,notificationCandidates} from "./model.js";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const localToday=()=>{const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");};
export function mountCinemaUpcoming(root,config={}){
  let data={titles:[],followedSeriesIds:[],seasonDetailsByTitle:{},snapshots:[],deliveredKeys:[],...config};
  let region=(config.region||DEFAULT_REGION).toUpperCase(), format="", onlyWatchlist=false, unknown=true, busy=false, message="";
  const button=(label,act,index)=>`<button type="button" data-act="${act}" data-index="${index}">${esc(label)}</button>`;
  let releases=[], candidates=[];
  function render(){
    const today=data.today||localToday();
    const watched=data.watchlistedIds || data.titles.filter(watchlisted).map(t=>t.id);
    const titles=data.titles.filter(t=>(!format || format===(t.meta.formatId||t.type)) &&
      (!onlyWatchlist || watched.includes(t.id)));
    releases=upcomingReleases({...data,titles},{today,format,includeUnknown:unknown});
    const pairs=data.titles.map(t=>t.availability?.event).filter(e=>e && data.enabledSince && e.current.observedAt>=data.enabledSince);
    candidates=notificationCandidates({pairs,watchlistedIds:watched,deliveredKeys:data.deliveredKeys},region);
    const stamp=value=>value?new Date(value).toLocaleString():"unknown";
    const modes={flatrate:"Subscription",free:"Free",ads:"With ads",rent:"Rent",buy:"Buy"};
    const availabilityCard=(t)=>{
      const i=data.titles.indexOf(t), r=t.availability || availabilityRows([t],data.snapshots,region)[0];
      const following=data.followedSeriesIds.includes(t.id);
      const label=({available:"Providers listed",unavailable:"No offers listed in this region",
        unknown:r.checked?"Unknown · no regional listing or incomplete response":"Availability unknown",failed:"Provider lookup failed"})[r.state];
      const change=r.change;
      return `<article><b>${esc(t.title)}</b>${watched.includes(t.id)?" · Watchlist":""}
        <p>${esc(label)}${r.stale?" · Stale, last known offers shown":""}</p>
        ${r.providers.map(p=>`<p>${esc(modes[p.mode])} · ${esc(p.name)}</p>`).join("")}
        ${change?`<p>Last change · ${esc(stamp(change.at))} · ${change.added.length} added, ${change.removed.length} removed</p>`:""}
        <p>Checked ${esc(stamp(r.checked))} · Listings updated ${esc(stamp(r.updated))}</p>
        ${button("Open title","availability",i)}
        ${t.type==="series"?button(following?"Unfollow series":"Follow series","follow",i):""}
        ${t.meta.tmdbId?button("Refresh TMDB","refresh",i):"<p>Link TMDB in title metadata to refresh.</p>"}</article>`;
    };
    const formats=[...new Set(data.titles.map(t=>t.meta?.formatId||t.type).filter(Boolean))];
    const dates=r=>{
      if(!r.releaseDate)return typeof r.estimated==="number"?"Estimated year "+r.estimated+" · Date unknown":"Date unknown";
      const label=r.history?.stale?"Stale · last known":r.estimated?"Estimated":r.history?.updated?"Confirmed by TMDB":"Recorded date";
      return label+" "+r.releaseDate+" · "+(r.days===0?"Today":r.days+" days")+
        (r.history?.previous?" · Previously "+r.history.previous:"")+
        (r.history?.updated?" · Updated "+stamp(r.history.updated):"");
    };
    const releaseCard=(r,i)=>`<article><b>${esc(r.title)}</b>
      <p>${esc(r.kind==="title"?"Title release":"S"+r.seasonNumber+(r.episodeNumber!=null?" E"+r.episodeNumber:"")+" · "+r.name)}</p><p>${esc(dates(r))}</p>${button("Open title","title",i)}</article>`;
    root.innerHTML=`<main class="cinema-upcoming"><h1>Upcoming Releases</h1><p>Personal collection and followed series</p>
      <div class="cu-filters"><label>Format <select data-format><option value="">All formats</option>
      ${formats.map(f=>`<option value="${esc(f)}" ${format===String(f)?"selected":""}>${esc(f)}</option>`).join("")}</select></label>
      <label><input type="checkbox" data-unknown ${unknown?"checked":""}> Include unknown dates</label>
      <label>Country <input data-region size="3" maxlength="2" value="${esc(region)}" aria-label="Two-letter country code"></label>
      <label><input type="checkbox" data-watchlist ${onlyWatchlist?"checked":""}> Watchlist only</label>
      <label><input type="checkbox" data-alerts ${data.enabledSince?"checked":""}> In-app watchlist alerts</label></div>
      <p>Refresh linked titles manually for dates and offers. Availability via TMDB / JustWatch. Alerts appear here on this device after a refresh.</p>
      <p role="status">${esc(message)}</p>
      ${candidates.map((c,i)=>`<article data-alert>${esc(data.titles.find(t=>t.id===c.titleId)?.title)} is now available in ${esc(region)}. ${button("Mark read","notify",i)}</article>`).join("")}
      <section><h2>Release calendar</h2><div class="cu-grid">${releases.map((r,i)=>r.releaseDate?releaseCard(r,i):"").join("")||"<p>No dated upcoming releases.</p>"}</div>
      <h2>Unknown dates</h2><div class="cu-grid">${releases.map((r,i)=>!r.releaseDate?releaseCard(r,i):"").join("")||"<p>No unknown dates.</p>"}</div></section>
      <section><h2>Regional availability · ${esc(region)}</h2><div class="cu-grid">${titles.map(availabilityCard).join("") || "<p>No titles.</p>"}</div></section></main>`;
    if(busy)root.querySelectorAll("button,input,select").forEach(el=>el.disabled=true);
  }
  async function update(action){
    if(busy)return;
    busy=true;
    message="Saving…";
    render();
    try{await action();message="Saved on this device.";}
    catch(err){message=err.message || "Could not save.";}
    finally{
      busy=false;
      if(root.isConnected){
        try{data={...data,...config.reload?.()};region=data.region||region;render();}
        catch{root.textContent="Reopen Upcoming to reload saved data.";}
      }
    }
  }
  function change(e){
    if(busy)return;
    if(e.target.hasAttribute("data-format"))format=e.target.value;
    else if(e.target.hasAttribute("data-region")){
      const code=e.target.value.trim().toUpperCase();
      if(!/^[A-Z]{2}$/.test(code))message="Use a two-letter country code.";
      else if(data.save)return update(()=>data.save({region:code}));
      else region=code;
    }
    else if(e.target.hasAttribute("data-unknown"))unknown=e.target.checked;
    else if(e.target.hasAttribute("data-watchlist"))onlyWatchlist=e.target.checked;
    else if(e.target.hasAttribute("data-alerts"))return update(()=>data.save({enabledSince:e.target.checked?new Date().toISOString():null}));
    else return;
    render();
  }
  function click(e){
    const b=e.target.closest("button[data-act]");if(!b||!root.contains(b)||busy)return;
    const i=Number(b.dataset.index), t=data.titles[i];
    switch(b.dataset.act){
      case "title":return config.onOpenTitle?.(releases[i]);
      case "availability":return config.onOpenTitle?.({titleId:t.id,kind:"title"});
      case "refresh":return update(()=>config.onRefresh(t,region));
      case "follow":return update(()=>data.follow(t.id,!data.followedSeriesIds.includes(t.id)));
      case "notify":{
        const key=candidates[i].key;
        return update(()=>data.save({deliveredKeys:[...data.deliveredKeys,key]}));
      }
    }
  }
  root.addEventListener("change",change);root.addEventListener("click",click);render();
  return {setData(next){data={...data,...next};render();},destroy(){root.removeEventListener("change",change);root.removeEventListener("click",click);root.replaceChildren();}};
}
