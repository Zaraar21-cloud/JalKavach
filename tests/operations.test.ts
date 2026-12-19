import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { operations } from "../src/operations.ts";
import { reportMap, HOURS } from "../src/report-map.ts";
import { listen } from "./helpers/app.ts";

const point = { lat: 17.38, lng: 78.5 };
const secret = () => randomBytes(18).toString("hex");
const password = secret();
const report = { point, place: "Bridge", people: 4, priority: "urgent", phone: "", details: "Test only" };
function client(base: string, key = secret()) {
  let auth = "";
  return async (path: string, body?: unknown, status = 200) => {
    const res = await fetch(base + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: { "x-session-id": key, "Content-Type": "application/json", Authorization: auth },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await res.json();
    assert.equal(res.status, status, path + " " + (result.error ?? ""));
    if (result.token) auth = "Bearer " + result.token;
    return result;
  };
}
async function desk(t: TestContext) {
  const app = operations({ file: ":memory:", adminKey: password });
  t.after(() => app.locals.close());
  const url = await listen(app);
  const admin = client(url);
  await admin("login", { role: "admin", password });
  return { admin, url, visitor: client(url) };
}

test("resident root and dedicated staff URLs do not expose role navigation", async (t) => {
  const { url } = await desk(t);
  for (const [path, role] of [
    ["/", "resident"],
    ["/resident", "resident"],
    ["/admin", "admin"],
    ["/operator", "operator"],
  ]) {
    const page = await (await fetch(url + path)).text();
    assert.match(page, new RegExp('data-role="' + role + '"'));
    assert.doesNotMatch(page, /id="roles"|href="\/(?:admin|operator)"[^>]+>\s*(?:Administrator|Operator)/);
    assert.match(page, /class="credits"/);
  }
  const map = await (await fetch(url + "/map.js")).text();
  assert.doesNotMatch(map, /tile\.openstreetmap|type:\s*"raster"/);
  for (const layer of ["campus", "region"]) {
    const result = await fetch(url + "/geo/" + layer + ".json");
    assert.equal(result.status, 200);
    assert.ok((await result.json()).features.length > 0);
  }
});

test("flood map ages out reports and deduplicates one browser without inventing depth", () => {
  const now = 40_000_000;
  const row = { owner: "a", point: { lat: 17.455255, lng: 78.666539 }, created: now - 1000 };
  const old = { ...row, owner: "b", created: now - HOURS * 3600000, depth: "chest" as const };
  assert.deepEqual(reportMap([row, old, { ...row, owner: "c", closed: "withdrawn" }], now).cells, [
    { lat: 17.455, lng: 78.667, level: 0, count: 1 },
  ]);
  const result = reportMap([row, { ...row, depth: "ankle" }, { ...row, owner: "b", depth: "waist" }], now);
  assert.deepEqual(result.cells, [{ lat: 17.455, lng: 78.667, level: 3, count: 2 }]);
});

test("only public grid values reach another resident, with updated heat after withdrawal", async (t) => {
  const { visitor, url } = await desk(t);
  const other = client(url);
  const b = {
    ...report,
    place: "Private address",
    phone: "12345678",
    point: { lat: 17.455259, lng: 78.666531 },
  };
  await visitor("reports", { ...b, depth: "unknown-level" }, 400);
  const { id } = await visitor("reports", { ...b, depth: "knee" }, 201);
  await client(url)("reports", { ...b, priority: "critical" }, 201);
  assert.deepEqual(await other("flood-map"), {
    hours: 6,
    cells: [{ lat: 17.455, lng: 78.667, level: 2, count: 2 }],
  });
  await visitor("cases/" + id + "/cancel", {});
  assert.deepEqual((await other("flood-map")).cells, [{ lat: 17.455, lng: 78.667, level: 0, count: 1 }]);
});

test("staff and resident scopes, report warning radius, stale review and no scenario endpoints", async (t) => {
  const { url, admin, visitor } = await desk(t);
  const outsider = client(url);
  await outsider("desk", undefined, 401);
  await outsider("scenario/start", {}, 404);
  await outsider("login", { role: "admin", password, setup: true }, 403);
  await outsider("reports", { ...report, point: { ...point, lat: 92 } }, 400);
  const { id } = await visitor("reports", report, 201);
  await visitor("reports", report, 409);
  assert.deepEqual(await outsider("mine"), []);
  await outsider("cases/" + id + "/cancel", {}, 404);
  assert.deepEqual(await outsider("nearby", point), { count: 1 });
  assert.deepEqual(await outsider("nearby", { ...point, lat: 18 }), { count: 0 });
  const c = (await admin("desk")).cases[0];
  assert.ok(!("owner" in c));
  const review = { priority: "standard", updated: c.updated };
  await admin("cases/" + id + "/review", review);
  await admin("cases/" + id + "/review", review, 409);
  await visitor("cases/" + id + "/cancel", {});
  assert.deepEqual(await outsider("nearby", point), { count: 0 });
  await admin("logout", {});
  await admin("desk", undefined, 401);
});

test("8-seat boat picks up four and reroutes, with double booking and stale boarding rejected", async (t) => {
  const { url, admin, visitor } = await desk(t);
  const a = (await visitor("reports", report, 201)).id;
  const b = (await client(url)("reports", { ...report, place: "School", priority: "critical", people: 6 }, 201))
    .id;
  for (const name of ["Alpha", "Bravo"])
    await admin("units", { name, capacity: 8, kind: "boat", point, password }, 201);
  const { cases, units } = await admin("desk");
  assert.equal(cases[0].id, b);
  assert.ok(!("auth" in units[0]));
  const crew = client(url);
  await crew("login", { name: "Alpha", password, role: "operator" });
  const act = "units/" + units[0].id + "/action",
    other = "units/" + units[1].id + "/action";
  const assign = (caseId: string, seats: number) => ({ action: "assign", caseId, seats, first: true });
  await crew(act, assign(a, 4), 403);
  await crew(other, { action: "position", point, source: "gps" }, 403);
  await admin(act, assign(a, 4));
  await visitor("cases/" + a + "/raise", {});
  const reminded = await crew("desk");
  assert.equal(reminded.cases[0].assigned, 4);
  assert.ok(reminded.cases[0].raisedAt);
  assert.equal(reminded.units[0].stops[0].caseId, a);
  const depart = { action: "depart", caseId: a };
  await admin(act, depart, 403);
  await crew(act, { ...depart, caseId: b }, 409);
  await crew(act, depart);
  await crew(act, depart, 409);
  assert.equal((await admin("desk")).cases.find((c: { id: string }) => c.id === a).enRoute, true);
  await admin(other, assign(a, 1), 409);
  const stamp = (await admin("desk")).cases.find((c: { id: string }) => c.id === a).updated;
  const route = { action: "route", caseId: a, via: [{ lat: 17.381, lng: 78.501 }], updated: stamp };
  await crew(act, route, 403);
  await admin(act, route);
  await admin(act, route, 409);
  const withRoute = await crew("desk");
  assert.deepEqual(withRoute.units[0].stops[0].via, route.via);
  const passed = { action: "passed", caseId: a, updated: withRoute.cases[0].updated };
  await crew(act, passed);
  await crew(act, passed, 409);
  assert.deepEqual(
    (await crew("desk")).cases.map((c: { id: string }) => c.id),
    [a],
  );
  await visitor("cases/" + a + "/cancel", {}, 409);
  const pickup = { action: "pickup", caseId: a, people: 4, picked: 0 };
  await crew(act, pickup, 409);
  await crew(act, { action: "arrive", caseId: a });
  await crew(act, depart, 409);
  assert.equal((await crew("desk")).cases[0].arrived, true);
  assert.ok(!(await crew("desk")).cases[0].enRoute);
  await crew(act, pickup);
  await crew(act, pickup, 409);
  await admin(act, assign(b, 5), 409);
  await admin(act, assign(b, 4));
  await crew(act, { action: "position", point, source: "gps" });
  assert.equal((await admin("desk")).units[0].trail.length, 1);
  await crew(act, { action: "position", point: { ...point, lat: 17.382 }, source: "gps" });
  const boat = (await admin("desk")).units[0];
  assert.deepEqual(boat.stops, [{ caseId: b, seats: 4 }]);
  assert.deepEqual(boat.aboard, [{ caseId: a, seats: 4 }]);
  assert.equal(boat.trail.length, 2);
  await crew(act, { action: "status", paused: true }, 409);
  const land = { action: "land", caseId: a, people: 4, safe: 0 };
  await crew(act, land);
  await crew(act, land, 409);
  assert.equal((await visitor("mine"))[0].safe, 4);
  await admin(act, { action: "remove", caseId: b });
  assert.equal((await admin("desk")).cases[0].assigned, 0);
});

test("local first setup and submitted reports persist across a SQLite reopen", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "jal-test-"));
  const file = join(dir, "desk.sqlite");
  const owner = secret();
  try {
    for (const first of [true, false]) {
      const app = operations({ file, localSetup: true });
      try {
        const url = await listen(app);
        const a = client(url),
          v = client(url, owner);
        assert.equal((await a("access")).setup, first);
        await a("login", { role: "admin", password, setup: first });
        if (first) await v("reports", report, 201);
        assert.equal((await a("desk")).cases.length, 1);
        assert.equal((await v("mine")).length, 1);
      } finally {
        app.locals.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a report without a location is kept, never placed by guesswork, and pinned only by its sender or the desk", async (t) => {
  const { admin, url, visitor } = await desk(t);
  const { point: _none, ...lost } = report;
  const { id } = await visitor("reports", { ...lost, city: "hyderabad" }, 201);
  await visitor("reports", lost, 409);
  await client(url)("reports", { ...lost, city: "atlantis", people: 2 }, 201); // one desk, so it goes there
  assert.equal((await visitor("mine"))[0].point, undefined);
  assert.equal((await visitor("nearby", point)).count, 0);
  assert.equal((await visitor("flood-map")).cells.length, 0);
  await client(url)("cases/" + id + "/locate", point, 404);
  await visitor("cases/" + id + "/locate", { lat: 12.97, lng: 77.59 }, 422);
  await visitor("cases/" + id + "/locate", point);
  await admin("cases/" + id + "/locate", point, 409);
  const c = (await admin("desk")).cases.find((c: any) => c.id === id);
  assert.deepEqual([c.point.lat, c.located], [point.lat, "resident"]);
});

test("only the administrator approves, and closing a false report never approves it", async (t) => {
  const { admin, url, visitor } = await desk(t);
  const { id } = await visitor("reports", report, 201);
  const other = (await client(url)("reports", { ...report, place: "School" }, 201)).id;
  const read = async (key: string) => (await admin("desk")).cases.find((c: any) => c.id === key);
  const { updated } = await read(id);
  await visitor("cases/" + id + "/approve", { approved: true, updated }, 401);
  await admin("cases/" + id + "/approve", { approved: true, updated });
  await admin("cases/" + id + "/approve", { approved: true, updated }, 409);
  assert.equal((await read(id)).approved, true);
  await admin("cases/" + id + "/approve", { approved: false, updated: (await read(id)).updated });
  assert.equal((await read(id)).approved, false);
  await admin("cases/" + other + "/review", { priority: "standard", updated: (await read(other)).updated, close: "False report" });
  assert.deepEqual([(await read(other)).reviewed, (await read(other)).approved], [true, undefined]);
});

test("only the reporter can raise a pending rescue, once per five minutes, without duplicating it", async t => {
  const { admin, visitor, url } = await desk(t);
  await visitor("reports", report, 201);
  const [c] = await visitor("mine");
  const path = "cases/" + c.id + "/raise";
  await client(url)(path, {}, 404);
  await visitor(path, {});
  await visitor(path, {}, 429);
  const d = await admin("desk");
  assert.equal(d.cases.length, 1);
  assert.equal(d.cases[0].id, c.id);
  assert.equal(d.cases[0].created, c.created);
  assert.ok(d.cases[0].raisedAt);
  assert.equal(d.cases[0].raisedAt, (await visitor("mine"))[0].raisedAt);
  await visitor("cases/" + c.id + "/cancel", {});
  await visitor(path, {}, 409);
});
