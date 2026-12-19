// Run with node --test --test-isolation=none --test-name-pattern=8F fixture-tests/stage8f.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Reuse the existing deterministic transaction, storage and DOM fixtures.
// Only expose private bindings for testing. No application logic is replaced.
const exportsFor = new Map([
  ["../tests/stage2-corrective.test.mjs","store, sync, startSyncTest, resetSyncHarness, makeEditorView"],
  ["../js/views/cinema-library.js","openIndustryDialog"],
  ["../js/views/notion-card.js","state"]
].map(([path, names]) => [new URL(path,import.meta.url).href,names]));
registerHooks({load(url,context,next){
  const result=next(url,context);
  const names=exportsFor.get(url);
  if(names){
    // Stage 8J.1 contract: boot requires a verified local ownership grant.
    // Provision it in the harness the same way the auth gate does (Web Locks
    // shim + authorizeLocalOwner). Assertions are unchanged.
    let source=Buffer.from(result.source).toString();
    if(url.endsWith("stage2-corrective.test.mjs")){
      // Stage 8J.1 contract: the store only opens for a verified local owner.
      // Provision the fixture owner before the harness reset (Web Locks shim +
      // authorizeLocalOwner). The original reset body and all assertions are
      // unchanged.
      const anchor=/async function resetSyncHarness\(t, \{ owner = "fixture", autoSnapshot = true \} = \{\}\) \{\r?\n  sync\.stopSync\(\);/;
      if(!anchor.test(source)) throw new Error("harness provisioning injection failed");
      const provision=`
  {
    if (!globalThis.navigator?.locks) {
      Object.defineProperty(globalThis, "navigator", {
        value: { ...(globalThis.navigator ?? {}),
          locks: { request(name, ...rest) {
            return Promise.resolve(rest[rest.length - 1](
              { mode: "exclusive", released() {}, release() {} }));
          } } },
        configurable: true, writable: true,
      });
    }
    disk.set("sb:v1:storage-generation-v1", "1");
    disk.set(store.LOCAL_OWNER_KEY,
      JSON.stringify({ version: 1, state: "owned", uid: "fixture", boundAt: "1970-01-01T00:00:00.000Z" }));
    const auth = await store.authorizeLocalOwner({ uid: "fixture" });
    if (!auth.ok) throw new Error("fixture ownership authorization failed: " + auth.reason);
    store.boot();
  }`;
      source=source.replace(anchor,
        m => m.replace("  sync.stopSync();", provision.trimStart()));
      // The original reset calls disk.clear(), which wipes the seeded grant;
      // re-seed it immediately after so the owned writes in the reset succeed.
      const clear=/(\n  disk\.clear\(\);)/;
      if(!clear.test(source)) throw new Error("grant re-seed injection failed");
      source=source.replace(clear,
`$1
  disk.set("sb:v1:storage-generation-v1", "1");
  disk.set(store.LOCAL_OWNER_KEY,
    JSON.stringify({ version: 1, state: "owned", uid: "fixture", boundAt: "1970-01-01T00:00:00.000Z" }));`);
    }
    return {...result,source:source+"\nexport {"+names+"};"};
  }
  return result;
}});
const {store:s,sync,startSyncTest,resetSyncHarness,makeEditorView} =
  await import("../tests/stage2-corrective.test.mjs");
const preventDefault=()=>{};
function refuse(t) {
  const set=localStorage.setItem;
  return t.mock.method(localStorage,"setItem",(k,v)=>{
    if(k==="sb:v1:nodes") throw Error("refused final nodes");
    set(k,v);
  });
}
const saved=()=>JSON.parse(localStorage.getItem("sb:v1:nodes"));

test("8F F01 refused final node write never emits or dispatches, retry uses original opId",async t=>{
  const {run}=await startSyncTest(t);
  const id="refusal";
  s.save({id,title:"before"});
  await run();
  const before=s.get(id);
  let events=0;
  t.after(s.subscribe(()=>events++));
  const blocked=refuse(t);
  assert.equal(s.remove(id),false);
  const op=s.deletionOperation(id);
  assert.ok(op?.opId);
  assert.equal(JSON.parse(localStorage.getItem("sb:v1:deletion-ops"))[id].opId,op.opId);
  await run();
  assert.deepEqual([__serverNodes.has(id),__markers.has(id),events],[true,false,0]);
  assert.equal(s.get(id),before);
  assert.equal(saved()[0].id,id);
  assert.equal(sync.syncStatus(),"error");
  blocked.mock.restore();
  s.save({id:"independent",title:"another edit"});
  await run();
  assert.equal(__serverNodes.get("independent")?.title,"another edit");
  assert.equal(__serverNodes.has(id),true);
  assert.equal(__markers.has(id),false);
  assert.equal(s.remove(id),true);
  await run();
  assert.equal(__serverNodes.has(id),false);
  assert.deepEqual(__markers.get(id).revisions.map(r=>r.opId),[op.opId]);
});

for (const kind of ["first","delete","replacement delete"]) {
  test("8F F03 delayed "+kind+" acknowledgement preserves newer pending work",async t=>{
    const {run}=await startSyncTest(t);
    const id="ack-"+kind;
    s.save({id,title:"original"});
    if(kind!=="first"){await run(); s.remove(id);}
    const gate=globalThis.__ackGate=Promise.withResolvers();
    const reached=globalThis.__ackReached=Promise.withResolvers();
    const inFlight=run();
    await reached.promise;
    s.save({id,title:"new"});
    if(kind==="replacement delete") s.remove(id);
    assert.ok(s.pendingSyncIds().includes(id));
    gate.resolve();
    await inFlight;
    assert.ok(s.pendingSyncIds().includes(id));
    if(kind==="replacement delete") assert.ok(s.isPendingDelete(id));
    else assert.equal(s.get(id).title,"new");
  });
}

async function editor(t,id,edit=true) {
  await resetSyncHarness(t);
  s.save({id,type:"note",title:"saved",content:"text"});
  globalThis.location={hash:"#/node/"+id};
  window.confirm=()=>true;
  globalThis.document={getElementById:()=>null};
  const {renderNode}=await import("../js/views/node.js");
  const view=makeEditorView();
  const render=()=>renderNode(view,{param:id,query:new URLSearchParams(edit?"edit=1":"")});
  render();
  return {view,render};
}
test("8F editor resubmission after repaint retires only the failed draft",async t=>{
  const {view,render}=await editor(t,"edit");
  const submit=()=>view.querySelector("#node-editor").listeners.get("submit")[0]({preventDefault});
  view.querySelector("#ed-title").value="retry";
  view.querySelector("#ed-type").value="note";
  const mock=refuse(t);
  s.saveDetailed({id:"otherDraft",title:"keep"});
  submit();
  render();
  location.hash += "?edit=1";
  view.querySelector("#ed-title").value="corrected";
  mock.mock.restore();
  submit();
  assert.equal(s.get("edit").title,"corrected");
  assert.equal(s.pendingDrafts().some(d=>d.id==="edit"),false);
  assert.ok(s.pendingDrafts().some(d=>d.id==="otherDraft"));
});
for(const edit of [true,false]) test("8F failed delete stays in "+(edit?"editor":"reader"),async t=>{
  const {view}=await editor(t,"del",edit);
  refuse(t);
  view.querySelector("[data-delete-node]").listeners.get("click")[0]();
  assert.equal(location.hash,"#/node/del");
});

test("8F industry save refusal keeps the dialog open and shows the error",async t=>{
  await resetSyncHarness(t);
  s.save({id:"film",type:"movie",title:"Test",meta:{}});
  const {openIndustryDialog}=await import("../js/views/cinema-library.js");
  let done=0,closed=0;
  const callbacks={},slot={};
  const dialog={setAttribute(){},showModal(){},close(){closed++;},remove(){},
    addEventListener(k,f){callbacks[k]=f;},querySelectorAll:()=>[],
    querySelector:q=>q===".format-error"?slot:q==="[data-industry-other]"?{value:"Hollywood"}:null};
  globalThis.document={createElement:()=>dialog,body:{appendChild(){}}};
  openIndustryDialog("film",()=>done++);
  const mock=refuse(t);
  callbacks.submit({preventDefault});
  assert.deepEqual([closed,done],[0,0]);
  assert.match(slot.textContent,/save/i);
  mock.mock.restore();
  callbacks.submit({preventDefault});
  assert.deepEqual([closed,done],[1,1]);
});

test("8F Notion refusal leaves import retryable with no success result",async t=>{
  await resetSyncHarness(t);
  const {state,wireNotionCard}=await import("../js/views/notion-card.js");
  const view=makeEditorView();
  globalThis.document={getElementById:()=>null};
  wireNotionCard(view);
  const {buildImportPlan}=await import("../js/notion-import.js");
  state.plan=buildImportPlan({files:new Map()});
  state.plan.nodes=[{id:"notion",type:"note",title:"Page",meta:{},content:""}];
  const mock=refuse(t);
  const apply=view.querySelector("#notion-apply").listeners.get("click")[0];
  await apply({preventDefault});
  assert.equal(state.applied,false);
  assert.equal(state.result,null);
  assert.match(state.error,/save|persist/i);
  mock.mock.restore();
  await apply({preventDefault});
  assert.equal(state.applied,true);
  assert.equal(s.get("notion").title,"Page");
});

for(const kind of ["capture","link"]) test("8F failed "+kind+" creation retries the same ID",async t=>{
  await resetSyncHarness(t);
  // Execute the actual event registration without starting the full SPA.
  const src=readFileSync(new URL("../js/app.js",import.meta.url),"utf8");
  const from=kind==="capture"?'form.addEventListener("submit"':'document.addEventListener("click"';
  const to=kind==="capture"?"const fab =":"layer.addEventListener(\"mousedown\"";
  let handler,success=0;
  const target={addEventListener(k,f){handler=f;},dataset:{},contains:()=>false};
  const link={dataset:{createLink:"New"}};
  const event={preventDefault,target:{closest:q=>q==="[data-create-link]"?link:null}};
  const ctx={...s,form:target,document:target,layer:target,captureText:{value:"New",focus(){}},
    captureType:{value:"thought"},captureRelation:"",readCaptureMeta:()=>({}),isMediaType:()=>false,
    toast(){},resetSheet(){},closeSheet(){success++;},parseRoute:()=>({name:"home"}),render(){},go(){success++;}};
  runInNewContext(src.slice(src.indexOf(from),src.indexOf(to,src.indexOf(from))),ctx);
  const mock=refuse(t);
  handler(event);
  assert.equal(success,0);
  const draft=s.pendingDrafts().find(d=>d.input.title==="New");
  assert.ok(draft);
  mock.mock.restore();
  handler(event);
  assert.equal(success,1);
  assert.equal(s.findByTitle("New").id,draft.id);
  assert.equal(s.draftById(draft.draftId),null);
});
