export const DEFAULT_TYPES=[
  {id:"related",label:"Related to",symmetric:true},
  {id:"sequel-to",label:"Sequel to",inverseId:"prequel-to"},
  {id:"prequel-to",label:"Prequel to",inverseId:"sequel-to"},
  {id:"remake-of",label:"Remake of",inverseId:"remade-as"},
  {id:"remade-as",label:"Remade as",inverseId:"remake-of"},
  {id:"franchise",label:"Same franchise",symmetric:true},
  {id:"adapted-from",label:"Adapted from",inverseId:"adapted-into"},
  {id:"adapted-into",label:"Adapted into",inverseId:"adapted-from"},
  {id:"soundtrack",label:"Soundtrack",inverseId:"soundtrack-for"},
  {id:"soundtrack-for",label:"Soundtrack for",inverseId:"soundtrack"},
  {id:"composed-by",label:"Composed by",inverseId:"composed-for"},
  {id:"composed-for",label:"Composed for",inverseId:"composed-by"},
  {id:"note",label:"Personal note",inverseId:"notes-on"},
  {id:"notes-on",label:"Notes on",inverseId:"note"},
  {id:"project",label:"Related project",inverseId:"project-for"},
  {id:"project-for",label:"Project for",inverseId:"project"}
];
const norm=v=>String(v??"").trim().toLowerCase();
export function searchNodes(nodes,query="",type=""){
  const q=norm(query);
  return nodes.filter(n=>(!type||n.type===type)&&(!q||[n.title,n.content,...(n.tags||[])].map(norm).join(" ").includes(q)))
    .sort((a,b)=>String(a.title).localeCompare(String(b.title)) || String(a.id).localeCompare(String(b.id)));
}
// Read existing node links without modifying prose or guessing ambiguous titles.
export function relationshipsFromLinks(nodes){
  const byId=new Map(nodes.map(n=>[String(n.id),n]));
  const byTitle=new Map();
  for(const n of nodes){const k=norm(n.title);byTitle.set(k,[...(byTitle.get(k)||[]),n]);}
  return nodes.flatMap(n=>(n.links||[]).map(link=>{
    const matches=byTitle.get(norm(link.title))||[];
    const target=link.id!=null ? byId.get(String(link.id)) : matches.length===1?matches[0]:null;
    const targetId=target?.id??link.id??null;
    return {id:"node-link:"+JSON.stringify([n.id,targetId,link.title]),sourceId:n.id,targetId,
      targetLabel:link.title,type:"related",origin:"node-link"};
  }));
}
export function relationKey(r,types=DEFAULT_TYPES){
  const type=types.find(t=>t.id===r.type);
  const a=String(r.sourceId), b=r.targetId==null?"missing:"+norm(r.targetLabel):String(r.targetId);
  const direct=JSON.stringify([a,r.type,b]);
  if(type?.symmetric)return [direct,JSON.stringify([b,r.type,a])].sort()[0];
  if(type?.inverseId)return [direct,JSON.stringify([b,type.inverseId,a])].sort()[0];
  return direct;
}
export function prepareRelationship(draft,{nodes=[],relationships=[],types=DEFAULT_TYPES}={}){
  const source=nodes.find(n=>String(n.id)===String(draft.sourceId));
  const target=nodes.find(n=>String(n.id)===String(draft.targetId));
  if(!source||!target)throw new Error("Select two existing records.");
  if(source.id===target.id)throw new Error("A record cannot link to itself.");
  if(!types.some(t=>t.id===draft.type))throw new Error("Unknown relationship type.");
  const result={...draft,sourceId:source.id,targetId:target.id};
  delete result.targetLabel;
  const key=relationKey(result,types);
  if(relationships.some(r=>(result.id==null||r.id!==result.id)&&relationKey(r,types)===key))
    throw new Error("This relationship already exists.");
  return result;
}
export function relationshipsFor(nodeId,nodes,relationships,types=DEFAULT_TYPES){
  const byId=new Map(nodes.map(n=>[String(n.id),n]));
  return relationships.filter(r=>String(r.sourceId)===String(nodeId)||r.targetId!=null&&String(r.targetId)===String(nodeId)).map(r=>{
    const outgoing=String(r.sourceId)===String(nodeId);
    const otherId=outgoing?r.targetId:r.sourceId;
    const node=otherId==null?null:byId.get(String(otherId));
    const type=types.find(t=>t.id===r.type);
    const inverse=types.find(t=>t.id===type?.inverseId);
    return {relationship:r,outgoing,otherId,node:node||null,
      label:outgoing ? type?.label||r.type : inverse?.label || (type?.symmetric?type.label:"Linked from · "+(type?.label||r.type))};
  });
}
