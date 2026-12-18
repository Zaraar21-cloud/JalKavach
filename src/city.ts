import { readFileSync } from "node:fs";
import { z } from "zod";

const spot = { lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) };
const place = z.object({ name: z.string(), kind: z.enum(["office", "landmark", "relief"]), ...spot, capacity: z.int().positive().optional(), note: z.string().optional() });
const schema = z.object({
  id: z.string(), name: z.string(), state: z.string(), center: z.object(spot), radiusKm: z.number(),
  localities: z.array(z.object({ id: z.string(), name: z.string(), ...spot, aliases: z.array(z.string()) })),
  places: z.array(place),
  floods: z.array(z.object({ id: z.string(), date: z.iso.date(), name: z.string(), ...spot, radius: z.number(), what: z.string(), source: z.url() })),
  demo: z.object({
    places: z.array(place),
    fleet: z.array(z.object({ name: z.string(), kind: z.enum(["boat", "team"]), capacity: z.int(), ...spot })),
    opening: z.int(),
    reports: z.array(z.object({ event: z.string(), from: z.string(), place: z.string(), ...spot, people: z.int().min(0),
      depth: z.enum(["unknown", "ankle", "knee", "waist", "chest"]), priority: z.enum(["critical", "urgent", "standard"]), text: z.string().max(480) })),
  }),
});
export type CityFile = z.infer<typeof schema>;

export function loadCity(id = "hyderabad"): CityFile {
  const city = schema.parse(JSON.parse(readFileSync(new URL("../data/" + id + ".json", import.meta.url), "utf8")));
  const events = new Set(city.floods.map((f) => f.id));
  const lost = city.demo.reports.find((r) => !events.has(r.event));
  if (lost) throw Error("Demo report without a recorded flood: " + lost.event);
  return city;
}
