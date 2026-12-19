import { h, icon, model } from "./dom.js";
import { vessel } from "./vessel.js";
import { shade } from "./flood-map.js";
import { urgency, categories } from "./emergency-data.js";
import { buildings } from "./buildings.js";

const campusLabels = [
  ["Central Library", 17.456611, 78.6668054],
  ["Admin Block", 17.455255, 78.666539],
  ["Canteen", 17.45421, 78.66655],
];
const river = { lat: 17.3816, lng: 78.5005 };
const xy = (p) => [p.lng, p.lat];
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
export const POLL = document.body.dataset.showcase ? 1000 : 3500;
const MX = Math.cos((17.38 * Math.PI) / 180) * 111320,
  MY = 110574;
const metres = (a, b) => Math.hypot((a.lng - b.lng) * MX, (a.lat - b.lat) * MY);
const collection = (features) => ({ type: "FeatureCollection", features });

/** A ring of points, so past flood areas scale with the map. */
const circle = (c, radius) =>
  Array.from({ length: 49 }, (_, i) => {
    const a = (i / 48) * 2 * Math.PI;
    return [c.lng + (Math.cos(a) * radius) / MX, c.lat + (Math.sin(a) * radius) / MY];
  });

// Full street detail for anywhere, drawn in our colours, when the device is online.
// The bundled Hyderabad map stays underneath and takes over if this source fails.
const ONLINE = "https://tiles.openfreemap.org/planet";
function onlineLayers() {
  const from = { source: "world" };
  const line = (id, classes, color, w, min = 0) => ({
    id: "world-" + id,
    type: "line",
    ...from,
    "source-layer": "transportation",
    minzoom: min,
    filter: ["match", ["get", "class"], classes, true, false],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 10, w * 0.16, 14, w, 18, w * 5] },
  });
  const major = ["motorway", "trunk", "primary"],
    medium = ["secondary", "tertiary"],
    minor = ["minor", "service"];
  return [
    { id: "world-park", type: "fill", ...from, "source-layer": "park", paint: { "fill-color": "#d3e8d8" } },
    { id: "world-green", type: "fill", ...from, "source-layer": "landcover", filter: ["match", ["get", "class"], ["grass", "wood"], true, false], paint: { "fill-color": "#d3e8d8", "fill-opacity": 0.75 } },
    { id: "world-water", type: "fill", ...from, "source-layer": "water", paint: { "fill-color": "#93cdf5" } },
    { id: "world-river", type: "line", ...from, "source-layer": "waterway", paint: { "line-color": "#68b7ed", "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 10, ["match", ["get", "class"], "river", 2, 0.4], 14, ["match", ["get", "class"], "river", 13, 2.5], 18, ["match", ["get", "class"], "river", 60, 10]] } },
    { id: "world-building", type: "fill", ...from, "source-layer": "building", minzoom: 15, paint: { "fill-color": "#d5dee7", "fill-opacity": ["interpolate", ["linear"], ["zoom"], 15, 0, 15.8, 1] } },
    line("path", ["path", "track"], "#ffffff", 0.9, 15),
    line("minor", minor, "#ffffff", 2.6, 12.5),
    line("rail", ["rail", "transit"], "#b5c1cd", 1.2, 12),
    line("medium-edge", medium, "#cbd6df", 6.2, 11),
    line("major-edge", major, "#b6c8d6", 8.4, 9),
    line("medium", medium, "#ffffff", 4.8, 11),
    line("major", major, "#fffdf8", 6.6, 9),
  ];
}
const text = (id, layer, extra) => ({
  id: "world-" + id,
  type: "symbol",
  source: "world",
  "source-layer": layer,
  ...extra,
  paint: { "text-color": "#4b6178", "text-halo-color": "#ffffff", "text-halo-width": 1.6, ...extra.paint },
});
const english = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
const onlineText = () => [
  text("street-name", "transportation_name", { minzoom: 15, layout: { "symbol-placement": "line", "text-field": english, "text-font": ["Noto Sans Regular"], "text-size": 12 } }),
  text("place-name", "place", { filter: ["match", ["get", "class"], ["city", "town", "village", "suburb", "quarter", "neighbourhood"], true, false], layout: { "text-field": english, "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 10, 12, 15, 15], "text-padding": 14, "text-max-width": 8 } }),
];

export async function createMap(box, on) {
  let map, GL, depth, detailPoint,
    cells = [],
    heatMode = "off",
    selecting = false,
    mode = "",
    items = [],
    frame = 0;
  let city = { center: { lat: 17.3765, lng: 78.487 }, radiusKm: 45, name: "Hyderabad" };
  const sources = await Promise.all(
    ["base", "region", "campus"].map(async (name) => {
      const response = await fetch("/geo/" + name + ".json");
      if (!response.ok) throw Error("Unable to load the local map.");
      return response.json();
    }),
  );
  const base = collection(sources.flatMap((g) => g.features));
  const heat = h("canvas", { class: "heat-surface", "aria-hidden": "true" });
  const credits = document.querySelector(".credits");
  let auto = true;
  credits.addEventListener("click", () => (auto = false));
  const collapse = () => {
    if (auto && !credits.matches(":focus-within")) credits.open = false;
  };
  box.addEventListener("pointerdown", collapse);
  setTimeout(collapse, 6500);

  // Street corners near a spot give the heatmap its shape, so it spreads along streets.
  const corners = new Map();
  for (const f of sources[0].features) {
    if (!["minor", "medium", "major"].includes(f.properties.kind)) continue;
    for (const l of f.geometry.coordinates)
      for (const [lng, lat] of l) {
        const key = Math.floor(lng * 250) + "/" + Math.floor(lat * 250);
        if (!corners.has(key)) corners.set(key, []);
        corners.get(key).push({ lng, lat });
      }
  }
  const shapes = new Map();
  function shapeOf(c) {
    const key = c.lng + "/" + c.lat;
    if (shapes.has(key)) return shapes.get(key);
    const x = Math.floor(c.lng * 250),
      y = Math.floor(c.lat * 250),
      near = [];
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const p of corners.get(x + i + "/" + (y + j)) ?? []) {
          const d = metres(p, c);
          if (d < 520) near.push({ ...p, w: Math.exp(-((d / 290) ** 2)) });
        }
    const step = Math.max(1, Math.ceil(near.length / 56));
    const shape = [{ ...c, w: 1 }, ...near.filter((_, i) => i % step === 0)];
    shapes.set(key, shape);
    return shape;
  }
  function redraw() {
    const w = box.clientWidth,
      hgt = box.clientHeight;
    if (!w || !hgt) return;
    shade(heat, cells, heatMode, shapeOf, (p) => map.project(xy(p)), map.getZoom(), w, hgt);
  }
  function moved() {
    const c = map.getCenter(),
      next = metres(c, city.center) / 1000 > city.radiusKm ? "away" : metres(c, river) < 3800 && map.getZoom() > 12.6 ? "river" : "city";
    if (next === mode) return;
    mode = next;
    on.mode(next);
  }

  const vector = (id, color, w, kind = id) => ({
    id,
    type: "line",
    source: "base",
    filter: ["==", ["get", "kind"], kind],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 11, w * 0.22, 14, w, 17, w * 3.25] },
  });
  const layers = [
    { id: "land", type: "background", paint: { "background-color": "#e9eef3" } },
    ...["green", "water"].map((id, i) => ({ id, type: "fill", source: "base", filter: ["==", ["get", "kind"], id], paint: { "fill-color": i ? "#93cdf5" : "#d3e8d8" } })),
    ...Object.entries({ campus: "#dcefe3", parking: "#cbd9df", building: "#c8d4e0" }).map(([id, color]) => ({ id, type: "fill", source: "base", filter: ["==", ["get", "kind"], id], minzoom: id === "building" ? 14 : 10, paint: { "fill-color": color } })),
    vector("path", "#fff", 1.55),
    vector("drain", "#91caf5", 3),
    vector("river", "#68b7ed", 15),
    vector("minor", "#ffffff", 2.1),
    vector("rail", "#bcc5cf", 1.4),
    vector("mid-edge", "#cdd6dc", 5.4, "medium"),
    vector("major-edge", "#b9cad6", 7, "major"),
    vector("medium", "#fff", 4.2),
    vector("major", "#fffdf8", 5.4),
  ];
  layers.find((l) => l.id === "rail").paint["line-dasharray"] = [4, 2];
  const cityZoom = () => Math.max(10.6, Math.min(12.9, Math.log2((Math.min(box.clientWidth, box.clientHeight * 1.35) * 360) / (512 * 0.145))));

  try {
    GL = await import("/vendor/maplibre/maplibre-gl.mjs");
    if (!document.createElement("canvas").getContext("webgl2")) throw Error("Use flat map");
    map = new GL.Map({
      container: box, center: xy(city.center), zoom: cityZoom(), minZoom: 3, maxZoom: 19,
      dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: false,
      style: { version: 8, glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf", sources: { base: { type: "geojson", data: base, tolerance: 0.1 } }, layers },
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    await new Promise((resolve) => map.once("load", resolve));
    map.on("click", (e) => pick(e.lngLat));
    map.on("move", redraw);
    map.on("zoom", sizes);
    map.on("movestart", (e) => e.originalEvent && collapse());
    map.on("moveend", moved);
    map.addSource("past", { type: "geojson", data: collection([]) });
    map.addLayer({ id: "past", type: "fill", source: "past", paint: { "fill-color": "#2478c7", "fill-opacity": 0.2 } });
    map.addLayer({ id: "past-edge", type: "line", source: "past", paint: { "line-color": "#1b64ab", "line-width": 2, "line-dasharray": [2.5, 2] } });
    map.addSource("legs", { type: "geojson", data: collection([]) });
    for (const [id, filter, color, width, dash] of [
      ["track", "track", "#007d83", 4],
      ["way-edge", "way", "#ffffff", 8],
      ["way", "way", "#1056b9", 4.5],
      ["direction", "plan", "#1056b9", 3, [2, 2]],
    ])
      map.addLayer({ id, type: "line", source: "legs", filter: ["==", ["get", "kind"], filter], layout: { "line-cap": dash ? "butt" : "round", "line-join": "round" }, paint: { "line-color": color, "line-width": width, ...(dash ? { "line-dasharray": dash } : {}) } });
    depth = buildings(map, box, heat, reduced, () => {
      const firstMatch = matching && [...matching].find((id) => marks.has("case:" + id));
      const target = matching ? marks.get("case:" + firstMatch)?.at : detailPoint;
      return target && xy(target);
    });
    void goOnline();
  } catch (error) {
    console.warn("Using the simple map:", error.message);
    map?.remove();
    box.replaceChildren();
    map = flatMap(box, base, city.center, cityZoom(), pick, () => {
      redraw();
      moved();
      sizes();
    });
    GL = null;
  }
  box.append(heat);
  moved();
  sizes();
  new ResizeObserver(() => {
    if (GL) map.resize();
    redraw();
  }).observe(box);

  async function goOnline() {
    try {
      const info = await (await fetch(ONLINE, { signal: AbortSignal.timeout(6000) })).json();
      for (const id of ["river", "drain", "rail"]) map.setPaintProperty(id, "line-opacity", ["interpolate", ["linear"], ["zoom"], 13.5, 1, 14.5, 0]);
      map.addSource("world", { type: "vector", tiles: info.tiles, maxzoom: info.maxzoom });
      for (const l of onlineLayers()) map.addLayer(l, "past");
      depth.online();
      for (const l of onlineText()) map.addLayer(l);
      // Where an online tile is missing, the bundled streets underneath still show.
      map.on("error", (e) => {
        if (e.sourceId !== "world") console.error(e.error?.message);
      });
    } catch {
      // Offline. The bundled city map is already on screen.
    }
  }
  function pick(p) {
    collapse();
    if (selecting) on.pick({ lat: p.lat, lng: p.lng });
  }
  function sizes() {
    const z = map.getZoom();
    box.dataset.near = z >= 15.2 ? "close" : z >= 13.2 ? "mid" : "far";
  }
  function focus(p, zoom = 16.9) {
    if (!p) return;
    collapse();
    map.easeTo({ center: xy(p), zoom, pitch: depth?.pitch(zoom), duration: reduced.matches ? 0 : 900 });
    if (!GL) moved();
  }
  function fit(list = items) {
    if (!list.length) return focus(city.center, cityZoom());
    const lng = list.map((p) => p.lng),
      lat = list.map((p) => p.lat),
      [a, b, d, e] = [Math.min(...lng), Math.max(...lng), Math.min(...lat), Math.max(...lat)],
      edge = box.closest(".dash") ? 85 : 170; // the dashboard map is short, so it spares less height
    const z = Math.min(
      15.4,
      Math.log2((Math.max(64, box.clientWidth - 150) * 360) / (512 * (b - a || 0.0001))),
      Math.log2((Math.max(64, box.clientHeight - edge) * 340) / (512 * (e - d || 0.0001))),
    );
    focus({ lng: (a + b) / 2, lat: (d + e) / 2 }, Math.max(3, z));
  }

  // Markers stay put between updates. Only what changed is rebuilt, so nothing flickers.
  const marks = new Map();
  let matching = null;
  function highlight(ids) {
    if (!matching && !ids) return;
    matching = ids ? new Set(ids) : null;
    for (const [key, m] of marks) {
      if (key.startsWith("case:")) m.el.classList.toggle("dimmed", !!matching && !matching.has(key.slice(5)));
    }
  }
  let seen;
  function mark(key, signature, p, build, cls = "") {
    seen.add(key);
    let m = marks.get(key);
    if (m && m.signature !== signature) {
      m.remove();
      m = null;
    }
    if (!m) {
      const el = build();
      el.classList.add("marker", ...cls.split(" ").filter(Boolean));
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        pick(p);
      });
      if (GL) {
        const pin = new GL.Marker({ element: el }).setLngLat(xy(p)).addTo(map);
        m = { el, at: p, signature, move: (q) => pin.setLngLat(xy(q)), remove: () => pin.remove() };
      } else {
        const remove = map.pin(p, el);
        m = { el, at: p, signature, move: (q) => map.movePin(q, el), remove };
      }
      marks.set(key, m);
    } else if (!m.glide && (m.at.lat !== p.lat || m.at.lng !== p.lng)) {
      m.at = p;
      m.move(p);
    }
    return m;
  }

  function heading(a, b) {
    return (Math.atan2((b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat) * 180) / Math.PI;
  }
  function face(m, angle) {
    const turn = Math.round(angle / 15) * 15;
    if (m.turn === turn) return;
    m.turn = turn;
    m.el.querySelector("canvas")?.replaceWith(vessel(turn, 81));
  }
  /** Follows the streets the crew was last seen heading down, then arrives at its new fix. */
  function glide(m, to, way) {
    const from = m.at;
    if (reduced.matches || metres(from, to) < 3 || metres(from, to) > 1500) {
      m.glide = null;
      m.at = to;
      m.move(to);
      return;
    }
    const path = [from];
    let best = -1;
    (m.way ?? []).forEach((p, i) => {
      if (metres(p, to) < 60 && best < 0) best = i;
    });
    if (best > 0) path.push(...m.way.slice(0, best));
    path.push(to);
    let total = 0;
    const lengths = path.slice(1).map((p, i) => (total += metres(path[i], p)));
    m.glide = { path, lengths, total, start: performance.now() };
    if (!frame) frame = requestAnimationFrame(sail);
  }
  function sail(now) {
    frame = 0;
    for (const m of marks.values()) {
      const g = m.glide;
      if (!g) continue;
      const t = Math.min(1, (now - g.start) / (POLL + 250)),
        far = t * g.total,
        i = Math.max(0, g.lengths.findIndex((l) => l >= far));
      const a = g.path[i],
        b = g.path[i + 1],
        before = i ? g.lengths[i - 1] : 0,
        k = Math.min(1, (far - before) / (g.lengths[i] - before || 1));
      m.at = { lat: a.lat + (b.lat - a.lat) * k, lng: a.lng + (b.lng - a.lng) * k };
      m.move(m.at);
      if (metres(a, b) > 4) face(m, heading(a, b));
      if (t >= 1) m.glide = null;
      else if (!frame) frame = requestAnimationFrame(sail);
    }
  }

  function update(data, point, selected, info) {
    seen = new Set();
    items = [];
    const legs = [];
    for (const [name, lat, lng] of campusLabels) mark("campus:" + name, name, { lat, lng }, () => h("div", { class: "blocklabel" }, name), "only-close");
    const places = data.landmarks?.length ? data.landmarks : (info?.relief ?? []).map((r) => ({ ...r, kind: "relief" }));
    for (const l of places) {
      mark("place:" + l.id, JSON.stringify([l.name, l.kind, l.sheltered, l.capacity, selected === l.id]), l.point, () =>
        h("button", { type: "button", class: "land land-" + l.kind + (selected === l.id ? " chosen" : ""), title: l.name, "aria-label": l.name, onclick: () => !selecting && on.select("place", l.id) },
          model(l.kind, l.kind === "office" ? 62 : 51),
          h("span", {}, l.name, l.kind === "relief" && l.capacity ? h("small", {}, (l.sheltered ?? 0) + "/" + l.capacity) : null)), "spot");
      if (l.kind === "relief" && data.units) items.push(l.point);
    }
    const cases = (data.cases || []).filter((c) => !c.closed && c.point),
      brief = data.brief?.cases ?? {};
    detailPoint = point ?? cases.find((c) => c.id === selected)?.point ??
      cases.find((c) => urgency(c, brief[c.id]) === "critical")?.point ?? cases[0]?.point;
    for (const c of cases) {
      const r = brief[c.id] ?? {},
        level = c.people > 0 && c.picked === c.people ? "covered" : urgency(c, r),
        left = c.people - c.picked;
      if (!r.same) items.push(c.point);
      const weak = r.tier === "weak" && !c.approved;
      const pin = mark("case:" + c.id, JSON.stringify([level, left, weak, c.id === selected, !!r.same, c.assigned > 0, c.place]), c.point, () =>
        h("button", { type: "button", class: "casepin level-" + level + (c.id === selected ? " chosen" : "") + (r.same ? " repeat" : "") + (c.assigned > 0 ? " coming" : ""), title: c.place, "aria-label": c.place + ", " + (categories[level]?.label ?? "Boarded") + (weak ? ", weak evidence" : ""), onclick: () => !selecting && on.select("case", c.id) },
          h("span", {}, level === "covered" ? icon("check", 18) : c.people ? String(left) : icon("water", 17)),
          weak && h("em", {}, "?"),
          c.id === selected && h("b", {}, c.place)), "reportmarker");
      pin.el.classList.toggle("dimmed", !!matching && !matching.has(c.id));
    }
    for (const u of data.units || []) {
      items.push(u.point);
      const load = u.aboard.reduce((n, p) => n + p.seats, 0),
        key = "unit:" + u.id,
        was = marks.get(key),
        stops = u.stops.map((s) => cases.find((c) => c.id === s.caseId)?.point).filter(Boolean);
      const m = mark(key, JSON.stringify([u.name, load, u.capacity, u.id === selected, u.paused, u.kind]), was?.at ?? u.point, () =>
        h("button", { type: "button", class: "unitpin" + (u.id === selected ? " chosen" : "") + (u.paused ? " muted" : ""), title: u.name, onclick: () => !selecting && on.select("unit", u.id) },
          u.kind === "boat" ? vessel(was?.turn ?? 60, 81) : model("team", 61),
          h("span", {}, h("b", {}, u.name), load + "/" + u.capacity)), "crewmarker");
      if (was && was !== m) Object.assign(m, { at: was.at, way: was.way, turn: was.turn, glide: was.glide });
      glide(m, u.point, u.way);
      m.way = u.way?.length ? u.way : null;
      if (!m.glide && stops[0]) face(m, heading(u.point, u.way?.[1] ?? stops[0]));
      if (u.way?.length > 1) legs.push({ kind: "way", points: [u.point, ...u.way] });
      const plan = [u.point];
      for (const s of u.stops) {
        (s.via || []).forEach((p, i) => {
          plan.push(p);
          mark("via:" + u.id + s.caseId + i, String(i), p, () => h("div", { class: "waypoint" }, String(i + 1)));
        });
        const c = cases.find((c) => c.id === s.caseId);
        if (c) plan.push(c.point);
      }
      const shelter = u.aboard.length || u.stops.length ? places.find((l) => l.id === u.reliefId) : null;
      if (shelter) plan.push(shelter.point);
      const rest = u.way?.length > 1 ? plan.slice(1) : plan;
      if (rest.length > 1) legs.push({ kind: "plan", points: rest });
      if (u.trail?.length > 1) legs.push({ kind: "track", points: u.trail });
    }
    if (point) {
      items.push(point);
      mark("you", String(!!point.accuracy), point, () => h("div", { class: "you", title: point.accuracy ? "Your position" : "Selected location" }, h("b")), "myspot");
    }
    for (const f of info?.showFloods ? info.floods : [])
      mark("past:" + f.id, f.id + selected, f, () => h("button", { type: "button", class: "pastpin" + (selected === f.id ? " chosen" : ""), title: f.name, "aria-label": "Flood of " + f.date.slice(0, 4) + " at " + f.name, onclick: () => !selecting && on.select("flood", f.id) }, model("flood", 38), h("span", {}, f.date.slice(0, 4))), "past");
    for (const [key, m] of marks)
      if (!seen.has(key)) {
        m.remove();
        marks.delete(key);
      }
    if (GL) {
      map.getSource("legs").setData(collection(legs.map(({ points, kind }) => ({ type: "Feature", properties: { kind }, geometry: { type: "LineString", coordinates: points.map(xy) } }))));
      map.getSource("past").setData(collection((info?.showFloods ? info.floods : []).map((f) => ({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [circle(f, f.radius)] } }))));
    } else map.routes(legs.map((l) => ({ ...l, track: l.kind === "track" })));
  }
  return {
    update,
    highlight,
    focus,
    fit,
    setCity(next) {
      city = next;
      moved();
    },
    home: (quick = false) => (quick && GL ? map.jumpTo({ center: xy(city.center), zoom: cityZoom(), pitch: 0 }) : focus(city.center, cityZoom())),
    river: () => focus(river, Math.min(14, Math.max(12.8, Math.log2((box.clientWidth * 360) / (512 * 0.047))))),
    zoom: (d) => {
      collapse();
      const zoom = map.getZoom() + d;
      map.easeTo({ zoom, pitch: depth?.pitch(zoom), duration: reduced.matches ? 0 : 200 });
    },
    select: (v) => {
      selecting = v;
      depth?.select(v);
      box.classList.toggle("choosing", v);
    },
    center: () => {
      const { lat, lng } = map.getCenter();
      return { lat, lng };
    },
    heat(next, value) {
      cells = next;
      heatMode = value;
      redraw();
    },
  };
}

// A browser with WebGL disabled still gets the local street geometry, markers, pan and zoom.
function flatMap(box, geo, origin, zoom, pick, changed) {
  let center = origin,
    paths = [],
    drag = null,
    moved = false;
  const markers = new Map(),
    canvas = h("canvas", { class: "flat" });
  box.append(canvas);
  const ctx = canvas.getContext("2d"),
    scale = () => (512 * 2 ** zoom) / 360,
    cos = () => Math.max(0.01, Math.cos((center.lat * Math.PI) / 180));
  function pos(lng, lat) {
    return [
      box.clientWidth / 2 + (lng - center.lng) * scale(),
      box.clientHeight / 2 + ((center.lat - lat) * scale()) / cos(),
    ];
  }
  function place(p, el) {
    const [x, y] = pos(p.lng, p.lat);
    el.style.left = x + "px";
    el.style.top = y + "px";
  }
  const lines = geo.features.flatMap((f) =>
    f.geometry.coordinates.map((points) => {
      const xs = points.map((p) => p[0]),
        ys = points.map((p) => p[1]);
      return {
        kind: f.properties.kind,
        points,
        w: Math.min(...xs),
        e: Math.max(...xs),
        s: Math.min(...ys),
        n: Math.max(...ys),
      };
    }),
  );
  function draw() {
    const dpr = Math.min(devicePixelRatio, 2);
    canvas.width = box.clientWidth * dpr;
    canvas.height = box.clientHeight * dpr;
    ctx.scale(dpr, dpr);
    ctx.lineJoin = ctx.lineCap = "round";
    function line(list, color, w, fill = false) {
      ctx.beginPath();
      for (const [lng, lat] of list) ctx.lineTo(...pos(lng, lat));
      if (fill) {
        ctx.fillStyle = color;
        ctx.fill();
      } else {
        ctx.strokeStyle = color;
        ctx.lineWidth = w;
        ctx.stroke();
      }
    }
    const k = 2 ** (zoom - 14);
    const styles = {
      campus: ["#d8ece0", 0],
      parking: ["#cbd9df", 0],
      building: ["#c0cedc", 0],
      path: ["#fff", 1.5],
      green: ["#c4e2cb", 0],
      water: ["#96cff4", 0],
      drain: ["#91caf5", 4],
      river: ["#68b7ed", 19],
      minor: ["white", 2],
      rail: ["#bdcad5", 2],
      medium: ["white", 4],
      major: ["#fffdf9", 7],
    };
    const halfX = box.clientWidth / 2 / scale(),
      halfY = ((box.clientHeight / 2) * cos()) / scale();
    const visible = lines.filter(
      (f) =>
        f.w <= center.lng + halfX &&
        f.e >= center.lng - halfX &&
        f.s <= center.lat + halfY &&
        f.n >= center.lat - halfY,
    );
    for (const [kind, [color, width]] of Object.entries(styles))
      for (const f of visible)
        if (f.kind === kind) line(f.points, color, Math.max(0.6, width * k ** 0.65), width === 0);
    for (const r of paths) {
      ctx.setLineDash(r.track ? [] : [5, 5]);
      line(r.points.map(xy), r.track ? "#007d83" : "#1056b9", 3);
    }
    markers.forEach((p, el) => place(p, el));
    changed();
  }
  canvas.onpointerdown = (e) => {
    drag = [e.clientX, e.clientY, center];
    moved = false;
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag[0],
      dy = e.clientY - drag[1];
    if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
    if (moved) {
      center = { lng: drag[2].lng - dx / scale(), lat: drag[2].lat + (dy * cos()) / scale() };
      draw();
    }
  };
  canvas.onpointerup = (e) => {
    drag = null;
    if (!moved)
      pick({
        lng: center.lng + (e.offsetX - box.clientWidth / 2) / scale(),
        lat: center.lat - ((e.offsetY - box.clientHeight / 2) * cos()) / scale(),
      });
  };
  canvas.onpointercancel = () => {
    drag = null;
  };
  new ResizeObserver(draw).observe(box);
  return {
    project: ([lng, lat]) => {
      const [x, y] = pos(lng, lat);
      return { x, y };
    },
    getCenter: () => center,
    getZoom: () => zoom,
    easeTo: (opt) => {
      if (opt.center) center = { lng: opt.center[0], lat: opt.center[1] };
      zoom = Math.min(19, Math.max(3, opt.zoom));
      draw();
    },
    pin(p, el) {
      box.append(el);
      markers.set(el, p);
      place(p, el);
      return () => {
        markers.delete(el);
        el.remove();
      };
    },
    movePin(p, el) {
      markers.set(el, p);
      place(p, el);
    },
    routes(list) {
      paths = list;
      draw();
    },
  };
}
