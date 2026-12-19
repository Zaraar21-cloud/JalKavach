// Rebuilds data/places-hyderabad.json from OpenStreetMap: node scripts/build-places.ts [saved-overpass.json]
// Place names © OpenStreetMap contributors, ODbL. Each row is [name, lat, lng, kind, other spellings...].
import { readFileSync, writeFileSync } from "node:fs";

const query = '[out:json][timeout:50];(node["place"~"^(suburb|neighbourhood|quarter|town|village|locality)$"]["name"](17.20,78.25,17.60,78.75););out tags center;';
type Node = { lat: number; lon: number; tags: Record<string, string> };
const saved = process.argv[2];
const raw = saved ? readFileSync(saved, "utf8") : await (await fetch("https://overpass-api.de/api/interpreter", { method: "POST", body: new URLSearchParams({ data: query }) })).text();
// Well-known areas that OpenStreetMap holds only as a bus stop, station, ward or road. Positions are from those.
const known: (string | number)[][] = [
  ["Bowenpally", 17.4661, 78.4745, "suburb", "Boinpally", "Boyinpally", "Boinpalli", "Bowenpalli", "బోయిన్‌పల్లి", "बोवेनपल्ली", "बोइनपल्ली"], ["Kompally", 17.5424, 78.4914, "suburb", "Kompalli", "కొంపల్లి", "कोमपल्ली"], ["Balanagar", 17.4768, 78.422, "suburb", "బాలానగర్", "बालानगर"],
  ["ECIL", 17.472, 78.572, "suburb", "ECIL X Roads", "ECIL Cross Roads", "ఈసీఐఎల్"], ["Gopanpally", 17.4459, 78.3073, "suburb", "గోపన్‌పల్లి"], ["Himayatnagar", 17.404, 78.4882, "suburb", "Himayat Nagar", "హిమాయత్‌నగర్", "हिमायतनगर"], ["Jiyaguda", 17.3708, 78.442, "suburb", "Ziyaguda", "జియాగూడ"],
  ["Lalapet", 17.4388, 78.5419, "suburb", "Lallapet", "Lallaguda", "లాలాపేట"], ["Ranigunj", 17.4304, 78.488, "suburb", "రాణిగంజ్"], ["RTC Cross Roads", 17.407, 78.4968, "suburb", "RTC X Roads", "ఆర్టీసీ క్రాస్ రోడ్స్"], ["Serilingampally", 17.4796, 78.3211, "suburb", "శేరిలింగంపల్లి"],
  ["Suraram", 17.5398, 78.4374, "suburb", "సూరారం"], ["Trimulgherry", 17.47467, 78.50695, "suburb", "Trimulgheri", "తిరుమలగిరి"], ["Secunderabad", 17.436, 78.5, "town", "సికింద్రాబాద్", "सिकंदराबाद"], ["Mettuguda", 17.43552, 78.51958, "suburb", "మెట్టుగూడ"], ["Chintal", 17.49549, 78.45239, "suburb", "చింతల్"], ["Yamnampet", 17.456, 78.6661, "village", "Yamnampeta", "యామ్నంపేట"],
  // Spellings in other scripts for places that already have a position.
  ["Malakpet", 17.3735, 78.5015, "suburb", "మలక్‌పేట", "मलकपेट"], ["Charminar", 17.3616, 78.4747, "landmark", "చార్మినార్", "चारमीनार"], ["Amberpet", 17.392, 78.5165, "suburb", "అంబర్‌పేట", "अंबरपेट"], ["Dilsukhnagar", 17.36887, 78.52562, "suburb", "దిల్‌సుఖ్‌నగర్", "दिलसुखनगर"],
  ["Tolichowki", 17.4003, 78.4118, "suburb", "టోలిచౌకి", "टोलीचौकी"], ["Golnaka", 17.3893, 78.5076, "suburb", "గోల్నాక", "गोलनाका"], ["Chaderghat", 17.382, 78.4925, "suburb", "चादरघाट"],
];
const rows = (JSON.parse(raw).elements as Node[]).map(({ lat, lon, tags }) => {
  const names = [tags["name:en"], tags.name, tags["name:te"], tags["name:hi"], tags["name:ur"], tags.alt_name, tags.old_name]
    .flatMap((n) => n?.split(";") ?? []).map((n) => n.trim()).filter(Boolean);
  const [name, ...others] = [...new Set(names)];
  return [name, +lat.toFixed(5), +lon.toFixed(5), tags.place === "quarter" ? "suburb" : tags.place, ...others];
}).concat(known).sort((a, b) => String(a[0]).localeCompare(String(b[0]), "en"));
writeFileSync(new URL("../data/places-hyderabad.json", import.meta.url), "[\n" + rows.map((r) => JSON.stringify(r)).join(",\n") + "\n]\n");
console.log(rows.length + " places");
