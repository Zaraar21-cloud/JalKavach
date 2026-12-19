import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AiGateway } from "../src/ai/gateway.ts";
import { loadCity } from "../src/city.ts";
import { GAP_MS, type Demo } from "../src/demo.ts";
import { assess, type DeskCase, type DeskInput } from "../src/desk-ai.ts";
import { operations } from "../src/operations.ts";
import { along, metres, Roads } from "../src/roads.ts";
import { cacheOnlyGateway } from "../src/runtime.ts";
import { listen } from "./helpers/app.ts";

const key = "owner-passphrase-1", cityKey = "city-passphrase-1";
const home = loadCity();
function client(base: string) {
  const session = randomBytes(24).toString("hex");
  let auth = "";
  return async (path: string, body?: unknown, status = 200) => {
    const res = await fetch(base + "/api/" + path, { method: body ? "POST" : "GET", headers: { "x-session-id": session, "Content-Type": "application/json", Authorization: auth }, body: body ? JSON.stringify(body) : undefined });
    const result = await res.json();
    assert.equal(res.status, status, path + " " + (result.error ?? ""));
    if (result.token) auth = "Bearer " + result.token;
    return result;
  };
}
async function open(t: TestContext, options: Partial<Parameters<typeof operations>[0]> = {}) {
  const app = operations({ file: ":memory:", adminKey: key, random: () => 0, ...options });
  t.after(() => app.locals.close());
  const url = await listen(app), admin = client(url);
  await admin("login", { role: "admin", city: "hyderabad", password: key });
  return { url, admin, demo: app.locals.demo() as Demo };
}
const settle = async (admin: ReturnType<typeof client>, ready: (d: any) => boolean) => {
  for (let i = 0; i < 100; i++) {
    const d = await admin("desk");
    if (ready(d)) return d;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw Error("The desk never settled");
};
const at = (lat: number, lng: number) => ({ lat, lng });

test("showcase sign-in opens Hyderabad exactly once and fixed codes cannot unlock a normal desk", async (t) => {
  const app = operations({ file: ":memory:", showcase: { phoneOrigin: "http://192.168.1.8:3000" } });
  t.after(() => app.locals.close());
  const url = await listen(app), admin = client(url), operator = client(url);
  const access = await admin("access");
  assert.equal(access.setup, false);
  assert.equal(access.quickCode, "4826");
  assert.equal((await admin("city")).demo, false);
  const login = { role: "admin", city: "hyderabad", password: access.quickCode };
  await admin("login", { ...login, city: "chennai" }, 403);
  await admin("login", { ...login, role: "super" }, 403);
  await admin("login", { ...login, password: "0000" }, 401);
  await admin("login", login);
  const desk = await admin("desk");
  assert.equal(desk.demo.on, true);
  assert.equal(desk.cases.length, home.demo.opening);
  assert.ok(desk.units.some((u: any) => u.demo && u.stops.length));
  await admin("login", login);
  assert.deepEqual((await admin("desk")).cases.map((c: any) => c.id), desk.cases.map((c: any) => c.id));
  assert.equal((await admin("pair")).origin, "http://192.168.1.8:3000");
  await operator("login", { role: "operator", name: "Boat 7", password: "2718" });
  await operator("pair", undefined, 403);
  const normal = await open(t);
  await client(normal.url)("login", login, 400);
  assert.equal((await normal.admin("desk")).cases.length, 0);
  assert.throws(() => operations({ file: "should-never-open.sqlite", showcase: { phoneOrigin: null } }), /memory/);
});

test("phone access never offers the host shortcut and the pairing codes only link to the two public pages", async (t) => {
  const app = operations({ file: ":memory:", showcase: { phoneOrigin: "http://192.168.1.5:3000" } });
  t.after(() => app.locals.close());
  const url = await listen(app);
  const headers = { "x-session-id": randomBytes(24).toString("hex"), "x-forwarded-for": "192.168.1.20", "Content-Type": "application/json" };
  const access = await (await fetch(url + "/api/access", { headers })).json();
  assert.equal(access.quickCode, undefined);
  const result = await fetch(url + "/api/login", { method: "POST", headers, body: JSON.stringify({ role: "admin", city: "hyderabad", password: "4826" }) });
  assert.equal(result.status, 403);
  const phone = client(url);
  await phone("pair", undefined, 401);
  await phone("login", { role: "operator", password: "2718", name: "Boat 1" }, 403);
  const admin = client(url);
  await admin("login", { role: "admin", password: "4826" });
  const pair = await admin("pair");
  assert.ok(pair.operator.startsWith("data:image/gif;base64,") && pair.resident !== pair.operator);
  assert.equal(pair.unit, "Boat 7");
  assert.equal(pair.code, "2718");
  await admin("demo", { action: "stop" });
  await admin("login", { role: "admin", password: "4826" });
  assert.equal((await admin("desk")).demo.on, false);
});

test("all seven boats transfer between automatic and exclusive human control", async t => {
  const app = operations({ file: ":memory:", showcase: { phoneOrigin: null } });
  t.after(() => app.locals.close());
  const url = await listen(app), admin = client(url), operator = client(url);
  const names = (await operator("access")).boats.map((u: any) => u.name);
  assert.deepEqual(names, Array.from({length: 7}, (_, i) => "Boat " + (i + 1)));
  await admin("login", { role: "admin", password: "4826" });
  await operator("login", { role: "operator", name: "Team 1" }, 403);
  for (const name of names) {
    const login = { role: "operator", name };
    await operator("login", login);
    if (name === "Boat 1") await client(url)("login", login, 409);
    const u = (await operator("desk")).units[0];
    assert.ok(u.operator && u.name === name);
    app.locals.demo().tick(Date.now(), 1);
    assert.deepEqual((await operator("desk")).units[0].point, u.point);
    await operator("logout", {});
    assert.ok(!(await admin("desk")).units.find((x: any) => x.name === name).operator);
  }
});

test("Boat 7 accepts a scenario pickup and stays under operator control", async (t) => {
  const app = operations({ file: ":memory:", showcase: { phoneOrigin: null } });
  t.after(() => app.locals.close());
  const url = await listen(app), admin = client(url), boat = client(url);
  await boat("login", { role: "operator", name: "Boat 7" });
  await admin("login", { role: "admin", city: "hyderabad", password: "4826" });
  const d = await admin("desk");
  const c = d.cases.find((x: any) => !x.device && x.point && !x.closed && x.people > x.assigned + x.picked);
  const path = "units/" + (await boat("desk")).units[0].id + "/action";
  await admin(path, { action: "assign", caseId: c.id, seats: 1, first: true, updated: c.updated });
  await boat(path, { action: "depart", caseId: c.id });
  app.locals.demo().tick(Date.now(), 10000);
  const after = await boat("desk");
  assert.equal(after.units[0].stops[0].caseId, c.id);
  assert.equal(after.units[0].arrived, false);
  assert.equal(after.cases[0].enRoute, true);
  await boat(path, { action: "arrive", caseId: c.id });
});

test("a phone report stays with the human operator through assignment, boarding and landing", async (t) => {
  const app = operations({ file: ":memory:", showcase: { phoneOrigin: null } });
  t.after(() => app.locals.close());
  const url = await listen(app), admin = client(url), boat = client(url), person = client(url);
  await boat("login", { role: "operator", name: "Boat 7", password: "2718" });
  const operator = (await boat("desk")).units[0];
  await person("reports", { place: "Test jetty", people: 4, priority: "urgent", phone: "", details: "Test only", point: at(17.38, 78.5) }, 201);
  await admin("login", { role: "admin", city: "hyderabad", password: "4826" });
  const d = await admin("desk"), c = d.cases.find((c: any) => c.device);
  assert.ok(c.demo && d.operatorOnline);
  assert.equal((await boat("desk")).cases.length, 0);
  const path = "units/" + operator.id + "/action";
  const assign = { action: "assign", caseId: c.id, seats: 4, first: true, updated: c.updated };
  const other = "units/" + d.units.find((u: any) => !u.operator && u.kind === "boat" && !u.stops.length && u.capacity >= 4).id + "/action";
  await admin(other, assign);
  await admin(other, { action: "remove", caseId: c.id });
  assign.updated = (await admin("desk")).cases.find((x: any) => x.id === c.id).updated;
  await admin(path, assign);
  await admin(path, assign, 409);
  await admin(path, { action: "arrive", caseId: c.id }, 403);
  app.locals.demo().tick(Date.now(), 10000);
  assert.equal((await boat("desk")).units[0].arrived, false);
  assert.equal((await person("mine"))[0].assigned, 4);
  await boat(path, { action: "arrive", caseId: c.id });
  assert.equal((await person("mine"))[0].arrived, true);
  await boat(path, { action: "pickup", people: 4, picked: 0, caseId: c.id });
  assert.equal((await person("mine"))[0].picked, 4);
  await boat(path, { action: "land", caseId: c.id, people: 4, safe: 0 });
  assert.equal((await person("mine"))[0].safe, 4);
  await admin("demo", { action: "clear" });
  assert.equal((await admin("desk")).cases.length, 0);
  assert.equal((await boat("desk")).units.length, 1);
  await admin("demo", { action: "start" });
  assert.equal((await admin("desk")).cases.length, home.demo.opening);
});
const row = (id: string, extra: Partial<DeskCase>): DeskCase => ({ id, owner: id, place: "Moosa Nagar", details: "", point: at(17.3796, 78.4945), people: 6, picked: 0, depth: "waist", created: 1_000_000, ...extra });
const input = (cases: DeskCase[]): DeskInput => ({ cases, now: 1_600_000, localities: home.localities, relief: [{ id: "full", name: "Full", point: at(17.3797, 78.4946), capacity: 5, sheltered: 3 }, { id: "hall", name: "Hall", point: at(17.3769, 78.4969), capacity: 150 }],
  units: [{ id: "b1", name: "Boat 1", kind: "boat", capacity: 8, point: at(17.3838, 78.4903), paused: false, stops: [], aboard: [{ caseId: "other", seats: 4 }] }] });

test("Hyderabad starts with its recorded shelters and floods, and the public sees them", async (t) => {
  const { url, admin } = await open(t);
  const city = await client(url)("city");
  assert.equal(city.demo, false);
  assert.ok(city.floods.length >= 10 && city.floods.every((f: any) => /^https:/.test(f.source)));
  assert.deepEqual(city.relief.map((r: any) => r.name).sort(), home.places.filter((p) => p.kind === "relief").map((p) => p.name).sort());
  const d = await admin("desk");
  assert.equal(d.city.name, "Hyderabad");
  assert.deepEqual([d.cases.length, d.units.length], [0, 0]);
});

test("the super administrator adds a city and its administrator cannot see another city", async (t) => {
  const { url, admin } = await open(t);
  const owner = client(url), local = client(url), person = client(url);
  await admin("cities", undefined, 403);
  await owner("login", { role: "super", password: cityKey }, 401);
  await owner("login", { role: "super", password: key });
  await owner("desk", undefined, 403);
  const { id } = await owner("cities", { name: "Warangal", state: "Telangana", center: at(17.9689, 79.5941), password: cityKey }, 201);
  await owner("cities", { name: "Warangal", state: "Telangana", center: at(17.9689, 79.5941), password: cityKey }, 409);
  await local("login", { role: "admin", city: "hyderabad", password: cityKey }, 401);
  await local("login", { role: "admin", city: id, password: cityKey });
  const report = { place: "Fort road", people: 3, priority: "urgent", phone: "", details: "Test only" };
  await person("reports", { ...report, point: at(17.97, 79.6) }, 201);
  await person("reports", { ...report, point: at(12.97, 77.59) }, 422);
  assert.equal((await local("desk")).cases.length, 1);
  assert.equal((await admin("desk")).cases.length, 0);
  await local("demo", { action: "start" }, 404);
  assert.deepEqual((await owner("cities")).cities.map((c: any) => [c.id, c.open]), [["hyderabad", 0], ["warangal", 1]]);
  await owner("cities/warangal/access", { password: "another-passphrase" });
  await local("desk", undefined, 401);
});

test("records saved before cities existed stay on the Hyderabad desk", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jal-old-")), file = join(dir, "desk.sqlite");
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE rescue (id INTEGER PRIMARY KEY, snapshot TEXT NOT NULL)");
  const report = { id: "c1", owner: "o", point: at(17.38, 78.5), place: "Bridge", details: "", priority: "urgent", people: 2, phone: "", picked: 0, safe: 0, created: Date.now(), updated: 1 };
  old.prepare("INSERT INTO rescue VALUES (1, ?)").run(JSON.stringify({ cases: [report], units: [], landmarks: [{ id: "l1", name: "My office", kind: "office", point: at(17.4, 78.5) }], events: [] }));
  old.close();
  const app = operations({ file, adminKey: key });
  try {
    const admin = client(await listen(app));
    await admin("login", { role: "admin", password: key });
    const d = await admin("desk");
    assert.deepEqual(d.cases.map((c: any) => c.id), ["c1"]);
    assert.ok(d.landmarks.some((l: any) => l.name === "My office") && d.landmarks.some((l: any) => l.kind === "relief"));
  } finally {
    app.locals.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("forwards count once and wait for a check, while repeats and conflicts are pointed out", async () => {
  const rumour = "FORWARDED AS RECEIVED: the dam has broken!! Hundreds washed away at Chaderghat. Share with everyone fast!!!";
  const brief = await assess(input([
    row("a", { details: "6 of us on the roof with two children. Water is waist high." }),
    row("b", { details: "I can see a family of 6 on a roof.", point: at(17.3798, 78.4947), created: 1_060_000 }),
    ...["r1", "r2", "r3"].map((id, i) => row(id, { details: rumour, people: 300, depth: "chest", place: "Chaderghat", point: at(17.3815 + i / 1e4, 78.4885), created: 1_100_000 + i * 60_000 })),
  ]), cacheOnlyGateway(), null);
  assert.deepEqual([brief.cases.r3.reports, brief.cases.r3.sources, brief.cases.r3.tier], [3, 1, "weak"]);
  assert.deepEqual(brief.cases.b.maybe, ["a"]);
  assert.equal(brief.order[0], "a");
  const [next] = brief.suggestions;
  // Four of eight seats are taken, so only four more are offered. The fuller shelter is passed over.
  assert.deepEqual([next.unitId, next.caseId, next.seats, next.reliefId, next.source], ["b1", "a", 4, "hall", "rule"]);
  assert.match(next.reason, /6 people, waist-deep water, someone who needs extra care/);
  assert.ok(brief.checks.some((c) => c.about === "existence"));
  assert.ok(!brief.suggestions.some((s) => s.caseId.startsWith("r")));
});

test("an all-clear only touches the rescue right beside it, never a newer one down the road", async () => {
  const lane = at(17.3829, 78.4993), safe = { details: "Water has gone down and everyone is safe now. No need of boats.", people: 0, depth: "ankle" };
  const brief = await assess(input([
    row("lane", { details: "11 people waiting on the terrace", people: 11, point: lane }),
    row("road", { details: "3 of us on the roof", people: 3, point: at(17.3841, 78.5012), created: 1_200_000 }),
    row("clear", { ...safe, point: at(17.383, 78.4995), created: 1_300_000 }),
    row("stray", { ...safe, point: at(17.3795, 78.4975), created: 1_300_000 }),
  ]), cacheOnlyGateway(), null);
  assert.ok(brief.cases.lane.flags.some((f) => /everyone is safe/.test(f)));
  assert.deepEqual(brief.cases.road.flags, []);
  assert.equal(brief.cases.stray.same, null);
  assert.ok(brief.checks.some((c) => c.caseId === "lane" && c.about === "resolution"));
});

test("Gemini's reading adds a translation and flags a message that disagrees with its form", async () => {
  const ai: AiGateway = {
    stats: () => ({ live_calls: 1, failures: 0, last_model: "test", degraded: false }),
    embed: async (texts) => texts.map(() => [1, 0]),
    async generateJson(req) {
      const body = JSON.parse(String(req.input));
      if (req.task !== "understand") return req.schema.parse({ items: [] });
      return req.schema.parse({ items: body.reports.map((r: any) => ({ report_id: r.report_id, language: "Telugu", english_summary: "Nine people are stuck in Tolichowki.", need_type: "rescue", place_id: "tolichowki", location_text: "Tolichowki", ask_back: "", people_count: 9, vulnerable: false, water_level: "waist", firsthand: true, forwarded: false, checkable_detail: true, observed_minutes_ago: -1, all_clear_scope: "not_applicable" })) });
    },
  };
  const { cases } = await assess(input([row("a", { details: "Tolichowki lo 9 mandi unnaru" })]), ai, null);
  assert.deepEqual([cases.a.source, cases.a.language, cases.a.summary], ["live", "Telugu", "Nine people are stuck in Tolichowki."]);
  assert.ok(cases.a.flags.some((f) => /9 people, the form says 6/.test(f)));
  assert.ok(cases.a.flags.some((f) => /names Tolichowki, but the pin is/.test(f)));
});

test("joining two reports keeps one rescue and its extra proof", async (t) => {
  const { url, admin } = await open(t);
  const send = (extra: object) => client(url)("reports", { place: "School lane", people: 4, priority: "urgent", phone: "", details: "4 people on the roof", depth: "waist", point: at(17.38, 78.5), ...extra }, 201);
  const a = (await send({})).id, b = (await send({ point: at(17.3801, 78.5001), details: "Neighbours shouting for a boat from the terrace" })).id;
  await admin("cases/" + b + "/join", { into: b }, 409);
  await admin("cases/" + b + "/join", { into: a });
  await admin("cases/" + b + "/join", { into: a }, 409);
  const d = await settle(admin, (d) => d.brief?.cases[a]?.reports === 2);
  assert.match(d.cases.find((c: any) => c.id === b).closed, /^Same rescue as/);
  assert.equal(d.brief.cases[a].sources, 2);
  assert.ok(!d.brief.order.includes(b));
  assert.equal(d.brief.cases[a].maybe.length, 0);
});

test("demo reports arrive 25 seconds to 2 minutes apart, and every one is based on a recorded flood", async (t) => {
  assert.deepEqual(GAP_MS, { min: 25_000, max: 120_000 });
  let value = 0;
  const { admin, demo } = await open(t, { random: () => value });
  await admin("demo", { action: "start" });
  assert.equal((await admin("desk")).cases.length, home.demo.opening);
  for (const [random, gap] of [[0, 25_000], [0.999999, 120_000], [0.5, 72_500]]) {
    value = random;
    const due = demo.nextAt!, count = demo.next;
    demo.tick(due - 1);
    assert.equal(demo.next, count);
    demo.tick(due);
    assert.equal(demo.next, count + 1);
    assert.equal(demo.nextAt! - due, gap);
  }
  const d = await admin("desk");
  assert.ok(d.cases.every((c: any) => c.demo && home.floods.some((f) => f.id === c.event)));
});

test("an approved suggestion sends a demo boat along streets to the people and on to a relief point", async (t) => {
  const { url, admin, demo } = await open(t);
  await client(url)("reports", { place: "Real street", people: 2, priority: "urgent", phone: "", details: "Real report", point: at(17.455, 78.667) }, 201);
  await admin("demo", { action: "start" });
  const d = await settle(admin, (d) => d.brief?.suggestions.length > 0 && d.brief.order.length === 6);
  const s = d.brief.suggestions.find((s: any) => d.cases.find((c: any) => c.id === s.caseId).demo);
  await admin("units/" + s.unitId + "/action", { action: "assign", caseId: s.caseId, seats: s.seats, first: false, reliefId: s.reliefId });
  let now = Date.now(), onWay = 0;
  const unit = async () => (await admin("desk")).units.find((u: any) => u.id === s.unitId);
  for (let i = 0; i < 600; i++) {
    demo.tick((now += 1000));
    if (i % 5) continue;
    const u = await unit();
    if (u.way?.length > 2) onWay++;
    if (!u.stops.length && !u.aboard.length) break;
  }
  const done = await admin("desk"), c = done.cases.find((c: any) => c.id === s.caseId), shelter = done.landmarks.find((l: any) => l.id === s.reliefId);
  assert.ok(onWay > 0);
  assert.equal(c.safe, s.seats);
  assert.equal(shelter.sheltered, s.seats);
  assert.ok(metres((await unit()).point, shelter.point) < 5);
  assert.ok(done.events.some((e: any) => /^Landed/.test(e.text)));
  await admin("demo", { action: "clear" });
  const clean = await admin("desk");
  assert.deepEqual([clean.cases.map((c: any) => c.place), clean.units.length, clean.demo.started], [["Real street"], 0, false]);
  assert.ok(clean.landmarks.every((l: any) => !l.sheltered && !l.demo));
  assert.equal((await client(url)("city")).demo, false);
});

test("clearing the demo puts a real person on a demo boat back in the queue", async (t) => {
  const { url, admin, demo } = await open(t);
  const person = client(url);
  const { id } = await person("reports", { place: "Real lane", people: 3, priority: "urgent", phone: "", details: "Real report", point: at(17.384, 78.4905) }, 201);
  await admin("demo", { action: "start" });
  const boat = (await admin("desk")).units.find((u: any) => u.name === "Boat 1");
  await admin("units/" + boat.id + "/action", { action: "assign", caseId: id, seats: 3, first: true });
  assert.equal((await person("mine"))[0].crewDemo, true);
  for (let i = 0, now = Date.now(); i < 60 && !(await person("mine"))[0].picked; i++) demo.tick((now += 1000));
  assert.equal((await person("mine"))[0].picked, 3);
  await admin("demo", { action: "clear" });
  const [mine] = await person("mine");
  assert.deepEqual([mine.picked, mine.assigned, mine.crew, mine.closed], [0, 0, undefined, undefined]);
});

test("the public map says when it includes demo reports", async (t) => {
  const { url, admin } = await open(t);
  const person = client(url);
  assert.equal((await person("flood-map")).demo, undefined);
  await admin("demo", { action: "start" });
  assert.equal((await person("flood-map")).demo, true);
  assert.equal((await person("nearby", at(17.3796, 78.4945))).demo, true);
  await admin("demo", { action: "stop" });
  assert.equal((await person("city")).demo, true);
});

test("a forwarded rumour never colours the public map unless an administrator reviews it", async (t) => {
  const { url, admin } = await open(t);
  const person = client(url);
  const { id } = await person("reports", { place: "Chaderghat", people: 300, priority: "critical", depth: "chest", phone: "", details: "FORWARDED AS RECEIVED: the dam has broken, share with everyone fast!!!", point: at(17.3815, 78.4921) }, 201);
  const d = await settle(admin, (d) => d.brief?.cases[id]);
  assert.equal(d.brief.cases[id].tier, "weak");
  assert.equal((await person("flood-map")).cells.length, 0);
  assert.equal((await person("nearby", at(17.3815, 78.4921))).count, 0);
  await admin("cases/" + id + "/review", { priority: "critical", updated: d.cases[0].updated });
  assert.equal((await person("flood-map")).cells.length, 1);
});

test("streets join up and movement never overshoots the goal", () => {
  const roads = new Roads();
  for (const r of home.demo.reports) {
    if (r.lat === undefined || r.lng === undefined) continue;
    const way = roads.path(home.demo.fleet[0], at(r.lat, r.lng));
    assert.ok(way.length > 4, r.place);
    for (let i = 2; i < way.length - 1; i++) assert.ok(metres(way[i - 1], way[i]) < 1500);
  }
  assert.deepEqual(roads.path(at(17.9, 79.5), at(17.91, 79.51)).length, 2);
  const line = [at(17.38, 78.5), at(17.381, 78.5)];
  assert.ok(Math.abs(metres(along(line, 50).point, line[0]) - 50) < 0.5);
  assert.deepEqual(along(line, 9999).rest, [line[1]]);
});

test("the next demo report can be sent at once, and one without a location stays off the map until the desk pins it", async (t) => {
  const { url, admin, demo } = await open(t);
  await admin("demo", { action: "next" }, 409);
  await admin("demo", { action: "start" });
  const cells = (await client(url)("flood-map")).cells.length;
  await admin("demo", { action: "next" });
  assert.equal(demo.next, home.demo.opening + 1);
  const d = await settle(admin, (d) => d.cases.some((c: any) => !c.point && d.brief?.cases[c.id]));
  const c = d.cases.find((c: any) => !c.point), r = d.brief.cases[c.id];
  assert.deepEqual([c.people, c.place, c.approved], [8, "Location not given", undefined]);
  assert.ok(r.ask && r.vulnerable && r.band);
  assert.equal(r.factors.find((f: any) => f.key === "location").points, 0);
  assert.ok(!d.brief.suggestions.some((s: any) => s.caseId === c.id));
  assert.equal((await client(url)("flood-map")).cells.length, cells);
  const boat = d.units.find((u: any) => !u.stops.length);
  await admin("units/" + boat.id + "/action", { action: "assign", caseId: c.id, seats: 1, first: true }, 409);
  await admin("cases/" + c.id + "/locate", at(17.3829, 78.4993));
  const after = await settle(admin, (d) => d.brief?.cases[c.id]?.ask === undefined);
  const pinned = after.cases.find((x: any) => x.id === c.id);
  assert.deepEqual([pinned.point.lat, pinned.located, pinned.approved, pinned.place], [17.3829, "officer", undefined, "Near Shankar Nagar"]);
});

test("elapsed time at reminder boosts reliability and urgency without adding independent evidence", async () => {
  for (const point of [at(17.38,78.49), undefined]) {
    const c = row("a", {point});
    const read = async (r: DeskCase) => (await assess(input([r]), cacheOnlyGateway(), null)).cases.a;
    const before = await read(c);
    for (const [minutes, reliability, urgency] of [[5,0,0], [29,0,0], [30,5,10], [59,5,10], [60,10,15], [120,10,15]]) {
      const after = await read({...c, raisedAt: c.created + minutes * 60000});
      assert.equal(after.urgency, Math.min(100, before.urgency + urgency));
      assert.equal(after.reliability, Math.min(100, before.proof + reliability));
      assert.equal(after.proof, before.proof);
      assert.equal(after.sources, before.sources);
      assert.equal(after.reports, before.reports);
    }
  }
});
