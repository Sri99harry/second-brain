// Every record goes through the application's ordinary first-boot seed path.
const titles = [
  ["movies","Blue Meridian","The Glass Tide","Last Train North","The Atlas Room","Ferry at Dawn","Ember Street"],
  ["web-series","Signal House","City of Kites","Winter Radio"],
  ["sitcoms","Third Floor","Desk for Two","The Spare Key"],
  ["miniseries","Harbour Lights","The Quiet Line","Seven Letters"],
  ["documentaries","Reef Notes","A River in Ink","The Sound Collector"],
  ["documentary-series","Wild Horizons","Beneath the Canopy","Small Planets"]
];
const places = [["India","Telugu","Tollywood"],["France","French","French cinema"],
  ["Japan","Japanese","Japanese cinema"],["United States","English","Hollywood"]];
const names = ["Ira West","Kai Sol","Leena Roy","Noa Park"];
export function seedNodes() {
  return titles.flatMap(([formatId,...items],group)=>items.map((title,i)=>{
    const n=group*6+i, type=[0,4].includes(group)?"movie":"series";
    const [country,language,industry]=places[n%4];
    const date=new Date(Date.UTC(2025,n%12,1+i)).toISOString();
    const genre=group>=4?"Documentary":group===2?"Comedy":["Drama","Adventure","Mystery"][i%3];
    const actor=names[n%4];
    const person=i=>({tmdbId:101+(i%4),name:names[i%4]});
    const writer=person(n+2);
    const art=["formats","genres","world-cinema","languages","adaptations","analytics"][i%6];
    return {id:"demo-"+n,type,title,content:"",tags:[],links:[],createdAt:date,updatedAt:date,
      meta:{...(n===5 ? {} : {formatId}),genres:n===2 ? [genre,"Adventure"] : [genre],originalLanguage:language,languages:[language,"English"],
        productionCountries:[country],industries:[industry],year:2015+n%10,runtime:80+n,
        ...(n===2||n===7?{tmdbId:9001+n,mediaType:n===7?"tv":"movie",year:null}:{}),
        ...(n===5?{year:new Date().getFullYear()+1}:{}),
        directors:[names[(n+1)%4]],actors:[actor],
        writers:{story:[writer],screenplay:[writer],dialogue:n===0?[person(0)]:[]},
        crew:{directors:[person(n+1)],editors:[{tmdbId:201,name:"Ash Rae"}],
          composers:[{tmdbId:202,name:"Jay Snow"}],cinematographers:[{tmdbId:203,name:"Dev Lake"}],
          producers:[{tmdbId:204,name:"Sam North"}]},
        ...(n===8?{seasonCredits:{1:[{...person(0),role:"actor",verified:true}]}}:{}),
        cast:[{...person(n),character:["Ash","Dara","Jun","River"][n%4]},
          ...(n===3?[{...person(1),character:"Ash"}]:[])],
        platforms:["Screen "+(1+n%3)],poster:"assets/cinema-v3-2/"+art+".png",
        overview:"A fictional "+genre.toLowerCase()+" title from the local preview collection.",
        status:["Completed","Watching","Yet to Watch"][i%3],favorite:i===0,
        ...(i%3===0?{rating:7+n%3,watchedOn:date.slice(0,10)}:{}),
        ...(i===0?{sourceType:"Novel",adaptedFrom:"The Far Shore",movieSeries:"Horizon Collection"}:{}),
        ...(n===8?{seasonDetails:[{seasonNumber:1,name:"Season 1",episodeCount:10,
          episodes:Array.from({length:10},(_,episode)=>({episodeNumber:episode+1,name:`Episode ${episode+1}`,runtime:42}))}]}:{})}};
  })).concat({id:"demo-book",type:"book",title:"The Far Shore",content:"Synthetic source novel",
    tags:[],links:[],meta:{},createdAt:"2025-01-01T00:00:00Z",updatedAt:"2025-01-01T00:00:00Z"});
}
