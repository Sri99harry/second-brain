import test from "node:test";
import assert from "node:assert/strict";
import {installTestLocks} from "../storage-lock-fixture.mjs";
import {seedNodes} from "./synthetic.mjs";
import {buildFormats} from "../../js/cinema-library-adapter.js";
import "../../cinema-library-demo/library-lib.js";

const L=globalThis.CinemaLibrary;
installTestLocks();
globalThis.window=new EventTarget();
const disk=new Map();
let refuse=false;
globalThis.localStorage={
  get length(){return disk.size;}, key:i=>[...disk.keys()][i]??null,
  getItem:k=>disk.get(k)??null, removeItem:k=>disk.delete(k),
  setItem(k,v){if(refuse) throw new DOMException("Full","QuotaExceededError"); disk.set(k,String(v));}
};

test("owned legacy presets survive restart, reject refused writes and stale account sessions",async t=>{
  const store=await import("../../js/store.js");
  const close=async()=>{store.closeStore();await store.waitForWriterRelease();};
  t.after(close);
  assert.ok((await store.authorizeLocalOwner({uid:"A"})).ok);
  disk.set("sb:v1:nodes",JSON.stringify(seedNodes()));
  disk.set("sb:v1:settings",JSON.stringify({cinemaLibrary:{prefs:{},saved:[
    {id:"legacy",name:"Prior",formatId:"movies",filters:{q:"Ferry"}}
  ]}}));
  store.boot();
  const library=()=>L.createLibraryStore(store.openCinemaLibrarySettings());
  const a=library();
  assert.equal(a.applyPreset("legacy").q,"Ferry");
  const preset=a.savePreset("movies","Two genres",{groups:{genre:{mode:"all",values:["Adventure","Mystery"]}}});
  assert.throws(()=>a.savePreset("movies","two GENRES",{}),/already exists/);
  refuse=true;
  assert.throws(()=>a.savePreset("movies","Refused",{}));
  assert.throws(()=>a.deletePreset(preset.id));
  assert.equal(a.presets("movies").length,2);
  refuse=false;
  await close();
  assert.throws(()=>a.presets("movies"));
  assert.throws(()=>a.savePreset("movies","Stale",{}));
  assert.equal((await store.authorizeLocalOwner({uid:"B"})).ok,false);
  assert.throws(library);
  assert.ok((await store.authorizeLocalOwner({uid:"A"})).ok);
  store.boot();
  assert.throws(()=>a.applyPreset("legacy"));
  const reopened=library();
  assert.equal(reopened.applyPreset(preset.id).groups.genre.mode,"all");
  reopened.deletePreset(preset.id);
  assert.deepEqual(library().presets("movies").map(p=>p.id),["legacy"]);
  assert.deepEqual(store.pendingSyncIds(),[]);
  await close();
  const settings=JSON.parse(disk.get("sb:v1:settings"));
  settings.cinemaLibrary.ownerUid="B";
  disk.set("sb:v1:settings",JSON.stringify(settings));
  assert.ok((await store.authorizeLocalOwner({uid:"A"})).ok);
  store.boot();
  assert.throws(library);
});

test("combined metadata filters, release limits, unknowns and filtered random pool",()=>{
  const film=seedNodes()[2];
  const meta={...film.meta,originalLanguage:"Korean",genres:["Crime","Thriller"],year:2010,runtime:120,
    subgenres:["Noir"],moods:["Quiet"],sourceType:"Novel",tmdbRating:8.2,
    watchProviders:{region:"IN",flatrate:[{name:"Screen"}]}};
  const titles=buildFormats([{}, {status:"Completed"},{status:"unknown"},{year:null},{runtime:121},
    {genres:["Crime"]},{originalLanguage:"French"},{year:2009}].map((patch,i)=>
    ({...film,id:String(i),meta:{...meta,...patch}}))).titles.map(L.normalizeTitle);
  const groups={genre:{mode:"all",values:["Crime","Thriller"]},language:{values:["Korean"]},
    availability:{values:["IN"]},platform:{values:["Screen"]},sourceType:{values:["Novel"]},
    subgenre:{values:["Noir"]},mood:{values:["Quiet"]}};
  const f={tab:"to-watch",groups,yearFrom:2010,runtimeMax:120};
  assert.deepEqual(L.filterTitles(titles,f).map(t=>t.id),["0"]);
  assert.equal(titles[0].externalRating,8.2);
  const results=L.filterTitles(titles,{...f,tab:"all"});
  assert.equal(results.length,3);
  assert.deepEqual(L.randomPool(results,false).map(t=>t.id),["0"]);
  delete groups.language;
  assert.deepEqual(L.filterTitles(titles,f).map(t=>t.id),["0","6"]);
});
