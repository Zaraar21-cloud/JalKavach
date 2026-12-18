import express from "express";
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { haversineKm } from "./geo.ts";
import { recent, reportMap, waterLevels } from "./report-map.ts";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const lat = z.number().min(-90).max(90),
  lng = z.number().min(-180).max(180);
const point = z.strictObject({ lat, lng });
const fix = point.extend({ accuracy: z.number().min(0).optional() });
const name = z.string().trim().min(1).max(80);
const note = z.string().trim().max(480);
const password = z.string().min(12).max(128);
const severity = z.enum(["critical", "urgent", "standard"]);
const report = z.strictObject({
  point: fix,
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
});
const unit = z.strictObject({
  name,
  kind: z.enum(["boat", "team"]),
  capacity: z.int().min(1).max(100),
  point,
  password,
});
const landmark = z.strictObject({ name, kind: z.enum(["office", "landmark"]), point });
const id = () => randomBytes(16).toString("hex");
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const hash = (secret: string, salt = id()) => salt + "." + scryptSync(secret, salt, 32).toString("hex");
const matches = (secret: string, saved: string) =>
  timingSafeEqual(Buffer.from(hash(secret, saved.split(".")[0])), Buffer.from(saved));
type Point = z.infer<typeof fix>;
type Case = z.infer<typeof report> & {
  id: string;
  owner: string;
  created: number;
  picked: number;
  safe: number;
  closed?: string;
  reviewed?: boolean;
  updated: number;
};
type Stop = { caseId: string; seats: number; via?: Point[] };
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
};
type State = {
  admin?: string;
  cases: Case[];
  units: Unit[];
  landmarks: (z.infer<typeof landmark> & { id: string })[];
  events: { at: number; by: string; text: string }[];
};
type Role = { role: "admin" | "operator"; unitId?: string; until: number };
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
export function operations(options: { file: string; adminKey?: string; localSetup?: boolean }) {
  const db = new DatabaseSync(options.file);
  db.exec("CREATE TABLE IF NOT EXISTS rescue (id INTEGER PRIMARY KEY, snapshot TEXT NOT NULL)");
  const row = db.prepare("SELECT snapshot FROM rescue WHERE id=1").get();
  let state: State = row
    ? JSON.parse(String(row.snapshot))
    : { cases: [], units: [], landmarks: [], events: [] };
  const save = db.prepare("INSERT OR REPLACE INTO rescue VALUES (1, ?)");
  const envAdmin = options.adminKey ? hash(password.parse(options.adminKey)) : undefined;
  const sessions = new Map<string, Role>();
  let lastDeskRead = 0;
  const limits = new Map<string, { count: number; expires: number }>();
  const app = express();
  app.disable("x-powered-by");
  app.locals.close = () => db.close();
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "geolocation=(self)",
      "X-Frame-Options": "DENY",
    });
    next();
  });
  app.get("/healthz", (_req, res) => res.json({ ok: true }));
  // Geometry is identical for every visitor. Compress once per process, then
  // let browsers revalidate stale copies using Express's entity tags.
  for (const name of ["campus", "base", "region"]) {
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
  ]) {
    const html = shell
      .replace('data-role="resident"', 'data-role="' + role + '"')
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
  const canSetup = (req: express.Request) =>
    !!options.localSetup &&
    !state.admin &&
    !envAdmin &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") &&
    ["localhost", "127.0.0.1", "[::1]"].includes(req.hostname) &&
    !req.get("x-forwarded-for");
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
    if (role) res.locals.staff = role;
    res.locals.token = token;
    if (req.method === "POST") {
      check(req.is("application/json"), "Use a JSON request.", 400);
      const key = req.ip + (req.path === "/login" ? "/login" : role ? "/staff" : "/reports");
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
    check(!admin || role.role === "admin", "Administrator access required.", 403);
    return role;
  }
  function change(by: string, action: (draft: State) => string | void) {
    const draft = structuredClone(state);
    const text = action(draft);
    if (text) draft.events.unshift({ text, by, at: Date.now() });
    save.run(JSON.stringify(draft));
    state = draft;
  }
  api.get("/access", (req, res) => res.json({ setup: canSetup(req), configured: !!(envAdmin || state.admin) }));
  api.post("/login", (req, res) => {
    const b = z
      .strictObject({
        role: z.enum(["admin", "operator"]),
        password,
        name: name.optional(),
        setup: z.boolean().optional(),
      })
      .parse(req.body);
    if (b.role === "admin" && b.setup) {
      check(canSetup(req), "Local setup is unavailable.", 403);
      change("Administrator", (d) => {
        d.admin = hash(b.password);
        return "Set up the rescue desk";
      });
    }
    const u = b.role === "operator" ? state.units.find((u) => u.name === b.name) : undefined;
    const saved = b.role === "admin" ? envAdmin || state.admin : u?.auth;
    check(saved && matches(b.password, saved), "Check the name and passphrase.", 401);
    const token = id() + id();
    sessions.set(digest("Bearer " + token), { role: b.role, unitId: u?.id, until: Date.now() + 8 * 3600000 });
    res.json({ token });
  });
  api.post("/logout", (_req, res) => {
    sessions.delete(res.locals.token);
    res.json({ ok: true });
  });

  api.get("/flood-map", (_req, res) => res.json(reportMap(state.cases)));
  api.post("/nearby", (req, res) => {
    const p = point.parse(req.body);
    const now = Date.now();
    const count = state.cases.filter((c) => recent(c, now) && haversineKm(c.point, p) <= 1).length;
    res.json({ count });
  });
  api.get("/mine", (_req, res) => {
    res.set("X-Desk-Active", Date.now() - lastDeskRead < 30000 ? "yes" : "no");
    res.json(
      state.cases
        .filter((c) => c.owner === res.locals.owner)
        .map((c) => {
          const { owner, ...own } = c;
          return { ...own, assigned: sum(assigned(state, c)) };
        })
        .reverse(),
    );
  });
  api.post("/reports", (req, res) => {
    const b = report.parse(req.body);
    const owner = res.locals.owner,
      now = Date.now(),
      ref = id();
    check(
      !state.cases.some(
        (c) =>
          c.owner === owner &&
          !c.closed &&
          now - c.created < 30000 &&
          c.people === b.people &&
          haversineKm(b.point, c.point) < 0.05,
      ),
      "You already sent this report. Check My reports.",
    );
    change("Resident", (d) => {
      d.cases.push({ ...b, owner, id: ref, picked: 0, safe: 0, created: now, updated: now });
      return "Received " + (b.people ? "rescue request" : "flood report") + " · " + ref.slice(0, 6);
    });
    res.status(201).json({ id: ref });
  });
  api.post("/cases/:id/cancel", (req, res) => {
    change("Resident", (d) => {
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

  api.get("/desk", (_req, res) => {
    const who = staff(res);
    if (who.role === "admin") lastDeskRead = Date.now();
    const units = state.units
      .filter((u) => who.role === "admin" || u.id === who.unitId)
      .map(({ auth, ...u }) => u);
    const visible = new Set(units.flatMap((u) => [...u.stops, ...u.aboard].map((p) => p.caseId)));
    const cases = state.cases
      .filter((c) => who.role === "admin" || visible.has(c.id))
      .sort((a, b) => priority[a.priority] - priority[b.priority] || a.created - b.created)
      .map((c) => {
        const { owner, ...safe } = c;
        return { ...safe, assigned: sum(assigned(state, c)) };
      });
    res.json({
      role: who.role,
      units,
      cases,
      landmarks: state.landmarks,
      events: who.role === "admin" ? state.events.slice(0, 200) : [],
    });
  });
  api.post("/landmarks", (req, res) => {
    staff(res, true);
    const b = landmark.parse(req.body);
    change("Administrator", (d) => {
      d.landmarks.push({ id: id(), ...b });
      return "Added " + b.name;
    });
    res.json({ ok: true });
  });
  api.post("/landmarks/:id/remove", (req, res) => {
    staff(res, true);
    change("Administrator", (d) => {
      const item = d.landmarks.find((l) => l.id === req.params.id);
      check(item, "That landmark is no longer available.");
      d.landmarks = d.landmarks.filter((l) => l.id !== item.id);
      return "Removed " + item.name;
    });
    res.json({ ok: true });
  });
  api.post("/units", (req, res) => {
    staff(res, true);
    const b = unit.parse(req.body);
    change("Administrator", (d) => {
      check(
        !d.units.some((u) => u.name.toLowerCase() === b.name.toLowerCase()),
        "That crew name is already in use.",
      );
      const { password, ...u } = b;
      d.units.push({
        ...u,
        id: id(),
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
  api.post("/cases/:id/review", (req, res) => {
    staff(res, true);
    const b = z
      .strictObject({
        priority: severity,
        close: z.string().trim().min(1).max(200).optional(),
        updated: z.number(),
      })
      .parse(req.body);
    change("Administrator", (d) => {
      const c = d.cases.find((c) => c.id === req.params.id);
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
      caseId: name,
      seats: z.int().positive(),
      first: z.boolean(),
    }),
    z.strictObject({ action: z.enum(["next", "remove", "arrive"]), caseId: name }),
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
  api.post("/units/:id/action", (req, res) => {
    const who = staff(res);
    check(who.role === "admin" || who.unitId === req.params.id, "This boat belongs to another crew.", 403);
    const b = action.parse(req.body);
    const admin = who.role === "admin";
    if (["assign", "next", "remove", "route"].includes(b.action))
      check(admin, "Administrator access required.", 403);
    change(
      admin ? "Administrator" : (state.units.find((u) => u.id === who.unitId)?.name ?? "Operator"),
      (d) => {
        const u = d.units.find((u) => u.id === req.params.id);
        check(u, "Crew unavailable.", 404);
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
        const c = d.cases.find((c) => c.id === b.caseId);
        check(c && !c.closed, "Report is no longer active.");
        const stop = u.stops.find((p) => p.caseId === c.id);
        const label = u.name + " · " + c.place + " · " + c.id.slice(0, 6);
        if (b.action === "assign") {
          check(!u.paused && !stop, "This crew is unavailable or already assigned here.");
          check(b.seats <= u.capacity - sum(u.aboard) - sum(u.stops), "Not enough free seats.");
          check(b.seats <= c.people - c.picked - sum(assigned(d, c)), "Fewer people now need a place.");
          const next = { caseId: c.id, seats: b.seats };
          if (b.first) {
            u.stops.unshift(next);
            u.arrived = false;
          } else u.stops.push(next);
          c.reviewed = true;
        } else if (b.action === "land") {
          const ride = u.aboard.find((p) => p.caseId === c.id);
          check(c.safe === b.safe && ride && b.people <= ride.seats, "Check the people still on board.");
          ride.seats -= b.people;
          c.safe += b.people;
          u.aboard = u.aboard.filter((p) => p.seats);
        } else {
          check(stop, "Stop changed. Check the current route.");
          if (b.action === "next" || b.action === "remove") {
            if (b.action === "next" || u.stops[0] === stop) u.arrived = false;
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
            if (b.action === "arrive") {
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
      },
    );
    res.json({ ok: true });
  });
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
