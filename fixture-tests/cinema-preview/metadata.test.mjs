import test from "node:test";
import assert from "node:assert/strict";
import {detailFromTmdb,seasonFromTmdb,movieMeta} from "../../js/media.js";
import {mergeCinemaMeta} from "../../js/tmdb-refresh-guard.js";
import {metadataFor,providerUpdate,manualUpdate,existingMatch} from "../../js/cinema/metadata.js";
import {DEFAULT_FORMATS} from "../../js/cinema-library-adapter.js";

const movie={id:"A",title:"Saved",type:"movie",meta:{rating:9,genres:["Personal"],collections:["Watch"],review:"Mine"}};
const pick={tmdbId:41,mediaType:"movie"};
const response={id:41,title:"Saved",release_date:"2020-05-12",runtime:97,genres:[{name:"Provider"}],
  vote_average:6,vote_count:10,overview:"First",credits:{cast:[{id:3,name:"Actor",character:"Lead"}],
  crew:["Director","Screenplay","Story","Dialogue","Producer","Original Music Composer","Editor","Director of Photography"].map((job,i)=>({id:i+10,name:"Person "+i,job}))},
  "watch/providers":{results:{IN:{free:[{provider_id:1,provider_name:"Film"}],buy:[{provider_name:"Buy"}],rent:[{provider_name:"Rent"}]}}}};
const detail=detailFromTmdb(response,pick);
test("movie credits, languages, dates, external ratings and regional listing states",()=>{
  assert.equal(detail.releaseDate,"2020-05-12");
  assert.equal(detail.cast[0].character,"Lead");
  assert.equal(detail.crew.directors[0].tmdbId,10);
  assert.deepEqual(Object.values(detail.writers).map(group=>group.length),[1,1,1,0]);
  for(const key of ["producers","composers","editors","cinematographers"]) assert.equal(detail[key].length,1);
  for(const key of ["free","rent","buy"]) assert.equal(detail.watchProviders[key].length,1);
  assert.equal(detailFromTmdb(response,pick,{region:"FR"}).watchProviders.listed,false);
  assert.equal(detailFromTmdb({id:41},pick).watchProviders,null);
  assert.equal(detailFromTmdb({...response,vote_count:0},pick).tmdbRating,null);
  assert.throws(()=>detailFromTmdb({...response,id:99},pick));
});
test("provider provenance, manual override, later base edit, explicit release and missing response",()=>{
  const a=providerUpdate(movie,undefined,detail);
  const manual=manualUpdate(movie,a,{overview:"Custom",languages:["Irish"]});
  const next=providerUpdate(movie,manual,{...pick,overview:"Second",genres:["Other"]});
  const {node,sources}=metadataFor(movie,next);
  assert.equal(node.meta.overview,"Custom");
  assert.equal(sources.overview,"Manual");
  assert.equal(sources.releaseDate,"TMDB");
  assert.deepEqual(node.meta.genres,["Personal"]);
  assert.equal(node.meta.watchProviders.free[0].name,"Film");
  assert.equal(node.meta.rating,9);
  assert.equal(metadataFor(movie,manualUpdate(movie,next,{},["overview"])).node.meta.overview,"Second");
  assert.equal(metadataFor({...movie,meta:{...movie.meta,overview:"Later edit"}},next).node.meta.overview,"Later edit");
  assert.deepEqual(mergeCinemaMeta(movie,detail,{replace:true}).genres,["Personal"]);
  assert.throws(()=>providerUpdate(movie,next,{...detail,tmdbId:42}));
  assert.equal(existingMatch([node],pick).id,"A");
  assert.equal(existingMatch([node],{...pick,mediaType:"tv"}),undefined);
});
test("verified provider-owned fields on added titles remain refreshable",()=>{
  const added={...movie,meta:movieMeta(detail)};
  const a=providerUpdate(added,undefined,detail,true);
  assert.equal(metadataFor(added,providerUpdate(added,a,{...pick,overview:"New"})).node.meta.overview,"New");
  assert.equal(added.meta.overview,"First");
});
test("all six manually assigned formats retain their identity and personal fields",()=>{
  for(const format of DEFAULT_FORMATS){
    const raw={...movie,type:format.episodic?"series":"movie",meta:{...movie.meta,formatId:format.id}};
    const data=providerUpdate(raw,undefined,{...pick,mediaType:format.episodic?"tv":"movie",overview:"Updated",rating:0,status:"Done",formatId:"other"});
    const {node}=metadataFor(raw,data);
    assert.deepEqual(node,{...raw,meta:{...raw.meta,tmdbId:41,mediaType:data.mediaType,overview:"Updated"}});
  }
});
test("TV creators, specials, scoped episodes and partial season refresh",()=>{
  const series={...movie,type:"series"};
  const d=detailFromTmdb({id:15,name:"Show",created_by:[{id:9,name:"Creator"}],
    seasons:[{id:44,season_number:0,episode_count:1}]},{tmdbId:15,mediaType:"tv"});
  assert.deepEqual(d.creators,["Creator"]);
  assert.deepEqual(d.directors,[]);
  const season=seasonFromTmdb({id:44,season_number:0,episodes:[{id:3,episode_number:1,runtime:25,name:"Special"},
    {episode_number:0},{episode_number:2,season_number:2}]});
  assert.equal(season.episodes.length,1);
  const a=providerUpdate(series,undefined,{...d,seasonDetails:[season]});
  const b=providerUpdate(series,a,d);
  assert.equal(b.provider.seasonDetails[0].episodes[0].runtime,25);
  assert.throws(()=>providerUpdate(series,b,{...d,seasonDetails:[{...season,tmdbId:98}]}));
});

test("legacy season names and episode edits survive enrichment with missing episodes",()=>{
  const series={id:"series",type:"series",meta:{seasonDetails:[{seasonNumber:1,name:"My season",
    episodes:[{episodeNumber:1,name:"My episode"}]}]}};
  const response={tmdbId:1,mediaType:"tv",seasonDetails:[{seasonNumber:1,name:"Provider season",
    episodes:[{episodeNumber:1,name:"Provider episode",runtime:30},{episodeNumber:2,name:"Next"}]}]};
  const data=providerUpdate(series,undefined,response);
  const season=metadataFor(series,data).node.meta.seasonDetails[0];
  assert.equal(season.name,"My season");
  assert.deepEqual(season.episodes.map(e=>e.name),["My episode","Next"]);
  assert.equal(season.episodes[0].runtime,30);
  assert.equal(series.meta.seasonDetails[0].episodes.length,1);
});

test("a conflicting identity cannot replace legacy metadata or create a mixed record",()=>{
  assert.throws(()=>mergeCinemaMeta({...movie,meta:{tmdbId:99}},detail,{replace:true}));
  assert.throws(()=>providerUpdate(movie,undefined,pick));
  assert.equal(detailFromTmdb({id:41,"watch/providers":{results:{IN:{free:"bad"}}}},pick).watchProviders,null);
});
