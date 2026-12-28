import {personKey,providerPersonId} from "../people.js";
const clean=v=>String(v??"").trim();
const list = value => Array.isArray(value) ? value : [];
export function portrayalCredits(meta) {
  return [...list(meta?.cast), ...list(meta?.seasonDetails).flatMap(season =>
    [...list(season?.cast), ...list(season?.episodes).flatMap(episode => list(episode?.guestStars))])];
}
// A cast person ID identifies the actor, never the fictional character.
export function castChoices(titles){
  const seen = new Set();
  return titles.flatMap(t=>portrayalCredits(t.meta).flatMap((p,index)=>{
    const character=clean(p?.character);
    if(!character)return [];
    const actor=clean(p.name)||"Unknown actor";
    const creditId=p.creditId || null;
    const actorId=providerPersonId(p.tmdbId);
    const performer=actorId || clean(p.name) ? personKey(t,p,"actor") : null;
    const key=JSON.stringify([String(t.id),t.createdAt || "",performer,character.normalize("NFKC").toLowerCase()]);
    if(seen.has(key))return [];
    seen.add(key);
    return [{key,titleId:t.id,actorId,personKey:performer,creditId,actor,character,castIndex:index}];
  }));
}
export function prepareProfile(draft,{titles=[],journals=[],references=[]}={}){
  const name=clean(draft.name);
  if(!name)throw new Error("Enter a character name.");
  const choices=new Map(castChoices(titles).map(c=>[c.key,c]));
  const keys=[...new Set(draft.portrayalKeys||[])];
  if(!keys.length || keys.some(k=>!choices.has(k)))throw new Error("Select at least one existing portrayal.");
  const portrayals=keys.map(k=>choices.get(k));
  const titleIds=new Set(portrayals.map(p=>String(p.titleId)));
  const links=(ids,records,label)=>{
    const result=[...new Set(ids||[])].map(id=>records.find(r=>String(r.id)===String(id)&&titleIds.has(String(r.titleId))));
    if(result.some(r=>!r))throw new Error(label+" must belong to a linked title.");
    return result.map(r=>r.id);
  };
  return {...draft,name,favorite:Boolean(draft.favorite),portrayalKeys:keys,portrayals,
    notes:clean(draft.notes),personality:clean(draft.personality),arc:clean(draft.arc),
    quotes:(draft.quotes||[]).map(clean).filter(Boolean),scenes:(draft.scenes||[]).map(clean).filter(Boolean),
    journalIds:links(draft.journalIds,journals,"Journal entry"),referenceIds:links(draft.referenceIds,references,"Art reference")};
}
export function searchProfiles(profiles,{query="",titleId="",actorId="",favorites=false}={}){
  const q=clean(query).toLowerCase();
  return profiles.filter(p=>(!favorites||p.favorite)&&
    (!titleId||(p.portrayals||[]).some(c=>String(c.titleId)===String(titleId)))&&
    (!actorId||(p.portrayals||[]).some(c=>String(c.actorId)===String(actorId)))&&
    (!q||[p.name,p.notes,p.personality,p.arc,...(p.quotes||[]),...(p.scenes||[]),
      ...(p.portrayals||[]).flatMap(c=>[c.character,c.actor])].join(" ").toLowerCase().includes(q)))
    .sort((a,b)=>a.name.localeCompare(b.name)||String(a.id).localeCompare(String(b.id)));
}
