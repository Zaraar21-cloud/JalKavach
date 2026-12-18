// Build the JalKavach campus layer from a public OSM map API JSON extract.
// Input bounds: 78.648,17.443,78.689,17.47. Strip contributor metadata and private tags.
import { readFileSync, writeFileSync } from "node:fs";
const { elements } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const nodes = new Map(
  elements.filter((n) => n.type === "node").map((n) => [n.id, [+n.lon.toFixed(6), +n.lat.toFixed(6)]]),
);
const features = [],
  streets = new Map();
for (const way of elements.filter((w) => w.type === "way" && w.tags)) {
  const t = way.tags,
    coords = way.nodes.map((i) => nodes.get(i));
  if (coords.some((p) => !p) || coords.length < 2) continue;
  const area = way.nodes[0] === way.nodes.at(-1);
  const polygon =
    t.amenity === "college"
      ? "campus"
      : t.building
        ? "building"
        : t.natural === "water"
          ? "water"
          : t.leisure === "park" || ["forest", "grass", "meadow"].includes(t.landuse)
            ? "green"
            : t.amenity === "parking"
              ? "parking"
              : null;
  if (area && polygon && coords.length > 3) {
    features.push({
      type: "Feature",
      properties: { kind: polygon },
      geometry: { type: "Polygon", coordinates: [coords] },
    });
    continue;
  }
  const kind = t.highway
    ? /^(motorway|trunk|primary)/.test(t.highway)
      ? "major"
      : /^(secondary|tertiary)/.test(t.highway)
        ? "medium"
        : /^(path|footway|steps|cycleway|service)/.test(t.highway)
          ? "path"
          : "minor"
    : t.railway === "rail"
      ? "rail"
      : t.waterway
        ? "drain"
        : null;
  if (kind) {
    if (!streets.has(kind)) streets.set(kind, []);
    streets.get(kind).push(coords);
  }
}
for (const [kind, lines] of streets)
  for (let i = 0; i < lines.length; i += 70)
    features.push({
      type: "Feature",
      properties: { kind },
      geometry: { type: "MultiLineString", coordinates: lines.slice(i, i + 70) },
    });
if (!features.some((f) => f.properties.kind === "campus")) throw Error("Missing campus outline");
writeFileSync("public/geo/campus.json", JSON.stringify({ type: "FeatureCollection", features }) + "\n");
console.log("Campus map features", features.length);

// Optional second argument is Overpass "out geom" for the east Hyderabad
// transport and water network, bounding box 17.32,78.39,17.54,78.72.
if (process.argv[3]) {
  const east = JSON.parse(readFileSync(process.argv[3], "utf8")).elements;
  features.length = 0;
  streets.clear();
  const outside = (p) => p.lon < 78.648 || p.lon > 78.689 || p.lat < 17.443 || p.lat > 17.47;
  for (const w of east) {
    if (!w.geometry?.length || !w.tags) continue;
    const t = w.tags;
    const kind = t.highway
      ? /^(motorway|trunk|primary)/.test(t.highway)
        ? "major"
        : "medium"
      : t.natural === "water"
        ? "water"
        : t.waterway === "river"
          ? "river"
          : t.railway === "rail"
            ? "rail"
            : null;
    if (!kind) continue;
    const line = w.geometry.map((p) => [+p.lon.toFixed(5), +p.lat.toFixed(5)]);
    if (kind === "water") {
      if (line.length >= 4 && w.nodes[0] === w.nodes.at(-1))
        features.push({
          type: "Feature",
          properties: { kind },
          geometry: { type: "Polygon", coordinates: [line] },
        });
      continue;
    }
    if (!w.geometry.some(outside)) continue;
    if (!streets.has(kind)) streets.set(kind, []);
    streets.get(kind).push(line);
  }
  for (const [kind, lines] of streets)
    for (let i = 0; i < lines.length; i += 70)
      features.push({
        type: "Feature",
        properties: { kind },
        geometry: { type: "MultiLineString", coordinates: lines.slice(i, i + 70) },
      });
  writeFileSync("public/geo/region.json", JSON.stringify({ type: "FeatureCollection", features }) + "\n");
  console.log("Regional map features", features.length);
}
