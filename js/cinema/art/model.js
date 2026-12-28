export const DEFAULT_TECHNIQUES = [
  "Cinematography","Editing","Color grading","Lighting","Composition and framing",
  "Camera movement","Sound design","Production design","Visual storytelling"
].map((name,i)=>({id:`tech-${i+1}`,name}));

const clean = v => String(v ?? "").trim();
export function parseTimestamp(value) {
  const s=clean(value);
  if (!s) return null;
  if (!/^\d+(?::\d{2}){0,2}$/.test(s)) throw new Error("Use seconds, MM:SS or HH:MM:SS.");
  const parts=s.split(":").map(Number);
  if (parts.slice(1).some(n=>n>=60)) throw new Error("Minutes and seconds after a colon must be below 60.");
  const seconds=parts.reduce((a,b)=>a*60+b,0);
  if (!Number.isSafeInteger(seconds)) throw new Error("Timestamp is too large.");
  return seconds;
}

export function createTechnique(name, techniques, id) {
  name=clean(name);
  if (!name) throw new Error("Enter a technique name.");
  if (techniques.some(t=>t.name.toLowerCase()===name.toLowerCase())) throw new Error("This technique already exists.");
  if (!id || techniques.some(t=>t.id===id)) throw new Error("A unique technique ID is required.");
  return {id,name};
}

export function prepareReference(draft, {techniques,titles}) {
  const title=clean(draft.title);
  if (!title) throw new Error("Enter a reference title.");
  if (draft.titleId && !titles.some(t=>String(t.id)===String(draft.titleId))) throw new Error("Choose an existing Cinema title.");
  const techniqueIds=[...new Set(draft.techniqueIds || [])];
  if (!techniqueIds.length || techniqueIds.some(id=>!techniques.some(t=>t.id===id))) throw new Error("Choose at least one known technique.");
  const screenshots=(draft.screenshots || []).map(clean).filter(Boolean);
  if (screenshots.some(s=>!safeImageUrl(s))) throw new Error("Screenshots must use HTTP(S) or local relative URLs.");
  return {...draft,title,titleId:draft.titleId ? titles.find(t=>String(t.id)===String(draft.titleId)).id : null,techniqueIds,screenshots,
    timestamp:clean(draft.timestamp),timestampSeconds:parseTimestamp(draft.timestamp),
    notes:clean(draft.notes),observations:clean(draft.observations)};
}

export function safeImageUrl(value) {
  const s=clean(value);
  if (/^(\.\/|\/(?!\/))[\w./-]+$/.test(s) && !s.includes("..")) return s;
  try { const u=new URL(s); return ["https:","http:"].includes(u.protocol) ? u.href : ""; }
  catch { return ""; }
}

export function queryReferences(references,{search="",techniqueId="",titleId="",sort="newest"}={}, {techniques=[],titles=[]}={}) {
  const tags=new Map(techniques.map(t=>[t.id,t.name]));
  const names=new Map(titles.map(t=>[String(t.id),t.title]));
  const q=clean(search).toLowerCase();
  return references.filter(r=>{
    if (techniqueId && !(r.techniqueIds || []).includes(techniqueId)) return false;
    if (titleId && String(r.titleId)!==String(titleId)) return false;
    return !q || [r.title,r.notes,r.observations,r.timestamp,names.get(String(r.titleId)),
      ...(r.techniqueIds || []).map(id=>tags.get(id))].join(" ").toLowerCase().includes(q);
  }).sort((a,b)=>sort==="name" ? clean(a.title).localeCompare(clean(b.title)) :
    sort==="oldest" ? clean(a.createdAt).localeCompare(clean(b.createdAt)) :
      clean(b.createdAt).localeCompare(clean(a.createdAt)));
}
