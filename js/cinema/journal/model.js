const clean=v=>String(v??"").trim();
export const JOURNAL_KINDS=["pre-watch","review","reflection","scene","quote","note"];
export const PROMPTS=["story","acting","cinematography","editing","framing","lighting","color","sound","emotionalResponse","interpretation"];
export function prepareEntry(draft,{titles=[],sessions=[],references=[]}={},original=null){
  const title=titles.find(t=>String(t.id)===String(draft.titleId));
  if(!title)throw new Error("Choose an existing title.");
  if(!JOURNAL_KINDS.includes(draft.kind))throw new Error("Choose an entry type.");
  function linkedId(key,rows,label) {
    const value=draft[key];
    if (!value) return null;
    const link=rows.find(row=>String(row.id)===String(value) && String(row.titleId)===String(title.id));
    if (link) return link.id;
    if (original?.id===draft.id && String(original?.titleId)===String(title.id) &&
        String(original[key])===String(value)) return original[key];
    throw new Error(`${label} must belong to this title.`);
  }
  const sessionId=linkedId("sessionId",sessions,"Viewing session");
  const referenceId=linkedId("referenceId",references,"Art reference");
  const prompts=Object.fromEntries(PROMPTS.map(k=>[k,clean(draft.prompts?.[k])]).filter(([,v])=>v));
  const text=clean(draft.text), quote=clean(draft.quote), context=clean(draft.context), emotion=clean(draft.emotion);
  if(!text && !quote && !Object.keys(prompts).length && !emotion && !context)throw new Error("Add a note, quote or observation.");
  const timestamp=clean(draft.timestamp);
  if(timestamp && !/^\d+(?::[0-5]\d){0,2}$/.test(timestamp))throw new Error("Use seconds, MM:SS or HH:MM:SS.");
  return {...draft,titleId:title.id,text,quote,context,emotion,timestamp,prompts,
    sessionId,referenceId,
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
