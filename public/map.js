// The flood map. Everything it draws ships with the app, so it works without internet.
import { LngLatBounds, Map as GLMap, Marker } from "/vendor/maplibre/maplibre-gl.mjs";
import { clock, h, icon, s } from "./dom.js";

const LEVELS = ["none", "ankle", "knee", "waist", "chest", "roof"];
const isPhone = () => innerWidth < 900;
const HOME = () => (isPhone() ? new LngLatBounds([78.4905, 17.3672], [78.5236, 17.3955]) : new LngLatBounds([78.4845, 17.3655], [78.5262, 17.3968]));
const LABELS = { Chaderghat: [78.4935, 17.3852], Malakpet: [78.5045, 17.3692], Moosarambagh: [78.5142, 17.3668], Amberpet: [78.5118, 17.3957] };
const REACH = { 3: 135, 4: 225, 5: 270 }; // metres from the Musi where roads close, by water level
const MX = Math.cos((17.38 * Math.PI) / 180) * 111320, MY = 110574;
const metres = (a, b) => Math.hypot((a[0] - b[0]) * MX, (a[1] - b[1]) * MY);
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const points = (rows) => ({ type: "FeatureCollection", features: rows.map(([lng, lat, r, w]) => ({ type: "Feature", properties: { r, w }, geometry: { type: "Point", coordinates: [lng, lat] } })) });
const line = (coordinates) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates } });
const EMPTY = { type: "FeatureCollection", features: [] };
const PPM = 512 / (40075016.7 * Math.cos((17.38 * Math.PI) / 180)); // pixels per metre at zoom 0
const radius = ["interpolate", ["exponential", 2], ["zoom"], 10, ["*", ["get", "r"], PPM * 2 ** 10], 18, ["*", ["get", "r"], PPM * 2 ** 18]];
const width = (a, b, c) => ["interpolate", ["exponential", 1.6], ["zoom"], 12, a, 14.5, b, 17, c];

const WATER = ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(158,211,247,0)", 0.14, "rgba(158,211,247,0)", 0.19, "rgba(190,226,250,.85)", 0.5, "rgba(166,215,248,.9)", 0.56, "rgba(134,199,245,.92)", 0.9, "rgba(110,186,242,.95)", 1, "rgba(98,179,240,.95)"];
const NEED = ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(255,214,192,0)", 0.07, "rgba(255,214,192,0)", 0.13, "rgba(255,214,192,.94)", 0.3, "rgba(255,186,148,.95)", 0.52, "rgba(255,143,90,.95)", 0.76, "rgba(255,99,40,.96)", 1, "rgba(234,66,14,.96)"];

/** Cross-fades between two copies of a heat layer, because heat data itself cannot animate. */
function fader(map, id, color, before) {
  let front = 0, last = "", visible = true;
  const paint = (n, v) => map.setPaintProperty(id + n, "heatmap-opacity", v);
  for (const n of [0, 1]) {
    map.addSource(id + n, { type: "geojson", data: EMPTY });
    map.addLayer({ id: id + n, type: "heatmap", source: id + n, paint: { "heatmap-radius": radius, "heatmap-weight": ["get", "w"], "heatmap-intensity": 1, "heatmap-color": color, "heatmap-opacity": 0, "heatmap-opacity-transition": { duration: 900 } } }, before);
  }
  return {
    set(rows) {
      const key = JSON.stringify(rows.map((r) => r.map((x) => +x.toFixed(4))));
      if (key === last) return;
      last = key;
      front = 1 - front;
      map.getSource(id + front).setData(points(rows));
      setTimeout(() => { paint(front, 1); paint(1 - front, 0); }, 140);
    },
    show(on) {
      if (on === visible) return;
      visible = on;
      for (const n of [0, 1]) map.setLayoutProperty(id + n, "visibility", on ? "visible" : "none");
    },
  };
}

export async function createMap(box, on) {
  const [base, flood, closures] = await Promise.all(["base", "flood", "closures"].map((f) => fetch("/geo/" + f + ".json").then((r) => r.json())));
  const road = (id, kind, color, w, extra = {}) => ({ id, type: "line", source: "base", filter: ["==", ["get", "kind"], kind], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": color, "line-width": w, ...extra } });
  const map = new GLMap({
    container: box, bounds: HOME(), fitBoundsOptions: { padding: on.padding() }, maxBounds: [[78.442, 17.322], [78.568, 17.438]], minZoom: 12, maxZoom: 16.8,
    dragRotate: false, pitchWithRotate: false, attributionControl: { compact: true, customAttribution: "© OpenStreetMap contributors" },
    style: { version: 8, sources: { base: { type: "geojson", data: base, tolerance: 0.2 } }, layers: [
      { id: "land", type: "background", paint: { "background-color": "#E9EFF4" } },
      { id: "green", type: "fill", source: "base", filter: ["==", ["get", "kind"], "green"], paint: { "fill-color": "#D5E6DC" } },
      { id: "water", type: "fill", source: "base", filter: ["==", ["get", "kind"], "water"], paint: { "fill-color": "#8FCBF5" } },
      road("drain", "drain", "#7CC0F3", width(1.5, 5, 14)),
      road("river", "river", "#3BA0EA", width(5, 15, 52)),
      road("minor", "minor", "#FFFFFF", width(0.5, 1.7, 8), { "line-opacity": ["interpolate", ["linear"], ["zoom"], 12.5, 0.55, 14.5, 0.8] }),
      road("rail", "rail", "#A9BACB", width(0.7, 1.5, 3), { "line-dasharray": [5, 2.5] }),
      road("medium-edge", "medium", "#C9D6E2", width(2, 6, 19)),
      road("major-edge", "major", "#B9C9D8", width(3.2, 9.6, 27)),
      road("medium", "medium", "#FFFFFF", width(1.4, 4.6, 16)),
      road("major", "major", "#FFFFFF", width(2.4, 7.6, 23)),
    ] },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  await new Promise((done) => map.once("load", done));
  if (isPhone()) box.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");

  const water = fader(map, "flood", WATER, "drain");
  const need = fader(map, "need", NEED, "drain");
  map.addSource("closures", { type: "geojson", data: closures });
  const never = ["==", ["get", "zone"], ""];
  map.addLayer({ id: "closed", type: "line", source: "closures", filter: never, layout: { "line-join": "round" }, paint: { "line-color": "#0E2240", "line-width": width(2.6, 7, 22) } });
  map.addLayer({ id: "closed-dash", type: "line", source: "closures", filter: never, paint: { "line-color": "#FFFFFF", "line-width": width(1, 2.4, 8), "line-dasharray": [2.2, 2.2] } });
  map.addSource("routes", { type: "geojson", data: EMPTY });
  map.addSource("preview", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "routes", type: "line", source: "routes", layout: { "line-cap": "round" }, paint: { "line-color": "#0E2240", "line-width": 3, "line-opacity": 0.55, "line-dasharray": [0.1, 2.4] } });
  map.addLayer({ id: "preview-edge", type: "line", source: "preview", layout: { "line-cap": "round" }, paint: { "line-color": "#FFFFFF", "line-width": 8 } });
  map.addLayer({ id: "preview", type: "line", source: "preview", layout: { "line-cap": "round" }, paint: { "line-color": "#FF5A1F", "line-width": 4.5, "line-dasharray": [0.1, 1.9] } });

  // Street points every 45 m, so heat spreads along real streets instead of in circles.
  const streets = [];
  for (const f of base.features) {
    if (!["minor", "medium", "major"].includes(f.properties.kind)) continue;
    for (const l of f.geometry.coordinates) for (let i = 1; i < l.length; i++) {
      const n = Math.max(1, Math.round(metres(l[i - 1], l[i]) / 45));
      for (let k = 0; k < n; k++) streets.push([l[i - 1][0] + ((l[i][0] - l[i - 1][0]) * k) / n, l[i - 1][1] + ((l[i][1] - l[i - 1][1]) * k) / n]);
    }
  }
  const nearby = new Map();
  function heatAround(at, strength) {
    const key = at.join();
    if (!nearby.has(key)) {
      const rows = streets.map((p) => [p, metres(p, at)]).filter((x) => x[1] < 620).map(([p, d]) => [p, d, Math.exp(-((d / 290) ** 2))]);
      const peak = rows.reduce((sum, [, d, w]) => sum + w * 0.4 * Math.exp(-4.5 * (d / 210) ** 2), 0) || 1;
      nearby.set(key, rows.map(([p, , w]) => [p[0], p[1], w / peak]));
    }
    const rows = nearby.get(key).map(([x, y, w]) => [x, y, 210, w * strength]);
    return rows.length > 4 ? rows : [[...at, 420, strength / 0.4]];
  }

  for (const [zone, at] of Object.entries(LABELS)) new Marker({ element: h("div", { class: "zone-name" }, zone), anchor: "center" }).setLngLat(at).addTo(map);

  // Markers sit on real places. Where rings would overlap they lean apart on screen.
  const rings = new Map(), crew = new Map(), barriers = new Map();
  const known = {};
  function lean() {
    const list = [...rings.values()].map((r) => ({ r, p: map.project(r.at), x: 0, y: 0 }));
    for (let pass = 0; pass < 8; pass++) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const dx = b.p.x + b.x - a.p.x - a.x || 0.01, dy = b.p.y + b.y - a.p.y - a.y;
      const d = Math.hypot(dx, dy), gap = (a.r.size + b.r.size) / 2 + 3 - d;
      if (gap <= 0) continue;
      const ux = (dx / d) * gap / 2, uy = (dy / d) * gap / 2;
      a.x -= ux; a.y -= uy; b.x += ux; b.y += uy;
    }
    for (const { r, x, y } of list) {
      const cap = Math.min(1, 46 / (Math.hypot(x, y) || 1));
      r.shift = [x * cap, y * cap];
      r.marker.setOffset(r.shift);
    }
    for (const c of crew.values()) place(c);
  }
  map.on("zoom", lean);

  const curve = (a, b, t) => {
    const mid = [(a[0] + b[0]) / 2 - (b[1] - a[1]) * 0.16, (a[1] + b[1]) / 2 + (b[0] - a[0]) * 0.16];
    const u = 1 - t;
    return [u * u * a[0] + 2 * u * t * mid[0] + t * t * b[0], u * u * a[1] + 2 * u * t * mid[1] + t * t * b[1]];
  };
  const arc = (a, b) => line(Array.from({ length: 33 }, (_, i) => curve(a, b, i / 32)));

  function ringArt(inc, people, covered, size) {
    const c = 2 * Math.PI * 38, art = s("svg", { viewBox: "0 0 100 100", width: size, height: size, "aria-hidden": "true" });
    art.append(s("circle", { cx: 50, cy: 50, r: 48, class: "ring-back" }), s("circle", { cx: 50, cy: 50, r: 38, class: "ring-need" }),
      s("circle", { cx: 50, cy: 50, r: 38, class: "ring-band", "stroke-dasharray": `${c * 0.075} ${c * 0.175}`, transform: "rotate(-58.5 50 50)" }),
      s("circle", { cx: 50, cy: 50, r: 38, class: "ring-done", "stroke-dasharray": `${c} ${c}`, "stroke-dashoffset": c * (1 - covered), transform: "rotate(-90 50 50)" }));
    return art;
  }
  function drawRings(state, selected) {
    const live = new Set();
    for (const inc of state.incidents) {
      const spot = state.places.find((p) => p.id === inc.place_id);
      if (!spot || inc.need_type === "info") continue;
      live.add(inc.id);
      const people = inc.people.supported, over = inc.resolution === "closed" || inc.resolution === "confirmed";
      const most = people?.max || 0, covered = over ? 1 : most ? Math.max(0, Math.min(1, 1 - inc.outstanding / most)) : inc.assigned.length ? 1 : 0;
      const size = over ? 36 : Math.round(isPhone() ? 31 + inc.urgency * 0.17 : 44 + inc.urgency * 0.3);
      let ring = rings.get(inc.id);
      if (!ring) {
        const el = h("button", { class: "ring", type: "button", onclick: (e) => { e.stopPropagation(); on.select(inc.id); } });
        ring = { el, at: [spot.lng, spot.lat], size, marker: new Marker({ element: el }).setLngLat([spot.lng, spot.lat]).addTo(map) };
        rings.set(inc.id, ring);
      }
      const key = JSON.stringify([size, covered, people, inc.evidence_tier, inc.resolution, inc.band]);
      if (ring.key !== key) {
        ring.key = key;
        ring.size = size;
        const weak = inc.evidence_tier === "weak";
        const old = ring.el.querySelector(".ring-done")?.getAttribute("stroke-dashoffset");
        const art = ringArt(inc, people, covered, size), done = art.querySelector(".ring-done"), target = done.getAttribute("stroke-dashoffset");
        if (old) { done.setAttribute("stroke-dashoffset", old); requestAnimationFrame(() => requestAnimationFrame(() => done.setAttribute("stroke-dashoffset", target))); }
        ring.el.classList.toggle("is-weak", weak);
        ring.el.classList.toggle("is-over", over);
        ring.el.classList.toggle("is-critical", inc.band === "critical" && !over && !weak && covered < 1);
        ring.el.replaceChildren(h("span", { class: "ring-in", style: { "--size": size + "px" } }, art, over ? icon("check", 18) : h("b", {}, weak ? "?" : most || "?")),
          ...(inc.resolution === "claimed" ? [h("span", { class: "ring-flag" }, icon("why", 13))] : []));
        ring.el.setAttribute("aria-label", `${spot.name}, ${inc.band}, ${most ? most + " people" : "people unknown"}${weak ? ", not verified" : ""}${over ? ", safe" : ""}`);
      }
      ring.el.toggleAttribute("data-on", selected === inc.id);
      ring.marker.getElement().style.zIndex = selected === inc.id ? 6 : 2 + Math.round(inc.urgency / 40);
    }
    for (const [id, ring] of rings) if (!live.has(id)) { ring.marker.remove(); rings.delete(id); }
  }

  function place(c) {
    const ring = c.incident && rings.get(c.incident);
    if (ring && !c.moving) {
      const turn = -0.5 + c.slot * 0.95, far = ring.size / 2 + 13;
      c.marker.setLngLat(ring.at).setOffset([ring.shift?.[0] + Math.cos(turn) * far || 0, ring.shift?.[1] + Math.sin(turn) * far || 0]);
    } else if (!ring) c.marker.setLngLat(c.home).setOffset(c.home[0] < 78.503 ? [isPhone() ? -36 : -46, (c.slot - (c.group - 1) / 2) * (isPhone() ? 26 : 31) + 14] : [40, 34 + c.slot * (isPhone() ? 26 : 31)]);
  }
  function sail(c, to) {
    c.moving = true;
    const from = c.home, began = performance.now(), long = calm.matches ? 0 : 1900;
    c.marker.setOffset([0, 0]);
    (function frame(t) {
      const k = long ? Math.min(1, (t - began) / long) : 1, e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
      c.marker.setLngLat(curve(from, to, e));
      if (k < 1) return requestAnimationFrame(frame);
      c.moving = false;
      place(c);
    })(began);
  }
  function drawCrew(state) {
    const routes = [], slots = {};
    for (const r of state.resources) {
      const home = [r.lng, r.lat], key = r.incident_id ?? home.join(), slot = (slots[key] = (slots[key] ?? -1) + 1);
      const later = r.available_from > state.now;
      let c = crew.get(r.id);
      if (!c) {
        const el = h("div", { class: "unit" }, icon(r.kind, r.kind === "boat" ? 21 : 18), h("b", {}, r.name.replace(/\D/g, "")));
        c = { home, marker: new Marker({ element: el }).setLngLat(home).addTo(map), el };
        crew.set(r.id, c);
      }
      c.el.classList.toggle("is-later", later && r.status === "available");
      c.el.classList.toggle("is-out", r.status === "dispatched");
      c.el.title = r.name + (r.status === "dispatched" ? " sent" : later ? " free at " + clock(r.available_from) : " free");
      const moved = r.incident_id && c.incident !== r.incident_id && c.seen;
      Object.assign(c, { home, slot, incident: r.incident_id, seen: true });
      const ring = r.incident_id && rings.get(r.incident_id);
      if (moved && ring) sail(c, ring.at);
      if (ring) routes.push(arc(home, ring.at));
    }
    for (const c of crew.values()) { c.group = state.resources.filter((r) => !r.incident_id && r.lng === c.home[0] && r.lat === c.home[1]).length; if (!c.moving) place(c); }
    map.getSource("routes").setData({ type: "FeatureCollection", features: routes });
  }

  function drawWater(state) {
    const level = {};
    for (const g of state.gauges) {
      if (state.now === 0) delete known[g.zone];
      if (g.level) known[g.zone] = LEVELS.indexOf(g.level);
      level[g.zone] = known[g.zone] ?? 1;
    }
    const rows = flood.points.map(([lng, lat, ...share]) => {
      const l = share.reduce((sum, w, i) => sum + w * level[flood.zones[i]], 0), r = 130 + l * 112;
      return [lng, lat, r, ((0.42 + l * 0.1) * 70) / (0.334 * r)];
    });
    for (const inc of state.incidents) {
      const spot = state.places.find((p) => p.id === inc.place_id), l = LEVELS.indexOf(inc.water_level);
      if (!spot || l < 1 || inc.evidence_tier === "weak" || inc.resolution === "closed" || inc.resolution === "confirmed") continue;
      rows.push([spot.lng, spot.lat, 240 + l * 95, (0.34 + l * 0.07) / 0.4]);
    }
    water.set(rows);

    const shut = Object.entries(level).filter(([, l]) => REACH[l]);
    const filter = shut.length ? ["any", ...shut.map(([zone, l]) => ["all", ["==", ["get", "zone"], zone], ["<=", ["get", "d"], REACH[l]]])] : never;
    const key = JSON.stringify(filter);
    if (key === drawWater.key) return;
    drawWater.key = key;
    map.setFilter("closed", filter);
    map.setFilter("closed-dash", filter);
    const spots = [];
    for (const f of closures.features.filter((f) => shut.some(([z, l]) => f.properties.zone === z && f.properties.d <= 45)).sort((a, b) => (a.properties.rank > b.properties.rank ? 1 : -1) || a.properties.d - b.properties.d || b.properties.name.length - a.properties.name.length)) {
      const at = f.geometry.coordinates[Math.floor(f.geometry.coordinates.length / 2)];
      if (spots.every((x) => metres(x.at, at) > (isPhone() ? 700 : 330))) spots.push({ at, name: f.properties.name || "Road", zone: f.properties.zone });
    }
    const ids = new Set(spots.map((x) => x.at.join()));
    for (const [id, m] of barriers) if (!ids.has(id)) { m.remove(); barriers.delete(id); }
    for (const x of spots) if (!barriers.has(x.at.join())) {
      const el = h("button", { class: "barrier", type: "button", "aria-label": x.name + " closed", onclick: (e) => { e.stopPropagation(); on.note(x.name + " closed"); } }, icon("barrier", 17));
      barriers.set(x.at.join(), new Marker({ element: el }).setLngLat(x.at).addTo(map));
    }
    on.closed?.(spots.length);
  }

  let touched = false;
  for (const type of ["dragstart", "zoomstart"]) map.on(type, (e) => { if (e.originalEvent) touched = true; });
  const shown = { need: true, water: true, roads: true, crew: true };
  map.on("click", () => on.select(null));
  const api = {
    draw(state, focus) {
      if (state.now === 0 && !state.feed.length) { for (const c of crew.values()) c.incident = null; }
      drawWater(state);
      const rows = [];
      for (const inc of state.incidents) {
        const spot = state.places.find((p) => p.id === inc.place_id);
        if (!spot || ["closed", "confirmed"].includes(inc.resolution) || inc.need_type === "info") continue;
        const trust = { strong: 1, moderate: 0.82, weak: 0.3 }[inc.evidence_tier];
        rows.push(...heatAround([spot.lng, spot.lat], (0.3 + (inc.urgency / 100) * 0.72) * trust * (inc.outstanding > 0 ? 1 : 0.4)));
      }
      need.set(rows);
      drawRings(state, focus.incident);
      lean();
      drawCrew(state);
      const unit = focus.unit && crew.get(focus.unit), ring = focus.target && rings.get(focus.target);
      map.getSource("preview").setData(unit && ring && shown.crew ? arc(unit.home, ring.at) : EMPTY);
    },
    toggle(name, on) {
      shown[name] = on;
      const set = (id) => map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
      if (name === "need") need.show(on);
      if (name === "water") water.show(on);
      if (name === "roads") ["closed", "closed-dash"].forEach(set);
      if (name === "crew") ["routes", "preview", "preview-edge"].forEach(set);
      box.classList.toggle("hide-" + name, !on);
    },
    home(force = true) {
      if (force) touched = false;
      if (!touched) map.fitBounds(HOME(), { padding: on.padding(), duration: calm.matches ? 0 : 900 });
    },
    go(at, zoom = 15) { touched = true; map.easeTo({ center: at, zoom: Math.max(map.getZoom(), zoom), padding: on.padding(), duration: calm.matches ? 0 : 900 }); },
    zone(name) { if (LABELS[name]) api.go(LABELS[name], 14.8); },
    raw: map,
  };
  return api;
}
