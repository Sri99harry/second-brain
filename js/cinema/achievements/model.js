export const ROLES=["actor","director","writer"];
export const WRITING=["story","screenplay","dialogue","other"];
const series=t=>t.kind==="series"||t.episodic===true ||
  ["series","tv series","web series","sitcom","miniseries","docuseries","documentary series"].includes(String(t.type).toLowerCase());
const workKey=(id,season)=>JSON.stringify([String(id),season??null]);
export const assessmentKey=(personKey,titleId,seasonNumber,role,contribution="")=>
  JSON.stringify([personKey,String(titleId),seasonNumber??null,role,contribution]);
const roleCredit=c=>ROLES.includes(c.role) && (c.role!=="writer" || WRITING.includes(c.contribution||"other"));
const normalizedCredit=c=>({role:c.role,contribution:c.role==="writer"?(c.contribution||"other"):""});

// Consume the existing buildPeople index. No new person identity or rating calculation.
export function buildArtistContributions({people=[],titles=[],getRating=()=>null,getSeasonCredits=()=>[],
  assessments=[],includeSpecials=false,scoreContribution=null}={}){
  const ratings=new Map();
  const seasons=new Map();
  const seriesTitles=titles.filter(series).map(title=>({title,credits:[]}));
  return people.map(person=>{
    const works=new Map(), pending=[];
    function add(title,seasonNumber,credit,rating){
      const c=normalizedCredit(credit), key=workKey(title.id,seasonNumber);
      if(!works.has(key))works.set(key,{key,titleId:title.id,title:title.title,seasonNumber,rating,credits:[]});
      const w=works.get(key);
      if(!w.credits.some(x=>x.role===c.role && x.contribution===c.contribution))w.credits.push(c);
    }
    const seenTitles=new Set();
    const sourceWorks=[...(person.works||[]),...seriesTitles];
    for(const w of sourceWorks){
      const title=w.title;if(!title||seenTitles.has(title.id))continue;
      seenTitles.add(title.id);
      const credits=(w.credits||[]).filter(roleCredit);
      if(!credits.length && !series(title))continue;
      if (!ratings.has(title.id)) ratings.set(title.id,getRating(title));
      const summary=ratings.get(title.id) ?? w.rating;
      if(series(title)){
        for(const s of summary?.series?.seasons||[]){
          if(!s.rated || !Number.isFinite(s.score) || s.isSpecial && !includeSpecials)continue;
          const seasonKey=workKey(title.id,s.seasonNumber);
          if(!seasons.has(seasonKey)) seasons.set(seasonKey,getSeasonCredits(title,s.seasonNumber)||[]);
          const scoped=seasons.get(seasonKey);
          const matches=scoped.filter(c=>c.personKey===person.key && roleCredit(c));
          if(!scoped.length && credits.length && !pending.some(p=>p.key===seasonKey)) {
            pending.push({key:seasonKey,titleId:title.id,seasonNumber:s.seasonNumber,
              roles:[...new Set(credits.map(c=>c.role))],reason:"Season credits unverified"});
          }
          for(const c of matches)add(title,s.seasonNumber,c,{scale:"75-point",score:s.score,verdict:s.verdict,criteria:s.criteriaAverages});
        }
      }else{
        const scale=summary?.scoreScale?.scale;
        const score=scale==="75-point" ? summary.score : scale==="10-point" ? summary.legacy?.rating : null;
        const rating=Number.isFinite(score) && score>=0 && score<=(scale==="75-point"?75:10) ? {scale,score,verdict:summary.verdict,criteria:scale==="75-point"?summary.criteriaAverages:null} : null;
        for(const c of credits)add(title,null,c,rating);
      }
    }
    const list=[...works.values()].map(w=>({...w,credits:w.credits.map(c=>{
      const key=assessmentKey(person.key,w.titleId,w.seasonNumber,c.role,c.contribution);
      return {...c,key,assessments:assessments.filter(a=>a.key===key && a.episodeNumber==null &&
        (!a.scope || a.scope==="title" || a.scope==="season"))};
    })}));
    const roles={};
    for(const role of ROLES){
      const roleWorks=list.filter(w=>w.credits.some(c=>c.role===role));
      const evaluated=roleWorks.filter(w=>w.rating);
      const distribution={};
      for(const w of evaluated){
        const k=JSON.stringify([w.rating.scale,w.rating.score]);
        distribution[k]=(distribution[k]||0)+1;
      }
      const evidence={personKey:person.key,role,works:roleWorks,evaluatedCount:evaluated.length,
        minimumMet:evaluated.length>=5,distribution,pending:pending.filter(p=>p.roles.includes(role))};
      roles[role]={...evidence,scoring:scoreContribution ? scoreContribution(evidence) : null};
    }
    return {person,works:list,evaluatedCount:list.filter(w=>w.rating).length,roles,pending};
  });
}
