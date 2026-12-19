// Rebuilds data/landmarks-hyderabad.json from OpenStreetMap: node scripts/build-landmarks.ts [saved.json ...]
// © OpenStreetMap contributors, ODbL. Each row is [name, lat, lng, kind, other names...].
import { readFileSync, writeFileSync } from "node:fs";
import { haversineKm } from "../src/geo.ts";

const filters = ['["amenity"~"^(college|university|school|hospital|clinic|bus_station|police|fire_station|place_of_worship|cinema|theatre|marketplace|townhall|courthouse|library|community_centre|events_venue|restaurant|fast_food|cafe|fuel)$"]', '["railway"~"^(station|halt)$"]', '["public_transport"="station"]', '["highway"="bus_stop"]',
  '["shop"~"^(mall|department_store|supermarket)$"]', '["leisure"~"^(stadium|park|sports_centre)$"]', '["tourism"~"^(hotel|hostel|guest_house|attraction|museum|zoo)$"]', '["building"~"^(dormitory|stadium|hospital|college|university|apartments|residential|office|commercial)$"]', '["landuse"="residential"]', '["historic"]', '["natural"="water"]', '["man_made"="bridge"]', '["office"="government"]'];
const query = "[out:json][timeout:120][bbox:17.20,78.25,17.60,78.75];(" + filters.map((f) => "nwr" + f + '["name"];').join("") + ");out tags center qt;";
type Item = { lat?: number; lon?: number; center?: { lat: number; lon: number }; tags: Record<string, string> };
const saved = process.argv.slice(2), texts = saved.length ? saved.map((f) => readFileSync(f, "utf8")) : [await (await fetch("https://overpass-api.de/api/interpreter", { method: "POST", body: new URLSearchParams({ data: query }) })).text()];

function kind(t: Record<string, string>): string | null {
  const a = t.amenity ?? "", b = t.building ?? "";
  if (/college|university|school/.test(a + b) || b === "dormitory") return "study";
  if (/hospital|clinic/.test(a + b)) return "health";
  if (t.railway || (t.public_transport === "station" && a !== "bus_station")) return "rail";
  if (a === "bus_station" || t.highway === "bus_stop") return "bus";
  if (a === "place_of_worship") return "worship";
  if (a === "fuel") return "fuel";
  if (/restaurant|fast_food|cafe/.test(a)) return "food";
  if (/hotel|hostel|guest_house/.test(t.tourism ?? "")) return "stay";
  if (/apartments|residential/.test(b) || t.landuse === "residential") return "homes";
  if (t.shop) return "shop";
  if (/police|fire_station|townhall|courthouse/.test(a) || t.office) return "office";
  if (/attraction|museum|zoo/.test(t.tourism ?? "") || t.historic || /stadium|park|sports_centre/.test(t.leisure ?? "") || t.natural || t.man_made || /cinema|theatre|marketplace|library|events_venue|community_centre/.test(a) || b === "stadium") return "sight";
  return b ? "homes" : null;
}
const rows: (string | number)[][] = [];
for (const { lat, lon, center, tags } of texts.flatMap((t) => JSON.parse(t).elements as Item[])) {
  const at = { lat: lat ?? center?.lat ?? 0, lng: lon ?? center?.lon ?? 0 }, k = kind(tags);
  const names = [...new Set([tags["name:en"], tags.name, tags.short_name, tags.alt_name, tags.official_name, tags["name:te"]].flatMap((n) => n?.split(";") ?? []).map((n) => n.replace(/\s*\(u\/c\)/i, "").trim()).filter((n) => n.length > 2 && n.length < 90))];
  if (!k || !names.length || !at.lat) continue;
  // Both sides of one bus stop, or a building and its grounds, are one landmark.
  if (rows.some((r) => r[0] === names[0] && r[3] === k && haversineKm({ lat: r[1] as number, lng: r[2] as number }, at) < 0.25)) continue;
  rows.push([names[0], +at.lat.toFixed(5), +at.lng.toFixed(5), k, ...names.slice(1)]);
}
rows.sort((a, b) => String(a[0]).localeCompare(String(b[0]), "en") || (a[1] as number) - (b[1] as number));
writeFileSync(new URL("../data/landmarks-hyderabad.json", import.meta.url), "[\n" + rows.map((r) => JSON.stringify(r)).join(",\n") + "\n]\n");
console.log(rows.length + " landmarks", JSON.stringify(Object.fromEntries([...new Set(rows.map((r) => r[3]))].map((k) => [k, rows.filter((r) => r[3] === k).length]))));
