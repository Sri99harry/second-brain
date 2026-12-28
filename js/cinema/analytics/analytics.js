const arr=v=>Array.isArray(v)?v:v==null||v===""?[]:[v];
const text=v=>typeof v==="string"?v:String(v?.name ?? "");
const minutes=v=>typeof v==="number" && Number.isFinite(v) && v>=0 ? v : null;
const yearOf=s=>{
  if(/^\d{4}-\d{2}-\d{2}$/.test(s.date||"")) return s.date.slice(0,4);
  if(Number.isInteger(s.year) && s.year>=1000 && s.year<=9999) return String(s.year);
  return null;
};
const monthOf=s=>/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(s.date||"")?s.date.slice(0,7):null;
function dimensions(t){
  const m=t.meta||{};
  return {format:arr(m.format || t.type),genre:arr(m.genres),language:arr(m.languages || m.originalLanguage),
    country:arr(m.productionCountries),industry:arr(m.industries || m.filmIndustry)};
}
const uniqueNames=values=>[...new Set(values.map(text).map(s=>s.trim()).filter(Boolean))];

// Sessions with parentSessionId belong to the same viewing event. A parent total,
// when supplied, takes precedence over child totals.
function eventsFor(sessions){
  const keyFor=(s,id=s.id)=>JSON.stringify([s.titleId,id]);
  const byId=new Set(sessions.map(s=>keyFor(s)));
  const children=new Map();
  const roots=[];
  for(const s of sessions){
    const parentKey=keyFor(s,s.parentSessionId);
    if(s.parentSessionId && byId.has(parentKey)){
      if(!children.has(parentKey)) children.set(parentKey,[]);
      children.get(parentKey).push(s);
    }else roots.push(s);
  }
  const visit=(s,seen)=>{
    if(seen.has(s.id))return {minutes:null,episodes:[],seasons:[]};
    seen.add(s.id);
    const sub=(children.get(keyFor(s))||[]).map(c=>visit(c,seen));
    const own=minutes(s.actualMinutes);
    const known=sub.map(c=>c.minutes).filter(v=>v!==null);
    const childTime=known.length ? known.reduce((a,b)=>a+b,0) : null;
    const time=own===null ? childTime : Math.max(own,childTime ?? 0);
    const incompleteTime=own===null;
    const episodes=sub.flatMap(c=>c.episodes), seasons=sub.flatMap(c=>c.seasons);
    if(s.completed){
      if(s.scope==="episode" && s.seasonNumber!=null && s.episodeNumber!=null)
        episodes.push(`${s.seasonNumber}:${s.episodeNumber}`);
      for(const ep of s.coveredEpisodes||[]) if(ep.seasonNumber!=null && ep.episodeNumber!=null)
        episodes.push(`${ep.seasonNumber}:${ep.episodeNumber}`);
      if(s.scope==="season" && s.seasonNumber!=null) seasons.push(String(s.seasonNumber));
    }
    return {minutes:time,incompleteTime,episodes:[...new Set(episodes)],seasons:[...new Set(seasons)]};
  };
  return roots.map(s=>({...s,...visit(s,new Set())}));
}
export function calculateAnalytics(data={}, filters={}){
  const {titles=[],sessions=[],ratings=[]}=data;
  const dims=["format","genre","language","country","industry"];
  const seenTitles=new Set();
  const all=titles.filter(t=>t.id!=null && !seenTitles.has(t.id) && seenTitles.add(t.id));
  let selected=all.filter(t=>dims.every(d=>!filters[d] || uniqueNames(dimensions(t)[d]).includes(filters[d])));
  const ids=new Set(selected.map(t=>t.id));
  const seenSessions=new Set();
  const valid=sessions.filter(s=>s.id!=null && ids.has(s.titleId) && !seenSessions.has(JSON.stringify([s.titleId,s.id])) && seenSessions.add(JSON.stringify([s.titleId,s.id])));
  let events=eventsFor(valid);
  const inRange=s=>{
    const y=yearOf(s);
    if(!filters.from && !filters.to)return true;
    if(!y)return false;
    // A year-only entry matches any range overlapping that year.
    const low=s.date && monthOf(s) ? s.date : y+"-01-01";
    const high=s.date && monthOf(s) ? s.date : y+"-12-31";
    return (!filters.from || high>=filters.from) && (!filters.to || low<=filters.to);
  };
  events=events.filter(inRange);
  const ranged=Boolean(filters.from || filters.to);
  if(ranged){
    const active=new Set(events.map(e=>e.titleId));
    selected=selected.filter(t=>active.has(t.id));
  }
  const completed=events.filter(e=>e.completed);
  const watched=new Set(events.filter(e=>e.completed || e.episodes.length).map(e=>e.titleId));
  if(!ranged){
    for(const t of selected) if(["watched","completed"].includes(String(t.meta?.status||"").toLowerCase())) watched.add(t.id);
  }
  const watchlist=selected.filter(t=>["to watch","watchlist","planned"].includes(String(t.meta?.status||"").toLowerCase())).length;
  const distributions={};
  for(const d of dims){
    const counts=new Map();
    for(const t of selected) for(const n of uniqueNames(dimensions(t)[d])) counts.set(n,(counts.get(n)||0)+1);
    distributions[d]=[...counts].map(([name,count])=>({name,count})).sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name));
  }
  const activity={monthly:{},yearly:{},monthlyMinutes:{},yearlyMinutes:{}};
  let knownTimeEvents=0;
  let totalMinutes=0, unknownTime=0, unknownDate=0;
  for(const e of events){
    if(e.incompleteTime) unknownTime++;
    if(e.minutes!==null) { totalMinutes+=e.minutes; knownTimeEvents++; }
    const y=yearOf(e), m=monthOf(e);
    if(y) activity.yearly[y]=(activity.yearly[y]||0)+1; else unknownDate++;
    if(m) activity.monthly[m]=(activity.monthly[m]||0)+1;
    if(e.minutes!==null){
      if(y) activity.yearlyMinutes[y]=(activity.yearlyMinutes[y]||0)+e.minutes;
      if(m) activity.monthlyMinutes[m]=(activity.monthlyMinutes[m]||0)+e.minutes;
    }
  }
  const titleEvents=new Map(), episodeCounts=new Map(), seasonCounts=new Map();
  for(const e of completed){
    const scope=e.scope || "title";
    const scopeKey=JSON.stringify([e.titleId,scope,scope==="season" ? e.seasonNumber : scope==="episode" ? [e.seasonNumber,e.episodeNumber] : null]);
    titleEvents.set(scopeKey,(titleEvents.get(scopeKey)||0)+1);
  }
  for(const e of events){
    for(const ep of e.episodes){
      const key=JSON.stringify([e.titleId,ep]);
      episodeCounts.set(key,(episodeCounts.get(key)||0)+1);
    }
    for(const season of e.seasons){
      const key=JSON.stringify([e.titleId,season]);
      seasonCounts.set(key,(seasonCounts.get(key)||0)+1);
    }
  }
  const watchedByFormat=new Map();
  for(const t of selected.filter(t=>watched.has(t.id)))
    for(const format of uniqueNames(dimensions(t).format))
      watchedByFormat.set(format,(watchedByFormat.get(format)||0)+1);
  const people={};
  const roles=["actors","directors","writers","editors","cinematographers","composers","producers"];
  for(const role of roles){
    const counts=new Map();
    for(const t of selected.filter(t=>watched.has(t.id))){
      const m=t.meta||{};
      const roleKey=role==="actors" ? "cast" : role;
      const credits=role==="actors" ? (arr(m.cast).length ? m.cast : m.actors) : role==="writers" ?
        (m.writers && !Array.isArray(m.writers) && typeof m.writers==="object" ? Object.values(m.writers).flat() : m.writers) :
        (arr(m.crew?.[roleKey]).length ? m.crew[roleKey] : m[role]);
      const titleKeys=new Set();
      for(const [i,p] of arr(credits).entries()){
        const name=text(p).trim(); if(!name)continue;
        const key=p?.tmdbId!=null ? "tmdb:"+p.tmdbId : JSON.stringify([t.id,role,i,name]);
        if(titleKeys.has(key))continue;
        titleKeys.add(key);
        if(!counts.has(key))counts.set(key,{name,count:0,key});
        counts.get(key).count++;
      }
    }
    people[role]=[...counts.values()].sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name));
  }
  const ratingsByScale={};
  const topRated={titles:[],seasons:[],episodes:[]};
  const ratedUnits=new Map();
  const titleById=new Map(selected.map(t=>[t.id,t]));
  for(const r of ratings){
    if(!titleById.has(r.titleId) || !["legacy","75"].includes(r.system))continue;
    if(r.scope==="season" || r.scope==="episode") {
      if(typeof r.score!=="number" || !Number.isFinite(r.score)) continue;
      const title=titleById.get(r.titleId);
      const label= r.scope==="season" ? `${title?.title || "Title"} · Season ${r.seasonNumber}` : `${title?.title || "Title"} · S${r.seasonNumber}E${r.episodeNumber}`;
      const key=JSON.stringify([r.titleId,r.scope,r.seasonNumber,r.episodeNumber,r.system]);
      const previous=ratedUnits.get(key);
      if(!previous || r.score>previous.score) ratedUnits.set(key,{label,score:r.score,system:r.system,scope:r.scope});
      continue;
    }
    if(r.scope && r.scope!=="title")continue;
    if(!ratingsByScale[r.system])ratingsByScale[r.system]={scores:Object.create(null),verdicts:Object.create(null),criteria:Object.create(null),count:0};
    const bucket=ratingsByScale[r.system];
    if(typeof r.score==="number" && Number.isFinite(r.score)){
      const k=String(r.score);bucket.scores[k]=(bucket.scores[k]||0)+1;bucket.count++;
      topRated.titles.push({label:titleById.get(r.titleId).title,score:r.score,system:r.system});
    }
    if(r.verdict)bucket.verdicts[r.verdict]=(bucket.verdicts[r.verdict]||0)+1;
    if(typeof r.score!=="number" || !Number.isFinite(r.score))continue;
    for(const [k,v] of Object.entries(r.criteria||{})){
      if(typeof v!=="number" || !Number.isFinite(v))continue;
      const c=bucket.criteria[k] ||= {sum:0,count:0};
      c.sum+=v;c.count++;
    }
  }
  for(const b of Object.values(ratingsByScale)) for(const c of Object.values(b.criteria))c.average=c.sum/c.count;
  const wantToRewatch=selected.filter(t=>t.meta?.wantToRewatch===true).length;
  for(const r of ratedUnits.values()) topRated[r.scope==="season"?"seasons":"episodes"].push(r);
  for(const key of Object.keys(topRated)) topRated[key].sort((a,b)=>b.score-a.score||a.label.localeCompare(b.label));
  return {totalTitles:selected.length,watchedTitles:watched.size,watchlistTitles:watchlist,wantToRewatch,
    watchedByFormat:[...watchedByFormat],knownTimeEvents,ranged,completedMovieViewings:completed.filter(e=>e.scope==="title"&&titleById.get(e.titleId)?.type==="movie").length,
    completedSeriesViewings:completed.filter(e=>e.scope==="title"&&titleById.get(e.titleId)?.type==="series").length,
    journalEntries:(data.journalEntries||[]).filter(e=>titleById.has(e.titleId)).length,artReferences:(data.artReferences||[]).filter(e=>titleById.has(e.titleId) || (!e.titleId && !ranged && !dims.some(d=>filters[d]))).length,topRated,
    sessions:events.length,completedSessions:completed.length,totalMinutes,unknownTime,unknownDate,
    rewatches:[...titleEvents.values()].reduce((a,n)=>a+Math.max(0,n-1),0),
    uniqueSeasons:seasonCounts.size,seasonViewings:[...seasonCounts.values()].reduce((a,n)=>a+n,0),
    seasonRewatches:[...seasonCounts.values()].reduce((a,n)=>a+Math.max(0,n-1),0),uniqueEpisodes:episodeCounts.size,
    episodeViewings:[...episodeCounts.values()].reduce((a,n)=>a+n,0),
    episodeRewatches:[...episodeCounts.values()].reduce((a,n)=>a+Math.max(0,n-1),0),
    distributions,activity,people,ratingsByScale};
}
