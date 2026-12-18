import { readFileSync } from "node:fs";
import { z } from "zod";
import { CHANNELS, WATER_LEVELS } from "./types.ts";
import type { Gauge, LoadedData, WaterLevel } from "./types.ts";

const key = z.string().trim().min(1);
const minute = z.int().nonnegative();
const coords = { lat:z.number().min(-90).max(90), lng:z.number().min(-180).max(180) };
const place = z.strictObject({...coords,id:key,name:key,zone:key,aliases:z.array(key),kind:z.enum(["locality","landmark"])});
const report = z.strictObject({id:key,channel:z.enum(CHANNELS),sender_id:key,text:key,gps:z.object(coords).optional(),
  sent_at:minute,received_at:minute,reply_to:key.optional()}).refine(r=>r.sent_at<=r.received_at,"Receipt before send");
const resource = z.strictObject({...coords,id:key,kind:z.enum(["boat","team"]),name:key,zone:key,capacity:z.int().positive(),
  available_from:minute,status:z.literal("available"),incident_id:z.null()});
const gauge = z.strictObject({zone:key,offline_from:minute.nullable(),
  readings:z.array(z.object({at:minute,level:z.enum(WATER_LEVELS)})).min(1)});
const replies = z.strictObject({place_id:key,replies:z.array(key).min(1)});

function read<T>(file:string, schema:z.ZodType<T>, id:(item:T)=>string):T[] {
  const contents=readFileSync(new URL("../data/"+file+".json",import.meta.url),"utf8");
  const rows=z.array(schema).min(1).parse(JSON.parse(contents));
  if(new Set(rows.map(id)).size!==rows.length)throw Error("Duplicate key in "+file);
  return rows;
}
export function loadData():LoadedData {
  const gazetteer=read("gazetteer",place,p=>p.id);
  const scenario=read("scenario",report,r=>r.id).sort((a,b)=>a.received_at-b.received_at);
  const resources=read("resources",resource,r=>r.id);
  const gauges=read("gauges",gauge,g=>g.zone);
  const sampleReplies=read("sample-replies",replies,r=>r.place_id);
  const zones=new Set(gazetteer.map(p=>p.zone));
  if([...resources,...gauges].some(r=>!zones.has(r.zone))||gauges.length!==zones.size)throw Error("Invalid resource or gauge zone");
  if(sampleReplies.some(r=>!gazetteer.some(p=>p.id===r.place_id)))throw Error("Unknown reply place");
  return {gazetteer,scenario,resources,gauges,sampleReplies};
}

export function gaugeLevelAt(gauges:Gauge[],zone:string,now:number):WaterLevel|null {
  const g=gauges.find(g=>g.zone===zone);
  if(!g || (g.offline_from!==null && now>=g.offline_from))return null;
  return g.readings.filter(r=>r.at<=now).sort((a,b)=>b.at-a.at)[0]?.level??null;
}
