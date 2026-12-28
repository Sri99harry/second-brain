import {DEFAULT_TYPES,searchNodes,relationshipsFromLinks,relationshipsFor,prepareRelationship} from "./model.js";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
export function mountRelationships(root,config={}){
  let data={nodes:[],types:DEFAULT_TYPES,...config};
  let anchor=config.anchorId??data.nodes[0]?.id??"",draft=null,query="",message="",busy=false;
  const relations=()=>data.relationships??relationshipsFromLinks(data.nodes);
  const node=id=>data.nodes.find(n=>String(n.id)===String(id));
  const button=(label,act,id="")=>`<button type="button" data-act="${act}" data-id="${esc(id)}">${esc(label)}</button>`;
  const options=(items,selected,label)=>`<option value="">${label}</option>`+items.map(n=>
    `<option value="${esc(n.id)}" ${String(n.id)===String(selected)?"selected":""}>${esc(n.title||n.label)} · ${esc(n.type||"")}</option>`).join("");
  function targetOptions(){
    return options(searchNodes(data.nodes,query).filter(n=>String(n.id)!==String(draft.sourceId)),draft.targetId,"Select record");
  }
  function render(){
    if(draft){
      root.innerHTML=`<main class="cinema-rel"><h1>${draft.id?"Edit":"Create"} relationship</h1><p role="status">${esc(message)}</p>
      <form data-form><label>From <select name="sourceId" required data-source ${config.lockSourceOnEdit && draft.id ? "disabled" : ""}>${options(data.nodes,draft.sourceId,"Select record")}</select></label>
      <label>Search target <input data-query value="${esc(query)}"></label>
      <label>To <select name="targetId" required data-target>${targetOptions()}</select></label>
      <label>Relationship <select name="type">${data.types.map(t=>`<option value="${esc(t.id)}" ${t.id===draft.type?"selected":""}>${esc(t.label)}</option>`).join("")}</select></label>
      <div><button type="submit">Save</button> ${button("Cancel","cancel")}</div></form></main>`;
    }else{
      const rows=relationshipsFor(anchor,data.nodes,relations(),data.types);
      root.innerHTML=`<main class="cinema-rel"><h1>Cross-module relationships</h1>
      <label>Browse record <select data-anchor>${options(data.nodes,anchor,"Select record")}</select></label>
      ${button("Add relationship","add")}<p role="status">${esc(message)}</p>
      ${rows.map(r=>`<article><b>${esc(r.label)}</b> · ${r.node?button(r.node.title,"open",r.node.id):`<span>Missing record · ${esc(r.relationship.targetLabel||r.otherId||"Unknown")}</span>`}
      ${button("Edit","edit",r.relationship.id)} ${button("Remove","remove",r.relationship.id)}</article>`).join("")||"<p>No relationships.</p>"}</main>`;
    }
  }
  async function run(fn,value,done){
    if(!fn){message="Host action is not connected.";render();return;}
    busy=true;try{await fn(value);done?.();message="Request completed.";}catch(e){message=e.message||"Request failed.";}
    finally{busy=false;render();}
  }
  function click(e){
    const b=e.target.closest("button[data-act]");if(!b||!root.contains(b)||busy)return;
    const r=relations().find(x=>String(x.id)===b.dataset.id);
    switch(b.dataset.act){
      case "add":draft={sourceId:anchor,targetId:"",type:data.types[0]?.id};query="";message="";render();break;
      case "edit":if(r){draft={...r};query="";message="";render();}break;
      case "cancel":draft=null;message="";render();break;
      case "remove":if(r&&window.confirm("Remove this relationship?"))run(config.onRemove,r);break;
      case "open":config.onOpenRecord?.(node(b.dataset.id)?.id);break;
    }
  }
  function input(e){
    if(e.target.hasAttribute("data-anchor")){anchor=e.target.value;message="";render();}
    else if(draft&&e.target.hasAttribute("data-query")){
      draft.targetId=root.querySelector("[data-target]").value || draft.targetId;
      query=e.target.value;root.querySelector("[data-target]").innerHTML=targetOptions();
    }else if(draft&&e.target.hasAttribute("data-source")){
      draft.sourceId=e.target.value;draft.targetId="";root.querySelector("[data-target]").innerHTML=targetOptions();
    }
  }
  function submit(e){
    if(!e.target.matches("[data-form]"))return;
    e.preventDefault();if(busy)return;
    const f=new FormData(e.target);
    draft={...draft,sourceId:f.get("sourceId") ?? draft.sourceId,targetId:f.get("targetId"),type:f.get("type")};
    try{
      const result=prepareRelationship(draft,{nodes:data.nodes,relationships:relations(),types:data.types});
      if(!result.id)result.id=crypto.randomUUID();
      run(config.onSave,result,()=>{draft=null;});
    }catch(err){root.querySelector('[role="status"]').textContent=err.message;}
  }
  root.addEventListener("click",click);root.addEventListener("input",input);root.addEventListener("submit",submit);render();
  return {setData(next){data={...data,...next};if(!draft&&!busy)render();},
    browse(id){anchor=id;draft=null;render();},destroy(){root.removeEventListener("click",click);root.removeEventListener("input",input);root.removeEventListener("submit",submit);root.replaceChildren();}};
}
