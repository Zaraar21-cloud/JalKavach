import type {PublicState} from "../../src/types.ts";
import {P1,P2,P3,PL,incident,link,pair,resource} from "./fixtures.ts";

// Offline UI fixture. Never served by the live API.
export function sampleState(): PublicState {
  const report = pair({id:"demo",text:"Lane 4, 8 people trapped. Chest deep."},
    {ai_source:"rule",water_level:"chest",people_count:8,english_summary:"Eight stranded on Lane 4."});
  return {
    simulated:true,now:2,running:false,paused:false,typed_left:15,
    feed:[{...report,raw:{...report.raw,has_media:false},late:false,
      link:link({report_id:"demo",source:"rule",decision:"new",relation:null}),evidence:{score:60,factors:[]}}],
    incidents:[incident({id:"INC-1",report_ids:["demo"],groups:[["demo"]]})],
    resources:[resource({id:"b1",name:"Boat 1"})],unplaced:[],places:[P1,P2,P3,PL],
    plan:{strategy:"zone_aware",proposals:[],waiting:[],coverage:{zones_needing:["Z1"],zones_reached:[]}},
    gauges:[{zone:"Z1",level:"chest"}],questions:[],changes:[],audit:[],tradeoff:null,sample_replies:[],
    ai:{cache_hits:0,plan_as_of:2,live_calls:0,failures:0,last_model:null,degraded:false}
  };
}
