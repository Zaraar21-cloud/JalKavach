import type {Incident, Link, ParsedReport, Place, RawReport, ReportPair, Resource} from "../../src/types.ts";

export const P1: Place = {id:"P1",lat:17.37,lng:78.5,zone:"Z1",kind:"landmark",name:"Lane 4",aliases:["lane 4","bus stop"]};
export const P2: Place = {...P1,id:"P2",lat:17.371,name:"Lane 5",aliases:["lane 5"]};
export const P3: Place = {...P1,id:"P3",lat:17.4,zone:"Z2",name:"Depot",aliases:["depot","bus stop"]};
export const PL: Place = {...P1,id:"PL",lat:17.38,lng:78.52,kind:"locality",name:"Oldtown",aliases:["oldtown"]};

type WithId<T> = Partial<T> & { id:string };
export function raw(o: WithId<RawReport>): RawReport {
  return {channel:"call",sender_id:"s-"+o.id,text:"t",sent_at:0,received_at:o.sent_at??0,...o};
}
export function parsed(o: Partial<ParsedReport> & {report_id:string}): ParsedReport {
  return {status:"parsed",ai_source:"live",language:"en",english_summary:"summary",need_type:"rescue",
    people_count:null,vulnerable:false,water_level:null,firsthand:false,forwarded:false,checkable_detail:false,
    observed_at:null,all_clear_scope:null,place_id:"P1",location_text:"lane 4",location_source:"text",
    location_confidence:"exact",linked_report_id:null,location_flags:[],suggested_place_id:null,ask_back:null,...o};
}
export function pair(o: WithId<RawReport>, p: Partial<ParsedReport> = {}): ReportPair {
  return {raw:raw(o),parsed:parsed({report_id:o.id,...p})};
}
export function link(o: Partial<Link> & {report_id:string}): Link {
  return {decision:"linked",incident_id:"INC-1",relation:"independent",source:"live",related_report_id:null,
    basis:null,similarity:null,review_incident_id:null,...o};
}
export function incident(o: WithId<Incident>): Incident {
  return {revision:1,place_id:"P1",zone:"Z1",report_ids:[],groups:[],first_at:0,last_at:0,need_type:"rescue",
    vulnerable:false,water_level:"chest",people:{supported:{min:8,max:8},disputed:[]},resolution:"none",
    disputes:[],late_report_ids:[],evidence_best:60,evidence_tier:"strong",urgency:80,band:"critical",
    outstanding:8,assigned:[],summary:"Rescue needed",...o};
}
export function resource(o: WithId<Resource>): Resource {
  return {kind:"boat",capacity:8,lat:P1.lat,lng:P1.lng,zone:"Z1",available_from:0,status:"available",
    incident_id:null,name:o.id,...o};
}
export function byId<T extends {id:string}>(list:T[]):Map<string,T> {
  return new Map(list.map(x=>[x.id,x]));
}
export const places=byId([P1,P2,P3,PL]);
export const A=incident({id:"A",urgency:92});
export const B=incident({id:"B",place_id:"P2",urgency:89});
export const C=incident({id:"C",place_id:"PL",urgency:87});
export const D=incident({id:"D",place_id:"P3",zone:"Z2",urgency:85});
export const boats=(n:number)=>Array.from({length:n},(_,i)=>resource({id:"b"+(i+1),name:"Boat "+(i+1)}));
