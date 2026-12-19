// Public OSM data, © OpenStreetMap contributors, ODbL. Supply an Overpass JSON export:
// [out:json][timeout:40];(way["building"](17.371,78.477,17.391,78.524);
// way["building"](17.392,78.404,17.404,78.421);way["building"](17.319,78.476,17.34,78.499););out geom;
// Keep only closed footprints and height hints. Group nearby buildings to cut transfer size.
import { readFileSync, writeFileSync } from "node:fs";
const { elements, remark } = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (remark) throw Error(remark);
const blocks = new Map();
let count = 0;
for (const { tags, geometry } of elements) {
  if (!tags?.building || tags.building === "no" || geometry?.length < 4 || !geometry) continue;
  const ring = geometry.map(({ lon, lat }) => [+lon.toFixed(6), +lat.toFixed(6)]);
  const [x, y] = ring[0];
  if (ring.at(-1)[0] !== x || ring.at(-1)[1] !== y) continue;
  const metres = Number(String(tags.height).replace(/\s*m$/, "")) || Number(tags["building:levels"]) * 3;
  const elevation = metres > 0 && metres < 500 ? metres : null;
  const block = [Math.floor(x * 500), Math.floor(y * 500), elevation].join("/");
  if (!blocks.has(block)) blocks.set(block, { type: "Feature", properties: elevation ? { render_height: elevation } : {},
    geometry: { type: "MultiPolygon", coordinates: [] } });
  blocks.get(block).geometry.coordinates.push([ring]);
  count++;
}
if (!count) throw Error("No closed building outlines");
writeFileSync("public/geo/buildings.json", JSON.stringify({ type: "FeatureCollection", features: [...blocks.values()] }) + "\n");
console.log(count, "building footprints in", blocks.size, "blocks");
