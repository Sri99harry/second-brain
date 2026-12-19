import {seedNodes} from "./synthetic.mjs";

// Installed only by the loopback preview. No SDK, external requests or keys.
const titles=seedNodes().filter(n=>["movie","series"].includes(n.type));
const hits=titles.map((node,index)=>({
  id:9001+index,media_type:node.type==="series"?"tv":"movie",title:node.title,
  [node.type==="series"?"first_air_date":"release_date"]:node.meta.year+"-03-10",
}));
hits.push({id:9900,media_type:"movie",title:"Synthetic Horizon",release_date:"2020-06-15"});
const calls=new Map();
const future=days=>new Date(Date.now()+days*86400000).toISOString().slice(0,10);
export async function sampleTmdb(path,params,signal) {
  signal?.throwIfAborted();
  if(path==="/search/multi") return {results:hits.filter(h=>h.title.toLowerCase().includes(params.query.toLowerCase()))};
  const [,kind,key,,season]=path.split("/");
  const hit=hits.find(h=>h.media_type===kind && h.id===Number(key));
  if(!hit) throw Error("No synthetic provider entry for this ID.");
  const tv=kind==="tv";
  if(season!==undefined && hit.id===9008)return {id:710,season_number:1,name:"Season 1",air_date:future(14),episodes:[
    {id:101,season_number:1,episode_number:1,name:"Opening scene",air_date:future(14)},
    {id:102,season_number:1,episode_number:2,name:"The crossing"}]};
  if(season!==undefined) return {id:710,season_number:1,name:"Season 1",episodes:[
    {id:101,season_number:1,episode_number:1,name:"Opening scene",runtime:42,air_date:hit.first_air_date},
    {id:102,season_number:1,episode_number:2,name:"The crossing",runtime:48}]};
  const count=(calls.get(path)||0)+1;
  calls.set(path,count);
  if(hit.id===9003){
    if(count===4)throw Error("Synthetic provider unavailable.");
    const offers={flatrate:[{provider_name:"Demo Stream"}],free:[{provider_name:"Free Screen"}],
      ads:[{provider_name:"Ad Screen"}],rent:[{provider_name:"Demo Rentals"}],buy:[{provider_name:"Demo Shop"}]};
    return {...hit,release_date:future(count===1?10:12),
      ...(count===3?{}:{"watch/providers":{results:{IN:count===1?{flatrate:[]}:offers,
        US:{rent:[{provider_name:"US Rentals"}]}}}})};
  }
  return {...hit,...(hit.id===9008?{first_air_date:future(14),next_episode_to_air:{id:102,season_number:1,episode_number:2,air_date:future(21)}}:{}),original_language:"en",original_title:tv?undefined:"Original "+hit.title,
    original_name:tv?"Original "+hit.title:undefined,overview:"Synthetic synopsis "+count,
    genres:[{name:"Mystery"}],production_countries:[{name:"Canada"}],
    vote_average:7+Math.min(count,9)/10,vote_count:42,
    credits:{cast:[{id:11,name:"Noa Park",character:"River"}],crew:[
      {id:21,name:"Sam Vale",job:"Director"},{id:22,name:"Kit Noor",job:"Screenplay"},
      {id:23,name:"Jay Snow",job:"Producer"},{id:24,name:"Ash Rae",job:"Original Music Composer"}]},
    ...(tv?{created_by:[{id:31,name:"Kai Sol"}],number_of_seasons:1,episode_run_time:[42],
      seasons:[{id:710,season_number:1,episode_count:2,name:"Season 1"}]}:{runtime:101}),
    ...(count===2?{}:{"watch/providers":{results:{IN:{flatrate:[{provider_id:42,provider_name:"Demo Stream"}]}}}})};
}
