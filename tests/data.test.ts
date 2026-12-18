import test from "node:test";
import assert from "node:assert/strict";
import {loadData,gaugeLevelAt} from "../src/data.ts";
import {haversineKm} from "../src/geo.ts";
test("scenario holds the 24 scripted reports", () => {
  const d = loadData();
  assert.equal(d.scenario.length, 24);
  assert.deepEqual(d.scenario.map((r) => r.id).sort(), Array.from({ length: 24 }, (_, i) => "r" + String(i + 1).padStart(3, "0")));
  assert.ok(d.scenario.every((r) => r.received_at >= r.sent_at));
  const at = (id: string) => { const r = d.scenario.find((x) => x.id === id)!; return [r.sent_at, r.received_at]; };
  assert.deepEqual([at("r001"), at("r002"), at("r009"), at("r010")], [[18, 18], [20, 20], [30, 30], [5, 35]]);
  const forwards = ["r003", "r012", "r013", "r014", "r015"].map((id) => d.scenario.find((r) => r.id === id)!);
  assert.equal(new Set(forwards.map((r) => r.sender_id)).size, 5);
  assert.ok(d.scenario.find((r) => r.id === "r005")!.gps && d.scenario.find((r) => r.id === "r020")!.gps);
});
test("gazetteer, resources, gauges and sample replies match the design", () => {
  const d = loadData();
  assert.ok(d.gazetteer.length >= 16);
  for (const id of ["moosarambagh-lane4", "moosarambagh-lane5", "sai-residency", "shanti-home", "chaderghat-huts",
    "malakpet-depot", "amberpet-school", "amberpet"]) assert.ok(d.gazetteer.some((p) => p.id === id), id);
  assert.equal(d.gazetteer.find((p) => p.id === "amberpet")!.kind, "locality");
  const landmarks = d.gazetteer.filter((p) => p.kind === "landmark");
  for (const loc of d.gazetteer.filter((p) => p.kind === "locality"))
    assert.ok(landmarks.every((l) => haversineKm(loc, l) >= 0.5), loc.id);
  assert.equal(d.resources.filter((r) => r.kind === "boat" && r.capacity === 8).length, 3);
  assert.equal(d.resources.filter((r) => r.kind === "team" && r.capacity === 15).length, 2);
  assert.deepEqual(d.resources.filter((r) => r.available_from > 0).map((r) => [r.id, r.available_from]), [["boat-3", 28]]);
  assert.equal(gaugeLevelAt(d.gauges, "Malakpet", 20), null);
  assert.equal(gaugeLevelAt(d.gauges, "Amberpet", 20), "ankle");
  assert.equal(d.sampleReplies.find((s) => s.place_id === "moosarambagh-lane4")!.replies.length, 2);
});
