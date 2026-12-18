import express from "express";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { CHANNELS } from "./types.ts";
import type { Result, RawReport } from "./types.ts";
import { CONFIG } from "./config.ts";
import { loadData } from "./data.ts";
import { liveDependencies } from "./runtime.ts";
import { Engine } from "./engine.ts";
import { SessionStore } from "./sessions.ts";

const text = z.string().trim().min(1).max(CONFIG.MAX_TEXT);
const note = z.string().trim().max(CONFIG.MAX_TEXT);
const key = z.string().trim().min(1).max(100);
const report = z.strictObject({ text, channel: z.enum(CHANNELS).optional(), sender_id: key.optional() });

export function createApp(store: SessionStore): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.get("/healthz", (_req, res) => res.json({ ok: true }));
  app.use(
    "/vendor/maplibre",
    express.static(fileURLToPath(new URL("../node_modules/maplibre-gl/dist/", import.meta.url)), { maxAge: "1d" }),
  );
  app.use(express.static(fileURLToPath(new URL("../public/", import.meta.url))));
  const api = express.Router();
  app.use("/api", api);
  api.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    const sid = req.get("x-session-id");
    if (!sid || !/^[A-Za-z0-9-]{8,64}$/.test(sid))
      return res.status(400).json({ error: "Invalid session id" });
    res.locals.engine = store.get(sid);
    next();
  });
  api.use(express.json({ limit: "6mb" }));
  api.get("/state", (_req, res) => {
    const e: Engine = res.locals.engine;
    e.advance(Date.now());
    res.json(e.state());
  });
  api.get("/audit/export", (_req, res) =>
    res.attachment("jalkavach-audit.json").json(res.locals.engine.exportAudit()),
  );
  for (const action of ["start", "pause", "resume", "reset"] as const) {
    api.post("/scenario/" + action, (_req, res) => {
      const engine: Engine = res.locals.engine;
      if (action === "start") engine.startScenario();
      else engine[action]();
      res.json({ ok: true });
    });
  }
  function post<T>(
    path: string,
    schema: z.ZodType<T>,
    handle: (e: Engine, body: T, id: string) => Result | RawReport,
  ) {
    api.post(path, (req, res) => {
      const body = schema.safeParse(req.body ?? {});
      if (!body.success) return res.status(400).json({ error: "Invalid request body" });
      const result = handle(res.locals.engine, body.data, String(req.params.id ?? ""));
      if ("ok" in result && !result.ok) return res.status(result.code).json({ error: result.error });
      res.json(result);
    });
  }
  post("/reports", report, (e, r) => e.inject(r));
  post("/unplaced/:id/place", z.strictObject({ place_id: key }), (e, b, id) => e.placeReport(id, b.place_id));
  post("/reports/:id/link", z.strictObject({ incident_id: key }), (e, b, id) =>
    e.linkReport(id, b.incident_id),
  );
  post("/proposals/:id/approve", z.strictObject({}), (e, _, id) => e.approve(id));
  post("/proposals/:id/reject", z.strictObject({ note }), (e, b, id) => e.reject(id, b.note));
  post("/assign", z.strictObject({ resource_id: key, incident_id: key, note }), (e, b) =>
    e.assign(b.resource_id, b.incident_id, b.note),
  );
  post("/questions/:id/reply", z.strictObject({ text }), (e, b, id) => e.reply(id, b.text));
  api.use((_req, res) => res.status(404).json({ error: "Unknown route" }));
  app.use(((err, _req, res, _next) => {
    const status = err.status === 413 ? 413 : err.status === 400 ? 400 : 500;
    res.status(status).json({ error: status === 500 ? "Simulation error" : "Invalid request" });
  }) as express.ErrorRequestHandler);
  return app;
}

if (import.meta.main) {
  const deps = liveDependencies(loadData());
  const port = Number(process.env.PORT ?? 3000);
  createApp(new SessionStore(() => new Engine(deps))).listen(port, "0.0.0.0", () =>
    console.log("JalKavach on port", port),
  );
}
