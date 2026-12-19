import { h, icon, mount, model, s as svg } from "./dom.js";
import { floodControls } from "./flood-map.js";
import { createMap, POLL } from "./map.js";
import { cityDirectory, crewEntry, pairDevices } from "./showcase.js";
import { categories, emergencies, reportFilters, ringCounts, rings, urgency } from "./emergency-data.js";
import { vessel } from "./vessel.js";
import { connectDialog, messagesPage, viaTag, waiting as unread } from "./messages.js";
import { talk } from "./voice.js";
import { pickupLink } from "./pickup-link.js";
import { reportAlerts } from "./report-alerts.js";

const $ = (id) => document.getElementById(id);
const div = (cls, ...kids) => h("div", { class: cls }, ...kids);
const p = (text) => h("p", {}, text);
const title = (text, small = false) => h(small ? "h2" : "h1", {}, text);
const pill = (text, cls = "") => h("span", { class: "pill " + cls }, text);
const button = (text, symbol, fn, cls = "secondary") =>
  h("button", { class: cls, type: "button", onclick: fn }, symbol && icon(symbol), text);
const tool = (label, symbol, fn) =>
  h(
    "button",
    { type: "button", title: label, "aria-label": label, onclick: fn },
    typeof symbol === "string" ? icon(symbol) : symbol,
  );
const field = (label, name, opts = {}) =>
  h("label", {}, label, h("input", { name, required: true, maxlength: 80, ...opts }));
const pass = (label) =>
  field(label, "password", {
    type: "password",
    minlength: 12,
    maxlength: 128,
    placeholder: "At least 12 characters",
  });
const submit = (label, symbol = "check", cls = "primary") =>
  h("button", { class: cls, type: "submit" }, icon(symbol), label);
const select = (label, name, choices, current) =>
  h(
    "label",
    {},
    label,
    h(
      "select",
      { name },
      choices.map(([v, l]) => h("option", { value: v, selected: current === v }, l)),
    ),
  );
const priorities = [
  ["critical", "Critical · immediate danger"],
  ["urgent", "Urgent · need help soon"],
  ["standard", "Standard · no immediate danger"],
];
const cap = (t) => t[0].toUpperCase() + t.slice(1);
const severity = (c, reading) => {
  const key = urgency(c, reading), group = categories[key];
  return h("span", { class: "priority-tag band-" + key, title: group.hint }, icon(group.symbol, 16), group.label);
};
const km = (a, b) => {
  const x = (a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180) * 111.32,
    y = (a.lat - b.lat) * 110.57;
  return Math.hypot(x, y);
};
const far = (d) => (d < 1 ? Math.max(10, Math.round(d * 100) * 10) + " m" : d.toFixed(1) + " km");
const SOURCE = { live: "Gemini", cache: "Gemini", rule: "Rules", fallback: "Rules" };
const PROOF = { direct: ["eye", "Saw it themselves"], location: ["pin", "Exact place"], time: ["clock", "Fresh"], detail: ["list", "Can be checked"], support: ["people", "Others agree"] };
const coord = (p) => p.lat.toFixed(5) + ", " + p.lng.toFixed(5);
const sum = (a) => a.reduce((n, s) => n + s.seats, 0);
const free = (u) => u.capacity - sum(u.aboard) - sum(u.stops);
const need = (c) => c.people - c.picked - c.assigned;
const ref = (c) => "#" + c.id.slice(0, 6).toUpperCase();
const status = (c) =>
  c.people && c.safe === c.people
      ? "Landed"
      : c.closed ? "Closed"
      : c.picked > c.safe
        ? "Pickup in progress"
        : c.arrived ? "Crew at pickup"
        : c.enRoute ? "Crew en route"
        : c.assigned
          ? "Crew assigned"
          : c.approved
            ? "Approved"
          : c.reviewed
            ? "Reviewed"
            : "Awaiting review";
const when = (t) =>
  new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
function reminderTime(c) {
  const min = Math.max(0, Math.floor((c.raisedAt - c.created) / 60000));
  const wait = min < 1 ? "under 1 min" : min < 60 ? min + " min" :
    Math.floor(min / 60) + " hr" + (min % 60 ? " " + min % 60 + " min" : "");
  return "Reported " + when(c.created) + " · Raised again " + when(c.raisedAt) + " · " + wait + " later";
}
const age = (t) => {
  const m = Math.floor((Date.now() - t) / 60000);
  return m <= 0 ? "just now" : m < 60 ? m + " min ago" : when(t);
};
const hero = () => div("scene", vessel(64, 218));
const emergency = () => h("a", { href: "tel:112", class: "emergency" }, icon("call", 19), "Call 112");
const empty = (label, desc, sym = "reports") => div("empty", icon(sym, 36), title(label, true), p(desc));
const busy = () => div("loading", h("i", { class: "spinner" }), "Connecting to the desk…");

export async function start(api) {
  const { role, showcase } = api,
    owner = role === "super",
    admin = role === "admin",
    resident = role === "resident";
  let tab = resident ? "home" : admin ? "dashboard" : owner ? "cities" : "crew",
    view = "",
    filter = "open",
    priorityFilter = "",
    ringFilter = "",
    query = "",
    showMoves = false,
    onlyWaiting = false,
    updated = new Map(), // when an open report last got more detail
    links = null, // which message services are connected
    voiceOn = false,
    draft = {}, // what a spoken report had collected when the caller moved to the form
    selected = "";
  let data = { cases: [], units: [], landmarks: [], events: [] },
    access = {},
    decisionKey = "",
    chartKey = "",
    locateId = 0;
  let city = null, // public facts: relief points, past floods, whether a demo is on
    showFloods = false,
    sendingAll = false,
    nearDemo = false;
  let point = null,
    nearby = null,
    fetching = false,
    picking = false,
    pickBefore = null,
    waypoint = null,
    watch = null;
  let sequence = 0,
    sending = false,
    toastTimer,
    fitted = false,
    isOffline = false,
    checking = true,
    lastGps = 0;
  // What the rings and the list last showed, so a change can be animated once.
  const ringSeen = new Map();
  let arrivals = null;
  const MOTION = 2600;
  const content = $("content"),
    atlas = $("atlas"),
    scope = $("scope");
  const unit = (id) => data.units.find((u) => u.id === id);
  const report = (id) => data.cases.find((c) => c.id === id);
  const landmark = (id) => data.landmarks?.find((l) => l.id === id) ?? city?.relief.find((l) => l.id === id);
  const shelters = () => (data.landmarks?.length ? data.landmarks.filter((l) => l.kind === "relief") : (city?.relief ?? []));
  const reading = (id) => data.brief?.cases[id];
  const active = () => data.cases.filter((c) => !c.closed);
  const alerts = admin ? reportAlerts((id) => {
    if (report(id)) go("case", id, "requests");
    else notify("This report is no longer available.");
  }) : role === "operator" ? reportAlerts((id) => {
    const u = data.units[0];
    if (!u?.stops.some(s => s.caseId === id)) return notify("Pickup changed. Check your route.");
    go("", u.id, "crew");
    document.getElementById("pickup-" + id)?.scrollIntoView({ block: "center" });
    map.focus(report(id)?.point);
  }, true) : null;
  function notify(text) {
    $("toast").textContent = text;
    $("toast").classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $("toast").classList.remove("show"), 4800);
  }

  const stopGps = () => {
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    watch = null;
  };
  addEventListener("pagehide", stopGps);
  function resetStaff() {
    alerts?.reset();
    query = priorityFilter = ringFilter = "";
    ringSeen.clear();
    arrivals = null;
    filter = "open";
    showMoves = false;
    $("pair-devices")?.close();
    stopGps();
    locateId++;
    fetching = false;
    api.token = null;
    data = { cases: [], units: [], landmarks: [], events: [] };
    view = "";
    selected = "";
    point = null;
    fitted = false;
    checking = false;
    checking = true;
    access = {};
    clearPick();
  }
  async function logout() {
    $("toast").classList.remove("show");
    filter = "open";
    try {
      await api.request("logout", {});
    } catch {}
    ++sequence;
    resetStaff();
    await refresh(true);
  }
  function go(next = "", id = "", nextTab = tab) {
    $("flood-card")?.remove();
    setWide(false);
    clearPick();
    if (!resident) {
      locateId++;
      fetching = false;
      point = null;
    }
    tab = nextTab;
    view = next;
    selected = id;
    const wasHome = document.body.classList.contains("dash");
    render(true);
    // The dashboard map is wide and short, the other pages have a tall one. Frame the reports again after a switch.
    if (!id && wasHome !== document.body.classList.contains("dash")) setTimeout(() => { if (!selected && !picking) map.fit(); }, 60);
    content.scrollTop = 0;
    const focus = content.querySelector("h1");
    if (focus) {
      focus.tabIndex = -1;
      focus.focus({ preventScroll: true });
    }
    if (id && next !== "flood") {
      const u = unit(id);
      if (u && (u.stops.length || u.aboard.length)) fitRoute(u);
      else map.focus((u || report(id) || landmark(id))?.point);
    }
  }
  function fitRoute(u) {
    const points = [u.point, ...u.stops.flatMap((s) => [...(s.via || []), report(s.caseId)?.point]), landmark(u.reliefId)?.point];
    map.fit(points.filter(Boolean));
  }
  const nextLeg = (u) => u?.stops[0]?.caseId || (u?.aboard.length ? u.reliefId : "");
  const back = (label = "Back", fn = () => go()) => button(label, "prev", fn, "back");
  async function refresh(force = false) {
    const n = ++sequence;
    let result;
    try {
      result = await api.request(resident ? "mine" : api.token ? (owner ? "cities" : "desk") : "access");
    } catch (e) {
      if (n !== sequence) return;
      if (e.status === 401 && api.token) {
        resetStaff();
        return refresh(true);
      }
      else isOffline = true;
      checking = false;
      render(e.status === 401);
      if (force) notify(e.message);
      return;
    }
    if (n !== sequence) return;
    // More words for a rescue that is already open. They join that report, so say so.
    const more = admin && api.token && data.role && result.messages?.find((m) => m.caseId && m.state !== "reading" && report(m.caseId) && !data.messages?.some((x) => x.id === m.id && x.caseId));
    const asks = admin && api.token && data.role && unread(result.messages).find((m) => !unread(data.messages).some((x) => x.id === m.id));
    const before = nextLeg(data.units[0]);
    if (resident) data.cases = result;
    else if (!api.token) access = result;
    else if (owner) data = { cases: [], units: [], landmarks: [], events: [], cities: result.cities };
    else if (result.role === role) data = result;
    else return logout();
    const fresh = alerts && api.token && alerts.update(data);
    checking = false;
    isOffline = false;
    if (!resident && api.token && !admin && !owner) selected = data.units[0]?.id || "";
    render(force);
    if (admin && fresh) {
      void refreshHeat();
      if (!view && tab === "requests" && filter === "open" && !query && (!priorityFilter || priorityFilter === "recent") && !ringFilter) content.scrollTop = 0;
    }
    if (more && !fresh) {
      updated.set(more.caseId, Date.now());
      notify("More detail · " + report(more.caseId).place);
    } else if (asks && !fresh) notify("A message needs you.");
    if (admin && api.token && (!links || tab === "messages")) void refreshLinks();
    if (role === "operator" && api.token && data.units[0] && !picking && view !== "move" && (!fitted || before !== nextLeg(data.units[0]))) {
      fitRoute(data.units[0]);
      fitted = true;
      content.scrollTop = 0;
    } else if (!fitted && !resident && api.token && (data.units.length || active().length)) {
      map.fit();
      fitted = true;
    }
  }
  let linksAt = 0;
  async function refreshLinks() {
    if (Date.now() - linksAt < 5000) return;
    linksAt = Date.now();
    try {
      links = await api.request("channels");
      render();
    } catch {} // an older server has no message services
  }
  async function save(path, body, done) {
    if (sending) return;
    sending = true;
    ++sequence;
    document.body.classList.add("saving");
    try {
      const result = await api.request(path, body);
      if (result.token) {
        api.token = result.token;
        access = {};
        if (showcase) {
          void refreshCity();
          void refreshHeat();
        }
      }
      await refresh();
      if (path === "reports" || path.startsWith("cases/")) void refreshHeat();
      if (done) done(result);
    } catch (e) {
      if (e.status === 401 && api.token) {
        resetStaff();
        await refresh(true);
      }
      if (e.status === 409) await refresh(true);
      notify(path.endsWith("/raise") && e.message === "Unknown route."
        ? "Reminder not sent. Restart the server to enable reminders." : e.message);
    } finally {
      sending = false;
      document.body.classList.remove("saving");
    }
  }
  function form(fn, ...kids) {
    return h(
      "form",
      {
        onsubmit: (e) => {
          e.preventDefault();
          if (!sending) fn(Object.fromEntries(new FormData(e.currentTarget)), e.currentTarget);
        },
      },
      ...kids,
    );
  }
  const map = await createMap($("map"), {
    pick: finishPick,
    select: (type, id) => {
      if (type === "flood") return showFlood(id);
      if (type === "place") {
        if (admin && api.token) {
          go("", id, "places");
          content.querySelector(".record.on")?.scrollIntoView({ block: "nearest" });
        } else showRelief(id);
        return;
      }
      if (resident) return go("mine", id);
      if (!admin) {
        map.focus((unit(id) || report(id))?.point);
        return;
      }
      go(type, id, type === "case" ? "requests" : "fleet");
    },
    mode: (mode) => {
      const names = { river: "Musi River", city: city?.name ?? "Hyderabad", away: "Outside the city" };
      $("region").querySelector("summary").replaceChildren(icon("pin", 19), names[mode], icon("down", 15));
    },
  });
  const refreshHeat = floodControls(api, map, notify, {
    on: () => showFloods,
    count: () => city?.floods.length ?? 0,
    toggle() {
      showFloods = !showFloods;
      redrawMap();
      if (showFloods) map.fit(city.floods);
    },
  });
  async function refreshCity() {
    try {
      const fresh = await api.request("city" + (data.city ? "?id=" + data.city.id : ""));
      const first = !city || city.id !== fresh.id;
      city = fresh;
      if (first) {
        map.setCity(city);
        refreshHeat.render();
      }
      redrawMap();
      render();
    } catch {
      // The map and reports still work. Try again with the next round.
    }
  }
  function redrawMap() {
    chartKey = "";
    showPoint();
  }
  function showFlood(id) {
    const f = city.floods.find((f) => f.id === id);
    selected = id;
    redrawMap();
    map.focus(f, 14.6);
    $("flood-card")?.remove();
    const card = h("div", { id: "flood-card", class: "flood-card", role: "dialog", "aria-label": f.name }, h("strong", {}, f.name), h("small", {}, new Date(f.date).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })), p(f.what),
      div("row", h("a", { href: f.source, target: "_blank", rel: "noopener", class: "link" }, "Read the report"), button("Close", null, () => { card.remove(); selected = ""; redrawMap(); }, "link")));
    atlas.append(card);
  }
  function showRelief(id) {
    const l = landmark(id);
    if (!l) return;
    $("flood-card")?.remove();
    const kind = l.kind ?? "relief";
    const card = h("div", { id: "flood-card", class: "flood-card", role: "dialog", "aria-label": l.name },
      div("where", model(kind, 55), div("", h("small", {}, l.demo && !showcase ? "Simulated location" : kind === "relief" ? "Relief point" : "Landmark"), h("strong", {}, l.name))),
      l.note && p(l.note),
      l.capacity && h("small", {}, (l.sheltered ?? 0) + " of " + l.capacity + " places recorded as used"),
      div("row", button("Show on map", "pin", () => { map.focus(l.point); card.remove(); }, "soft"),
        button("Close", null, () => card.remove(), "link")));
    atlas.append(card);
  }
  const region = $("region");
  for (const [label, show] of [
    ["My location", () => (point ? map.focus(point, 16) : askLocation())],
    ["Whole city", () => map.home()],
    ["Musi River", () => map.river()],
    ["Sreenidhi campus", () => map.focus({ lat: 17.4556, lng: 78.6668 })],
    ["Everything open", () => map.fit()],
  ]) {
    region.append(
      button(
        label,
        null,
        () => {
          region.open = false;
          show();
          region.querySelector("summary").focus({ preventScroll: true });
        },
        "area-option",
      ),
    );
  }
  document.addEventListener("click", (e) => {
    if (!region.contains(e.target)) region.open = false;
  });
  const expand = tool("Expand map", "expand", () => setWide(!atlas.classList.contains("wide")));
  function setWide(open) {
    atlas.classList.toggle("wide", open);
    $("panel").inert = open;
    const label = open ? "Restore map" : "Expand map";
    expand.title = label;
    expand.setAttribute("aria-label", label);
    expand.replaceChildren(icon(open ? "shrink" : "expand"));
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if ($("flood-card")) return $("flood-card").remove();
      if (region.open) {
        region.open = false;
        region.querySelector("summary").focus();
        return;
      }
      if (atlas.classList.contains("wide") && !picking) setWide(false);
    }
  });
  const controls = div(
    "toolgroup",
    expand,
    tool("Zoom in", h("b", {}, "+"), () => map.zoom(1)),
    tool("Zoom out", h("b", {}, "−"), () => map.zoom(-1)),
    tool("Fit all locations", "center", () => map.fit()),
  );
  $("controls").replaceChildren(controls);

  function showPoint() {
    const chart = JSON.stringify([point, selected, data.units, data.cases, data.landmarks, data.brief?.at, city?.relief, showFloods]);
    if (chart !== chartKey) {
      map.update(data, point, selected, { relief: city?.relief, floods: city?.floods ?? [], showFloods });
      chartKey = chart;
    }
    document.querySelectorAll("[data-location]").forEach((box) => {
      const text = fetching
        ? "Fetching your location…"
        : point
          ? coord(point)
          : resident && !view
            ? "Your location"
            : "Choose a location";
      mount(box, JSON.stringify([point, fetching]), () => [
        div(
          "where",
          fetching ? h("i", { class: "spinner" }) : icon("pin", 23),
          div(
            "",
            h("strong", {}, text),
            h(
              "small",
              {},
              fetching
                ? "Waiting for device permission"
                : point
                  ? point.accuracy !== undefined
                    ? "Device location · ±" + Math.round(point.accuracy) + " m"
                    : "Selected on map"
                  : resident && !view
                    ? "Check nearby reports or request help."
                    : "Use GPS or select a point on the map",
            ),
          ),
        ),
        div(
          "pair",
          showcase && !window.isSecureContext
            ? button("Sample pin", "center", () => { picking = true; finishPick({ lat: 17.3856, lng: 78.4927 }); }, "soft")
            : button(point ? "Use GPS" : "Use my location", "center", locate, "soft"),
          button("Set pin", "pin", choose, "soft"),
        ),
      ]);
    });
    const n = $("near");
    if (n)
      n.replaceChildren(
        ...(nearby === null
          ? []
          : [
              div(
                "notice" + (nearby ? " caution" : ""),
                icon(nearby ? "warning" : "info", 20),
                showcase ? nearby + (nearby === 1 ? " report" : " reports") + " within 1 km. Simulated locations." : nearby
                  ? "You may be in a flooded area. " + nearby + " open report" + (nearby === 1 ? "" : "s") + " within 1 km" + (nearDemo ? ", including simulated reports." : ".")
                  : "No open reports within 1 km. Stay alert, conditions can change.",
              ),
              nearestShelter(),
            ].filter(Boolean)),
      );
    drawScope();
  }
  function clearPick() {
    picking = false;
    waypoint = null;
    map.select(false);
    atlas.classList.remove("picking");
    $("pinbar").replaceChildren();
  }
  function finishPick(p) {
    if (!picking) return;
    const add = waypoint;
    clearPick();
    if (add) {
      add(p);
      return;
    }
    point = p;
    nearby = null;
    showPoint();
    map.focus(point);
    if (resident) checkNearby();
  }
  function choose(callback, label) {
    if (fetching) return;
    waypoint = typeof callback === "function" ? callback : null;
    picking = true;
    pickBefore = point;
    map.select(true);
    atlas.classList.add("picking");
    $("pinbar").replaceChildren(
      div(
        "pinchoice",
        h("strong", {}, waypoint ? (typeof label === "string" ? label : "Tap to add a route point") : "Tap the map or position the crosshair"),
        div(
          "pair",
          button(
            "Cancel",
            null,
            () => {
              point = pickBefore;
              clearPick();
              showPoint();
            },
            "secondary",
          ),
          button("Use centre", "pin", () => finishPick(map.center()), "primary"),
        ),
      ),
    );
  }
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && picking) clearPick();
  });
  async function checkNearby() {
    if (!point) return;
    const last = point;
    try {
      const result = await api.request("nearby", { lat: point.lat, lng: point.lng });
      if (last === point) {
        nearby = result.count;
        nearDemo = !!result.demo;
        showPoint();
      }
    } catch {
      notify("Nearby reports are unavailable. Check your connection.");
    }
  }
  function locate() {
    if (fetching) return;
    if (!navigator.geolocation) return notify("Location requires HTTPS or localhost. Set a pin instead.");
    clearPick();
    fetching = true;
    showPoint();
    const ticket = ++locateId;
    navigator.geolocation.getCurrentPosition(
      ({ coords: c }) => {
        if (ticket !== locateId) return;
        fetching = false;
        point = { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy };
        nearby = null;
        map.focus(point, 15.6);
        showPoint();
        if (resident) checkNearby();
      },
      () => {
        if (ticket !== locateId) return;
        fetching = false;
        showPoint();
        notify("Location unavailable. Set a pin on the map or allow location in your browser.");
      },
      { enableHighAccuracy: true, timeout: 14000, maximumAge: 0 },
    );
  }
  function nearestShelter() {
    const list = point ? shelters().map((r) => ({ r, d: km(point, r.point) })).sort((a, b) => a.d - b.d) : [];
    if (!list.length || list[0].d > 40) return null;
    const { r, d } = list[0];
    return h("button", { type: "button", class: "shelter", onclick: () => map.fit([point, r.point]) }, model("relief", 44), h("span", {}, h("strong", {}, r.name), h("small", {}, (r.demo && !showcase ? "Simulated relief point, " : "Nearest relief point, ") + far(d))), icon("next", 16));
  }
  /** Asks in plain words before the browser's own question, so people know why. */
  function askLocation() {
    $("ask-location")?.remove();
    const box = h("dialog", { id: "ask-location", class: "ask-location", "aria-labelledby": "ask-title" },
      div("radar", h("i"), h("i"), h("i"), icon("pin", 34)),
      h("h2", { id: "ask-title" }, "Where are you?"),
      p(resident ? "Share your location so a boat can find you and you can see floods near you." : "Share your location to centre the map on you."),
      button("Allow location", "center", () => { box.close(); locate(); }, "primary"),
      button("Not now", null, () => { box.close(); }, "link"));
    box.addEventListener("close", () => box.remove());
    document.body.append(box);
    box.showModal();
  }
  async function firstLocation() {
    if (!resident || !navigator.geolocation || (showcase && !window.isSecureContext)) return;
    const state = await navigator.permissions?.query({ name: "geolocation" }).then((x) => x.state, () => "prompt");
    if (state === "granted") locate();
    else if (state !== "denied") askLocation();
    else notify("Location is blocked in your browser. Set a pin on the map instead.");
  }
  const locationBox = () =>
    div("position", h("div", { "data-location": true }), resident && h("div", { id: "near" }));
  function drawScope() {
    const online =
      resident || !api.token
        ? null
        : div(
            "sync" + (isOffline ? " broken" : ""),
            h("i"),
            isOffline ? "Disconnected · last known" : "Connected",
          );
    const total = data.units
      .filter((u) => u.kind === "boat")
      .reduce((n, u) => n + (u.paused ? 0 : u.capacity), 0);
    const aboard = data.units.filter((u) => u.kind === "boat").reduce((n, u) => n + sum(u.aboard), 0);
    const boats = data.units.filter((u) => u.kind === "boat"),
      onDuty = boats.filter((u) => !u.paused);
    const stats =
      admin && api.token
        ? div(
            "totals",
            online,
            div("", icon("boat", 19), onDuty.length + "/" + boats.length + " boats on duty"),
            div("", icon("people", 19), aboard + "/" + total + " aboard"),
            div(
              "rescue-total",
              icon("rescue", 19),
              active().filter((c) => c.people > c.safe).length + " active",
            ),
            div("", icon("check", 19), data.cases.reduce((n, c) => n + c.safe, 0) + " landed"),
          )
        : online;
    scope.replaceChildren(...(stats ? [stats] : []));
    if (isOffline) $("legend").replaceChildren(div("alert", "Offline · showing last known updates"));
    else
      $("legend").replaceChildren(
        ...(!resident && api.token && data.units.some((u) => u.stops.length || u.trail.length > 1)
          ? [div("key", data.units.some((u) => u.trail.length > 1) && [h("b"), "Recorded track"], h("i"), "Planned stops")]
          : []),
      );
  }
  function login() {
    if (showcase) {
      if (owner) return [title("Hyderabad"), p("City management is available on the private desk.")];
      if (isOffline) return [busy(), button("Try again", "reset", () => refresh(true))];
      const enter = (values) => save("login", { role, ...values }, () => go("", "", admin ? "dashboard" : "crew"));
      if (admin) return [cityDirectory(access, (city, password) => enter({ city, password }))];
      if (!access.boats?.length) return [
        title("Crew list unavailable"),
        p("This server did not return the demo fleet. Restart the updated demo and open its operator page."),
        button("Retry", "reset", () => refresh(true), "primary"),
      ];
      return [crewEntry(access.boats, (name) => enter({ name })),
        button("Refresh crew list", "reset", () => refresh(true), "link")];
    }
    const setup = (admin || owner) && access.setup;
    return [
      hero(),
      title(setup ? "Set up the rescue desk" : owner ? "Cities" : admin ? "City administrator" : "Crew sign-in"),
      p(
        setup
          ? "Choose the administrator passphrase for this installation."
          : owner
            ? "Add cities and choose who runs each desk."
            : admin
            ? "Review requests, send crews and guide people to relief points."
            : "Sign in with the unit name and passphrase from your administrator.",
      ),
      access.configured === false && !setup
        ? div(
            "notice",
            icon("lock"),
            admin || owner
              ? "Configure administrator access on the host first."
              : "The administrator needs to set up this desk first.",
          )
        : form(
            (b) => save("login", { role, ...b, setup: !!setup }, () => go()),
            !admin && !owner && field("Boat or team name", "name", { autocomplete: "username" }),
            admin && access.cities?.length > 1 && select("City", "city", access.cities.map((c) => [c.id, c.name])),
            pass(setup ? "New administrator passphrase" : "Passphrase"),
            submit(setup ? "Create administrator" : "Sign in", "lock"),
          ),
    ];
  }
  function residentHome() {
    return [
      hero(),
      title("Flood assistance"),
      locationBox(),
      voiceOn && h("button", { type: "button", class: "speak", "data-k": "speak", onclick: speak }, h("i", {}, icon("microphone", 27)), h("span", {}, "Speak to report", h("small", {}, "తెలుగు, हिन्दी, English"))),
      div(
        "actions",
        button("Request rescue", "rescue", () => { draft = {}; go("rescue"); }, "sos"),
        button("Report flooding", "water", () => go("flood")),
      ),
      button(
        "My reports" + (data.cases.length ? " (" + data.cases.length + ")" : ""),
        "reports",
        () => go("mine"),
        "link",
      ),
      deskNotice(),
    ];
  }
  function speak() {
    talk(api, {
      demo: showcase, notify, city: () => city?.id,
      where: () => (point && !fetching ? { lat: point.lat, lng: point.lng, ...(point.accuracy ? { accuracy: point.accuracy } : {}) } : null),
      done: async (id) => { await refresh(true); void refreshHeat(); go("mine", id); },
      form: (facts) => { draft = facts; go(facts.danger === "standard" && !facts.people ? "flood" : "rescue"); },
    });
  }
  function deskNotice() {
    return h("small", { class: "disclaimer", "data-desk": true });
  }
  function submitReport() {
    const rescue = view === "rescue";
    return [
      back("Home"),
      title(rescue ? "Request rescue" : "Report flooding"),
      p(
        rescue
          ? "Choose the pickup point and check the pin before sending."
          : "Mark the flooding you observed. Use Request rescue if anyone needs pickup.",
      ),
      locationBox(),
      form(
        (b) => {
          const { lost, ...fields } = b;
          if (fetching || (!point && !lost)) return notify("Choose a location, or tick “I don’t know where I am”.");
          const place = b.place.trim() || (point ? "Pinned location" : "Location not given");
          save("reports", { ...fields, place, ...(point ? { point } : city ? { city: city.id } : {}), people: Number(b.people || 0) }, ({ id }) => {
            go("mine", id);
            notify("Report received by this desk. Check here for updates.");
          });
        },
        h("label", { class: "tick" }, h("input", { type: "checkbox", name: "lost", onchange: (e) => {
          const lost = e.target.checked;
          e.target.form.elements.place.required = !lost;
          e.target.form.querySelector(".lost-note").hidden = !lost;
          if (lost) {
            clearPick();
            locateId++;
            fetching = false;
            point = nearby = null;
            showPoint();
          }
        } }), "I don’t know where I am"),
        h("small", { class: "lost-note", hidden: true }, "Send it anyway. The desk cannot send a crew until it knows where you are, so describe anything you can see. You can add a pin later in My reports."),
        field("Landmark or address", "place", { placeholder: "Building, road or nearest landmark", value: draft.place }),
        rescue && field("People needing rescue", "people", { type: "number", min: 1, max: 999, value: draft.people ?? 1 }),
        select("Urgency", "priority", priorities, draft.danger ?? (rescue ? "urgent" : "standard")),
        select(
          "Observed water depth · optional",
          "depth",
          [
            ["unknown", "Unsure or not visible"],
            ["ankle", "Ankle deep"],
            ["knee", "Knee deep"],
            ["waist", "Waist deep"],
            ["chest", "Chest deep or higher"],
          ],
          draft.depth ?? "unknown",
        ),
        h(
          "label",
          {},
          "What’s happening?",
          h("textarea", {
            name: "details",
            rows: 3,
            maxlength: 480,
            placeholder: "Access, hazards or medical needs",
          }, draft.what),
        ),
        showcase ? h("input", { type: "hidden", name: "phone", value: "" }) : field("Contact number · optional", "phone", {
          type: "tel",
          required: false,
          autocomplete: "tel",
          maxlength: 24,
          pattern: "[+0-9 ()\\-]*",
        }),
        h(
          "small",
          {},
          showcase ? "Practice only. Use a fictional landmark and details. The pin and text go to this desk." : "Your report, precise pin and contact details will be visible to this desk and the assigned crew. Sending does not guarantee dispatch.",
        ),
        deskNotice(),
        submit(rescue ? "Send rescue request" : "Send flood report", "send", rescue ? "sos" : "primary"),
      ),
    ];
  }
  function description(c, staff = false) {
    const stage = c.safe === c.people ? 4 : c.picked > c.safe ? 3 : c.arrived ? 2 : c.assigned ? 1 : 0;
    return div(
      "description" + (c.device && staff ? " phone-request" : ""),
      div("row", staff && reading(c.id) ? level(c, reading(c.id)) : severity(c), h("small", {}, ref(c) + " · " + when(c.created))),
      staff && c.via && viaTag(c.via),
      title(c.place, true),
      c.raisedAt && h("small", {}, reminderTime(c)),
      h("strong", { "aria-live": "polite" }, status(c)),
      !staff && c.people > 0 && (!c.closed || c.safe === c.people) &&
        h("ol", { class: "journey", "aria-label": "Pickup progress" },
          ["Sent", "Assigned", "Arrived", "Aboard", "Landed"].map((label, i) =>
            h("li", { class: i <= stage ? "reached" : "", "aria-current": i === stage ? "step" : null },
              h("i", {}, i <= stage && icon("check", 13)), label))),
      c.depth &&
        c.depth !== "unknown" &&
        p("Reported depth · " + (c.depth === "chest" ? "chest deep or higher" : c.depth + " deep")),
      c.details && h("p", { class: "said" }, c.details),
      staff && !c.via && reading(c.id)?.band && reading(c.id).band !== { urgent: "high", standard: "moderate" }[c.priority] && reading(c.id).band !== c.priority && h("small", {}, "The sender chose “" + cap(c.priority) + "”."),
      c.people > 0 &&
        p(
          (c.atLeast ? "At least " : "") + c.people +
            " requested · " +
            c.assigned +
            " assigned · " +
            (c.picked - c.safe) +
            " aboard · " +
            c.safe +
            " landed",
        ),
      c.closed && p(c.closed),
      !staff && !c.closed && c.crew && div("notice crewline", vessel(64, 58), h("span", {}, h("strong", {}, c.crew + (c.picked > c.safe ? " has you on board" : c.arrived ? " has arrived" : " is coming, " + far(c.crewKm) + " away")), c.relief && h("small", {}, "Taking you to " + c.relief.name), c.crewDemo && h("small", {}, "Simulated boat. In a real emergency call 112."))),
      div(
        "row",
        c.point ? button("Show pin", "pin", () => map.focus(c.point), "link") : h("span", { class: "nowhere" }, icon("nopin", 17), "No location yet"),
        staff && c.phone && h("a", { href: "tel:" + c.phone, class: "link" }, icon("call", 17), c.phone),
      ),
      c.point && h("small", {}, coord(c.point), c.point.accuracy ? " · ±" + Math.round(c.point.accuracy) + " m" : "", c.located === "officer" ? " · Set by the desk" : ""),
    );
  }
  function mine() {
    return [
      back("Home"),
      title("My reports"),
      p("Updates for this browser. A receipt confirms the report was saved."),
      deskNotice(),
      !data.cases.length && empty("No reports yet", "Your requests and flood reports will appear here."),
      ...data.cases.map((c) =>
        div(
          "record",
          description(c),
          !c.closed && c.people > c.picked &&
            (c.raisedAt && Date.now() - c.raisedAt < 300000
              ? h("button", { class: "secondary raised-confirmed", type: "button", disabled: true, role: "status" }, icon("check"), "Alerted again")
              : button("Still unresolved", "update", async (event) => {
                  if (sending) return;
                  const target = event.currentTarget;
                  target.disabled = true;
                  target.textContent = "Alerting desk…";
                  try {
                    await save("cases/" + c.id + "/raise", {}, () => {
                      notify("Alerted again · " + ref(c));
                      reminders?.postMessage("raised");
                    });
                  } finally {
                    if (target.isConnected) {
                      target.disabled = false;
                      target.replaceChildren(icon("update"), "Still unresolved");
                    }
                  }
                }, "secondary")),
          !c.closed && !c.point && button("Add my location", "pin", () => placeCase(c), "primary"),
          !c.closed &&
            !c.picked &&
            !c.assigned &&
            button(
              "Withdraw report",
              "close",
              () => {
                if (confirm("Withdraw this report from the desk?"))
                  save("cases/" + c.id + "/cancel", {}, () => notify("Report withdrawn."));
              },
              "link danger",
            ),
        ),
      ),
    ];
  }
  function placeCase(c) {
    choose((p) => save("cases/" + c.id + "/locate", p, () => {
      notify("Location set for " + ref(c) + ".");
      render(true);
      map.focus(p);
    }), "Tap where " + ref(c) + " is");
  }
  /** A pulse must survive the redraws that happen while it runs, so each one remembers when it began. */
  const lag = (at) => ({ "--lag": Math.min(0, at - Date.now()) + "ms" });
  function ringRow(open = (key, on) => {
    ringFilter = on || key === "total" ? "" : key;
    filter = on ? "open" : "all";
    priorityFilter = query = "";
    render(true);
  }) {
    const counts = ringCounts(data.cases), now = Date.now();
    return h("div", { class: "rings", role: "group", "aria-label": "Reports by approval and location" },
      Object.entries(rings).map(([key, { label, symbol, hint }]) => {
        const n = counts[key], share = counts.total ? Math.round((100 * n) / counts.total) : 0;
        let s = ringSeen.get(key);
        if (!s || s.n !== n || s.share !== share) ringSeen.set(key, (s = { n, share, from: s?.share ?? share, delta: s ? n - s.n : 0, at: now }));
        const up = s.delta > 0 && now - s.at < MOTION;
        const on = !onDashboard() && ringFilter === key;
        return h("button", { type: "button", class: "ring ring-" + key + (up ? " up" : ""), title: hint, "data-k": "ring-" + key,
          style: { ...lag(s.at), "--from": 100 - s.from, "--to": 100 - share },
          "aria-pressed": String(on), "aria-label": label + ", " + n + (n === 1 ? " report. " : " reports. ") + hint,
          onclick: () => open(key, on) },
          h("span", { class: "dial" },
            svg("svg", { viewBox: "0 0 60 60", "aria-hidden": "true" },
              svg("circle", { class: "track", cx: 30, cy: 30, r: 26.5 }),
              svg("circle", { class: "arc", cx: 30, cy: 30, r: 26.5, pathLength: 100 })),
            icon(symbol, 14), h("strong", {}, n), up && h("em", { "aria-hidden": "true" }, "+" + s.delta)),
          h("span", {}, label));
      }));
  }
  function gemini(list) {
    const b = data.brief;
    const on = b.gemini.on && !b.gemini.down;
    const send = (x) => ({ action: "assign", caseId: x.caseId, updated: report(x.caseId).updated, seats: x.seats, first: false, ...(x.reliefId ? { reliefId: x.reliefId } : {}) });
    const all = async () => {
      sendingAll = true;
      render(true);
      let done = 0;
      for (const x of list) {
        try {
          await api.request("units/" + x.unitId + "/action", send(x));
          done++;
        } catch {} // the plan moved on; the next refresh shows why
      }
      sendingAll = false;
      await refresh(true);
      notify(done + (done === 1 ? " crew is" : " crews are") + " on the way.");
    };
    return h("section", { class: "gemini", "aria-label": "Suggested next moves" },
      div("row", h("h2", {}, icon("chip", 20), on ? "Gemini suggests" : "Suggested next"), h("small", { class: "ai-state" + (on ? " live" : "") }, on ? "Live" : b.gemini.down ? "Gemini is busy, using rules" : "Rules, no Gemini key")),
      !list.length && p(active().some((c) => !c.device && need(c) > 0) ? "No suggested crew right now." : "No additional assignments suggested."),
      ...list.slice(0, 3).map((x) => {
        const c = report(x.caseId), u = unit(x.unitId), to = landmark(x.reliefId);
        return div("move", div("move-top", u.kind === "boat" ? vessel(62, 66) : model("team", 50), h("button", { type: "button", class: "move-title", onclick: () => go("case", c.id) }, h("strong", {}, u.name + " to " + c.place), h("small", {}, x.seats + (x.seats === 1 ? " person, " : " people, ") + far(x.km) + (to ? ", then " + to.name : "")))),
          p(x.reason), button("Send " + u.name, "send", () => save("units/" + u.id + "/action", send(x), () => { notify(u.name + " is on the way."); map.fit([u.point, c.point]); }), "primary"));
      }),
      list.length > 1 && button(sendingAll ? "Sending…" : "Send all " + list.length, "check", all, "soft"),
      ...b.checks.filter((x) => report(x.caseId)).slice(0, 2).map((x) => h("button", { type: "button", class: "checkline", onclick: () => go("case", x.caseId) }, icon("ask", 20), h("span", {}, h("strong", {}, "Check first"), h("small", {}, x.question)), icon("next", 16))));
  }
  function bandRow(counts, pressed, pick) {
    return h("div", { class: "urgency-grid", role: "group", "aria-label": pressed === null ? "Open reports by priority or recency" : "Filter by priority or recency" },
      Object.entries(reportFilters).map(([key, { label, symbol, hint }]) =>
        h("button", { type: "button", class: "band-" + key, title: hint, "data-k": "band-" + key,
          "aria-pressed": pressed === null ? null : String(pressed === key), onclick: () => pick(key) },
          div("", icon(symbol, 20), h("strong", {}, counts[key])), h("span", {}, label))));
  }
  function noteArrivals() {
    const first = !arrivals;
    arrivals ??= new Map();
    for (const c of data.cases) if (!arrivals.has(c.id)) arrivals.set(c.id, first ? 0 : Date.now());
  }
  const onDashboard = () => admin && !!api.token && !view && tab === "dashboard";
  /** The numbers and the most urgent cards. Each one opens the matching list in Emergencies. */
  function dashboard() {
    const { counts, rows, recent } = emergencies(data, "open", "critical");
    const list = (scope, band = "", ring = "") => {
      filter = scope;
      priorityFilter = band;
      ringFilter = ring;
      query = "";
      go("", "", "requests");
    };
    noteArrivals();
    return [
      div("dash-numbers",
        ringRow((key) => list("all", "", key === "total" ? "" : key)),
        bandRow({ ...counts, recent }, null, (key) => list("open", key))),
      div("queue-head", title("Top critical"), rows.length > 0 && button("Search critical reports", "search", () => list("open", "critical"), "link")),
      rows.length ? div("emergency-list", rows.slice(0, 6).map(emergencyRow)) : empty("No critical reports open", "Other reports are under Emergencies.", "check"),
    ];
  }
  function requests() {
    const initial = emergencies(data, filter, priorityFilter, query, ringFilter);
    const { counts, open, total, devices } = initial;
    const scopes = [
      ["open", "Open", open],
      ...(showcase ? [["devices", "Phone", devices]] : []),
      ["closed", "Closed", total - open],
      ["all", "All", total],
    ];
    const listing = div("emergency-list");
    const results = h("small", { role: "status", class: "result-count" });
    const clear = button("", "close", () => { search.value = ""; search.focus(); update(); }, "clear-search");
    clear.setAttribute("aria-label", "Clear search");
    const search = h("input", { type: "search", value: query, autocomplete: "off", maxlength: 140,
      "data-k": "search", "aria-label": "Search emergencies",
      placeholder: "Search place, message, crew or ID", oninput: update });
    const reset = () => { query = priorityFilter = ringFilter = ""; filter = "open"; render(true); };
    const summary = data.brief;
    const suggestions = summary?.suggestions.filter((x) => report(x.caseId) && !report(x.caseId).device &&
      unit(x.unitId) && need(report(x.caseId)) >= x.seats) ?? [];
    const moves = summary && filter === "open" && h("details", {
      class: "suggestions", open: showMoves,
      ontoggle: (e) => { if (e.target.isConnected) showMoves = e.target.open; },
    }, h("summary", {}, icon("chip", 18),
      h("strong", {}, "Dispatch suggestions" + (suggestions.length ? " (" + suggestions.length + ")" : "")),
      h("small", {}, summary.gemini.on && !summary.gemini.down ? "Gemini" : "Rules"), icon("down", 16)), gemini(suggestions));

    function update() {
      query = search.value;
      show(emergencies(data, filter, priorityFilter, query, ringFilter).rows);
    }
    function show(rows) {
      clear.hidden = !query;
      const narrowed = !!(query.trim() || priorityFilter || ringFilter);
      if (moves) moves.hidden = narrowed;
      results.hidden = !narrowed;
      results.textContent = rows.length + (rows.length === 1 ? " match" : " matches") +
        (ringFilter ? " · " + rings[ringFilter].label : "") + (priorityFilter ? " · " + reportFilters[priorityFilter].label : "");
      const waitingForPhone = !narrowed && filter === "devices";
      listing.replaceChildren(...(rows.length ? rows.map(emergencyRow) : [
        empty(waitingForPhone ? "No phone reports yet" : narrowed ? "No matches" : "No reports here",
          waitingForPhone ? "Connect a resident phone to send a practice request." :
          narrowed ? "Try another place, crew or report ID." : "New reports appear under Open.", "search"),
        (narrowed || filter !== "open") && button("Reset filters", "reset", reset, "soft"),
      ].filter(Boolean)));
      map.highlight(narrowed || filter === "devices" || filter === "closed" ? rows.map((c) => c.id) : null);
    }
    noteArrivals();
    show(initial.rows);
    return [
      div("queue-head", title("Emergencies"), data.demo?.on && data.demo.left > 0 &&
        button("Next report now", "add", nextReport, "link")),
      ringRow(),
      h("div", { class: "queue-scopes", role: "group", "aria-label": "Report status" },
        scopes.map(([k, t, n]) => h("button", { type: "button", "data-k": "scope-" + k,
          "aria-pressed": String(filter === k), onclick: () => { filter = k; priorityFilter = ringFilter = ""; render(true); } },
          t, h("span", {}, n)))),
      bandRow({ ...counts, recent: initial.recent }, priorityFilter, (key) => { priorityFilter = priorityFilter === key ? "" : key; render(true); }),
      div("queue-search", icon("search", 20), search, clear),
      results, moves, listing,
    ];
  }
  const nextReport = () => save("demo", { action: "next" }, () => { void refreshHeat(); });
  function emergencyRow(c) {
    const r = reading(c.id);
    const fresh = Date.now() - (arrivals?.get(c.id) ?? 0) < MOTION;
    const summary = c.closed ? status(c)
      : c.assigned ? (c.arrived ? "At pickup" : c.enRoute ? "En route" : "Assigned") +
        " · " + c.assigned + " reserved" + (need(c) > 0 ? " · " + need(c) + " waiting" : "")
      : r?.same ? "Possible repeat · " + (report(r.same)?.place ?? "review")
      : !c.people ? "Flood report" : need(c) > 0 ? need(c) + " waiting"
      : c.picked > c.safe ? c.picked - c.safe + " aboard"
      : "Landed";
    return h("button", { type: "button", class: "emergency-row band-" + urgency(c, r) + (fresh ? " arriving" : ""), style: fresh ? lag(arrivals.get(c.id)) : {},
      "data-k": "report-" + c.id, onclick: () => go("case", c.id, "requests") },
      div("row", h("span", { class: "tags" }, severity(c, r), c.via ? viaTag(c.via) : c.device ? pill("Phone", "ok") : c.demo && !showcase && pill("Simulated", "demo"),
        c.raisedAt && pill("Raised again", "again"), ...proofTags(c, r), Date.now() - (updated.get(c.id) ?? 0) < 300_000 && pill("Updated", "ok")), h("small", {}, age(c.raisedAt ?? c.created))),
      h("strong", {}, c.place),
      c.raisedAt && h("small", { class: "reminder-time" }, reminderTime(c),
        r?.reliability != null && r.reliability > r.proof && " · Reliability +" + (r.reliability - r.proof)),
      div("queue-meta", icon(c.closed ? "check" : c.people ? "people" : "water", 16), summary, h("small", {}, ref(c)), icon("next", 15)),
      r && r.reports > 1 && !r.same && h("small", { class: "count" }, icon("people", 15), r.sources === 1 ? r.reports + " copies of 1 message" : r.sources + " independent reporters"),
      r && !r.same && r.flags[0] && h("small", { class: "flag" }, icon("contradiction", 16), r.flags[0]));
  }
  function level(c, r) {
    return h("span", { class: "tags" }, severity(c, r), ...proofTags(c, r));
  }
  function proofTags(c, r) {
    return [c.approved ? pill("Verified", "verified") : r?.tier === "weak" && pill("Weak evidence", "unsure"), !c.point && pill("No location", "lost")];
  }
  function analysis(c) {
    const r = reading(c.id);
    if (!r || c.closed) return null;
    const join = (id) => save("cases/" + c.id + "/join", { into: id }, () => { notify("Joined. One rescue, more proof."); go("case", id); });
    const twins = [...new Set([r.same, ...r.maybe].filter((id) => id && report(id) && report(id).device === c.device && !report(id).closed))];
    const event = c.event && c.point && !c.located && city?.floods.find((f) => f.id === c.event);
    return h("section", { class: "analysis" },
      div("row", h("h2", {}, icon("chip", 19), SOURCE[r.source] === "Gemini" ? "Gemini read this" : "Desk check"), level(c, r)),
      SOURCE[r.source] === "Gemini" && r.language !== "English" && div("translated", h("small", {}, "From " + r.language), p(r.summary)),
      ...r.flags.map((f) => div("flag", icon("contradiction", 17), f)),
      div("proof", h("strong", {}, r.reliability ?? r.proof), h("span", {}, "of 100 reliability"), h("i", { style: { "--v": (r.reliability ?? r.proof) / 100 } })),
      c.raisedAt && c.people > c.picked && h("small", {}, "Evidence " + r.proof + " · Resident follow-up +" + ((r.reliability ?? r.proof) - r.proof) + " · Urgency " + r.urgency + "/100"),
      h("ul", { class: "factors" }, r.factors.map((f) => h("li", { class: f.points ? "" : "off" }, icon(f.points ? "check" : "close", 13), PROOF[f.key]?.[1] ?? f.label))),
      r.reports > 1 && p(r.sources === 1 ? r.reports + " copies of one message. They count once." : r.reports + " reports from " + r.sources + " separate people."),
      ...twins.map((id) => div("twin", h("span", {}, h("small", {}, r.same === id ? "Same rescue as" : "Very close to"), h("strong", {}, report(id).place)), button("Join them", "merge", () => join(id), "soft"))),
      event && h("small", { class: "basis" }, "Simulated report based on the flood of " + new Date(event.date).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) + " here. ", h("a", { href: event.source, target: "_blank", rel: "noopener" }, "Source")));
  }
  const reliefChoices = (from) =>
    shelters()
      .map((r) => ({ r, d: km(r.point, from) }))
      .sort((a, b) => a.d - b.d)
      .map(({ r, d }) => [r.id, r.name + ", " + far(d) + (r.capacity ? ", " + Math.max(0, r.capacity - (r.sheltered ?? 0)) + " places" : "")]);
  function caseView(c) {
    if (!c) return [back(), p("Report is no longer available.")];
    const options = data.units
      .filter((u) => !u.paused && free(u) > 0 && !u.stops.some((s) => s.caseId === c.id))
      .sort((a, b) => (c.point ? km(a.point, c.point) - km(b.point, c.point) : 0));
    const crews = data.units.filter((u) => [...u.stops, ...u.aboard].some((s) => s.caseId === c.id));
    const assign = c.point && form(
      (b, f) => {
        const u = unit(b.unit);
        if (u)
          save(
            "units/" + u.id + "/action",
            { action: "assign", caseId: c.id, updated: c.updated, seats: Number(b.seats), first: b.first === "on", ...(b.reliefId ? { reliefId: b.reliefId } : {}) },
            () => {
              go("unit", u.id, "fleet");
              notify("Assigned to " + u.name);
            },
          );
      },
      select(
        "Boat or team",
        "unit",
        options.map((u) => [u.id, u.name + (showcase && u.kind === "boat" ? (u.operator ? " (manual)" : " (auto)") : "") + ", " + free(u) + " free, " + far(km(u.point, c.point))]),
      ),
      shelters().length > 0 && select("Take them to", "reliefId", reliefChoices(c.point)),
      field("Seats to reserve", "seats", {
        type: "number",
        min: 1,
        max: Math.min(need(c), options[0] ? free(options[0]) : 0),
        value: Math.min(need(c), options[0] ? free(options[0]) : 0),
      }),
      h("label", { class: "tick" }, h("input", { type: "checkbox", name: "first" }), "Make this the next stop"),
      submit("Assign crew", "send"),
    );
    if (assign) assign.elements.unit.onchange = () => {
      const seats = assign.elements.seats;
      seats.value = seats.max = Math.min(need(c), free(unit(assign.elements.unit.value)));
    };
    if (c.device && assign) assign.className = "phone-assign";
    const approve = (approved) => save("cases/" + c.id + "/approve", { approved, updated: c.updated }, () => {
      notify(approved ? "Approved. This report now counts as verified." : "Approval removed.");
      render(true);
    });
    return [
      back("Emergencies"),
      description(c, true),
      !c.closed && (c.approved
        ? div("notice approved", icon("check", 20), h("span", {}, "Verified by the administrator."), !c.assigned && !c.picked && button("Undo", null, () => approve(false), "link"))
        : button("Approve as verified", "check", () => approve(true), "approve")),
      !c.closed && !c.point && div("notice caution needs-pin", icon("nopin", 22), div("", h("strong", {}, "This report has no location"),
        h("p", {}, "Ask: “" + (reading(c.id)?.ask ?? "Please share your area and the nearest landmark.") + "”"),
        button("Set pin on the map", "pin", () => placeCase(c), "primary"))),
      !c.device && analysis(c),
      ...crews.map((u) => button("View " + u.name, "boat", () => go("unit", u.id, "fleet"), "soft")),
      !c.closed && c.point &&
        need(c) > 0 && [
          title(need(c) + " awaiting assignment", true),
          options.length
            ? assign
            : div(
                "notice",
                "No unreserved capacity.",
                button("Manage fleet", null, () => go("", "", "fleet"), "link"),
              ),
        ],
      !c.closed &&
        form(
          (b) =>
            save(
              "cases/" + c.id + "/review",
              { priority: b.priority, updated: c.updated, ...(b.close ? { close: b.close } : {}) },
              () => {
                notify(b.close ? "Case closed." : "Review saved.");
                go();
              },
            ),
          title("Review report", true),
          select("Priority", "priority", priorities, c.priority),
          field("Close only with a reason", "close", {
            required: false,
            maxlength: 200,
            placeholder: "Leave blank to keep open",
          }),
          submit("Save review", "check", "secondary"),
        ),
      c.device && analysis(c),
    ];
  }
  function register(place) {
    return [
      back(place ? "Places" : "Fleet"),
      title(place ? "Add a place" : "Register a crew"),
      form(
        (b) => {
          if (!point || fetching) return notify("Choose a location first.");
          const { lat, lng } = point;
          save(
            place ? "landmarks" : "units",
            place ? { name: b.name, kind: b.kind, point: { lat, lng }, ...(b.kind === "relief" && b.capacity ? { capacity: Number(b.capacity) } : {}) } : { ...b, point: { lat, lng }, capacity: Number(b.capacity) },
            () => {
              const id = data.units.find((u) => u.name === b.name.trim())?.id;
              notify(place ? "Place added." : "Crew registered.");
              go(place ? "" : "unit", id);
            },
          );
        },
        select(
          "Type",
          "kind",
          place
            ? [
                ["relief", "Relief point"],
                ["office", "Head office"],
                ["landmark", "Landmark"],
              ]
            : [
                ["boat", "Rescue boat"],
                ["team", "Ground team"],
              ],
        ),
        field(place ? "Place name" : "Unit name", "name", {
          placeholder: place ? "Office or landmark" : "Name used by the operator",
        }),
        place && field("People it can hold, for relief points", "capacity", { type: "number", min: 1, max: 20000, required: false }),
        !place &&
          field("Passenger capacity", "capacity", {
            type: "number",
            min: 1,
            max: 100,
            placeholder: "Seats excluding crew",
          }),
        title(place ? "Map position" : "Current position", true),
        locationBox(),
        !place && pass("Operator passphrase"),
        !place && h("small", {}, "Give this unit name and passphrase to its crew privately."),
        submit(place ? "Save place" : "Register crew"),
      ),
    ];
  }
  function fleet() {
    const boats = data.units.filter((u) => u.kind === "boat");
    return [
      title("Fleet & teams"),
      p(boats.length + " boats · " + (data.units.length - boats.length) + " ground teams"),
      !showcase && button("Register a crew", "add", () => go("register"), "primary"),
      !data.units.length && [
        hero(),
        empty("No crews registered", "Add a boat or ground team at its current location.", "boat"),
      ],
      ...data.units.map((u) =>
        h(
          "button",
          { class: "record fleetrow", onclick: () => go("unit", u.id) },
          u.kind === "boat" ? vessel(52, 79) : model("team", 57),
          div(
            "",
            h("strong", {}, u.name + (u.operator ? " · Phone operator" : u.demo && !showcase ? " · Simulated" : "")),
            p(u.paused ? "Off duty" : sum(u.aboard) + "/" + u.capacity + " aboard · " + free(u) + " free"),
            h("small", {}, u.stops.length ? (u.arrived ? "At pickup · " : u.stops[0].departed ? "En route · " : "Assigned · ") + (report(u.stops[0].caseId)?.place ?? "") : u.aboard.length ? "Heading to " + (landmark(u.reliefId)?.name ?? "a relief point") : "Ready"),
          ),
          icon("next", 18),
        ),
      ),
    ];
  }
  function gps(u) {
    if (watch !== null) {
      stopGps();
      render(true);
      return;
    }
    if (!navigator.geolocation) return notify("GPS needs HTTPS or localhost. Set the position manually.");
    let inFlight = false;
    lastGps = 0;
    watch = navigator.geolocation.watchPosition(
      async ({ coords: c }) => {
        if (watch === null || inFlight || Date.now() - lastGps < 4500) return;
        inFlight = true;
        try {
          await api.request("units/" + u.id + "/action", {
            action: "position",
            source: "gps",
            point: { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy },
          });
          lastGps = Date.now();
          await refresh();
        } catch (e) {
          notify(e.message);
          if (e.status === 401) {
            stopGps();
            await refresh();
          }
        } finally {
          inFlight = false;
        }
      },
      () => {
        stopGps();
        render(true);
        notify("GPS unavailable. Set your position manually.");
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 25000 },
    );
    render(true);
  }
  function crew(u) {
    if (!u) return [back(), p("Crew unavailable.")];
    const place = (s) => report(s.caseId);
    const act = (action, info = {}, message = "") =>
      save("units/" + u.id + "/action", { action, ...info }, () => {
        if (message) notify(message);
        render(true);
      });
    const count = sum(u.aboard),
      booked = sum(u.stops);
    const adjust = (label, action, s) =>
      form(
        (b) =>
          act(action, {
            caseId: s.caseId,
            people: Number(b.people),
            ...(action === "land" ? { safe: place(s).safe } : { picked: place(s).picked }),
          }),
        div(
          "pair",
          field("People", "people", { type: "number", min: 1, max: s.seats, value: s.seats }),
          submit(label),
        ),
      );
    const positionControls = () => [
      div(
        "row",
        button("Show position", "pin", () => map.focus(unit(u.id).point), "link"),
        h("small", { id: "fix-time" }),
      ),
      h("small", { id: "fix-coordinates" }),
      div(
        "pair",
        !admin && (!showcase || window.isSecureContext) &&
          button(
            watch === null ? "Share GPS" : "Stop sharing",
            "center",
            () => gps(u),
            watch === null ? "soft" : "primary",
          ),
        button("Set position", "pin", () => go("move", u.id), "soft"),
      ),
      !admin &&
        h(
          "small",
          {},
          showcase && !window.isSecureContext ? "Use Set position to place the boat. GPS needs HTTPS." : watch !== null
            ? "Sharing while this page is open. Stop sharing to end tracking."
            : "Share GPS to send your current position to the rescue desk.",
        ),
      (u.stops.length > 0 || count > 0) && shelters().length > 0 && h("label", { class: "relief-pick" }, "Take people to", (() => {
        const pick = h("select", { onchange: (e) => act("relief", { reliefId: e.target.value }, "Relief point updated.") }, reliefChoices(u.point).map(([v, l]) => h("option", { value: v, selected: v === u.reliefId }, l)));
        return pick;
      })()),
    ];
    return [
      admin && back("Fleet"),
      div(
        "row",
        title(u.name),
        pill(
          u.paused ? "Off duty" : u.arrived ? "At pickup" : u.stops[0]?.departed ? "En route" : u.stops.length ? "Assigned" : count ? "To relief point" : "On duty",
          u.paused ? "" : "ok",
        ),
      ),
      div(
        "manifest",
        u.kind === "boat" ? vessel(54, 125) : model("team", 75),
        div(
          "",
          title(count + " / " + u.capacity + " aboard", true),
          div(
            "meter",
            h("i", { style: { width: (100 * count) / u.capacity + "%" } }),
            h("i", { style: { width: (100 * booked) / u.capacity + "%" } }),
          ),
          p(booked + " reserved · " + free(u) + " free"),
        ),
      ),
      admin && positionControls(),
      (admin || !count || u.stops.length > 0) && title("Pickup route", true),
      !u.stops.length && !count && p("No stops assigned."),
      ...u.stops.map((s, i) => {
        const c = place(s);
        const via = s.via || [];
        const route = (points) =>
          act("route", { caseId: c.id, updated: c.updated, via: points }, "Route updated.");
        const link = pickupLink(u.kind, c.point, via);
        return h("div", { class: "record stop-record", id: "pickup-" + c.id },
          div("row", h("strong", {}, (i === 0 ? "Next · " : i + 1 + " · ") + c.place), severity(c)),
          p(s.seats + " reserved · " + ref(c)),
          c.details && p(c.details),
          h("small", {}, coord(c.point)),
          div(
            "row",
            button("Show pickup", "pin", () => map.focus(c.point), "link"),
            c.phone && h("a", { class: "link", href: "tel:" + c.phone }, icon("call", 18), c.phone),
          ),
          !admin && i === 0 && !u.arrived && div("pickup-tools",
            !s.departed && button("Mark en route", "next", () => act("depart", { caseId: c.id }, "Departure confirmed."), "primary"),
            link ? h("a", { href: link.href, target: "_blank", rel: "noopener noreferrer", class: "soft" },
              icon("pin", 18), link.label) : p("Ask the desk to confirm the pickup pin."),
            link && h("small", {}, "Google Maps opens separately. Check flood conditions with the desk before proceeding.")),
          ...via.map((pt, j) =>
            div(
              "row",
              button("Point " + (j + 1) + " · " + coord(pt), "pin", () => map.focus(pt), "link"),
              admin && button("Delete", null, () => route(via.filter((_, k) => k !== j)), "link danger"),
            ),
          ),
          admin &&
            via.length < 12 &&
            !(i === 0 && u.arrived) &&
            button("Add route point", "add", () => choose((pt) => route([...via, pt])), "soft"),
          i === 0 &&
            via.length > 0 &&
            button(
              "Passed point 1",
              "check",
              () => act("passed", { caseId: c.id, updated: c.updated }),
              "soft",
            ),
          i === 0 && !(admin && u.operator) &&
            (u.arrived
              ? adjust("Board", "pickup", s)
              : button("Confirm arrival", "check", () => act("arrive", { caseId: c.id }), "primary")),
          admin &&
            div(
              "row",
              i > 0 && button("Make next", "next", () => act("next", { caseId: c.id }), "link"),
              button(
                "Remove stop",
                "close",
                () => {
                  if (confirm("Release these reserved seats and return the remaining people to the queue?"))
                    act("remove", { caseId: c.id });
                },
                "link danger",
              ),
            ),
        );
      }),
      u.stops.length > 0 &&
        h("small", {}, "Dashed lines show stop order only. They do not indicate a navigable waterway."),
      u.aboard.length > 0 && title("On board", true),
      ...u.aboard.map((s) =>
        div(
          "record",
          h("strong", {}, s.seats + " from " + place(s).place),
          p(landmark(u.reliefId) ? "Confirm once they are at " + landmark(u.reliefId).name + "." : "Confirm only after landing passengers."),
          landmark(u.reliefId) && button("Show relief point", "house", () => map.focus(landmark(u.reliefId).point), "link"),
          !(admin && u.operator) && adjust("Landed", "land", s),
        ),
      ),
      !admin && positionControls(),
      admin &&
        free(u) > 0 &&
        !u.paused &&
        button("Assign another pickup", "add", () => {
          query = priorityFilter = ringFilter = "";
          filter = "open";
          go("", "", "requests");
        }, "primary"),
      !u.stops.length &&
        !count &&
        button(u.paused ? "Return to duty" : "Go off duty", "clock", () =>
          act("status", { paused: !u.paused }),
        ),
    ];
  }
  function relief() {
    const list = [...data.landmarks].sort((a, b) => (a.kind === "relief" ? 0 : 1) - (b.kind === "relief" ? 0 : 1));
    return [
      title("Relief points"),
      p("Where crews take people. Offices and landmarks are listed below."),
      !showcase && button("Add a place", "add", () => go("place"), "primary"),
      ...list.map((l) =>
        div("record" + (l.id === selected ? " on" : ""),
          div("row", h("span", { class: "placename" }, model(l.kind, 42), h("strong", {}, l.name)), l.demo && !showcase && pill("Simulated", "demo")),
          l.capacity && div("room", div("meter", h("i", { style: { width: Math.min(100, (100 * (l.sheltered ?? 0)) / l.capacity) + "%" } })), h("small", {}, (l.sheltered ?? 0) + " of " + l.capacity + " places used")),
          l.note && h("small", {}, l.note),
          div("row", button("Show on map", "pin", () => map.focus(l.point), "link"), !showcase && button("Remove", "close", () => { if (confirm("Remove " + l.name + "?")) save("landmarks/" + l.id + "/remove", {}, () => notify("Place removed.")); }, "link danger")))),
    ];
  }
  function demoPage() {
    const d = data.demo;
    if (!d) return [back(), p("The scenario is set up for Hyderabad.")];
    const run = (action, then) => save("demo", { action }, async () => { await refreshCity(); void refreshHeat(); then?.(); });
    return [
      back("Emergencies"),
      title("Scenario"),
      p("Plays simulated reports based on real Hyderabad floods. A new one arrives every 25 seconds to 2 minutes. Boats follow your orders."),
      d.on
        ? div("notice", icon("info", 20), d.left ? "Running. " + d.left + " reports still to come." : "Every report has arrived.")
        : null,
      d.on ? button("Pause", "pause", () => run("stop", () => notify("Scenario paused.")), "soft") : button(d.started ? "Resume" : "Start the scenario", "play", () => run("start", () => { go("", "", "requests"); map.fit(); notify("The scenario is running."); }), "primary"),
      d.on && d.left > 0 && button("Next report now", "add", nextReport, "soft"),
      (d.started || data.cases.some((c) => c.device)) && button("Clear scenario data", "reset", () => { if (confirm(showcase ? "Clear the scenario, including phone reports and assignments? Connected crews will stay signed in." : "Remove every simulated report, boat and place? Real records stay.")) run("clear", () => { map.home(); notify("Scenario cleared."); }); }, "link danger"),
      title("Floods it is based on", true),
      ...(city?.floods ?? []).map((f) => h("button", { type: "button", class: "record summary", onclick: () => { showFloods = true; refreshHeat.render(); showFlood(f.id); } }, h("strong", {}, f.name), h("small", {}, new Date(f.date).toLocaleDateString("en-IN", { month: "long", year: "numeric" })))),
    ];
  }
  function cityPages() {
    if (view === "city")
      return [
        back("Cities"),
        title("Add a city"),
        form(
          (b) => {
            if (!point || fetching) return notify("Set the city centre on the map first.");
            save("cities", { name: b.name, state: b.state, password: b.password, center: { lat: point.lat, lng: point.lng } }, () => { notify(b.name + " is ready."); go(); });
          },
          field("City", "name", {}),
          field("State", "state", {}),
          title("City centre", true),
          locationBox(),
          pass("Passphrase for its administrator"),
          submit("Add city"),
        ),
      ];
    if (view === "access")
      return [
        back("Cities"),
        title("New passphrase"),
        p("This signs the current administrator out."),
        form((b) => save("cities/" + selected + "/access", { password: b.password }, () => { notify("Passphrase changed."); go(); }), pass("New passphrase"), submit("Save")),
      ];
    return [
      title("Cities"),
      button("Add a city", "add", () => go("city"), "primary"),
      ...(data.cities ?? []).map((c) =>
        div("record", div("row", h("strong", {}, c.name), h("small", {}, c.state)),
          div("cityfacts", h("span", {}, icon("rescue", 17), c.open + " open"), h("span", {}, icon("boat", 20), c.units + " crews"), h("span", {}, icon("house", 17), c.relief + " relief points"), h("span", {}, icon("check", 16), c.safe + " safe")),
          div("row", button("Show on map", "pin", () => map.focus(c.center, 11.5), "link"), button(c.access ? "Change passphrase" : "Set a separate passphrase", "lock", () => go("access", c.id), "link"), h("a", { class: "link", href: "/admin" }, "Open desk")))),
    ];
  }
  function adminPages() {
    if (view === "case") return caseView(report(selected));
    if (view === "unit") return crew(unit(selected));
    if (view === "register" || view === "place") return register(view === "place");
    if (view === "demo") return demoPage();
    if (tab === "dashboard") return dashboard();
    if (tab === "requests") return requests();
    if (tab === "messages")
      return messagesPage({
        list: data.messages ?? [], links, only: onlyWaiting, age,
        setOnly: (k) => { onlyWaiting = k; render(true); },
        connect: () => connectDialog(api, notify),
        openCase: (id) => go("case", id, "requests"),
        hide: (m) => save("messages/" + m.id, { point: null }, () => notify("Set aside.")),
        place: (m) => choose((at) => save("messages/" + m.id, { point: { lat: at.lat, lng: at.lng } }, () => notify("On the map."))),
      });
    if (tab === "fleet") return fleet();
    if (tab === "places") return relief();
    return [
      title("Activity"),
      p("The latest 200 desk and crew actions."),
      !data.events.length && empty("No activity yet", "Actions will appear here."),
      ...data.events.map((e) =>
        div("event", h("strong", {}, e.text), h("small", {}, e.by + " · " + when(e.at))),
      ),
    ];
  }
  function build() {
    if (checking) return [busy()];
    if (resident) return view === "mine" ? mine() : view ? submitReport() : residentHome();
    if (!api.token) return login();
    if (owner) return cityPages();
    if (view === "move")
      return [
        back("Crew", () => go("unit", selected)),
        title("Set position"),
        locationBox(),
        button(
          "Update position",
          "check",
          () => {
            if (!point || fetching) return notify("Choose the current position first.");
            save(
              "units/" + selected + "/action",
              { action: "position", point, source: point.accuracy === undefined ? "manual" : "gps" },
              () => go("unit", selected),
            );
          },
          "primary",
        ),
      ];
    return admin ? adminPages() : crew(data.units[0]);
  }
  function render(force = false) {
    const logged = !!api.token && !resident;
    const queue = logged && admin && !view && tab === "requests";
    const home = onDashboard();
    document.body.classList.toggle("desk", logged && admin);
    document.body.classList.toggle("dash", home);
    $("panel").classList.toggle("queue", queue || home);
    if (!queue) map.highlight(null);
    const gate = showcase && !logged && !resident && !owner;
    document.body.classList.toggle("entry", gate);
    atlas.inert = gate;
    if (showcase && admin) $("workspace").textContent = logged ? "Hyderabad control room" : "Administrator";
    mount($("account"), JSON.stringify([logged, data.demo?.on, !!data.demo, data.operatorOnline]), () =>
      logged
        ? [showcase && admin && h("button", { type: "button", class: "connect soft", "aria-label": "Connect phones", onclick: () => pairDevices(api, notify) },
              icon("app", 19), h("span", {}, "Connect phones"), data.operatorOnline && h("i", { title: "Operator connected" })),
           data.demo && !(showcase && data.demo.on) ? h("button", { type: "button", class: "demo-button " + (data.demo.on ? "demo-on" : "soft"), "aria-label": data.demo.on ? "Scenario is running. Open scenario controls" : "Open scenario controls", onclick: () => go("demo") }, icon("plan", 18), h("span", {}, data.demo.on ? "Scenario on" : "Scenario")) : null,
           h("button", { type: "button", class: "link signout", "aria-label": "Sign out", onclick: logout }, icon("lock", 18), h("span", {}, "Sign out"))]
        : showcase ? [pill("Hyderabad", "demo"), resident && emergency()] : emergency(),
    );
    const waiting = data.cases.filter((c) => c.device && !c.closed && (c.people ? need(c) > 0 : !c.reviewed)).sort((a, b) => b.created - a.created);
    const newest = waiting[0];
    mount($("inbox"), JSON.stringify([admin && logged, selected, newest?.id, waiting.length, data.operatorOnline]), () =>
      admin && logged && newest && newest.id !== selected ?
        h("button", { class: "arrived", type: "button", onclick: () => go("case", newest.id, "requests") },
          icon("app"), div("", h("small", {}, waiting.length + (waiting.length === 1 ? " phone report" : " phone reports") + " · " + (data.operatorOnline ? "Operator online" : "No operator online")), h("strong", {}, newest.place)), icon("next", 16)) : []);
    const tabs = [
      ["dashboard", "Dashboard", "layers"],
      ["requests", "Emergencies", "siren"],
      ["messages", "Messages", "sms"],
      ["fleet", "Fleet", "boat"],
      ["places", "Relief", "house"],
      ["log", "Activity", "log"],
    ];
    const asking = admin ? unread(data.messages).length : 0;
    mount($("nav"), logged && admin ? tab + asking : "", () =>
      logged && admin
        ? tabs.map(([key, label, i]) => {
            const b = button(label, i, () => go("", "", key), tab === key ? "active" : "");
            if (key === "messages" && asking) b.append(h("b", { "aria-label": asking + " need you" }, asking));
            return b;
          })
        : [],
    );
    const formOpen = content.querySelector("form") && !force;
    const signature = JSON.stringify([
      view,
      tab,
      selected,
      filter,
      logged,
      checking,
      // Crews move all the time. The list only redraws when something on it changed.
      { ...data, demo: data.demo && [data.demo.on, data.demo.started, view === "demo" && data.demo.left], units: data.units.map(({ point, measured, way, trail, ...u }) => u), brief: data.brief && { ...data.brief, at: 0 } },
      city?.demo,
      sendingAll,
      onlyWaiting,
      links?.map((l) => l.state + l.note),
      access,
      watch !== null,
      isOffline,
      Math.floor(Date.now() / 60000),
    ]);
    // Position updates must not discard a draft or a partly entered passenger count.
    const nextKey = JSON.stringify([
      data.cases,
      data.units.map((u) => [u.id, u.stops, u.aboard, u.arrived, u.paused]),
    ]);
    const decision = view === "unit" || view === "case" || (!resident && !admin && logged && !view);
    if (force) content._signature = null;
    if (!formOpen || (decision && decisionKey !== nextKey && !content.contains(document.activeElement))) {
      mount(content, signature, build);
      decisionKey = nextKey;
    }
    const u = unit(selected);
    if (u && $("fix-time")) {
      $("fix-time").textContent = (u.demo && !u.operator ? "Automatic" : u.source === "gps" ? "GPS" : "Manual") + " · " + age(u.measured);
      $("fix-coordinates").textContent =
        coord(u.point) +
        (u.point.accuracy ? " ±" + Math.round(u.point.accuracy) + " m" : "") +
        (Date.now() - u.measured > 120000 ? " · Last known position" : "");
    }
    const notice = content.querySelector("[data-desk]");
    if (notice)
      notice.textContent =
        (isOffline
          ? "Connection lost."
          : showcase ? "Simulation. Use fictional details."
          : api.deskActive
            ? "This desk is independent of emergency services."
            : "No recent administrator connection.") + " For immediate help in India, call 112.";
    showPoint();
  }
  const reminders = typeof BroadcastChannel === "function" ? new BroadcastChannel("jal.reminders") : null;
  if (reminders && !resident) reminders.onmessage = () => void poll();
  if (resident) voiceOn = !!(await api.request("voice").catch(() => null))?.on;
  await refresh(true);
  await refreshCity();
  setTimeout(firstLocation, 400);
  setInterval(() => {
    if (!document.hidden) void refreshCity();
  }, 15000);
  let polling = false;
  async function poll() {
    if (sending || polling || document.hidden || !(resident || api.token || isOffline)) return;
    polling = true;
    try { await refresh(); } finally { polling = false; }
  }
  setInterval(poll, POLL);
  document.addEventListener("visibilitychange", poll);
  setInterval(() => {
    if (resident && point && !document.hidden) checkNearby();
  }, 60000);
}
