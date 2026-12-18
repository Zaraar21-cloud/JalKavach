import { h, icon, mount } from "./dom.js";
import { floodControls } from "./flood-map.js";
import { createMap } from "./map.js";
import { vessel } from "./vessel.js";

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
const severity = (c) => pill(c.priority[0].toUpperCase() + c.priority.slice(1), c.priority);
const coord = (p) => p.lat.toFixed(5) + ", " + p.lng.toFixed(5);
const sum = (a) => a.reduce((n, s) => n + s.seats, 0);
const free = (u) => u.capacity - sum(u.aboard) - sum(u.stops);
const need = (c) => c.people - c.picked - c.assigned;
const ref = (c) => "#" + c.id.slice(0, 6).toUpperCase();
const status = (c) =>
  c.closed
    ? "Closed"
    : c.people && c.safe === c.people
      ? "Landed"
      : c.picked > c.safe
        ? "Pickup in progress"
        : c.assigned
          ? "Crew assigned"
          : c.reviewed
            ? "Reviewed"
            : "Awaiting review";
const when = (t) =>
  new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const age = (t) => {
  const m = Math.floor((Date.now() - t) / 60000);
  return m <= 0 ? "just now" : m < 60 ? m + " min ago" : when(t);
};
const hero = () => div("scene", vessel(64, 218));
const emergency = () => h("a", { href: "tel:112", class: "emergency" }, icon("call", 19), "Call 112");
const empty = (label, desc, sym = "reports") => div("empty", icon(sym, 36), title(label, true), p(desc));
const busy = () => div("loading", h("i", { class: "spinner" }), "Connecting to the desk…");

export async function start(api) {
  const { role } = api,
    admin = role === "admin",
    resident = role === "resident";
  let tab = resident ? "home" : admin ? "requests" : "crew",
    view = "",
    filter = "open",
    selected = "";
  let data = { cases: [], units: [], landmarks: [], events: [] },
    access = {},
    decisionKey = "",
    chartKey = "",
    locateId = 0;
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
  const content = $("content"),
    atlas = $("atlas"),
    scope = $("scope");
  const unit = (id) => data.units.find((u) => u.id === id);
  const report = (id) => data.cases.find((c) => c.id === id);
  const active = () => data.cases.filter((c) => !c.closed);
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
    access = { configured: true };
    clearPick();
  }
  async function logout() {
    try {
      await api.request("logout", {});
    } catch {}
    ++sequence;
    resetStaff();
    render(true);
  }
  function go(next = "", id = "", nextTab = tab) {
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
    render(true);
    content.scrollTop = 0;
    const focus = content.querySelector("h1");
    if (focus) {
      focus.tabIndex = -1;
      focus.focus({ preventScroll: true });
    }
    if (id && unit(id)?.stops.length) map.fit();
    else if (id) map.focus((unit(id) || report(id))?.point);
  }
  const back = (label = "Back", fn = () => go()) => button(label, "prev", fn, "back");
  async function refresh(force = false) {
    const n = ++sequence;
    let result;
    try {
      result = await api.request(resident ? "mine" : api.token ? "desk" : "access");
    } catch (e) {
      if (n !== sequence) return;
      if (e.status === 401) resetStaff();
      else isOffline = true;
      checking = false;
      render(e.status === 401);
      if (force) notify(e.message);
      return;
    }
    if (n !== sequence) return;
    if (resident) data.cases = result;
    else if (!api.token) access = result;
    else if (result.role === role) data = result;
    else return logout();
    checking = false;
    isOffline = false;
    if (!resident && api.token && !admin) selected = data.units[0]?.id || "";
    render(force);
    if (!fitted && !resident && api.token && (data.units.length || active().length || data.landmarks.length)) {
      map.fit();
      fitted = true;
    }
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
      }
      await refresh();
      if (path === "reports" || path.startsWith("cases/")) void refreshHeat();
      if (done) done(result);
    } catch (e) {
      if (e.status === 401 && api.token) {
        resetStaff();
        render(true);
      }
      if (e.status === 409) await refresh();
      notify(e.message);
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
      if (resident) return go("mine", id);
      if (!admin) {
        map.focus((unit(id) || report(id))?.point);
        return;
      }
      go(type, id, type === "case" ? "requests" : "fleet");
    },
    mode: (mode) => {
      const names = { campus: "Sreenidhi", river: "Musi River", city: "Hyderabad", outside: "Outside map" };
      $("region").querySelector("summary").replaceChildren(icon("pin", 19), names[mode], icon("down", 15));
      $("region").dataset.area = mode;
      if (mode === "outside") notify("Outside the local map. You can still share a GPS position.");
    },
  });
  const refreshHeat = floodControls(api, map, notify);
  const region = $("region");
  for (const [id, label] of [
    ["campus", "Sreenidhi campus"],
    ["river", "Musi River"],
    ["city", "Hyderabad overview"],
  ]) {
    region.append(
      button(
        label,
        null,
        () => {
          region.open = false;
          map.region(id);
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
    const chart = JSON.stringify([point, selected, data.units, data.cases, data.landmarks]);
    if (chart !== chartKey) {
      map.update(data, point, selected);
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
          button(point ? "Use GPS" : "Use my location", "center", locate, "soft"),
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
                nearby
                  ? nearby +
                      " open flood report" +
                      (nearby === 1 ? "" : "s") +
                      " within 1 km in the last 6 hours. Conditions are unverified."
                  : "No open reports nearby in the last 6 hours. Conditions may still be unsafe.",
              ),
            ]),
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
  function choose(callback) {
    if (fetching) return;
    waypoint = typeof callback === "function" ? callback : null;
    picking = true;
    pickBefore = point;
    map.select(true);
    atlas.classList.add("picking");
    $("pinbar").replaceChildren(
      div(
        "pinchoice",
        h("strong", {}, waypoint ? "Tap to add a route point" : "Tap the map or position the crosshair"),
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
        map.focus(point, 16);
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
          ? [div("key", h("b"), "Recorded track", h("i"), "Planned stops")]
          : []),
      );
  }
  function login() {
    const setup = admin && access.setup;
    return [
      hero(),
      title(setup ? "Set up the rescue desk" : admin ? "Administration" : "Crew sign-in"),
      p(
        setup
          ? "Choose the administrator passphrase for this installation."
          : admin
            ? "Review incoming requests and coordinate the fleet."
            : "Sign in with the unit name and passphrase from your administrator.",
      ),
      access.configured === false && !setup
        ? div(
            "notice",
            icon("lock"),
            admin
              ? "Configure administrator access on the host first."
              : "The administrator needs to set up this desk first.",
          )
        : form(
            (b) => save("login", { role, ...b, setup: !!setup }, () => go()),
            !admin && field("Boat or team name", "name", { autocomplete: "username" }),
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
      div(
        "actions",
        button("Request rescue", "rescue", () => go("rescue"), "sos"),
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
          ? "Choose the pickup point. Send only if the pin is correct."
          : "Mark the flooding you observed. Use Request rescue if anyone needs pickup.",
      ),
      locationBox(),
      form(
        (b) => {
          if (!point || fetching) return notify("Choose a location before sending.");
          save("reports", { ...b, point, people: Number(b.people || 0) }, ({ id }) => {
            go("mine", id);
            notify("Report received by this desk. Check here for updates.");
          });
        },
        field("Landmark or address", "place", { placeholder: "Building, road or nearest landmark" }),
        rescue && field("People needing rescue", "people", { type: "number", min: 1, max: 999, value: 1 }),
        select("Urgency", "priority", priorities, rescue ? "urgent" : "standard"),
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
          "unknown",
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
          }),
        ),
        field("Contact number · optional", "phone", {
          type: "tel",
          required: false,
          autocomplete: "tel",
          maxlength: 24,
          pattern: "[+0-9 ()\\-]*",
        }),
        h(
          "small",
          {},
          "Your report, precise pin and contact details will be visible to this desk and the assigned crew. Sending does not guarantee dispatch.",
        ),
        deskNotice(),
        submit(rescue ? "Send rescue request" : "Send flood report", "send", rescue ? "sos" : "primary"),
      ),
    ];
  }
  function description(c, staff = false) {
    return div(
      "description",
      div("row", severity(c), h("small", {}, ref(c) + " · " + when(c.created))),
      title(c.place, true),
      h("strong", {}, status(c)),
      c.depth &&
        c.depth !== "unknown" &&
        p("Reported depth · " + (c.depth === "chest" ? "chest deep or higher" : c.depth + " deep")),
      c.details && p(c.details),
      c.people > 0 &&
        p(
          c.people +
            " requested · " +
            c.assigned +
            " assigned · " +
            (c.picked - c.safe) +
            " aboard · " +
            c.safe +
            " landed",
        ),
      c.closed && p(c.closed),
      div(
        "row",
        button("Show pin", "pin", () => map.focus(c.point), "link"),
        staff && c.phone && h("a", { href: "tel:" + c.phone, class: "link" }, icon("call", 17), c.phone),
      ),
      h("small", {}, coord(c.point), c.point.accuracy ? " · ±" + Math.round(c.point.accuracy) + " m" : ""),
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
  function requests() {
    const list = data.cases.filter((c) =>
      filter === "closed"
        ? c.closed
        : !c.closed && (filter === "open" || c.priority === "critical" || c.priority === "urgent"),
    );
    return [
      title("Rescue requests"),
      div(
        "filters",
        ...[
          ["open", "Open"],
          ["urgent", "Urgent"],
          ["closed", "Closed"],
        ].map(([k, t]) =>
          button(
            t,
            null,
            () => {
              filter = k;
              render(true);
            },
            filter === k ? "current" : "",
          ),
        ),
      ),
      !list.length &&
        empty(
          "No " + filter + " reports",
          filter === "open"
            ? "New reports appear here in order of urgency. Register boats and teams in Fleet."
            : "Try a different filter.",
        ),
      ...list.map((c) =>
        h(
          "button",
          { class: "record summary", onclick: () => go("case", c.id) },
          div("row", severity(c), h("small", {}, age(c.created))),
          h("strong", {}, c.place),
          div(
            "row",
            c.people ? need(c) + " waiting · " + status(c) : "Flood report · " + status(c),
            icon("next", 17),
          ),
        ),
      ),
    ];
  }
  function caseView(c) {
    if (!c) return [back(), p("Report is no longer available.")];
    const options = data.units.filter(
      (u) => !u.paused && free(u) > 0 && !u.stops.some((s) => s.caseId === c.id),
    );
    const crews = data.units.filter((u) => [...u.stops, ...u.aboard].some((s) => s.caseId === c.id));
    const assign = form(
      (b, f) => {
        const u = unit(b.unit);
        if (u)
          save(
            "units/" + u.id + "/action",
            { action: "assign", caseId: c.id, seats: Number(b.seats), first: b.first === "on" },
            () => {
              go("unit", u.id, "fleet");
              notify("Assigned to " + u.name);
            },
          );
      },
      select(
        "Boat or team",
        "unit",
        options.map((u) => [u.id, u.name + " · " + free(u) + " free"]),
      ),
      field("Seats to reserve", "seats", {
        type: "number",
        min: 1,
        max: Math.min(need(c), options[0] ? free(options[0]) : 0),
        value: Math.min(need(c), options[0] ? free(options[0]) : 0),
      }),
      h("label", { class: "tick" }, h("input", { type: "checkbox", name: "first" }), "Make this the next stop"),
      submit("Assign crew", "send"),
    );
    assign.elements.unit.onchange = () => {
      const seats = assign.elements.seats;
      seats.value = seats.max = Math.min(need(c), free(unit(assign.elements.unit.value)));
    };
    return [
      back("Requests"),
      description(c, true),
      ...crews.map((u) => button("View " + u.name, "boat", () => go("unit", u.id, "fleet"), "soft")),
      !c.closed &&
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
            { ...b, point: { lat, lng }, ...(!place ? { capacity: Number(b.capacity) } : {}) },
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
      button("Register a crew", "add", () => go("register"), "primary"),
      !data.units.length && [
        hero(),
        empty("No crews registered", "Add a boat or ground team at its current location.", "boat"),
      ],
      ...data.units.map((u) =>
        h(
          "button",
          { class: "record fleetrow", onclick: () => go("unit", u.id) },
          u.kind === "boat" ? vessel(52, 79) : icon("team", 38),
          div(
            "",
            h("strong", {}, u.name),
            p(u.paused ? "Off duty" : sum(u.aboard) + "/" + u.capacity + " aboard · " + free(u) + " free"),
            h("small", {}, u.stops.length ? "Next · " + report(u.stops[0].caseId)?.place : "No planned stops"),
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
    const act = (action, info = {}, message = "Crew updated.") =>
      save("units/" + u.id + "/action", { action, ...info }, () => {
        notify(message);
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
    return [
      admin && back("Fleet"),
      div(
        "row",
        title(u.name),
        pill(
          u.paused ? "Off duty" : u.arrived ? "At pickup" : u.stops.length ? "Assigned" : "On duty",
          u.paused ? "" : "ok",
        ),
      ),
      div(
        "manifest",
        u.kind === "boat" ? vessel(54, 125) : icon("team", 49),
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
      div(
        "row",
        button("Show position", "pin", () => map.focus(unit(u.id).point), "link"),
        h("small", { id: "fix-time" }),
      ),
      h("small", { id: "fix-coordinates" }),
      div(
        "pair",
        !admin &&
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
          watch !== null
            ? "Sharing while this page is open. Stop sharing to end tracking."
            : "Share GPS to send your current position to the rescue desk.",
        ),
      title("Pickup route", true),
      !u.stops.length && p("No stops assigned."),
      ...u.stops.map((s, i) => {
        const c = place(s);
        const via = s.via || [];
        const route = (points) =>
          act("route", { caseId: c.id, updated: c.updated, via: points }, "Route updated.");
        return div(
          "record",
          div("row", h("strong", {}, (i === 0 ? "Next · " : i + 1 + " · ") + c.place), severity(c)),
          p(s.seats + " reserved · " + ref(c)),
          c.details && p(c.details),
          h("small", {}, coord(c.point)),
          div(
            "row",
            button("Show pickup", "pin", () => map.focus(c.point), "link"),
            c.phone && h("a", { class: "link", href: "tel:" + c.phone }, icon("call", 18), c.phone),
          ),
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
          i === 0 &&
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
          p("Confirm only after landing passengers."),
          adjust("Landed", "land", s),
        ),
      ),
      admin &&
        free(u) > 0 &&
        !u.paused &&
        button("Assign another pickup", "add", () => go("", "", "requests"), "primary"),
      !u.stops.length &&
        !count &&
        button(u.paused ? "Return to duty" : "Go off duty", "clock", () =>
          act("status", { paused: !u.paused }),
        ),
    ];
  }
  function adminPages() {
    if (view === "case") return caseView(report(selected));
    if (view === "unit") return crew(unit(selected));
    if (view === "register" || view === "place") return register(view === "place");
    if (tab === "requests") return requests();
    if (tab === "fleet") return fleet();
    if (tab === "places")
      return [
        title("Offices & landmarks"),
        button("Add place", "add", () => go("place"), "primary"),
        !data.landmarks.length &&
          empty("No places saved", "Pin the head office, assembly points or landmarks for crews.", "house"),
        ...data.landmarks.map((l) =>
          div(
            "record",
            h("strong", {}, l.name),
            p(l.kind === "office" ? "Head office" : "Landmark"),
            div(
              "row",
              button("Show pin", "pin", () => map.focus(l.point), "link"),
              button(
                "Remove",
                "close",
                () => {
                  if (confirm("Remove " + l.name + "?"))
                    save("landmarks/" + l.id + "/remove", {}, () => notify("Place removed."));
                },
                "link danger",
              ),
            ),
          ),
        ),
      ];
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
    mount($("account"), String(logged), () =>
      logged ? button("Sign out", "lock", logout, "link") : emergency(),
    );
    const tabs = [
      ["requests", "Requests", "reports"],
      ["fleet", "Fleet", "boat"],
      ["places", "Places", "pin"],
      ["log", "Activity", "log"],
    ];
    mount($("nav"), logged && admin ? tab : "", () =>
      logged && admin
        ? tabs.map(([key, label, i]) => button(label, i, () => go("", "", key), tab === key ? "active" : ""))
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
      data,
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
      $("fix-time").textContent = (u.source === "gps" ? "GPS" : "Manual") + " · " + age(u.measured);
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
          : api.deskActive
            ? "This desk is independent of emergency services."
            : "No recent administrator connection.") + " For immediate help in India, call 112.";
    showPoint();
  }
  await refresh(true);
  setInterval(() => {
    if (!sending && !document.hidden && (resident || api.token || isOffline)) refresh();
  }, 3500);
  setInterval(() => {
    if (resident && point && !document.hidden) checkNearby();
  }, 60000);
}
