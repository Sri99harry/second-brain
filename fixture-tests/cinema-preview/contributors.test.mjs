import test from "node:test";
import assert from "node:assert/strict";
import {installTestLocks} from "../storage-lock-fixture.mjs";
import {seedNodes} from "./synthetic.mjs";
import {buildPeople} from "../../js/cinema/people.js";
import {castChoices,prepareProfile} from "../../js/cinema/characters/model.js";
import {buildArtistContributions} from "../../js/cinema/achievements/model.js";
import {seasonCreditsFor,evaluateContributionEvidence,saveArtistAssessment} from "../../js/views/cinema-achievements-page.js";
import {createEmptyRatingData,summarizeTitleRating} from "../../js/cinema/ratings/rating-engine.js";
import {ALL_CRITERIA} from "../../js/cinema/ratings/rating-rubric.js";
import {detailFromTmdb} from "../../js/media.js";

const actor={name:"Taylor",tmdbId:9};
const movie={id:"m",title:"Movie",type:"movie",meta:{status:"Completed",cast:[actor,actor],
  crew:{directors:[actor]},writers:{story:[actor],screenplay:[actor]}}};
const rating=(id,ratio)=>({id,criteria:Object.fromEntries(ALL_CRITERIA.map(c=>[c.id,c.max*ratio]))});
const evidence=titles=>buildArtistContributions({people:buildPeople(titles),titles,getRating:summarizeTitleRating,
  getSeasonCredits:seasonCreditsFor,scoreContribution:e=>evaluateContributionEvidence(e,undefined,titles)})[0];

test("provider identities span titles and roles while incomplete names stay scoped and stable",()=>{
  const people=buildPeople([movie,{...movie,id:"b",meta:{cast:[{...actor,tmdbId:"009"}]}}]);
  assert.equal(people.length,1);
  assert.equal(people[0].works.length,2);
  assert.deepEqual(people[0].roles,["actor","director","writer"]);
  const a={...movie,meta:{cast:[{name:"A",tmdbId:0},{name:"B",tmdbId:"bad"}]}};
  assert.deepEqual(buildPeople([a]).map(p=>p.key),buildPeople([{...a,meta:{cast:[...a.meta.cast].reverse()}}]).map(p=>p.key));
  assert.equal(buildPeople([a,{...a,id:"b"}]).length,4);
});

test("multiple portrayals, deduplication, stable reorder and same-name actors",()=>{
  const data=detailFromTmdb({credits:{cast:[{id:9,name:"Taylor",roles:[{character:"Sam"},{character:"Jo"}]},
    {id:9,name:"Taylor",character:"Sam"},{id:10,name:"Taylor",character:"Sam"}]}});
  const title={...movie,meta:data};
  const choices=castChoices([title]);
  assert.equal(choices.length,3);
  assert.equal(buildPeople([title]).length,2);
  assert.deepEqual(castChoices([{...title,meta:{cast:[...data.cast].reverse()}}]).map(c=>c.key).sort(),choices.map(c=>c.key).sort());
});

test("work and role totals count rewatches and multiple writing credits once, recalculate on edit",()=>{
  const title={...movie,ratingData:{...createEmptyRatingData(),viewings:[rating("one",1),rating("two",0)]}};
  const result=evidence([title,title]);
  assert.equal(result.evaluatedCount,1);
  for(const r of ["actor","director","writer"]){
    assert.equal(result.roles[r].evaluatedCount,1);
    assert.equal(result.roles[r].scoring.careerAverage,37.5);
  }
  title.ratingData.viewings.pop();
  assert.equal(evidence([title]).roles.actor.scoring.careerAverage,75);
  title.ratingData.viewings.pop();
  assert.equal(evidence([title]).evaluatedCount,0);
});

test("only verified rated seasons contribute, excluding episodes and specials",()=>{
  const season=n=>({seasonNumber:n,status:"Completed",viewings:[rating("s"+n,1)]});
  const credit={...actor,role:"actor"};
  const show={...movie,type:"series",meta:{...movie.meta,seasonCredits:{0:[credit],1:[credit,credit],
    2:[{...credit,verified:false}],3:[{...credit,episodeNumber:1}]}},
    ratingData:{...createEmptyRatingData(),seasons:[0,1,2,3].map(season),
      episodes:[{...rating("ep",1),seasonNumber:1,episodeNumber:1}]}};
  const result=evidence([show]);
  assert.equal(result.roles.actor.evaluatedCount,1);
  assert.equal(result.roles.director.evaluatedCount,0);
  assert.equal(result.works[0].seasonNumber,1);
  assert.equal(result.roles.actor.pending.length,2);
});

test("five-work minimum, separate scales and no invented composite or tier",()=>{
  const titles=Array.from({length:5},(_,i)=>({...movie,id:String(i),meta:{...movie.meta,rating:i+6}}));
  assert.equal(evidence(titles.slice(0,4)).roles.actor.minimumMet,false);
  const role=evidence(titles).roles.actor;
  assert.equal(role.minimumMet,true);
  assert.equal(role.scoring.legacyAverage,8);
  assert.equal(role.scoring.careerAverage,null);
  assert.equal(role.scoring.outstandingCount,2);
  assert.ok(!("score" in role.scoring) && !("tier" in role.scoring));
});

test("owner grant, stale writes, restart and preservation of personal records",async t=>{
  installTestLocks();
  globalThis.window=new EventTarget();
  const disk=new Map();
  globalThis.localStorage={get length(){return disk.size;},key:i=>[...disk.keys()][i]??null,
    getItem:k=>disk.get(k)??null,setItem:(k,v)=>disk.set(k,String(v)),removeItem:k=>disk.delete(k)};
  const store=await import("../../js/store.js");
  const close=async()=>{store.closeStore();await store.waitForWriterRelease();};
  t.after(close);
  const authorize=uid=>store.authorizeLocalOwner({uid});
  assert.ok((await authorize("A")).ok);
  disk.set("sb:v1:nodes",JSON.stringify(seedNodes()));
  store.boot();
  const before=disk.get("sb:v1:nodes");
  const book=store.openCinemaNotebook(),stale=store.openCinemaNotebook();
  const titles=store.all();
  const profile=prepareProfile({id:"a",name:"Ash",portrayalKeys:castChoices(titles).filter(p=>p.character==="Ash").map(c=>c.key)},{titles});
  book.saveCharacter(profile);
  assert.throws(()=>book.saveCharacter({...profile,id:"b"}));
  assert.throws(()=>stale.deleteCharacter(profile.id));
  book.savePerson("tmdb:101",{favorite:true,notes:"Personal"});
  const assessment={personKey:"tmdb:101",titleId:"demo-0",role:"actor",value:"Standout"};
  saveArtistAssessment(assessment,book);
  saveArtistAssessment({...assessment,value:"Revised"},book);
  assert.throws(()=>saveArtistAssessment({...assessment,episodeNumber:1},book));
  await close();
  assert.equal((await authorize("B")).ok,false);
  assert.throws(()=>store.openCinemaNotebook());
  assert.throws(()=>book.deleteCharacter("a"));
  assert.ok((await authorize("A")).ok);
  store.boot();
  assert.throws(()=>book.deleteCharacter("a"));
  const current=store.openCinemaNotebook();
  assert.equal(current.assessments.length,1);
  assert.equal(current.assessments[0].value,"Revised");
  assert.equal(current.people["tmdb:101"].notes,"Personal");
  assert.ok(current.characters[0].portrayals.length>1);
  assert.equal(current.deleteCharacter("a").characters.length,0);
  assert.equal(before,disk.get("sb:v1:nodes"));
  assert.deepEqual(store.pendingSyncIds(),[]);
});
