import { CONFIG } from "../config.ts";
import { etaMinutes, haversineKm } from "../geo.ts";
import { WATER_LEVELS } from "../types.ts";
import type { Incident, Resource, Place, Plan, Proposal, Question } from "../types.ts";

export type PlanInput = {
  incidents: Incident[]; resources: Resource[]; places: Map<string, Place>;
  now: number; excluded: Set<string>; strategy: Plan["strategy"];
};
const band = {critical: 0, high: 1, moderate: 2};
export function proposalId(kind: Proposal["kind"], inc: Incident, resourceId: string|null) {
  return [kind,inc.id,...(resourceId?[resourceId]:[])].join(":")+"@"+inc.revision;
}
export const baseKey = (id:string) => id.replace(/@\d+$/, "");
export const active = (i:Incident) => i.need_type !== "info" && i.need_type !== "all_clear" &&
  (i.resolution === "none" || i.resolution === "claimed");
export const suitable = (i:Incident,r:Resource) => r.kind==="boat" ||
  WATER_LEVELS.indexOf(i.water_level??"none") < CONFIG.BOAT_WATER_STEP;
export const free = (r:Resource,now:number) => r.status==="available" && r.available_from<=now;

export function ruleReason(p:Proposal, inc:Incident, res:Resource|null, place:Place):string {
  if(p.kind==="close")return "Resolution confirmed at "+place.name+". Approve closure to release assigned resources.";
  if(!res)return "Confirm the disputed report at "+place.name+".";
  const prefix=inc.evidence_tier==="weak"?"Unverified: verify first. ":"";
  return prefix+res.name+" can reach "+place.name+" in about "+p.eta_min+" min for a "+inc.band+" priority "+inc.need_type+" request.";
}

export function buildPlan({incidents,resources,places,now,excluded,strategy}:PlanInput):Plan {
  const plan:Plan={strategy,proposals:[],waiting:[],coverage:{zones_needing:[],zones_reached:[]}};
  const byId=new Map(incidents.map(i=>[i.id,i]));
  const served=new Set<string>();
  for(const r of resources){
    const assigned=r.incident_id && byId.get(r.incident_id);
    if(r.status==="dispatched" && assigned && assigned.resolution!=="closed")served.add(assigned.zone);
  }
  const eligible=incidents.filter(i=>active(i) && i.outstanding>0 && places.has(i.place_id));
  const supported=eligible.filter(i=>i.evidence_tier!=="weak");
  const pool=resources.filter(r=>free(r,now));
  const used=new Map<string,Incident>();
  const left=new Map(eligible.map(i=>[i.id,i.outstanding]));
  const remaining=(i:Incident)=>left.get(i.id)!;
  const allowed=(i:Incident,r:Resource)=>suitable(i,r)&&!excluded.has(baseKey(proposalId("respond",i,r.id)));

  function propose(i:Incident,r:Resource|null,eta:number|null){
    const kind=r?"respond":"close";
    const id=proposalId(kind,i,r?.id??null);
    if(excluded.has(baseKey(id)))return;
    const p:Proposal={id,kind,incident_id:i.id,incident_revision:i.revision,resource_id:r?.id??null,
      eta_min:eta,evidence_ids:[...i.report_ids],reason:"",reason_source:"rule",question_id:null};
    p.reason=ruleReason(p,i,r,places.get(i.place_id)!);
    plan.proposals.push(p);
    if(r){
      left.set(i.id,Math.max(0,remaining(i)-r.capacity));
      used.set(r.id,i);
      served.add(i.zone);
    }
  }
  for(const i of incidents)if(i.resolution==="confirmed" && places.has(i.place_id))propose(i,null,null);

  // Recompute the nearest feasible candidate after every allocation.
  function pass(list:Incident[], mode:"first"|"topup"|"weak"|"fcfs"){
    const pending=new Set(list);
    while(pending.size && used.size<pool.length){
      const choices=[];
      for(const i of pending){
        if(remaining(i)<=0)continue;
        const place=places.get(i.place_id)!;
        const pick=pool.filter(r=>!used.has(r.id)&&allowed(i,r))
          .map(r=>({r,km:haversineKm(place,r)}))
          .sort((a,b)=>Number(a.r.kind==="boat")-Number(b.r.kind==="boat")||a.km-b.km)[0];
        if(pick)choices.push({i,r:pick.r,eta:etaMinutes(pick.km,pick.r.kind)});
      }
      if(!choices.length)break;
      choices.sort(({i:a,eta:x},{i:b,eta:y})=>{
        if(mode==="fcfs")return a.first_at-b.first_at;
        if(mode==="weak")return b.urgency-a.urgency;
        const priority=band[a.band]-band[b.band];
        if(mode==="topup")return priority||remaining(b)-remaining(a)||b.urgency-a.urgency;
        const zone=strategy==="zone_aware"?Number(served.has(a.zone))-Number(served.has(b.zone)):0;
        return priority||zone||b.urgency-a.urgency||remaining(b)-remaining(a)||x-y||a.first_at-b.first_at;
      });
      const {i,r,eta}=choices[0];
      propose(i,r,eta);
      if(mode==="first"||mode==="weak"||!remaining(i))pending.delete(i);
    }
  }
  if(strategy==="fcfs")pass(eligible,"fcfs");
  else {
    pass(supported.filter(i=>!i.assigned.length),"first");
    pass(supported,"topup");
    pass(eligible.filter(i=>i.evidence_tier==="weak"&&i.band!=="moderate"),"weak");
  }
  for(const i of eligible){
    const n=remaining(i);
    if(n===0)continue;
    const options=pool.filter(r=>allowed(i,r));
    const higher=options.length>0&&options.every(r=>{
      const other=used.get(r.id);
      return other && band[other.band]<band[i.band];
    });
    const reason=n<i.outstanding||i.assigned.length ? n+" people still without a seat" :
      i.evidence_tier==="weak"?"Held until verified":higher?"Lower band than the cases served":"No suitable resource free";
    plan.waiting.push({incident_id:i.id,reason});
  }
  const needing=[...new Set(supported.filter(i=>i.band!=="moderate").map(i=>i.zone))];
  plan.coverage={zones_needing:needing,zones_reached:needing.filter(z=>served.has(z))};
  return plan;
}

export function tradeoff(zoneAware:Plan,rankOnly:Plan,incidents:Map<string,Incident>,places:Map<string,Place>):string|null {
  const served=(p:Plan)=>new Set(p.proposals.filter(x=>x.kind==="respond").map(x=>x.incident_id));
  const z=served(zoneAware), r=served(rankOnly);
  const names=(ids:string[])=>ids.map(id=>places.get(incidents.get(id)!.place_id)!.name).join(", ");
  const waiting=[...r].filter(id=>!z.has(id)), gained=[...z].filter(id=>!r.has(id));
  if(!waiting.length&&!gained.length)return null;
  const c=zoneAware.coverage;
  return "Zone-aware plan reaches "+c.zones_reached.length+" of "+c.zones_needing.length+" zones. "+
    (waiting.length?"Rank only would serve "+names(waiting)+". ":"")+
    (gained.length?"Zone coverage prioritizes "+names(gained)+".":"");
}

export function verifyCandidates(incidents:Incident[]){
  const out:{incident_id:string;about:Question["about"]}[]=[];
  for(const i of incidents.filter(active)){
    const about=i.disputes.some(d=>d.kind==="resolution")?"resolution":
      i.disputes.some(d=>d.kind==="headcount")?"headcount":
      i.evidence_tier==="weak"&&i.band!=="moderate"?"existence":null;
    if(about)out.push({incident_id:i.id,about});
  }
  return out;
}

export function questionImpact(input:PlanInput,incidentId:string){
  function outcome(incidents:Incident[]){
    const assignments=buildPlan({...input,incidents}).proposals.filter(p=>p.kind==="respond");
    const count=(id:string)=>assignments.filter(p=>p.incident_id===id).length;
    const text=assignments.map(p=>{
      const i=incidents.find(i=>i.id===p.incident_id)!;
      return input.resources.find(r=>r.id===p.resource_id)!.name+" to "+input.places.get(i.place_id)!.name;
    }).join("; ")||"No resource assigned";
    return {text,count};
  }
  const others=input.incidents.filter(i=>i.id!==incidentId);
  const confirmed=outcome(input.incidents.map(i=>i.id!==incidentId?i:{...i,resolution:"none",
    evidence_tier:i.evidence_tier==="weak"?"moderate":i.evidence_tier}));
  const resolved=outcome(others);
  return {if_confirmed:confirmed.text,if_resolved:resolved.text,
    changes_plan:others.some(i=>confirmed.count(i.id)!==resolved.count(i.id))};
}
export function ruleQuestion(inc:Incident,place:Place,about:Question["about"]):string{
  const ask={resolution:"is everyone safe, or how many people still need help?",
    headcount:"how many people still need help?",existence:"can you confirm the "+inc.need_type+" request and who needs help?"};
  return "At "+place.name+", "+ask[about];
}
