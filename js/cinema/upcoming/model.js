const groups=["flatrate","free","ads","rent","buy"];
const dayMs=86400000;
export const DEFAULT_REGION="IN";
export function isoDay(value){
  if(typeof value!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const time=Date.parse(value+"T00:00:00Z");
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value ? value : null;
}
export function countdown(date,today){
  const a=isoDay(date),b=isoDay(today);
  if(!b)throw new Error("Supply today as YYYY-MM-DD.");
  return a ? Math.round((Date.parse(a)-Date.parse(b))/dayMs) : null;
}
export function upcomingReleases({titles=[],followedSeriesIds=[],seasonDetailsByTitle={},releaseDatesByTitle={}}={}, {today,format="",includeUnknown=true}={}){
  if(!isoDay(today))throw new Error("A valid today is required.");
  const followed=new Set(followedSeriesIds.map(String)), rows=[];
  const seen=new Set();
  for(const t of titles){
    if(t.id==null || seen.has(String(t.id)))continue;
    seen.add(String(t.id));
    const m=t.meta||{}, fmt=m.formatId || t.type || "";
    if(format && String(fmt)!==String(format))continue;
    const add=(kind,name,date,seasonNumber=null,episodeNumber=null)=>{
      const releaseDate=isoDay(date), days=countdown(releaseDate,today);
      if(days!==null && days<0 || days===null && !includeUnknown)return;
      rows.push({titleId:t.id,title:t.title,format:fmt,kind,name,releaseDate,days,seasonNumber,episodeNumber});
    };
    add("title",t.title,releaseDatesByTitle[t.id] || m.releaseDate || m.firstAirDate || m.airDate);
    if(!followed.has(String(t.id)))continue;
    const seasons=seasonDetailsByTitle[t.id] || m.seasonDetails || [];
    const seenSeasons=new Set();
    for(const s of seasons){
      if(s.seasonNumber==null || seenSeasons.has(s.seasonNumber))continue;
      seenSeasons.add(s.seasonNumber);
      add("season",s.name || `Season ${s.seasonNumber}`,s.airDate,s.seasonNumber);
      const seenEpisodes=new Set();
      for(const e of s.episodes||[]){
        if(e.episodeNumber==null || seenEpisodes.has(e.episodeNumber))continue;
        seenEpisodes.add(e.episodeNumber);
        add("episode",e.name || `Episode ${e.episodeNumber}`,e.airDate,s.seasonNumber,e.episodeNumber);
      }
    }
  }
  return rows.sort((a,b)=>(a.releaseDate||"9999").localeCompare(b.releaseDate||"9999") ||
    a.title.localeCompare(b.title) || a.kind.localeCompare(b.kind) ||
    (a.seasonNumber??-1)-(b.seasonNumber??-1) || (a.episodeNumber??-1)-(b.episodeNumber??-1));
}

// TMDB watchProviders alone cannot distinguish a failed request from an absent response.
export function providerState(snapshot,region=DEFAULT_REGION){
  const code=region.toUpperCase();
  if(!snapshot || String(snapshot.region || snapshot.watchProviders?.region || "").toUpperCase()!==code)
    return {state:"unknown",providers:[]};
  if(snapshot.status==="failed")return {state:"failed",providers:[]};
  const p=snapshot.watchProviders;
  if(snapshot.status==="unknown" || !p || p.listed!==true || String(p.region).toUpperCase()!==code)
    return {state:"unknown",providers:[]};
  const providers=groups.flatMap(mode=>(Array.isArray(p[mode])?p[mode]:[]).filter(x=>x?.name).map(x=>({
    id:x.providerId??null,name:x.name,mode
  })));
  return {state:providers.length?"available":"unavailable",providers,link:p.link || ""};
}
const providerKey=p=>`${p.mode}:${p.id??p.name.toLowerCase()}`;
export function availabilityChange(previous,current,region=DEFAULT_REGION){
  if(!previous || !current || previous.titleId!==current.titleId)return null;
  const a=providerState(previous,region), b=providerState(current,region);
  if(!["available","unavailable"].includes(a.state)||!["available","unavailable"].includes(b.state))return null;
  const old=new Set(a.providers.map(providerKey)), next=new Set(b.providers.map(providerKey));
  const added=b.providers.filter(p=>!old.has(providerKey(p))), removed=a.providers.filter(p=>!next.has(providerKey(p)));
  if(a.state===b.state && !added.length && !removed.length)return null;
  return {titleId:current.titleId,region:region.toUpperCase(),from:a.state,to:b.state,added,removed};
}
export function notificationCandidates({pairs=[],watchlistedIds=[],deliveredKeys=[]}={},region=DEFAULT_REGION){
  const watched=new Set(watchlistedIds.map(String)), delivered=new Set(deliveredKeys), out=[];
  for(const {previous,current} of pairs){
    const change=availabilityChange(previous,current,region);
    if(!change || change.from!=="unavailable" || change.to!=="available" ||
      !watched.has(String(change.titleId)) || current.id==null)continue;
    const key=JSON.stringify(["availability",String(change.titleId),change.region,String(current.id)]);
    if(delivered.has(key))continue;
    delivered.add(key);out.push({...change,key,snapshotId:current.id});
  }
  return out;
}

export function availabilityRows(titles,snapshots=[],region=DEFAULT_REGION){
  return titles.map(title=>{
    const history=snapshots.filter(s=>String(s.titleId)===String(title.id) &&
      String(s.region||s.watchProviders?.region||"").toUpperCase()===region.toUpperCase())
      .sort((a,b)=>String(a.observedAt||"").localeCompare(String(b.observedAt||"")) || String(a.id).localeCompare(String(b.id)));
    const current=history.at(-1) || (String(title.meta?.watchProviders?.region||"").toUpperCase()===region.toUpperCase()
      ? {titleId:title.id,region,watchProviders:title.meta.watchProviders} : null);
    const previous=history.slice(0,-1).reverse().find(s=>["available","unavailable"].includes(providerState(s,region).state)) || null;
    return {titleId:title.id,title:title.title,current,previous,...providerState(current,region),
      change:availabilityChange(previous,current,region)};
  });
}
