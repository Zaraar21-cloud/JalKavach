// Rebuilds data/places-hyderabad.json from OpenStreetMap: node scripts/build-places.ts [saved-overpass.json]
// Place names © OpenStreetMap contributors, ODbL. Each row is [name, lat, lng, kind, other spellings...].
import { readFileSync, writeFileSync } from "node:fs";

const query = '[out:json][timeout:50];(node["place"~"^(suburb|neighbourhood|quarter|town|village|locality)$"]["name"](17.20,78.25,17.60,78.75););out tags center;';
type Node = { lat: number; lon: number; tags: Record<string, string> };
const saved = process.argv[2];
const raw = saved ? readFileSync(saved, "utf8") : await (await fetch("https://overpass-api.de/api/interpreter", { method: "POST", body: new URLSearchParams({ data: query }) })).text();
const rows = (JSON.parse(raw).elements as Node[]).map(({ lat, lon, tags }) => {
  const names = [tags["name:en"], tags.name, tags["name:te"], tags["name:hi"], tags["name:ur"], tags.alt_name, tags.old_name]
    .flatMap((n) => n?.split(";") ?? []).map((n) => n.trim()).filter(Boolean);
  const [name, ...others] = [...new Set(names)];
  return [name, +lat.toFixed(5), +lon.toFixed(5), tags.place === "quarter" ? "suburb" : tags.place, ...others];
}).sort((a, b) => String(a[0]).localeCompare(String(b[0]), "en"));
writeFileSync(new URL("../data/places-hyderabad.json", import.meta.url), "[\n" + rows.map((r) => JSON.stringify(r)).join(",\n") + "\n]\n");
console.log(rows.length + " places");
