import {calculateAnalytics} from "./analytics.js";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const dimensions=["format","genre","language","country","industry"];
export function mountCinemaAnalytics(root, initial){
  let data=initial, filters={};
  let all=calculateAnalytics(data);
  const label=d=>d[0].toUpperCase()+d.slice(1);
  function controls(){
    all=calculateAnalytics(data);
    root.innerHTML=`<main class="cinema-analytics"><h1>Cinema Analytics</h1><p>Personal viewing activity</p>
      <form class="ca-filters"><label>From <input type="date" name="from" value="${esc(filters.from)}"></label>
      <label>To <input type="date" name="to" value="${esc(filters.to)}"></label>
      ${dimensions.map(d=>`<label>${label(d)} <select name="${d}"><option value="">All</option>
      ${all.distributions[d].map(x=>`<option ${filters[d]===x.name?"selected":""} value="${esc(x.name)}">${esc(x.name)}</option>`).join("")}</select></label>`).join("")}
      <button type="reset">Clear filters</button></form><p role="status"></p><div data-output></div></main>`;
    update();
  }
  function chart(title,entries){
    const rows=entries.filter(([,v])=>Number.isFinite(v));
    const max=Math.max(1,...rows.map(([,v])=>v));
    return `<section class="ca-panel"><h2>${esc(title)}</h2>${rows.length ? rows.map(([k,v])=>
      `<div class="ca-row"><span>${esc(k)}</span><div class="ca-track"><i style="width:${Math.max(0,v/max*100)}%"></i></div><b>${esc(Number(v.toFixed(2)))}</b></div>`).join("") : "<p>No data</p>"}</section>`;
  }
  function update(){
    const status=root.querySelector('[role="status"]'), output=root.querySelector("[data-output]");
    if(filters.from && filters.to && filters.from>filters.to){status.textContent="From must be before To.";output.innerHTML="";return;}
    status.textContent="";
    const a=calculateAnalytics(data,filters);
    const metrics=[["Titles",a.totalTitles],["Watched titles",a.watchedTitles],["Watchlist",a.watchlistTitles],
      ["Viewing sessions",a.sessions],["Completed sessions",a.completedSessions],
      ["Known viewing hours",a.knownTimeEvents ? Number((a.totalMinutes/60).toFixed(2)) : a.sessions ? "Unknown" : 0],["Rewatches",a.rewatches],
      ["Seasons completed",a.uniqueSeasons],["Season viewings",a.seasonViewings],["Season rewatches",a.seasonRewatches],["Episodes completed",a.uniqueEpisodes],
      ["Episode viewings",a.episodeViewings],["Episode rewatches",a.episodeRewatches], ["Completed movie viewings",a.completedMovieViewings],
      ["Completed series viewings",a.completedSeriesViewings], ["Want to Rewatch",a.wantToRewatch],
      ["Journal entries",a.journalEntries], ["Art references",a.artReferences]];
    output.innerHTML=`<h2>${a.ranged ? "Selected viewing period" : "Lifetime viewing"}</h2><div class="ca-metrics">${metrics.map(([k,v])=>`<div><strong>${v}</strong><span>${k}</span></div>`).join("")}</div>
      <p>${a.unknownTime} sessions with incomplete or unknown time · ${a.unknownDate} with unknown date</p>
      <div class="ca-grid">
      ${chart("Monthly sessions",Object.entries(a.activity.monthly).sort())}
      ${chart("Yearly sessions",Object.entries(a.activity.yearly).sort())}
      ${chart("Monthly known viewing minutes",Object.entries(a.activity.monthlyMinutes).sort())}
      ${chart("Yearly known viewing minutes",Object.entries(a.activity.yearlyMinutes).sort())}
      ${chart("Unique watched titles by format",a.watchedByFormat)}
      ${dimensions.map(d=>chart(label(d)+" distribution",a.distributions[d].map(x=>[x.name,x.count]))).join("")}
      ${Object.entries(a.people).map(([k,v])=>chart("Most watched "+k,v.slice(0,10).map(x=>[x.name,x.count]))).join("")}
      ${[["75","/75"],["legacy","/10 (legacy)"]].map(([system,scale])=>chart("Highest-rated titles "+scale,
        a.topRated.titles.filter(x=>x.system===system).slice(0,10).map(x=>[x.label,x.score]))).join("")}
      ${chart("Highest-rated seasons /75",a.topRated.seasons.slice(0,10).map(x=>[x.label,x.score]))}
      ${chart("Highest-rated episodes /75",a.topRated.episodes.slice(0,10).map(x=>[x.label,x.score]))}
      ${Object.entries(a.ratingsByScale).map(([scale,b])=>chart(scale+" score distribution",Object.entries(b.scores).sort((x,y)=>Number(x[0])-Number(y[0]))))
        .join("")}
      ${Object.entries(a.ratingsByScale).map(([scale,b])=>chart(scale+" verdicts",Object.entries(b.verdicts))+
        chart(scale+" criterion averages",Object.entries(b.criteria).map(([k,c])=>[k,c.average]))).join("")}
      </div>`;
  }
  function change(e){if(e.target.closest(".ca-filters") && e.target.name){filters[e.target.name]=e.target.value;update();}}
  function reset(e){e.preventDefault();filters={};controls();}
  function submit(e){e.preventDefault();}
  root.addEventListener("change",change);root.addEventListener("reset",reset);root.addEventListener("submit",submit);
  controls();
  return {setData(next){data=next;controls();},destroy(){root.removeEventListener("change",change);root.removeEventListener("reset",reset);root.removeEventListener("submit",submit);root.replaceChildren();}};
}
