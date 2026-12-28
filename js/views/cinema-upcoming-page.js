import { cinemaRecords, kindOf, refreshMetadata } from "../cinema/metadata.js";
import { captureLocalOwner, openCinemaDetails, openCinemaNotebook } from "../store.js";
import { go } from "../util.js";
import { mountCinemaUpcoming } from "../cinema/upcoming/view.js";
import { DEFAULT_REGION, regionalRow, watchlisted } from "../cinema/upcoming/model.js";

export function upcomingData() {
  const book=openCinemaNotebook();
  const prefs=book.upcoming.find(row=>row.id==="preferences") ||
    {region:DEFAULT_REGION,enabledSince:null,deliveredKeys:[]};
  const titles=cinemaRecords().filter(t=>["movie","series"].includes(t.type)).map(t=>{
    const data=openCinemaDetails(t.id).metadata;
    const compatible=!data?.tmdbId || data.tmdbId===Number(t.meta.tmdbId);
    return {...t,schedule:compatible?data?.schedule:null,availability:regionalRow(t,data,prefs.region)};
  });
  return {
    ...prefs,titles,
    followedSeriesIds:book.upcoming.filter(r=>r.titleId).map(r=>r.titleId),
    watchlistedIds:titles.filter(watchlisted).map(t=>t.id),
    save:patch=>book.saveUpcoming({...prefs,...patch}),
    follow:book.followSeries,
  };
}

export function renderCinemaUpcomingPage(view) {
  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
      <div class="section-head"><h2>Upcoming Releases</h2><span class="count">Release calendar &amp; availability</span></div>
    </header>`;
  const host=document.createElement("div");
  view.append(host);
  const current=captureLocalOwner();
  const check=()=>{
    if(!current() || !host.isConnected)throw Error("Reopen Upcoming before continuing.");
  };
  return mountCinemaUpcoming(host,{
    ...upcomingData(),
    reload:()=>{check();return upcomingData();},
    onOpenTitle:({titleId})=>go(`/cinema/title/${encodeURIComponent(titleId)}`),
    onRefresh:async(title,region)=>{
      check();
      await refreshMetadata(title.id,{tmdbId:Number(title.meta.tmdbId),mediaType:kindOf(title)},region);
    },
  });
}
