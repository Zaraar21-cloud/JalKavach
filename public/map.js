import { h, icon } from "./dom.js";
import { vessel } from "./vessel.js";
const home = { lat: 17.3816, lng: 78.5053 };
const districts = [
  ["Chaderghat", 17.3825, 78.4895],
  ["Malakpet", 17.3703, 78.5015],
  ["Amberpet", 17.3935, 78.513],
  ["Moosarambagh", 17.369, 78.5175],
  ["Kachiguda", 17.391, 78.4935],
];
const points = [
  ["MGBS", 17.378, 78.484],
  ["Malakpet Metro", 17.3772, 78.494],
];
const xy = (p) => [p.lng, p.lat];
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const inCity = (p) => Math.abs(p.lng - home.lng) < 0.045 && Math.abs(p.lat - home.lat) < 0.036;
function art(kind, name) {
  return h(
    "div",
    { class: "land " + kind },
    h("i", {}, icon(kind === "office" ? "house" : "pin", 16)),
    h("span", {}, name),
  );
}
export async function createMap(box, on) {
  let items = [],
    map,
    pins = [],
    online = false,
    selecting = false,
    mode = "local";
  let previous = new Map();
  const base = await fetch("/geo/base.json").then((r) => r.json());
  const vector = (id, color, w, kind = id) => ({
    id,
    type: "line",
    source: "base",
    filter: ["==", ["get", "kind"], kind],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": color,
      "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 11, w * 0.22, 14, w, 17, w * 5],
    },
  });
  const layers = [
    { id: "land", type: "background", paint: { "background-color": "#e9edf1" } },
    ...["green", "water"].map((id, i) => ({
      id,
      type: "fill",
      source: "base",
      filter: ["==", ["get", "kind"], id],
      paint: { "fill-color": i ? "#96cff4" : "#c4e2cb" },
    })),
    vector("drain", "#91caf5", 4),
    vector("river", "#68b7ed", 19),
    vector("minor", "#ffffff", 2.15),
    vector("rail", "#bcc5cf", 2),
    vector("mid-edge", "#cdd6dc", 5),
    vector("major-edge", "#c2cfd8", 8, "major"),
    vector("medium", "#fff", 4),
    vector("major", "#fffdf8", 6.4),
  ];
  layers[6].paint["line-dasharray"] = [4, 2];
  layers[7].filter = ["==", ["get", "kind"], "medium"];
  const startZoom = () => Math.max(12.2, Math.min(14, Math.log2((box.clientWidth * 360) / (512 * 0.047))));
  let GL;
  try {
    GL = await import("/vendor/maplibre/maplibre-gl.mjs");
    if (!document.createElement("canvas").getContext("webgl2")) throw Error("Use flat map");
    map = new GL.Map({
      container: box,
      center: xy(home),
      zoom: startZoom(),
      minZoom: 3,
      maxZoom: 19,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      attributionControl: false,
      style: { version: 8, sources: { base: { type: "geojson", data: base, tolerance: 0.1 } }, layers },
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    await new Promise((resolve) => map.once("load", resolve));
    map.on("click", (e) => pick(e.lngLat));
    map.on("zoomend", visibility);
    map.on("moveend", () => {
      const next = inCity(map.getCenter()) || online ? "local" : "outside";
      if (mode !== next) {
        mode = next;
        on.mode(mode, true);
      }
    });
    map.addSource("legs", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    for (const track of [true, false])
      map.addLayer({
        id: track ? "track" : "direction",
        type: "line",
        source: "legs",
        filter: ["==", ["get", "track"], track],
        paint: {
          "line-width": track ? 4 : 3,
          "line-color": track ? "#007d83" : "#1056b9",
          ...(!track ? { "line-dasharray": [2, 2] } : {}),
        },
      });
  } catch {
    map?.remove();
    box.replaceChildren();
    map = flatMap(box, base, home, startZoom(), pick, visibility);
    GL = null;
  }
  function pick(p) {
    if (selecting) on.pick({ lat: p.lat, lng: p.lng });
  }
  function visibility() {
    for (const { el, min } of pins) el.hidden = map.getZoom() < min;
  }
  function marker(p, el, min = 0, role = "", from = null) {
    el.classList.add("marker");
    if (role) el.classList.add(role);
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      pick(p);
    });
    if (GL) {
      const m = new GL.Marker({ element: el }).setLngLat(xy(p)).addTo(map);
      let frame;
      if (from && !reduced.matches) {
        const start = performance.now();
        const move = (now) => {
          const t = Math.min(1, Math.max(0, (now - start) / 625));
          m.setLngLat([from.lng + (p.lng - from.lng) * t, from.lat + (p.lat - from.lat) * t]);
          if (t < 1) frame = requestAnimationFrame(move);
        };
        move(start);
      }
      pins.push({
        el,
        min,
        remove: () => {
          cancelAnimationFrame(frame);
          m.remove();
        },
      });
    } else pins.push({ el, min, remove: map.pin(p, el) });
  }
  function focus(p, zoom = 15) {
    if (!p) return;
    map.easeTo({ center: xy(p), zoom, duration: reduced.matches ? 0 : 450 });
    mode = inCity(p) || online ? "local" : "outside";
    on.mode(mode, !!GL);
  }
  function fit() {
    if (!items.length) return focus(home, startZoom());
    const lng = items.map((p) => p.lng),
      lat = items.map((p) => p.lat);
    const a = Math.min(...lng),
      b = Math.max(...lng),
      d = Math.min(...lat),
      e = Math.max(...lat);
    const z = Math.min(
      15,
      Math.log2((Math.max(64, box.clientWidth - 190) * 360) / (512 * (b - a || 0.0001))),
      Math.log2((Math.max(64, box.clientHeight - 190) * 340) / (512 * (e - d || 0.0001))),
    );
    focus({ lng: (a + b) / 2, lat: (d + e) / 2 }, Math.max(3, z));
  }
  function update(data, point, selected) {
    pins.forEach((p) => p.remove());
    pins = [];
    items = [];
    const paths = [];
    for (const [name, lat, lng] of districts) marker({ lat, lng }, h("div", { class: "district" }, name), 12.4);
    for (const [name, lat, lng] of points) marker({ lat, lng }, art("station", name), 13.15);
    marker({ lat: 17.3857, lng: 78.5057 }, h("div", { class: "riverlabel" }, "Musi River"), 12.5);
    for (const l of data.landmarks || []) {
      marker(l.point, art(l.kind, l.name));
      items.push(l.point);
    }
    const cases = (data.cases || []).filter((c) => !c.closed);
    const nextStops = new Set((data.units || []).map((u) => u.stops[0]?.caseId));
    for (const c of cases) {
      items.push(c.point);
      const boarded = c.people > 0 && c.picked === c.people;
      const el = h(
        "button",
        {
          type: "button",
          class: "casepin " + (boarded ? "covered" : c.priority) + (c.id === selected ? " chosen" : ""),
          title: c.place,
          "aria-label": c.place + " · " + (boarded ? "Picked up" : c.priority),
          onclick: () => {
            if (!selecting) on.select("case", c.id);
          },
        },
        h("span", {}, boarded ? icon("check", 19) : c.people ? String(c.people - c.picked) : icon("water", 18)),
        (nextStops.has(c.id) || c.id === selected) && h("b", {}, c.place),
      );
      marker(c.point, el, 0, "reportmarker");
    }
    for (const u of data.units || []) {
      items.push(u.point);
      const route = [u.point];
      for (const s of u.stops) {
        for (const [index, p] of (s.via || []).entries()) {
          route.push(p);
          items.push(p);
          marker(p, h("div", { class: "waypoint" }, String(index + 1)));
        }
        const c = cases.find((c) => c.id === s.caseId);
        if (c) route.push(c.point);
      }
      if (route.length > 1) paths.push({ points: route, track: false });
      if (u.trail.length > 1) paths.push({ points: u.trail, track: true });
      const dest = route[1],
        a = dest
          ? (Math.atan2(
              (dest.lng - u.point.lng) * Math.cos((u.point.lat * Math.PI) / 180),
              dest.lat - u.point.lat,
            ) *
              180) /
            Math.PI
          : 52;
      const load = u.aboard.reduce((n, p) => n + p.seats, 0);
      const last = previous.get(u.id);
      const animate =
        u.source === "gps" &&
        last?.source === "gps" &&
        u.measured > last.measured &&
        u.measured - last.measured < 120000;
      marker(
        u.point,
        h(
          "button",
          {
            type: "button",
            class: "unitpin" + (u.id === selected ? " chosen" : "") + (u.paused ? " muted" : ""),
            title: u.name,
            onclick: () => {
              if (!selecting) on.select("unit", u.id);
            },
          },
          u.kind === "boat" ? vessel(a, 81) : h("i", {}, icon("team", 25)),
          h("span", {}, u.name + "  " + load + "/" + u.capacity),
        ),
        0,
        "crewmarker",
        animate ? last.point : null,
      );
    }
    previous = new Map((data.units || []).map((u) => [u.id, u]));
    if (point) {
      items.push(point);
      marker(
        point,
        h("div", { class: "you", title: point.accuracy ? "Your position" : "Selected location" }, h("b")),
        0,
        "myspot",
      );
    }
    if (GL)
      map
        .getSource("legs")
        .setData({
          type: "FeatureCollection",
          features: paths.map(({ points, track }) => ({
            type: "Feature",
            properties: { track },
            geometry: { type: "LineString", coordinates: points.map(xy) },
          })),
        });
    else map.routes(paths);
    visibility();
  }
  return {
    update,
    focus,
    fit,
    zoom: (d) => map.easeTo({ zoom: map.getZoom() + d, duration: reduced.matches ? 0 : 180 }),
    select: (v) => {
      selecting = v;
      box.classList.toggle("choosing", v);
    },
    center: () => {
      const { lat, lng } = map.getCenter();
      return { lat, lng };
    },
    tiles() {
      if (!GL || online) return;
      online = true;
      map.addSource("osm", {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        maxzoom: 19,
      });
      map.addLayer({ id: "osm", type: "raster", source: "osm" }, "track");
      map.on("error", (e) => {
        if (e.sourceId === "osm") on.mode("unavailable");
      });
      on.mode("local");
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
  const lines = geo.features.map((f) => [f.properties.kind, f.geometry.coordinates]);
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
      green: ["#c4e2cb", 0],
      water: ["#96cff4", 0],
      drain: ["#91caf5", 4],
      river: ["#68b7ed", 19],
      minor: ["white", 2],
      rail: ["#bdcad5", 2],
      medium: ["white", 4],
      major: ["#fffdf9", 7],
    };
    for (const [kind, [color, width]] of Object.entries(styles))
      for (const [type, segments] of lines)
        if (kind === type) for (const seg of segments) line(seg, color, Math.max(0.6, width * k), width === 0);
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
    routes(list) {
      paths = list;
      draw();
    },
  };
}
