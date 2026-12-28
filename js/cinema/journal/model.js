const clean=v=>String(v??"").trim();
export const JOURNAL_KINDS=["pre-watch","review","reflection","scene","quote","note"];
export const PROMPTS=["story","acting","cinematography","editing","framing","lighting","color","sound","emotionalResponse","interpretation"];
export function prepareEntry(draft,{titles=[],sessions=[],references=[]}={}){
  const title=titles.find(t=>String(t.id)===String(draft.titleId));
  if(!title)throw new Error("Choose an existing title.");
  if(!JOURNAL_KINDS.includes(draft.kind))throw new Error("Choose an entry type.");
  if(draft.sessionId && !sessions.some(s=>String(s.id)===String(draft.sessionId)&&String(s.titleId)===String(title.id)))
    throw new Error("Viewing session must belong to this title.");
  if(draft.referenceId && !references.some(r=>String(r.id)===String(draft.referenceId)&&String(r.titleId)===String(title.id)))
    throw new Error("Art reference must belong to this title.");
  const prompts=Object.fromEntries(PROMPTS.map(k=>[k,clean(draft.prompts?.[k])]).filter(([,v])=>v));
  const text=clean(draft.text), quote=clean(draft.quote), context=clean(draft.context), emotion=clean(draft.emotion);
  if(!text && !quote && !Object.keys(prompts).length && !emotion && !context)throw new Error("Add a note, quote or observation.");
  const timestamp=clean(draft.timestamp);
  if(timestamp && !/^\d+(?::[0-5]\d){0,2}$/.test(timestamp))throw new Error("Use seconds, MM:SS or HH:MM:SS.");
  return {...draft,titleId:title.id,text,quote,context,emotion,timestamp,prompts,
    sessionId:draft.sessionId ? sessions.find(s=>String(s.id)===String(draft.sessionId)&&String(s.titleId)===String(title.id)).id : null,
    referenceId:draft.referenceId ? references.find(r=>String(r.id)===String(draft.referenceId)&&String(r.titleId)===String(title.id)).id : null,
    favorite:Boolean(draft.favorite)};
}
// Legacy records are read-only projections. Stable keys prevent duplicate imports.
export function legacyEntries(titles){
  return titles.flatMap(t=>["review","notes"].flatMap(field=>{
    const value=t.meta?.[field];
    return typeof value==="string" && value.trim() ? [{id:`legacy:${encodeURIComponent(t.id)}:${field}`,
      titleId:t.id,kind:field==="review"?"review":"note",text:value,legacy:true,sourceField:field}] : [];
  }));
}
export function searchEntries(entries,{query="",titleId="",kind="",sessionId="",favorites=false}={},titles=[]){
  const names=new Map(titles.map(t=>[String(t.id),t.title]));
  const q=clean(query).toLowerCase();
  return entries.filter(e=>(!titleId||String(e.titleId)===String(titleId))&&(!kind||e.kind===kind)&&
    (!sessionId||String(e.sessionId)===String(sessionId))&&(!favorites||e.favorite)&&
    (!q||[e.text,e.quote,e.context,e.emotion,e.timestamp,e.kind,names.get(String(e.titleId)),...Object.values(e.prompts||{})].join(" ").toLowerCase().includes(q)))
    .sort((a,b)=>clean(b.writtenOn||b.createdAt).localeCompare(clean(a.writtenOn||a.createdAt)));
}
