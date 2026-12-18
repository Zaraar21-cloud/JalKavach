import test from "node:test";
import assert from "node:assert/strict";
import type {Incident,Resource,Plan} from "../src/types.ts";
import type {PlanInput} from "../src/pipeline/plan.ts";
import {buildPlan,tradeoff,proposalId,baseKey,verifyCandidates,questionImpact,ruleQuestion} from "../src/pipeline/plan.ts";
import {A,B,C,D,P1,byId,places,incident,resource,boats} from "./helpers/fixtures.ts";
const plan=(incidents:Incident[],resources:Resource[],o:Partial<PlanInput>={})=>
  buildPlan({incidents,resources,places,now:30,excluded:new Set(),strategy:"zone_aware",...o});
const served=(p:Plan)=>p.proposals.filter(x=>x.kind==="respond").map(x=>x.incident_id).sort();
test("page 6: the zone-aware plan reaches both zones; rank only leaves one out", () => {
  const z = plan([A, B, C, D], boats(3)), r = plan([A, B, C, D], boats(3), { strategy: "rank_only" });
  assert.deepEqual([served(z), z.waiting.map((w) => w.incident_id), z.coverage.zones_reached.sort()], [["A", "B", "D"], ["C"], ["Z1", "Z2"]]);
  assert.deepEqual([served(r), r.waiting.map((w) => w.incident_id), r.coverage.zones_reached], [["A", "B", "C"], ["D"], ["Z1"]]);
  assert.equal(z.waiting[0].reason, "No suitable resource free");
  const line = tradeoff(z, r, byId([A, B, C, D]), places)!;
  assert.match(line, /2 of 2 zones/); assert.match(line, /Oldtown/);
  assert.equal(tradeoff(z, z, byId([A, B, C, D]), places), null);
});
test("page 6 exception: a lower band waits and the reason says so", () => {
  const lower = { ...D, urgency: 60, band: "high" as const };
  const z = plan([A, B, C, lower], boats(3));
  assert.deepEqual([served(z), z.waiting], [["A", "B", "C"], [{ incident_id: "D", reason: "Lower band than the cases served" }]]);
  assert.deepEqual([z.coverage.zones_needing.sort(), z.coverage.zones_reached], [["Z1", "Z2"], ["Z1"]]);
});
test("coverage first: one large incident cannot take every boat", () => {
  const X = incident({ id: "X", urgency: 90, people: { supported: { min: 20, max: 20 }, disputed: [] }, outstanding: 20 });
  const Y = incident({ id: "Y", place_id: "P3", zone: "Z2", urgency: 50, band: "high", outstanding: 6 });
  const z = plan([X, Y], boats(2));
  assert.deepEqual([served(z), z.waiting], [["X", "Y"], [{ incident_id: "X", reason: "12 people still without a seat" }]]);
  assert.deepEqual(plan([X], boats(2)).proposals.map((p) => p.incident_id), ["X", "X"]);
});
test("weak evidence is planned last and marked", () => {
  const W = incident({ id: "W", urgency: 90, evidence_best: 0, evidence_tier: "weak" });
  const S = incident({ id: "S", place_id: "P3", zone: "Z2", urgency: 50, band: "high" });
  const one = plan([W, S], boats(1));
  assert.deepEqual([served(one), one.waiting], [["S"], [{ incident_id: "W", reason: "Held until verified" }]]);
  const two = plan([W, S], boats(2));
  assert.deepEqual(two.proposals.map((p) => p.incident_id), ["S", "W"]);
  assert.match(two.proposals[1].reason, /unverified/i);
});
test("feasibility: suitable type, nearest first, availability time, locked assignments, exclusions", () => {
  const team = resource({ id: "t1", kind: "team", capacity: 15 });
  const shallow = incident({ id: "S", water_level: "knee" });
  assert.equal(plan([A], [team, ...boats(1)]).proposals[0].resource_id, "b1");
  assert.equal(plan([shallow], [team, ...boats(1)]).proposals[0].resource_id, "t1");
  assert.equal(plan([shallow], boats(1)).proposals[0].resource_id, "b1");
  const far = resource({ id: "far", lat: 17.4, lng: 78.5 });
  const near = plan([incident({ id: "N", place_id: "P2" })], [far, ...boats(1)]).proposals[0];
  assert.deepEqual([near.id, near.resource_id, near.eta_min, near.incident_revision], ["respond:N:b1@1", "b1", 1, 1]);
  const later = resource({ id: "b9", available_from: 40 });
  assert.deepEqual([plan([A], [later]).proposals.length, plan([A], [later], { now: 40 }).proposals.length], [0, 1]);
  const gone = resource({ id: "g", status: "dispatched", incident_id: "K" });
  assert.deepEqual(plan([incident({ id: "K", outstanding: 0, assigned: ["g"] }), A], [gone, ...boats(1)]).proposals.map((p) => p.incident_id), ["A"]);
  assert.equal(plan([A], boats(2), { excluded: new Set(["respond:A:b1"]) }).proposals[0].resource_id, "b2");
});
test("resolution: confirmed asks to close, closed and info are left alone, claimed is still planned", () => {
  const conf = plan([incident({ id: "C1", resolution: "confirmed", outstanding: 0 })], boats(1));
  assert.deepEqual(conf.proposals.map((p) => [p.id, p.kind, p.resource_id]), [["close:C1@1", "close", null]]);
  assert.deepEqual(plan([incident({ id: "C2", resolution: "closed", outstanding: 0 }), incident({ id: "I", need_type: "info" })], boats(1)).proposals, []);
  assert.deepEqual(served(plan([incident({ id: "C3", resolution: "claimed" })], boats(1))), ["C3"]);
});
test("first come first served ignores bands; no resource is ever proposed twice", () => {
  const early = { ...D, urgency: 50, band: "high" as const, first_at: 1 }, late = { ...A, first_at: 9 };
  assert.deepEqual(plan([late, early], boats(1), { strategy: "fcfs" }).proposals[0].incident_id, "D");
  const all = plan([A, B, C, D], boats(3)).proposals.map((p) => p.resource_id);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([baseKey("respond:A:b1@7"), proposalId("verify", A, null)], ["respond:A:b1", "verify:A@1"]);
});
test("which incidents get a question, and about what", () => {
  const disputed = incident({ id: "R", resolution: "claimed", disputes: [{ kind: "resolution", supporting: [], conflicting: [], note: "" }] });
  const counts = incident({ id: "H", people: { supported: { min: 12, max: 14 }, disputed: [150] }, disputes: [{ kind: "headcount", supporting: [], conflicting: [], note: "" }] });
  const rumour = incident({ id: "W", evidence_best: 0, evidence_tier: "weak" });
  const quietRumour = incident({ id: "Q", evidence_best: 0, evidence_tier: "weak", urgency: 30, band: "moderate" });
  assert.deepEqual(verifyCandidates([disputed, counts, rumour, quietRumour, A]),
    [{ incident_id: "R", about: "resolution" }, { incident_id: "H", about: "headcount" }, { incident_id: "W", about: "existence" }]);
});
test("page 7: the answer about Lane 4 decides where the free boat goes", () => {
  const lane = incident({ id: "A", urgency: 84, resolution: "claimed", people: { supported: { min: 12, max: 12 }, disputed: [] }, outstanding: 12 });
  const depot = incident({ id: "B", place_id: "P3", zone: "Z2", urgency: 60, band: "high", water_level: "waist" });
  const input = { incidents: [lane, depot], resources: boats(1), places, now: 30, excluded: new Set<string>(), strategy: "zone_aware" as const };
  assert.deepEqual(buildPlan(input).proposals.map((p) => p.incident_id), ["A"]);
  const impact = questionImpact(input, "A");
  assert.equal(impact.changes_plan, true);
  assert.match(impact.if_confirmed, /Lane 4/); assert.match(impact.if_resolved, /Depot/);
  assert.equal(questionImpact({ ...input, resources: boats(3) }, "A").changes_plan, false);
  assert.match(ruleQuestion(lane, P1, "resolution"), /Lane 4.*how many people.*still need help/i);
});
