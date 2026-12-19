import test from "node:test";
import assert from "node:assert/strict";
import {createEmptyViewingData, upsertViewingSession, summarizeViewingHistory, bulkMarkSeriesWatched} from "../../js/cinema/ratings/viewing-engine.js";

const movie=(viewingData)=>({id:"movie-1",type:"movie",runtime:100,viewingData});

test("new completed viewings append; a partial session can continue in place",()=>{
  let data=createEmptyViewingData();
  const first=upsertViewingSession(data,{scope:"movie",completed:true,datePrecision:"year",watchedYear:2001},{kind:"movie"});
  data=first.viewingData;
  const second=upsertViewingSession(data,{scope:"movie",completed:true,datePrecision:"unknown"},{kind:"movie"});
  data=second.viewingData;
  assert.equal(data.sessions.length,2);
  const partial=upsertViewingSession(data,{scope:"movie",completed:false,datePrecision:"unknown",note:"Paused"},{kind:"movie"});
  const resumed=upsertViewingSession(partial.viewingData,{id:partial.session.id,scope:"movie",completed:true,datePrecision:"unknown",note:"Finished later"},{kind:"movie"});
  const summary=summarizeViewingHistory(movie(resumed.viewingData));
  assert.equal(resumed.viewingData.sessions.length,3);
  assert.equal(summary.completedWatchCount,3);
  assert.equal(summary.partialSessionCount,0);
  assert.equal(resumed.session.note,"Finished later");
  assert.equal(summary.sessions.find(s=>s.id===first.session.id).watchedYear,2001);
});

test("episode and season completion remain distinct from rewatch intentions",()=>{
  const seasons=[{seasonNumber:1,name:"Season 1",episodeCount:2,episodeRuntime:24,episodes:[{episodeNumber:1,name:"One"},{episodeNumber:2,name:"Two"}]}];
  const base={id:"series-1",type:"series",seasons,viewingData:createEmptyViewingData()};
  const one=upsertViewingSession(base.viewingData,{scope:"episode",seasonNumber:1,episodeNumber:1,completed:true,datePrecision:"unknown"},{kind:"series"});
  const bulk=bulkMarkSeriesWatched({...base,viewingData:one.viewingData},{scope:"season",seasonNumber:1,mode:"complete-missing",datePrecision:"unknown",useKnownRuntimes:false});
  const summary=summarizeViewingHistory({...base,viewingData:bulk.viewingData});
  assert.equal(bulk.createdSessions.length,1);
  assert.equal(summary.series.completedEpisodeCount,2);
  assert.equal(summary.series.totalKnownEpisodeCount,2);
  assert.equal(summary.series.completedSeasonCount,1);
  const rewatch=upsertViewingSession(bulk.viewingData,{scope:"episode",seasonNumber:1,episodeNumber:1,completed:true,datePrecision:"unknown"},{kind:"series"});
  const after=summarizeViewingHistory({...base,viewingData:rewatch.viewingData});
  assert.equal(after.series.completedEpisodeCount,2);
  assert.equal(after.series.totalEpisodeWatches,3);
  assert.equal(rewatch.viewingData.sessions.length,3);
});

test("whole-series mark creates missing episodes without replacing existing sessions",()=>{
  const seasons=[{seasonNumber:1,episodeCount:2,episodes:[{episodeNumber:1},{episodeNumber:2}]}];
  const existing=upsertViewingSession(createEmptyViewingData(),{scope:"episode",seasonNumber:1,episodeNumber:1,completed:true,datePrecision:"unknown"},{kind:"series"});
  const result=bulkMarkSeriesWatched({id:"series-2",type:"series",seasons,viewingData:existing.viewingData},{scope:"series",mode:"complete-missing",datePrecision:"unknown",useKnownRuntimes:false});
  assert.equal(existing.viewingData.sessions.length,1);
  assert.equal(result.createdSessions.length,1);
  assert.equal(result.viewingData.sessions.length,2);
  assert.ok(result.viewingData.sessions.some(s=>s.id===existing.session.id));
  const duplicateAttempt=bulkMarkSeriesWatched({id:"series-2",type:"series",seasons,viewingData:result.viewingData},{scope:"series",mode:"complete-missing",datePrecision:"unknown",useKnownRuntimes:false});
  assert.equal(duplicateAttempt.createdSessions.length,0);
  assert.equal(duplicateAttempt.viewingData.sessions.length,2);
});


test("one completed late episode does not imply season or series completion",()=>{
  const seasons=[{seasonNumber:1,name:"Season 1",episodeCount:10,episodes:Array.from({length:10},(_,i)=>({episodeNumber:i+1,name:`Episode ${i+1}`}))}];
  const base={id:"winter-radio",type:"series",status:"Yet to Watch",seasons,viewingData:createEmptyViewingData()};
  const logged=upsertViewingSession(base.viewingData,{scope:"episode",seasonNumber:1,episodeNumber:8,completed:true,datePrecision:"unknown"},{kind:"series"});
  const summary=summarizeViewingHistory({...base,viewingData:logged.viewingData});
  assert.equal(summary.series.completedEpisodeCount,1);
  assert.equal(summary.series.totalKnownEpisodeCount,10);
  assert.equal(summary.series.seasons[0].completionRatio,0.1);
  assert.equal(summary.series.seasons[0].completed,false);
  assert.equal(summary.completedWatchCount,0);
  assert.equal(summary.series.completedEpisodeSessions,1);
  assert.equal(summary.series.completedSeriesSessions,0);
});

test("missing season totals remain unknown after an episode is logged",()=>{
  const base={id:"unknown-series",type:"series",seasons:[{seasonNumber:1,name:"Season 1"}],viewingData:createEmptyViewingData()};
  const logged=upsertViewingSession(base.viewingData,{scope:"episode",seasonNumber:1,episodeNumber:8,completed:true,datePrecision:"unknown"},{kind:"series"});
  const summary=summarizeViewingHistory({...base,viewingData:logged.viewingData});
  assert.equal(summary.series.totalKnownEpisodeCount,0);
  assert.equal(summary.series.seasons[0].totalEpisodesKnown,false);
  assert.equal(summary.series.seasons[0].completionRatio,null);
  assert.equal(summary.series.seasons[0].completed,false);
  assert.equal(summary.completedWatchCount,0);
});
