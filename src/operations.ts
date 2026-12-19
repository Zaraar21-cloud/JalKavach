import express from "express";
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Share } from "./shared.ts";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { haversineKm } from "./geo.ts";
import { recent, reportMap, waterLevels } from "./report-map.ts";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { AiGateway } from "./ai/gateway.ts";
import { loadCity } from "./city.ts";
import { Demo } from "./demo.ts";
import { Desk, nearestRelief, type DeskInput } from "./desk-ai.ts";
import { Roads } from "./roads.ts";
import { cacheOnlyGateway } from "./runtime.ts";
import type { Link } from "./channels.ts";
import { Intake, type Message, type Thread, type Via } from "./intake.ts";
import { NO_PLACE, Places } from "./places.ts";
import { SPEECH, voicePass, type Speech } from "./voice.ts";
import qrcode from "qrcode-generator";

const lat = z.number().min(-90).max(90),
  lng = z.number().min(-180).max(180);
const point = z.strictObject({ lat, lng });
const fix = point.extend({ accuracy: z.number().min(0).optional() });
const name = z.string().trim().min(1).max(80);
const note = z.string().trim().max(480);
const password = z.string().min(12).max(128);
const severity = z.enum(["critical", "urgent", "standard"]);
const report = z.strictObject({
  point: fix.optional(), // someone who does not know where they are can still ask for help
  city: name.optional(), // which desk receives a report without a point
  place: name,
  details: note,
  priority: severity,
  depth: z.enum(waterLevels).optional(),
  people: z.int().min(0).max(999),
  phone: z
    .string()
    .trim()
    .max(24)
    .regex(/^[+\d ()-]*$/),
  via: z.literal("voice").optional(),
  approx: z.boolean().optional(),
  atLeast: z.boolean().optional(),
});
const unit = z.strictObject({
  name,
  kind: z.enum(["boat", "team"]),
  capacity: z.int().min(1).max(100),
  point,
  password,
});
const landmark = z.strictObject({
  name,
  kind: z.enum(["office", "landmark", "relief"]),
  point,
  capacity: z.int().min(1).max(20000).optional(),
});
const newCity = z.strictObject({ name, state: name, center: point, password });
const id = () => randomBytes(16).toString("hex");
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const hash = (secret: string, salt = id()) => salt + "." + scryptSync(secret, salt, 32).toString("hex");
const matches = (secret: string, saved: string) =>
  timingSafeEqual(Buffer.from(hash(secret, saved.split(".")[0])), Buffer.from(saved));
type Point = z.infer<typeof fix>;
export type Case = Omit<z.infer<typeof report>, "via" | "city"> & {
  id: string;
  owner: string;
  created: number;
  picked: number;
  safe: number;
  closed?: string;
  reviewed?: boolean;
  approved?: boolean; // the administrator accepted it as true. Closing a false report never sets this
  located?: "officer" | "resident"; // who added the point later
  updated: number;
  raisedAt?: number;
  city: string;
  same?: string; // joined to this case because both describe one rescue
  device?: boolean; // participant submission on an isolated demonstration server
  demo?: boolean;
  event?: string; // the recorded flood a demo report is based on
  via?: Via | "voice"; // arrived as a message or a spoken report instead of the form
  thread?: string; // the conversation that gets updates. Never leaves the server.
  approx?: boolean; // the point is an area, not a spot
  atLeast?: boolean; // the sender has not said how many people
};
type Stop = { caseId: string; seats: number; departed?: boolean; via?: Point[] };
type Unit = Omit<z.infer<typeof unit>, "password"> & {
  id: string;
  auth: string;
  point: Point;
  measured: number;
  source: "manual" | "gps";
  stops: Stop[];
  aboard: Stop[];
  trail: Point[];
  paused: boolean;
  arrived: boolean;
  city: string;
  reliefId?: string; // where the people on board are going
  way?: { lat: number; lng: number }[]; // streets ahead, demo crews only
  operator?: boolean; // controlled by the phone, never by the scenario timer
  demo?: boolean;
};
type City = {
  id: string;
  name: string;
  state: string;
  center: { lat: number; lng: number };
  radiusKm: number;
  auth?: string;
  ready?: boolean;
};
type Landmark = z.infer<typeof landmark> & { id: string; city: string; sheltered?: number; note?: string; demo?: boolean };
export type State = {
  messages?: Message[];
  threads?: Record<string, Thread>;
  admin?: string;
  cases: Case[];
  units: Unit[];
  landmarks: Landmark[];
  events: { at: number; by: string; text: string; city?: string; demo?: boolean }[];
  cities: City[];
  demo?: { on: boolean; next: number };
};
type Role = { role: "super" | "admin" | "operator"; city: string; unitId?: string; until: number };
const DEMO_CITY = "hyderabad";
// Public rehearsal codes. These are valid only for the in-memory showcase.
const DESK_CODE = "4826", BOAT_CODE = "2718", PHONE_BOAT = "Boat 7";
const PHONE_START = { lat: 17.386, lng: 78.498 };
const sum = (stops: Stop[]) => stops.reduce((n, s) => n + s.seats, 0);
const assigned = (s: State, c: Case) => s.units.flatMap((u) => u.stops.filter((p) => p.caseId === c.id));
const priority = { critical: 0, urgent: 1, standard: 2 };

class Problem extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
function check(ok: unknown, message: string, status = 409): asserts ok {
  if (!ok) throw new Problem(status, message);
}

// Single server, serialized synchronous mutations. Persist before making any write visible.
export function operations(options: { file: string; adminKey?: string; localSetup?: boolean; ai?: AiGateway | null; reader?: AiGateway | null; voice?: { key: string; get?: typeof fetch } | null; random?: () => number; showcase?: { phoneOrigin: string | null }; remoteAdmin?: boolean; shared?: Share }) {
  const showcase = options.showcase;
  if (showcase && (options.file !== ":memory:" || options.adminKey || options.localSetup))
    throw Error("The showcase requires a separate memory database without production credentials.");
  const db = new DatabaseSync(options.file);
  db.exec("CREATE TABLE IF NOT EXISTS rescue (id INTEGER PRIMARY KEY, snapshot TEXT NOT NULL)");
  const row = db.prepare("SELECT snapshot FROM rescue WHERE id=1").get();
  let state: State = row
    ? JSON.parse(String(row.snapshot))
    : { cases: [], units: [], landmarks: [], events: [], cities: [] };
  // Records made before cities existed belong to Hyderabad. Its shelters are added once.
  const home = loadCity(DEMO_CITY);
  state.cities ??= [];
  if (!state.cities.length) {
    const { center, radiusKm, state: region } = home;
    state.cities.push({ id: home.id, name: home.name, state: region, center, radiusKm });
  }
  for (const record of [...state.cases, ...state.units, ...state.landmarks]) record.city ??= home.id;
  const first = state.cities.find((c) => c.id === home.id);
  if (first && !first.ready) {
    first.ready = true;
    addPlaces(state, home.places);
  }
  if (showcase) {
    // Operators can join before the control room starts the scenario.
    for (const { lat, lng, ...boat } of home.demo.fleet.filter(x => x.kind === "boat")) {
      state.units.push({ ...boat, city: home.id, id: id(), demo: true, auth: hash(id()),
        point: { lat, lng }, measured: Date.now(), source: "manual", stops: [], aboard: [],
        trail: [], paused: false, arrived: false });
    }
    state.units.push({ id: id(), city: home.id, demo: true, name: PHONE_BOAT,
      kind: "boat", capacity: 8, auth: hash(BOAT_CODE), point: { ...PHONE_START },
      measured: Date.now(), source: "manual", stops: [], aboard: [], trail: [], paused: false, arrived: false });
    first!.auth = hash(DESK_CODE);
  }
  const save = db.prepare("INSERT OR REPLACE INTO rescue VALUES (1, ?)");
  const envAdmin = options.adminKey ? hash(password.parse(options.adminKey)) : undefined;
  save.run(JSON.stringify(state));
  const desk = new Desk(options.ai ?? null, cacheOnlyGateway());
  const sessions = new Map<string, Role>();
  let lastDeskRead = 0;
  // In rehearsal only, a live operator session owns the boat until logout or inactivity.
  const manual = (u: Pick<Unit, "id">) => !!showcase && [...sessions.values()].some(s =>
    s.role === "operator" && s.unitId === u.id && s.until > Date.now());
  const boats = () => state.units.filter(u => u.demo && u.kind === "boat" && u.city === home.id);
  const lease = 120_000;
  const limits = new Map<string, { count: number; expires: number }>();
  const app = express();
  app.disable("x-powered-by");
  app.locals.demo = () => demo;
  app.locals.close = () => {
    demo.stop();
    db.close();
  };
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "geolocation=(self), microphone=(self)",
      "X-Frame-Options": "DENY",
    });
    next();
  });
  app.get("/healthz", (_req, res) => res.json({ ok: true }));
  // Geometry is identical for every visitor. Compress once per process, then
  // let browsers revalidate stale copies using Express's entity tags.
  for (const name of ["campus", "base", "region", "buildings"]) {
    let compressed: Buffer | undefined;
    app.get("/geo/" + name + ".json", (req, res, next) => {
      res.vary("Accept-Encoding");
      if (req.acceptsEncodings("gzip") !== "gzip") return next();
      compressed ??= gzipSync(readFileSync(new URL("../public/geo/" + name + ".json", import.meta.url)), {
        level: 5,
      });
      res
        .set("Content-Encoding", "gzip")
        .set("Cache-Control", "public, max-age=3600")
        .type("json")
        .send(compressed);
    });
  }
  app.use(
    "/vendor/maplibre",
    express.static(fileURLToPath(new URL("../node_modules/maplibre-gl/dist/", import.meta.url))),
  );
  const shell = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  for (const [role, title] of [
    ["resident", "Flood assistance"],
    ["operator", "Crew operations"],
    ["admin", "Rescue desk"],
    ["super", "Cities"],
  ]) {
    const html = shell
      .replace('data-role="resident"', 'data-role="' + role + '"' + (showcase ? ' data-showcase="true"' : ""))
      .replace("<title>JalKavach · Flood response</title>", "<title>" + title + " · JalKavach</title>")
      .replace('class="brand"', 'class="brand" aria-label="JalKavach · ' + title + '"')
      .replace(
        'href="/" class="brand"',
        'href="' + (role === "resident" ? "/" : "/" + role) + '" class="brand"',
      )
      .replace('id="workspace"></span>', 'id="workspace">' + (role === "resident" ? "" : title) + "</span>");
    app.get(role === "resident" ? ["/", "/resident", "/index.html"] : "/" + role, (_req, res) =>
      res.type("html").send(html),
    );
  }
  app.use(express.static(fileURLToPath(new URL("../public/", import.meta.url)), { dotfiles: "deny" }));
  const api = express.Router();
  app.use("/api", api);
  api.use(express.json({ limit: "12kb" }));
  // Hosts that run several copies at once (Vercel) share one snapshot: each request starts from
  // the newest one and saves its changes before answering, so sign-ins and the scenario match.
  if (options.shared) {
    const share = options.shared;
    let seen = 0, last = "";
    const pack = () => JSON.stringify({ state, sessions: [...sessions], next: demo.next, nextAt: demo.nextAt });
    api.use(async (_req, res, next) => {
      const s = await share.pull().catch((e: Error) => { console.error(e.message); return null; });
      if (s && s.v > seen) {
        seen = s.v;
        state = s.state as State;
        sessions.clear();
        for (const [k, r] of s.sessions) sessions.set(k, r as Role);
        demo.next = s.next;
        if (state.demo?.on && !demo.running) demo.start();
        if (!state.demo?.on && demo.running) demo.stop();
        demo.nextAt = state.demo?.on ? s.nextAt : null;
        for (const c of state.cities) look(c.id);
        last = pack();
      } else if (!s) last = "";
      const json = res.json.bind(res);
      res.json = (body: unknown) => {
        const now = pack();
        if (now === last) return json(body);
        const v = Math.max(Date.now(), seen + 1);
        void share.push({ v, ...JSON.parse(now) })
          .then(() => { seen = v; last = now; }, (e: Error) => console.error(e.message))
          .finally(() => json(body));
        return res;
      };
      next();
    });
  }
  const localHost = (req: express.Request) =>
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") &&
    ["localhost", "127.0.0.1", "[::1]"].includes(req.hostname) &&
    !req.get("x-forwarded-for");
  const canSetup = (req: express.Request) =>
    !!options.localSetup && !state.admin && !envAdmin && !state.cities.some((c) => c.auth) && localHost(req);
  api.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    const origin = req.get("origin");
    if (origin && !["https://" + req.get("host"), "http://" + req.get("host")].includes(origin))
      throw new Problem(403, "Use the app on this server.");
    const session = req.get("x-session-id") ?? "";
    check(/^[a-f0-9]{32,64}$/.test(session), "Open a new browser session.", 400);
    res.locals.owner = digest(session);
    const token = digest(req.get("authorization") ?? "");
    const now = Date.now();
    for (const [k, s] of sessions) if (s.until <= now) sessions.delete(k);
    for (const [k, s] of limits) if (s.expires <= now) limits.delete(k);
    const role = sessions.get(token);
    if (showcase && role?.role === "operator") role.until = now + lease;
    if (role) res.locals.staff = role;
    res.locals.token = token;
    if (req.method === "POST") {
      check(req.is("application/json"), "Use a JSON request.", 400);
      // Behind our own public link every visitor arrives from this machine, so count the address it reports.
      const ip = (req.socket.remoteAddress?.endsWith("127.0.0.1") && req.get("cf-connecting-ip")) || req.ip;
      const key = ip + (req.path === "/login" ? "/login" : role ? "/staff" : "/reports");
      const bucket = limits.get(key) ?? { count: 0, expires: now + 60000 };
      limits.set(key, bucket);
      check(
        ++bucket.count <= (req.path === "/login" ? 12 : role ? 500 : 70),
        "Too many requests. Try again in a minute.",
        429,
      );
    }
    next();
  });

  function staff(res: express.Response, admin = false): Role {
    const role = res.locals.staff as Role | undefined;
    check(role, "Sign in again.", 401);
    check(role.role !== "super", "Open a city desk for this.", 403);
    check(!admin || role.role === "admin", "Administrator access required.", 403);
    return role;
  }
  function owner(res: express.Response) {
    const role = res.locals.staff as Role | undefined;
    check(role, "Sign in again.", 401);
    check(role.role === "super", "Super administrator access required.", 403);
  }
  function change(by: string, city: string, action: (draft: State) => string | void, isDemo = false) {
    const draft = structuredClone(state), before = state;
    const text = action(draft);
    if (text) draft.events.unshift({ text, by, at: Date.now(), city, ...(isDemo || showcase ? { demo: true } : {}) });
    draft.events.length = Math.min(draft.events.length, 4000);
    save.run(JSON.stringify(draft));
    state = draft;
    look(city);
    intake.follow(before, state);
  }
  /** Gives the desk assistant the latest picture of one city. */
  function look(city: string) {
    desk.touch(city, (): DeskInput => ({
      now: Date.now(),
      cases: state.cases.filter((c) => c.city === city && (!c.closed || c.same)),
      units: state.units.filter((u) => u.city === city),
      relief: state.landmarks.filter((l) => l.city === city && l.kind === "relief"),
      localities: city === home.id ? home.localities : [{ id: city, ...state.cities.find((c) => c.id === city)!.center, name: state.cities.find((c) => c.id === city)!.name, aliases: [] }],
    }));
  }
  function addPlaces(d: State, places: typeof home.places, isDemo = false) {
    for (const { lat, lng, ...p } of places)
      if (!d.landmarks.some((l) => l.name === p.name)) d.landmarks.push({ ...p, id: id(), point: { lat, lng }, city: home.id, ...(isDemo ? { demo: true } : {}) });
  }
  const cityAt = (p: { lat: number; lng: number }) =>
    state.cities
      .map((c) => ({ c, km: haversineKm(c.center, p) }))
      .filter((x) => x.km <= x.c.radiusKm)
      .sort((a, b) => a.km - b.km)[0]?.c;
  const places = new Places(home);
  const intake: Intake = new Intake({
    state: () => state,
    note(action) {
      const draft = structuredClone(state);
      action(draft);
      save.run(JSON.stringify(draft));
      state = draft;
    },
    change,
    cityAt,
    booked: (d, c) => sum(assigned(d, c)),
    home: home.id,
    demo: !!showcase,
  }, options.reader ?? null, places);
  app.locals.intake = intake;
  const demoOn = (city: string) => city === home.id && (!!state.demo?.on || state.cases.some((c) => c.demo && !c.closed));
  const openCities = () => state.cities.map(({ auth, ready, ...c }) => c);

  // The showcase uses the same actions as a real crew, so it can never do more than one.
  let roads: Roads | undefined;
  const perform = (name: string, body: Action) => {
    const u = state.units.find((u) => u.id === name);
    if (!u) return;
    try {
      change(u.name, u.city, (d) => act(d, d.units.find((x) => x.id === name)!, body), true);
    } catch (error) {
      if (!(error instanceof Problem)) throw error; // the administrator changed the plan first
    }
  };
  const demo = new Demo(
    {
      units: () => state.units.filter((u) => u.demo && !manual(u) && !u.paused),
      target: (caseId) => state.cases.find((c) => c.id === caseId && !c.closed)?.point ?? null,
      relief: (unitId) => {
        const u = state.units.find((u) => u.id === unitId)!;
        return state.landmarks.find((l) => l.id === u.reliefId)?.point ?? shelterFor(state, u.city, u.point)?.point ?? null;
      },
      move(unitId, p, way) {
        const u = state.units.find((u) => u.id === unitId)!;
        u.point = p;
        u.measured = Date.now();
        u.source = "manual";
        u.way = way;
      },
      arrive: (unitId, caseId) => perform(unitId, { action: "arrive", caseId }),
      board(unitId, caseId) {
        const stop = state.units.find((u) => u.id === unitId)?.stops[0], c = state.cases.find((c) => c.id === caseId);
        if (stop?.caseId === caseId && c) perform(unitId, { action: "pickup", caseId, people: stop.seats, picked: c.picked });
      },
      land(unitId) {
        for (const ride of state.units.find((u) => u.id === unitId)?.aboard ?? []) {
          const c = state.cases.find((c) => c.id === ride.caseId);
          if (c) perform(unitId, { action: "land", caseId: c.id, people: ride.seats, safe: c.safe });
        }
      },
      report(r, age) {
        const created = Date.now() - age;
        const spot = r.lat === undefined || r.lng === undefined ? {} : { point: { lat: r.lat, lng: r.lng, accuracy: 14 } };
        change("Resident", home.id, (d) => {
          d.cases.push({ id: id(), owner: digest("demo:" + r.from), city: home.id, demo: true, event: r.event, created, updated: created, picked: 0, safe: 0, phone: "", place: r.place, details: r.text, people: r.people, depth: r.depth, priority: r.priority, ...spot });
          d.demo = { on: true, next: demo.next + 1 };
          return "Received " + (r.people ? "rescue request" : "flood report") + " · " + r.place;
        }, true);
      },
    },
    home,
    () => (roads ??= new Roads()),
    options.random,
  );
  function setDemo(action: "start" | "stop" | "clear") {
    if (action !== "start") demo.stop();
    change("Administrator", home.id, (d) => {
      if (action === "stop") d.demo = { on: false, next: demo.next };
      if (action === "clear") {
        demo.reset();
        const gone = new Set(d.cases.filter((c) => c.demo).map((c) => c.id));
        check(!d.units.some((u) => !u.demo && [...u.stops, ...u.aboard].some((s) => gone.has(s.caseId))), "A real crew is on a simulated case. Finish it first.");
        d.cases = d.cases.filter((c) => !c.demo);
        // A real person on a demo boat goes back to the queue.
        for (const ride of d.units.filter((u) => u.demo).flatMap((u) => u.aboard)) {
          const c = d.cases.find((c) => c.id === ride.caseId);
          if (c) c.picked -= ride.seats;
        }
        d.units = d.units.filter((u) => !u.demo || (showcase && u.kind === "boat"));
        for (const u of d.units.filter((u) => showcase && u.demo && u.kind === "boat")) {
          u.aboard = [];
          u.stops = [];
          u.arrived = u.paused = false;
          u.trail = [];
          const start = home.demo.fleet.find(b => b.name === u.name) ?? PHONE_START;
          u.point = { lat: start.lat, lng: start.lng };
          delete u.way;
          u.source = "manual";
          u.measured = Date.now();
          delete u.reliefId;
        }
        d.landmarks = d.landmarks.filter((l) => !l.demo);
        for (const l of d.landmarks) if (l.city === home.id) delete l.sheltered;
        d.events = d.events.filter((e) => !e.demo);
        if (showcase) d.messages = [];
        delete d.demo;
      }
      if (action === "start") {
        addPlaces(d, home.demo.places, true);
        for (const { lat, lng, ...u } of home.demo.fleet)
          if (!d.units.some((x) => x.name === u.name))
            d.units.push({ ...u, id: id(), city: home.id, demo: true, auth: hash(id()), point: { lat, lng }, measured: Date.now(), source: "manual", stops: [], aboard: [], trail: [], paused: false, arrived: false });
        d.demo = { on: true, next: demo.next };
      }
      return { start: "Started the scenario", stop: "Paused the scenario", clear: "Cleared the scenario" }[action];
    }, true);
    if (action === "start") {
      const opening = showcase && demo.next === 0;
      demo.start();
      if (opening) {
        // The administrator opens an existing rescue. Only seeded records can
        // be part of the opening scene, never a request submitted on a phone.
        const c = state.cases.find((c) => c.demo && c.event === home.demo.reports[0].event);
        const u = state.units.find((u) => u.demo && !manual(u) && u.name === home.demo.fleet[0].name);
        if (u && c) change("Administrator · opening scene", home.id, (d) =>
          act(d, d.units.find((x) => x.id === u.id)!, { action: "assign", caseId: c.id, seats: Math.min(c.people, u.capacity), first: true }), true);
      }
    }
  }
  if (state.demo) {
    demo.next = state.demo.next;
    if (state.demo.on) demo.start();
  }
  for (const c of state.cities) look(c.id);

  api.get("/access", (req, res) =>
    res.json({ setup: canSetup(req), configured: !!(envAdmin || state.admin || state.cities.some((c) => c.auth)), cities: openCities(),
      ...(showcase ? { boats: boats().map(u => ({ name: u.name, manual: manual(u) })) } : {}),
      ...(showcase && (localHost(req) || options.remoteAdmin) ? { quickCode: DESK_CODE } : {}) }),
  );
  api.get("/pair", (_req, res) => {
    staff(res, true);
    check(showcase, "Device pairing is only available in the local simulation.", 404);
    const origin = showcase.phoneOrigin;
    const qr = (path: string) => {
      if (!origin) return null;
      const code = qrcode(0, "M");
      code.addData(origin + path);
      code.make();
      return code.createDataURL(6, 24);
    };
    res.json({ origin, resident: qr("/"), operator: qr("/operator"), unit: PHONE_BOAT, code: BOAT_CODE });
  });
  // Public: where help goes, and where floods have been before.
  api.get("/city", (req, res) => {
    const wanted = state.cities.find((c) => c.id === req.query.id) ?? state.cities[0];
    const { auth, ready, ...city } = wanted;
    res.json({
      ...city,
      demo: demoOn(city.id),
      floods: city.id === home.id ? home.floods : [],
      relief: state.landmarks.filter((l) => l.city === city.id && l.kind === "relief").map(({ id, name, point, capacity, sheltered, note, demo }) => ({ id, name, point, capacity, sheltered: sheltered ?? 0, note, demo })),
    });
  });
  api.post("/demo", (req, res) => {
    const who = staff(res, true);
    check(who.city === home.id, "The scenario is set up for Hyderabad.", 404);
    const { action } = z.strictObject({ action: z.enum(["start", "stop", "clear", "next"]) }).parse(req.body);
    if (action === "next") check(demo.send(), "Start the scenario first, or clear it if every report has arrived.");
    else setDemo(action);
    res.json({ ok: true });
  });

  api.get("/cities", (_req, res) => {
    owner(res);
    res.json({
      role: "super",
      cities: state.cities.map(({ auth, ready, ...c }) => ({
        ...c,
        access: !!auth,
        open: state.cases.filter((x) => x.city === c.id && !x.closed).length,
        units: state.units.filter((x) => x.city === c.id).length,
        relief: state.landmarks.filter((x) => x.city === c.id && x.kind === "relief").length,
        safe: state.cases.filter((x) => x.city === c.id).reduce((n, x) => n + x.safe, 0),
      })),
    });
  });
  api.post("/cities", (req, res) => {
    owner(res);
    const b = newCity.parse(req.body);
    const key = b.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || id().slice(0, 8);
    change("Super administrator", key, (d) => {
      check(!d.cities.some((c) => c.id === key), "That city is already set up.");
      d.cities.push({ id: key, name: b.name, state: b.state, center: b.center, radiusKm: 40, auth: hash(b.password), ready: true });
      return "Added " + b.name;
    });
    res.status(201).json({ id: key });
  });
  api.post("/cities/:id/access", (req, res) => {
    owner(res);
    const b = z.strictObject({ password }).parse(req.body);
    change("Super administrator", String(req.params.id), (d) => {
      const c = d.cities.find((c) => c.id === req.params.id);
      check(c, "That city is not set up.", 404);
      c.auth = hash(b.password);
      return "Changed the administrator passphrase";
    });
    for (const [token, s] of sessions) if (s.role === "admin" && s.city === req.params.id) sessions.delete(token);
    res.json({ ok: true });
  });
  api.post("/login", (req, res) => {
    const demoEntry = showcase && req.body?.role === "operator" && req.body.password === undefined;
    const b = z
      .strictObject({
        role: z.enum(["super", "admin", "operator"]),
        password: showcase ? z.string().regex(/^\d{4}$/) : password,
        name: name.optional(),
        city: name.optional(),
        setup: z.boolean().optional(),
      })
      .parse(demoEntry ? { ...req.body, password: BOAT_CODE } : req.body);
    if (showcase) {
      check(!b.setup && (!b.city || b.city === home.id) && (b.role === "operator" ? (demoEntry || b.name === PHONE_BOAT) : b.role === "admin" && (localHost(req) || !!options.remoteAdmin)),
        "Open the Hyderabad control room on the host laptop.", 403);
    }
    const city = state.cities.find((c) => c.id === b.city) ?? state.cities[0];
    if (b.role !== "operator" && b.setup) {
      check(canSetup(req), "Local setup is unavailable.", 403);
      change("Administrator", city.id, (d) => {
        d.admin = hash(b.password);
        return "Set up the rescue desk";
      });
    }
    const u = b.role === "operator" ? state.units.find((u) => u.name === b.name) : undefined;
    // The owner's passphrase opens every city. A city passphrase opens only its own desk.
    const top = envAdmin || state.admin;
    const saved = b.role === "operator" ? [u?.auth] : b.role === "super" ? [top] : [city.auth, top];
    check(demoEntry || saved.some((s) => s && matches(b.password, s)), showcase ? "Check the four-digit code." : "Check the name and passphrase.", 401);
    if (showcase && b.role === "operator") {
      check(u && boats().includes(u), "Choose a boat from this fleet.", 403);
      check(!manual(u), "Another operator is controlling this boat. Choose another boat.");
      demo.releaseRoute(u.id);
      delete u.way;
    }
    if (showcase && b.role === "admin" && !state.demo) setDemo("start");
    const token = id() + id();
    sessions.set(digest("Bearer " + token), { role: b.role, city: u?.city ?? city.id, unitId: u?.id, until: Date.now() + (showcase && u ? lease : 8 * 3600000) });
    res.json({ token });
  });
  api.post("/logout", (_req, res) => {
    sessions.delete(res.locals.token);
    res.json({ ok: true });
  });

  // Forwarded rumours stay on the desk for checking. They never colour the public map.
  // Neither does a report that only names an area: the colour would fall on the wrong street.
  const rumour = (c: Case) => c.approx || !c.reviewed && !!desk.brief(c.city)?.cases[c.id]?.forwarded;
  api.get("/flood-map", (_req, res) => res.json({ ...reportMap(state.cases.filter((c) => !rumour(c))), ...(demoOn(home.id) ? { demo: true } : {}) }));
  api.post("/nearby", (req, res) => {
    const p = point.parse(req.body);
    const now = Date.now();
    const close = state.cases.filter((c) => !rumour(c) && recent(c, now) && !!c.point && haversineKm(c.point, p) <= 1);
    res.json({ count: close.length, ...(close.some((c) => c.demo) ? { demo: true } : {}) });
  });
  api.get("/mine", (_req, res) => {
    res.set("X-Desk-Active", Date.now() - lastDeskRead < 30000 ? "yes" : "no");
    res.json(
      state.cases
        .filter((c) => c.owner === res.locals.owner)
        .map((c) => {
          const { owner, thread, ...own } = c;
          const unit = state.units.find((u) => [...u.stops, ...u.aboard].some((s) => s.caseId === c.id));
          const to = state.landmarks.find((l) => l.id === unit?.reliefId);
          return { ...own, assigned: sum(assigned(state, c)), ...(unit ? { crew: unit.name, enRoute: !!unit.stops[0]?.departed && unit.stops[0].caseId === c.id, arrived: unit.arrived && unit.stops[0]?.caseId === c.id, ...(unit.demo ? { crewDemo: true } : {}), ...(c.point ? { crewKm: +haversineKm(unit.point, c.point).toFixed(1) } : {}) } : {}), ...(to ? { relief: { name: to.name, point: to.point } } : {}) };
        })
        .reverse(),
    );
  });
  api.post("/reports", (req, res) => {
    const b = report.parse(req.body);
    const owner = res.locals.owner,
      now = Date.now(),
      ref = id(),
      city = b.point ? cityAt(b.point) : state.cities.find((c) => c.id === b.city) ?? (state.cities.length === 1 ? state.cities[0] : undefined);
    check(city, b.point ? "JalKavach has no rescue desk near this place yet. In India, call 112." : "Choose a city or set a pin. In India, call 112 for immediate help.", 422);
    check(
      !state.cases.some(
        (c) =>
          c.owner === owner &&
          !c.closed &&
          now - c.created < 30000 &&
          c.people === b.people &&
          (b.point && c.point ? haversineKm(b.point, c.point) < 0.05 : !b.point && !c.point),
      ),
      "You already sent this report. Check My reports.",
    );
    change("Resident", city.id, (d) => {
      d.cases.push({ ...b, ...(showcase ? { device: true, demo: true, phone: "" } : {}), owner, id: ref, city: city.id, picked: 0, safe: 0, created: now, updated: now });
      return "Received " + (b.people ? "rescue request" : "flood report") + " · " + ref.slice(0, 6);
    });
    res.status(201).json({ id: ref });
  });
  // Spoken reports. Each call costs live audio, so one person cannot start many.
  const calls = new Map<string, number[]>();
  api.get("/voice", (_req, res) => res.json({ on: !!options.voice }));
  api.post("/voice", async (req, res) => {
    const b = z.strictObject({ language: z.enum(Object.keys(SPEECH) as [Speech, ...Speech[]]), point: fix.optional(), retry: z.boolean().optional() }).parse(req.body);
    check(options.voice, "Voice is not set up here. Use the form.", 503);
    const now = Date.now(), fresh = (list: number[] = []) => list.filter((t) => now - t < 600_000);
    for (const [k, list] of calls) if (!fresh(list).length) calls.delete(k);
    const mine = fresh(calls.get(res.locals.owner)), all = [...calls.values()].flatMap(fresh).length;
    check(mine.length < 6 && all < 40, "Voice is busy. Use the form, or try again in a few minutes.", 429);
    calls.set(res.locals.owner, [...mine, now]);
    const near = b.point && cityAt(b.point) ? places.beside(b.point) : null;
    const pass = await voicePass(options.voice.key, b.language, near, !!showcase, places, options.voice.get, b.retry ? "gemini-4-live" : undefined).catch((error) => {
      console.error((error as Error).message);
      throw new Problem(503, "Voice is not available right now. Use the form.");
    });
    res.json({ ...pass, near });
  });
  api.post("/place", (req, res) => {
    const b = z.strictObject({ place: z.string().max(200), area: z.string().max(200).optional() }).parse(req.body);
    const known = places.find(b.place, b.area);
    res.json(known ? { name: known.name, point: { lat: known.lat, lng: known.lng, accuracy: known.radius } } : {});
  });
  // A missing location is never guessed. The person who reported it or the administrator sets the pin.
  api.post("/cases/:id/locate", (req, res) => {
    const admin = !!res.locals.staff;
    const desk = admin ? staff(res, true).city : null;
    const p = fix.parse(req.body);
    const found = state.cases.find((c) => c.id === req.params.id && (admin ? c.city === desk : c.owner === res.locals.owner));
    check(found, "Report unavailable.", 404);
    const city = state.cities.find((c) => c.id === found.city)!;
    check(haversineKm(city.center, p) <= city.radiusKm, "That pin is outside " + city.name + ".", 422);
    change(admin ? "Administrator" : "Resident", city.id, (d) => {
      const c = d.cases.find((c) => c.id === found.id)!;
      check(!c.closed && !c.point, "This report is closed or already has a location.");
      c.point = p;
      c.located = admin ? "officer" : "resident";
      if (c.place === NO_PLACE) {
        const [area] = city.id === home.id ? home.localities.map((l) => ({ l, km: haversineKm(l, p) })).filter((x) => x.km <= 1.5).sort((a, b) => a.km - b.km) : [];
        c.place = area ? "Near " + area.l.name : "Pinned location";
      }
      c.updated = Math.max(c.updated + 1, Date.now());
      return "Location set · " + c.place + " · " + c.id.slice(0, 6);
    });
    res.json({ ok: true });
  });
  api.post("/cases/:id/raise", (req, res) => {
    const own = state.cases.find(c => c.id === req.params.id && c.owner === res.locals.owner);
    check(own, "Report unavailable.", 404);
    change("Resident", own.city, d => {
      const c = d.cases.find(c => c.id === own.id)!;
      check(!c.closed && c.people > c.picked, "This pickup is no longer pending.");
      const now = Date.now();
      check(!c.raisedAt || now - c.raisedAt >= 300000, "Already raised. Please wait five minutes between reminders.", 429);
      c.raisedAt = now;
      c.updated = Math.max(c.updated + 1, now);
      return "Raised again · Still unresolved · " + c.place + " · " + c.id.slice(0, 6);
    });
    res.json({ ok: true });
  });
  api.post("/cases/:id/cancel", (req, res) => {
    change("Resident", state.cases.find((c) => c.id === req.params.id)?.city ?? home.id, (d) => {
      const c = d.cases.find((c) => c.id === req.params.id && c.owner === res.locals.owner);
      check(c, "Report unavailable.", 404);
      check(
        !c.closed && !c.picked && !assigned(d, c).length,
        "A crew is handling this request. Contact the desk.",
      );
      c.closed = "Withdrawn by reporter";
      c.updated = Date.now();
      return "Withdrew report " + c.id.slice(0, 6);
    });
    res.json({ ok: true });
  });

  // The desk can also set a pin or close the report itself, without opening the message.
  const settled = (m: Pick<Message, "state" | "caseId">) => {
    const c = m.state === "where" && m.caseId ? state.cases.find((c) => c.id === m.caseId) : undefined;
    return c?.point ? "map" : c?.closed ? "other" : m.state;
  };
  api.get("/desk", (_req, res) => {
    const who = staff(res);
    if (who.role === "admin") lastDeskRead = Date.now();
    const units = state.units
      .filter((u) => u.city === who.city && (who.role === "admin" || u.id === who.unitId))
      .map(({ auth, ...u }) => ({ ...u, ...(showcase && manual(u) ? { operator: true } : {}) }));
    const visible = new Set(units.flatMap((u) => [...u.stops, ...u.aboard].map((p) => p.caseId)));
    const cases = state.cases
      .filter((c) => c.city === who.city && (who.role === "admin" || visible.has(c.id)))
      .sort((a, b) => priority[a.priority] - priority[b.priority] || a.created - b.created)
      .map((c) => {
        const { owner, thread, ...safe } = c;
        const responding = units.filter(u => u.stops[0]?.caseId === c.id);
        return { ...safe, assigned: sum(assigned(state, c)),
          ...(responding.some(u => u.arrived) ? { arrived: true } : {}),
          ...(responding.some(u => u.stops[0]?.departed) ? { enRoute: true } : {}) };
      });
    const { auth, ready, ...city } = state.cities.find((c) => c.id === who.city)!;
    const admin = who.role === "admin";
    res.json({
      role: who.role,
      ...(admin && showcase ? { operatorOnline: boats().some(manual) } : {}),
      city,
      units,
      cases,
      landmarks: state.landmarks.filter((l) => l.city === who.city),
      events: admin ? state.events.filter((e) => (e.city ?? home.id) === who.city).slice(0, 200) : [],
      brief: admin ? desk.brief(who.city) : null,
      messages: admin ? (state.messages ?? []).filter((m) => m.city === who.city).slice(-100).reverse().map(({ thread, read, ...m }) => ({ ...m, state: settled(m), english: read?.english ?? "", language: read?.language ?? "", people: read?.people ?? -1 })) : [],
      demo: admin && who.city === home.id ? { on: !!state.demo?.on, started: !!state.demo, left: home.demo.reports.length - demo.next, nextAt: demo.nextAt } : null,
    });
  });
  api.get("/channels", (_req, res) => {
    staff(res, true);
    const links: Link[] = app.locals.channels?.list() ?? [];
    res.json(links.map((l) => {
      if (!l.url) return l;
      const code = qrcode(0, "M");
      code.addData(l.url);
      code.make();
      return { ...l, qr: code.createDataURL(6, 24) };
    }));
  });
  // Rings the one number kept in .env, so this page can never be used to call anyone else.
  api.post("/call", async (_req, res) => {
    staff(res, true);
    check(app.locals.channels, "Calls are not set up here.", 503);
    await app.locals.channels.ring().catch((error: Error) => { throw new Problem(409, error.message); });
    res.json({ ok: true });
  });
  api.post("/messages/:id", (req, res) => {
    const { city } = staff(res, true);
    const b = z.strictObject({ point: point.nullable() }).parse(req.body);
    check(state.messages?.some((m) => m.id === req.params.id && m.city === city), "That message is no longer here.", 404);
    check(!b.point || cityAt(b.point)?.id === city, "Choose a place inside this city.", 422);
    check(intake.settle(String(req.params.id), b.point), "This message was just handled.");
    res.json({ ok: true });
  });
  api.post("/landmarks", (req, res) => {
    const { city } = staff(res, true);
    check(!showcase, "This simulation uses predefined relief points.", 403);
    const b = landmark.parse(req.body);
    change("Administrator", city, (d) => {
      d.landmarks.push({ id: id(), city, ...b });
      return "Added " + b.name;
    });
    res.json({ ok: true });
  });
  api.post("/landmarks/:id/remove", (req, res) => {
    const { city } = staff(res, true);
    check(!showcase, "This simulation uses predefined relief points.", 403);
    change("Administrator", city, (d) => {
      const item = d.landmarks.find((l) => l.id === req.params.id && l.city === city);
      check(item, "That landmark is no longer available.");
      check(!d.units.some((u) => u.reliefId === item.id && (u.aboard.length || u.stops.length)), "A crew is taking people there. Choose another relief point for them first.");
      d.landmarks = d.landmarks.filter((l) => l.id !== item.id);
      return "Removed " + item.name;
    });
    res.json({ ok: true });
  });
  api.post("/units", (req, res) => {
    const { city } = staff(res, true);
    check(!showcase, "Use the dedicated phone crew for this simulation.", 403);
    const b = unit.parse(req.body);
    change("Administrator", city, (d) => {
      check(
        !d.units.some((u) => u.name.toLowerCase() === b.name.toLowerCase()),
        "That crew name is already in use.",
      );
      const { password, ...u } = b;
      d.units.push({
        ...u,
        id: id(),
        city,
        auth: hash(password),
        stops: [],
        aboard: [],
        source: "manual",
        measured: Date.now(),
        trail: [],
        paused: false,
        arrived: false,
      });
      return "Registered " + b.name;
    });
    res.status(201).json({ ok: true });
  });
  // One rescue reported twice keeps one case. The other stays on record as extra proof.
  api.post("/cases/:id/join", (req, res) => {
    const { city } = staff(res, true);
    const b = z.strictObject({ into: name }).parse(req.body);
    change("Administrator", city, (d) => {
      const c = d.cases.find((c) => c.id === req.params.id && c.city === city), to = d.cases.find((c) => c.id === b.into && c.city === city);
      check(c && to && c !== to && !c.closed && !to.closed, "One of these reports was just closed. Check again.");
      check(c.device === to.device, "Keep device and scenario reports separate.");
      check(!assigned(d, c).length && !c.picked, "A crew is already on this report.");
      for (const other of d.cases) if (other.same === c.id) other.same = to.id;
      c.same = to.id;
      c.closed = "Same rescue as " + to.place;
      c.updated = Math.max(c.updated + 1, Date.now());
      return "Joined " + c.place + " with " + to.place;
    });
    res.json({ ok: true });
  });
  api.post("/cases/:id/approve", (req, res) => {
    const { city } = staff(res, true);
    const b = z.strictObject({ approved: z.boolean(), updated: z.number() }).parse(req.body);
    change("Administrator", city, (d) => {
      const c = d.cases.find((c) => c.id === req.params.id && c.city === city);
      check(c && !c.closed && c.updated === b.updated, "Report changed. Refresh and review it again.");
      check(b.approved || (!assigned(d, c).length && !c.picked), "A crew is already on this report.");
      c.approved = c.reviewed = b.approved;
      c.updated = Math.max(c.updated + 1, Date.now());
      return (b.approved ? "Approved" : "Approval removed") + " · " + c.place + " · " + c.id.slice(0, 6);
    });
    res.json({ ok: true });
  });
  api.post("/cases/:id/review", (req, res) => {
    const { city } = staff(res, true);
    const b = z
      .strictObject({
        priority: severity,
        close: z.string().trim().min(1).max(200).optional(),
        updated: z.number(),
      })
      .parse(req.body);
    change("Administrator", city, (d) => {
      const c = d.cases.find((c) => c.id === req.params.id && c.city === city);
      check(c && !c.closed && c.updated === b.updated, "Report changed. Refresh and review it again.");
      if (b.close) {
        check(
          !assigned(d, c).length && c.picked === c.safe,
          "Finish or remove pending stops and land passengers before closing.",
        );
        c.closed = b.close;
      }
      c.reviewed = true;
      c.priority = b.priority;
      c.updated = Math.max(c.updated + 1, Date.now());
      return (b.close ? "Closed · " + b.close : "Reviewed · " + b.priority) + " · " + c.id.slice(0, 6);
    });
    res.json({ ok: true });
  });

  const action = z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("assign"),
      updated: z.number().optional(),
      caseId: name,
      seats: z.int().positive(),
      first: z.boolean(),
      reliefId: name.optional(),
    }),
    z.strictObject({ action: z.literal("relief"), reliefId: name }),
    z.strictObject({ action: z.enum(["next", "remove", "depart", "arrive"]), caseId: name }),
    z.strictObject({
      action: z.literal("route"),
      caseId: name,
      via: z.array(point).max(12),
      updated: z.number(),
    }),
    z.strictObject({ action: z.literal("passed"), caseId: name, updated: z.number() }),
    z.strictObject({
      action: z.literal("pickup"),
      caseId: name,
      people: z.int().positive(),
      picked: z.int().min(0),
    }),
    z.strictObject({
      action: z.literal("land"),
      caseId: name,
      people: z.int().positive(),
      safe: z.int().min(0),
    }),
    z.strictObject({ action: z.literal("status"), paused: z.boolean() }),
    z.strictObject({ action: z.literal("position"), point: fix, source: z.enum(["gps", "manual"]) }),
  ]);
  type Action = z.infer<typeof action>;
  function shelterFor(d: State, city: string, from: { lat: number; lng: number }, seats = 1) {
    return nearestRelief(d.landmarks.filter((l) => l.city === city && l.kind === "relief"), from, seats);
  }
  api.post("/units/:id/action", (req, res) => {
    const who = staff(res);
    check(who.role === "admin" || who.unitId === req.params.id, "This boat belongs to another crew.", 403);
    const b = action.parse(req.body);
    const admin = who.role === "admin";
    if (["assign", "next", "remove", "route"].includes(b.action))
      check(admin, "Administrator access required.", 403);
    change(admin ? "Administrator" : (state.units.find((u) => u.id === who.unitId)?.name ?? "Operator"), who.city, (d) => {
      const u = d.units.find((u) => u.id === req.params.id && u.city === who.city);
      check(u, "Crew unavailable.", 404);
      if (admin && b.action === "depart") throw new Problem(403, "Only the assigned operator can confirm departure.");
      if (admin && manual(u) && ["arrive", "pickup", "land"].includes(b.action))
        throw new Problem(403, "Confirm the pickup or landing on the operator phone.");
      return act(d, u, b);
    });
    res.json({ ok: true });
  });
  function act(d: State, u: Unit, b: Action): string | void {
        if (b.action === "relief") {
          const to = d.landmarks.find((l) => l.id === b.reliefId && l.city === u.city && l.kind === "relief");
          check(to, "That relief point is not available.");
          u.reliefId = to.id;
          return u.name + " now heads to " + to.name;
        }
        if (b.action === "position") {
          // A manual pin or a long reporting gap breaks the GPS trail.
          if (b.source === "manual" || Date.now() - u.measured > 120000) u.trail = [];
          const prev = u.trail.at(-1);
          if (b.source === "gps" && (!prev || haversineKm(prev, b.point) > 0.003)) {
            u.trail.push(b.point);
            u.trail = u.trail.slice(-120);
          }
          u.point = b.point;
          u.source = b.source;
          u.measured = Date.now();
          return;
        }
        if (b.action === "status") {
          check(!b.paused || (!u.stops.length && !u.aboard.length), "Finish the route before going off duty.");
          u.paused = b.paused;
          return u.name + (b.paused ? " went off duty" : " is available");
        }
        const c = d.cases.find((c) => c.id === b.caseId && c.city === u.city);
        check(c && !c.closed, "Report is no longer active.");
        const stop = u.stops.find((p) => p.caseId === c.id);
        const label = u.name + " · " + c.place + " · " + c.id.slice(0, 6);
        if (b.action === "assign") {
          check(b.updated === undefined || b.updated === c.updated, "Report changed. Review the current request.");
          check(c.point, "Set the location of this report before sending a crew.");
          check(!u.paused && !stop, "This crew is unavailable or already assigned here.");
          check(b.seats <= u.capacity - sum(u.aboard) - sum(u.stops), "Not enough free seats.");
          check(b.seats <= c.people - c.picked - sum(assigned(d, c)), "Fewer people now need a place.");
          const next = { caseId: c.id, seats: b.seats };
          if (b.first) {
            if (u.stops[0]) delete u.stops[0].departed;
            u.stops.unshift(next);
            u.arrived = false;
          } else u.stops.push(next);
          c.reviewed = c.approved = true; // sending a crew accepts the report
          const to = d.landmarks.find((l) => l.id === b.reliefId && l.city === u.city && l.kind === "relief") ?? (u.reliefId ? undefined : shelterFor(d, u.city, c.point, b.seats));
          if (to) u.reliefId = to.id;
        } else if (b.action === "land") {
          const ride = u.aboard.find((p) => p.caseId === c.id);
          check(c.safe === b.safe && ride && b.people <= ride.seats, "Check the people still on board.");
          ride.seats -= b.people;
          c.safe += b.people;
          u.aboard = u.aboard.filter((p) => p.seats);
          const to = d.landmarks.find((l) => l.id === u.reliefId);
          if (to) to.sheltered = (to.sheltered ?? 0) + b.people;
          if (c.demo && c.safe === c.people) c.closed = "Everyone reached " + (to?.name ?? "safety");
          if (!u.aboard.length && !u.stops.length) delete u.reliefId;
        } else {
          check(stop, "Stop changed. Check the current route.");
          if (b.action === "next" || b.action === "remove") {
            if (b.action === "next" || u.stops[0] === stop) {
              if (u.stops[0]) delete u.stops[0].departed;
              u.arrived = false;
            }
            u.stops = u.stops.filter((p) => p !== stop);
            if (b.action === "next") u.stops.unshift(stop);
          } else if (b.action === "route") {
            check(
              b.updated === c.updated && !(u.stops[0] === stop && u.arrived),
              "This stop changed. Check the route again.",
            );
            stop.via = b.via;
          } else {
            check(stop === u.stops[0], "The administrator changed your next stop.");
            if (b.action === "passed") {
              check(
                b.updated === c.updated && stop.via?.length,
                "Route changed. Refresh before marking another point.",
              );
              stop.via.shift();
            }
            if (b.action === "depart") {
              check(!u.arrived && !stop.departed && c.point, "Check your current pickup before departing.");
              stop.departed = true;
            }
            if (b.action === "arrive") {
              delete stop.departed;
              check(!u.arrived, "Already at this stop.");
              u.arrived = true;
              stop.via = [];
            }
            if (b.action === "pickup") {
              check(
                u.arrived && c.picked === b.picked && b.people <= stop.seats,
                "Check arrival and reserved seats.",
              );
              const ride = u.aboard.find((p) => p.caseId === c.id);
              if (ride) ride.seats += b.people;
              else u.aboard.push({ caseId: c.id, seats: b.people });
              c.picked += b.people;
              stop.seats -= b.people;
              if (!stop.seats) {
                u.stops.shift();
                u.arrived = false;
              }
            }
          }
        }
        c.updated = Math.max(c.updated + 1, Date.now());
        const descriptions = {
          assign: "Assigned",
          next: "Rerouted",
          route: "Updated route",
          passed: "Passed waypoint",
          remove: "Removed stop",
          depart: "En route",
          arrive: "Arrived",
          pickup: "Picked up",
          land: "Landed",
        };
        return (
          descriptions[b.action] +
          ("people" in b ? " " + b.people : "seats" in b ? " " + b.seats : "") +
          " · " +
          label
        );
  }
  api.use((_req, res) => res.status(404).json({ error: "Unknown route." }));
  app.use(((err, _req, res, _next) => {
    const status =
      err instanceof Problem
        ? err.status
        : err instanceof z.ZodError || err.status === 400
          ? 400
          : err.status === 413
            ? 413
            : 500;
    res.status(status).json({
      error:
        err instanceof Problem
          ? err.message
          : status === 500
            ? "Unable to save. Please retry."
            : "Check the fields and try again.",
    });
  }) as express.ErrorRequestHandler);
  return app;
}
