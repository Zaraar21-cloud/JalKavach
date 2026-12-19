import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { urgency, emergencies, ringCounts } = await import(new URL("../public/emergency-data.js", import.meta.url).href);
const report = { id: "aa67b2d8", created: 101, people: 4, picked: 0, assigned: 0, priority: "urgent", place: "North Jetty", details: "నీరు పెరిగింది" };
const data = {
  cases: [
    report,
    { ...report, id: "severe", priority: "critical", place: "West", device: true },
    { ...report, id: "river", priority: "standard", place: "East Gate", details: "Tower" },
    { ...report, id: "past", priority: "critical", closed: "Resolved" },
    { ...report, id: "flood", people: 0, priority: "standard", place: "Market Road", details: "Water near the shop" },
  ],
  units: [{ name: "Boat 7", stops: [{ caseId: "severe" }], aboard: [] }],
  brief: { order: ["river", "aa67b2d8", "severe"], cases: { severe: { tier: "weak", band: "moderate" } } },
};

test("critical submissions stay critical despite a lower suggestion or weak evidence", () => {
  assert.equal(urgency(data.cases[1], data.brief.cases.severe), "critical");
  assert.equal(urgency(report, { band: "critical" }), "critical");
  assert.equal(urgency(report, { band: "moderate" }), "high");
  assert.equal(urgency(data.cases[4]), "info");
  const { counts, rows, total } = emergencies(data);
  assert.equal(total, 5);
  assert.deepEqual(counts, { critical: 1, high: 1, moderate: 1, info: 1 });
  assert.deepEqual(rows.map((c: typeof report) => c.id), ["severe", "aa67b2d8", "river", "flood"]);
});

test("emergency search combines scope, category, reference, text, landmark and assigned crew", () => {
  const ids = (scope: string, band: string, query: string) =>
    emergencies(data, scope, band, query).rows.map((c: typeof report) => c.id);
  assert.deepEqual(ids("open", "critical", "boat 7"), ["severe"]);
  assert.deepEqual(ids("devices", "", " పడవ "), []);
  assert.deepEqual(ids("open", "", "నీరు"), ["severe", "aa67b2d8"]);
  assert.deepEqual(ids("open", "", "   #AA67B2  "), ["aa67b2d8"]);
  assert.deepEqual(ids("open", "moderate", "tower EAST"), ["river"]);
  assert.deepEqual(ids("closed", "", "north"), ["past"]);
  assert.deepEqual(ids("all", "", "north"), ["aa67b2d8", "past"]);
  assert.deepEqual(ids("open", "critical", "market"), []);
  assert.equal(emergencies(data, "devices").rows.length, 1);
  assert.deepEqual(emergencies({ cases: [], units: [] }).rows, []);
});

test("status totals stay stable when searching, with separate open, closed, phone and all counts", () => {
  const filtered = emergencies(data, "open", "critical", "not a match");
  assert.equal(filtered.rows.length, 0);
  assert.deepEqual(filtered.counts, emergencies(data).counts);
  assert.deepEqual([filtered.open, filtered.devices, filtered.total], [4, 1, 5]);
  assert.equal(emergencies(data, "all").counts.critical, 2);
  for (const scope of ["devices", "closed"])
    assert.deepEqual(emergencies(data, scope).counts, { critical: 1, high: 0, moderate: 0, info: 0 });
  const reserved = { ...data.cases[1], assigned: 4 };
  const urgent = { ...reserved, id: "waiting", assigned: 0 };
  const queue = emergencies({ ...data, cases: [report, reserved, urgent] });
  assert.deepEqual(queue.rows.map((c: typeof report) => c.id), ["waiting", "severe", "aa67b2d8"]);
});

test("each pair of rings adds up to the total, whatever the list shows", () => {
  const at = { lat: 17.38, lng: 78.5 };
  const cases = [{ ...report, id: "a", approved: true, point: at }, { ...report, id: "b", point: at }, { ...report, id: "c" }, { ...report, id: "d", approved: true, closed: "Landed", point: at }];
  const n = ringCounts(cases);
  assert.deepEqual(n, { total: 4, verified: 2, unverified: 2, located: 3, unlocated: 1 });
  assert.equal(n.verified + n.unverified, n.total);
  assert.equal(n.located + n.unlocated, n.total);
  const ids = (ring: string) => emergencies({ cases, units: [] }, "all", "", "", ring).rows.map((c: typeof report) => c.id);
  assert.deepEqual([ids("verified"), ids("unlocated")], [["a", "d"], ["c"]]);
  assert.deepEqual(ringCounts([]), { total: 0, verified: 0, unverified: 0, located: 0, unlocated: 0 });
});

test("bundled Hyderabad buildings contain closed footprints and only optional height data", () => {
  const blocks = JSON.parse(readFileSync(new URL("../public/geo/buildings.json", import.meta.url), "utf8"));
  assert.equal(blocks.type, "FeatureCollection");
  let count = 0;
  const districts = new Set();
  for (const { properties, geometry } of blocks.features) {
    assert.equal(geometry.type, "MultiPolygon");
    assert.ok(Object.keys(properties).every((key) => key === "render_height"));
    if (properties.render_height !== undefined)
      assert.ok(Number.isFinite(properties.render_height) && properties.render_height > 0);
    for (const [ring] of geometry.coordinates) {
      assert.ok(ring.length >= 4);
      assert.deepEqual(ring[0], ring.at(-1));
      const [lng, lat] = ring[0];
      assert.ok(lng > 78.3 && lng < 78.6 && lat > 17.3 && lat < 17.45);
      districts.add(lat < 17.35 ? "south" : lng < 78.45 ? "west" : "Musi");
      count++;
    }
  }
  assert.equal(districts.size, 3);
  assert.ok(count > 26000);
});

test("Recent shows the ten newest matching submissions across priorities, ignoring edits", () => {
  const cases = Array.from({ length: 13 }, (_, i) => ({ ...report, id: String(i), created: i,
    priority: i === 0 ? "critical" : "standard", updated: 500 - i, place: i === 0 ? "Old Pier" : "Jetty " + i,
    closed: i === 12 ? "Done" : "" }));
  const input = { ...data, cases };
  const recent = emergencies(input, "open", "recent");
  assert.equal(recent.recent, 10);
  assert.deepEqual(recent.rows.map((c: typeof report) => c.id), ["11","10","9","8","7","6","5","4","3","2"]);
  assert.equal(emergencies(input, "all", "recent").rows[0].id, "12");
  assert.equal(emergencies(input, "open", "recent", "Old Pier").rows[0].id, "0");
  assert.equal(emergencies(input).rows[0].id, "0");
});

test("a reminder moves an existing report to the top of Recent without changing totals", () => {
  const recent = emergencies({...data, cases: [...data.cases, {...report, id: "old", created: 2, raisedAt: 200}]}, "open", "recent");
  assert.equal(recent.rows[0].id, "old");
  assert.equal(recent.rows.length, 5);
  assert.equal(recent.counts.high, 2);
});
