import {CONFIG} from "./config.ts";
import type {Place,Resource} from "./types.ts";
type Point = Pick<Place, "lat" | "lng">;

export function haversineKm(a:Point,b:Point):number {
  const rad=Math.PI/180;
  const h=Math.sin((b.lat-a.lat)*rad/2)**2 +
    Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((b.lng-a.lng)*rad/2)**2;
  return 12742*Math.asin(Math.sqrt(Math.min(1,h)));
}
export function etaMinutes(km:number,kind:Resource["kind"]):number {
  return Math.round(km*60/CONFIG.SPEED_KMH[kind]);
}
export function nearestPlace(point:Point,places:Place[],maxKm:number):Place|null {
  let nearest:Place|null=null;
  for(const place of places){
    const km=haversineKm(point,place);
    if(km<=maxKm){nearest=place;maxKm=km;}
  }
  return nearest;
}
