import test from "node:test";
import assert from "node:assert/strict";
import {installTestLocks} from "../storage-lock-fixture.mjs";
import {detailFromTmdb} from "../../js/media.js";
import {seedNodes} from "./synthetic.mjs";
import {providerUpdate,metadataFor,manualUpdate} from "../../js/cinema/metadata.js";
import {upcomingReleases,regionalRow,notificationCandidates} from "../../js/cinema/upcoming/model.js";

const movie=seedNodes().find(n=>n.id==="demo-2");
const update=(data,watchProviders,releaseDate,region="IN")=>providerUpdate(movie,data,
  {tmdbId:9003,mediaType:"movie",title:movie.title,releaseDate,watchProviders},false,region);
const empty={region:"IN",listed:true,free:[]};
const offers={...empty,free:[{name:"Free"}]};

test("only explicit regional transitions trigger an alert and repeated checks keep one key",()=>{
  const first=update(undefined,offers);
  const row=data=>regionalRow(movie,data,"IN");
  assert.equal(row(first).event,undefined);
  const unavailable=update(first,empty);
  const available=update(unavailable,offers);
  const again=update(available,offers);
  const pairs=[row(available).event,row(again).event];
  const alerts=notificationCandidates({pairs,watchlistedIds:[movie.id]});
  assert.equal(alerts.length,1);
  assert.equal(notificationCandidates({pairs,watchlistedIds:[movie.id],deliveredKeys:[alerts[0].key]}).length,0);
  assert.equal(notificationCandidates({pairs,watchlistedIds:[]}).length,0);
  const missing=update(again,null);
  assert.equal(row(missing).stale,true);
  assert.equal(row(missing).event,null);
  assert.equal(row(missing).providers.length,1);
  const us=update(missing,{region:"US",listed:false},null,"US");
  assert.equal(regionalRow(movie,us,"US").state,"unknown");
  assert.deepEqual(row(us),row(missing));
});

test("release rescheduling, missing dates and protected manual dates",()=>{
  const a=update(undefined,empty,"2030-01-01");
  const b=update(a,empty,"2030-02-01");
  assert.equal(b.schedule.title.previous,"2030-01-01");
  const c=update(b,null);
  assert.equal(c.schedule.title.stale,true);
  const d=update(manualUpdate(movie,c,{releaseDate:"2031-01-01"}),offers,"2030-02-02");
  assert.equal(metadataFor(movie,d).node.meta.releaseDate,"2031-01-01");
});

test("calendar orders releases, separates unknown dates, respects follows and excludes past dates",()=>{
  const series={id:"S",title:"Show",type:"series",meta:{releaseDate:"2015-01-01",
    seasonDetails:[{seasonNumber:2,airDate:"2031-04-01",episodes:[
      {episodeNumber:1,airDate:"2031-04-02",airDateEstimated:true},{episodeNumber:2}]}]}};
  const titles=[series,movie];
  const options={today:"2031-03-31"};
  assert.equal(upcomingReleases({titles},options).length,1);
  const rows=upcomingReleases({titles,followedSeriesIds:["S"]},options);
  assert.deepEqual(rows.map(r=>r.days),[1,2,null,null]);
  assert.equal(rows[1].estimated,true);
  assert.equal(upcomingReleases({titles,followedSeriesIds:["S"]},{...options,includeUnknown:false}).length,2);
});

test("account ownership, stale writers, reopen and no title or queue mutation",async t=>{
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
  const nodes=JSON.stringify(seedNodes());
  disk.set("sb:v1:nodes",nodes);
  store.boot();
  const baseline=disk.get("sb:v1:nodes");
  const book=store.openCinemaNotebook(),stale=store.openCinemaNotebook();
  book.followSeries("demo-7",true);
  assert.throws(()=>stale.followSeries("demo-7",false));
  book.saveUpcoming({region:"US",enabledSince:null,deliveredKeys:[]});
  store.openCinemaDetails(movie.id).save({metadata:update(undefined,offers)});
  await close();
  assert.equal((await authorize("B")).ok,false);
  assert.throws(()=>store.openCinemaNotebook());
  assert.throws(()=>book.followSeries("demo-7",false));
  assert.ok((await authorize("A")).ok);
  store.boot();
  assert.equal(store.openCinemaNotebook().upcoming.length,2);
  assert.equal(regionalRow(movie,store.openCinemaDetails(movie.id).metadata,"IN").state,"available");
  assert.equal(disk.get("sb:v1:nodes"),baseline);
  assert.deepEqual(store.pendingSyncIds(),[]);
});

test("next episode announcement needs matching series identity and does not invent a season date",()=>{
  const pick={mediaType:"tv",tmdbId:25};
  const next={show_id:25,season_number:3,episode_number:2,air_date:"2031-01-02"};
  const response={id:25,next_episode_to_air:next};
  const [season]=detailFromTmdb(response,pick).seasonDetails;
  assert.equal(season.episodes[0].airDate,next.air_date);
  assert.equal(season.airDate,undefined);
  assert.deepEqual(detailFromTmdb({...response,next_episode_to_air:{...next,show_id:24}},pick).seasonDetails,[]);
});
