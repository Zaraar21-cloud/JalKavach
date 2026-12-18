// Turns OpenStreetMap extracts (Overpass "out geom" JSON) into the small files the console ships in public/geo.
// Usage: node scripts/build-map.ts <folder with p_main, p_minorA to C, p_water, p_green and p_rail .json>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadData } from "../src/data.ts";

type Point = [number, number];
type Way = { type: string; id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[] };
const dir = process.argv[2];
if (!dir) throw Error("Pass the folder that holds the Overpass extracts");
const ways = (name: string) => (JSON.parse(readFileSync(dir + "/p_" + name + ".json", "utf8")).elements as Way[]).filter((w) => w.geometry);

const OUTER = { w: 78.386, e: 78.584, s: 17.286, n: 17.424 };
const INNER = { w: 78.472, e: 78.54, s: 17.358, n: 17.404 };
const MX = Math.cos((17.38 * Math.PI) / 180) * 111320, MY = 110574; // metres per degree here
const metres = (a: Point, b: Point) => Math.hypot((a[0] - b[0]) * MX, (a[1] - b[1]) * MY);
const round = (p: Point): Point => [+p[0].toFixed(5), +p[1].toFixed(5)];

/** Douglas-Peucker, tolerance in degrees. */
function simplify(line: Point[], tolerance: number): Point[] {
  if (line.length < 3) return line;
  const [a, b] = [line[0], line.at(-1)!];
  if (a[0] === b[0] && a[1] === b[1]) { // a closed shape has no base line, so simplify each half
    const half = line.length >> 1;
    return [...simplify(line.slice(0, half + 1), tolerance).slice(0, -1), ...simplify(line.slice(half), tolerance)];
  }
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-12;
  let far = 0, at = 0;
  for (let i = 1; i < line.length - 1; i++) {
    const d = Math.abs((b[0] - a[0]) * (a[1] - line[i][1]) - (a[0] - line[i][0]) * (b[1] - a[1])) / length;
    if (d > far) [far, at] = [d, i];
  }
  if (far <= tolerance) return [a, b];
  return [...simplify(line.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(line.slice(at), tolerance)];
}
function clip(way: Way, box: typeof OUTER): Point[][] {
  const line = way.geometry!.map((p): Point => [p.lon, p.lat]);
  const inside = line.map((p) => p[0] > box.w && p[0] < box.e && p[1] > box.s && p[1] < box.n);
  const out: Point[][] = [];
  let run: Point[] = [];
  line.forEach((p, i) => {
    if (inside[i] || inside[i - 1] || inside[i + 1]) run.push(p);
    else { if (run.length > 1) out.push(run); run = []; }
  });
  if (run.length > 1) out.push(run);
  return out;
}
const lines = (list: Way[], box: typeof OUTER, tolerance: number) => list.flatMap((w) => clip(w, box).map((l) => simplify(l, tolerance).map(round)));

/** Streets keep every junction, so src/roads.ts can follow them from one to the next. */
const streetKey = (p: Point) => p[0] + "," + p[1];
const seen = new Map<string, number>();
function streets(list: Way[], tolerance: number) {
  return list.flatMap((w) => clip(w, OUTER)).map((l) => {
    const out: Point[] = [];
    let from = 0;
    for (let i = 1; i < l.length; i++) if (i === l.length - 1 || seen.get(streetKey(l[i]))! > 1) {
      out.push(...simplify(l.slice(from, i + 1), tolerance).slice(0, i === l.length - 1 ? undefined : -1));
      from = i;
    }
    return out.map(round);
  });
}
// Small batches, so each map tile only carries the lines it needs.
const multi = (kind: string, all: Point[][]) => Array.from({ length: Math.ceil(all.length / 80) }, (_, i) =>
  ({ type: "Feature", properties: { kind }, geometry: { type: "MultiLineString", coordinates: all.slice(i * 80, i * 80 + 80) } }));
const area = (kind: string, shapes: Point[][][]) => shapes.map((coordinates) => ({ type: "Feature", properties: { kind }, geometry: { type: "Polygon", coordinates } }));

const main = ways("main"), water = ways("water");
const unique = new Map(["minorA", "minorB", "minorC"].flatMap(ways).map((w) => [w.id, w]));
const minor = [...unique.values()];
for (const w of [...main, ...minor]) for (const p of w.geometry!) { const k = p.lon + "," + p.lat; seen.set(k, (seen.get(k) ?? 0) + 1); }
const rank = (w: Way) => (/trunk|primary|motorway/.test(w.tags!.highway) ? "major" : "medium");
const polygons = (list: Way[], smallest: number) => list.filter((w) => {
  const g = w.geometry!;
  if (g.length < 4 || g[0].lat !== g.at(-1)!.lat || g[0].lon !== g.at(-1)!.lon) return false;
  const area = Math.abs(g.reduce((sum, p, i) => { const q = g[(i + 1) % g.length]; return sum + p.lon * q.lat - q.lon * p.lat; }, 0) / 2) * MX * MY;
  return area > smallest && g.some((p) => p.lon > OUTER.w && p.lon < OUTER.e && p.lat > OUTER.s && p.lat < OUTER.n);
}).map((w) => [simplify(w.geometry!.map((p): Point => [p.lon, p.lat]), 4e-5).map(round)]).filter((r) => r[0].length > 3);

const musi = water.filter((w) => w.tags?.waterway === "river" && /Musi/.test(w.tags.name ?? ""));
const drains = water.filter((w) => w.tags?.waterway && !musi.includes(w) && (w.tags.waterway === "river" || w.tags.waterway === "canal"));
const river = lines(musi, OUTER, 1e-5);
const base = { type: "FeatureCollection", features: [
  ...area("green", polygons(ways("green"), 9000)),
  ...area("water", polygons(water.filter((w) => w.tags?.natural === "water"), 1500)),
  ...multi("minor", streets(minor, 4e-5)),
  ...multi("medium", streets(main.filter((w) => rank(w) === "medium"), 2e-5)),
  ...multi("major", streets(main.filter((w) => rank(w) === "major"), 2e-5)),
  ...multi("rail", lines(ways("rail"), OUTER, 3e-5)),
  ...multi("drain", lines(drains, OUTER, 1e-5)),
  ...multi("river", river),
] };

// Which zone a point belongs to, and how strongly each zone's gauge shapes the river there.
const { gazetteer } = loadData();
const zones = [...new Set(gazetteer.map((p) => p.zone))];
const places = gazetteer.map((p) => ({ at: [p.lng, p.lat] as Point, zone: zones.indexOf(p.zone) }));
const zoneOf = (p: Point) => places.reduce((best, q) => (metres(q.at, p) < metres(best.at, p) ? q : best)).zone;
const walk = (line: Point[], step: number): Point[] => {
  const out: Point[] = [line[0]];
  let left = step;
  for (let i = 1; i < line.length; i++) {
    let a = line[i - 1];
    for (let d = metres(a, line[i]); d >= left; d = metres(a, line[i])) {
      a = [a[0] + ((line[i][0] - a[0]) * left) / d, a[1] + ((line[i][1] - a[1]) * left) / d];
      out.push(a);
      left = step;
    }
    left -= metres(a, line[i]);
  }
  return out;
};
const flood = river.flatMap((l) => walk(l, 70)).map((p) => {
  const near = zones.map((_, z) => Math.exp(-Math.min(...places.filter((q) => q.zone === z).map((q) => metres(q.at, p))) / 260));
  const total = near.reduce((a, b) => a + b, 0);
  return [...round(p), ...near.map((n) => +(n / total).toFixed(2))];
});

// Road stretches a rising river can close. d is the distance to the Musi in metres. Display only.
const bank = river.flatMap((l) => walk(l, 12));
const toRiver = (p: Point) => Math.min(...bank.map((b) => metres(b, p)));
const closable: object[] = [];
for (const w of main) for (const l of clip(w, INNER)) {
  const pts = walk(l, 25).concat([l.at(-1)!]);
  let run: Point[] = [], d = 0, zone = -1;
  const flush = () => {
    if (run.length > 1) closable.push({ type: "Feature", properties: { zone: zones[zone], d: Math.round(d), name: w.tags!["name:en"] ?? w.tags!.name ?? "", rank: rank(w) },
      geometry: { type: "LineString", coordinates: run.map(round) } });
  };
  for (let i = 1; i < pts.length; i++) {
    const mid: Point = [(pts[i][0] + pts[i - 1][0]) / 2, (pts[i][1] + pts[i - 1][1]) / 2];
    const distance = Math.ceil(toRiver(mid) / 45) * 45, z = zoneOf(mid);
    if (distance > 270) { flush(); run = []; zone = -1; continue; }
    if (zone !== z || d !== distance) { flush(); run = [pts[i - 1]]; zone = z; d = distance; }
    run.push(pts[i]);
  }
  flush();
}
mkdirSync("public/geo", { recursive: true });
const save = (name: string, value: unknown) => { const text = JSON.stringify(value); writeFileSync("public/geo/" + name, text); console.log(name, Math.round(text.length / 1024) + " KB"); };
save("base.json", base);
save("flood.json", { zones, points: flood });
save("closures.json", { type: "FeatureCollection", features: closable });
console.log({ flood: flood.length, closable: closable.length, named: [...new Set(closable.map((c: any) => c.properties.name))].slice(0, 20) });
