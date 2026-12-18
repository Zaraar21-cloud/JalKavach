import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { pairMetrics, planMetrics, SafetyTracker } from "../src/eval.ts";
import { readEval, measureMatching, replay, table } from "../scripts/eval.ts";
import { incident, resource, P1, P3 } from "./helpers/fixtures.ts";
import { FakeAi } from "./helpers/fakeAi.ts";
import type { Plan, PublicState } from "../src/types.ts";

test("counts merged and missed pairs with different denominators", () => {
  const gold = new Map([["a","x"],["b","x"],["c","y"],["d","y"],["e","z"]]);
  const system = new Map([["a","1"],["b","1"],["c","1"],["d","2"],["e","3"]]);
  assert.deepEqual(pairMetrics(system, gold), { merged_pairs: 3, false_merges: 2, gold_pairs: 2, missed_duplicates: 1 });
  assert.deepEqual(pairMetrics(new Map(), gold), { merged_pairs: 0, false_merges: 0, gold_pairs: 2, missed_duplicates: 2 });
});

test("held-out data has six clusters and four singletons, and no labels reach Gemini", async () => {
  const rows = readEval();
  assert.equal(rows.length, 20);
  const sizes = [...new Set(rows.map(r => r.label))].map(label => rows.filter(r => r.label === label).length).sort();
  assert.deepEqual(sizes, [1,1,1,1,2,2,3,3,3,3]);
  const ai = new FakeAi({ failJson: true });
  await assert.rejects(measureMatching(rows, ai), /extraction/i);
  assert.doesNotMatch(JSON.stringify(ai.jsonCalls), /"label"|eval-1"/);
});

const incidents = ["A","B","C","D"].map((id, n) => incident({ id, first_at: n,
  zone: n === 3 ? "Z2" : "Z1", place_id: n === 3 ? "P3" : "P1" }));
const boats = [1,2,3].map(n => resource({ id: "b"+n }));
const places = new Map([[P1.id,P1],[P3.id,{ ...P3, zone: "Z2" }]]);
const planner = new URL("../src/pipeline/plan.ts", import.meta.url);
const engine = new URL("../src/engine.ts", import.meta.url);

test("one waiting case can also have partial coverage, and closed or moderate cases are excluded", () => {
  const plan: Plan = { strategy: "fcfs", coverage: { zones_needing: [], zones_reached: [] },
    proposals: [{ id: "respond:A:b1@1", kind: "respond", incident_id: "A", incident_revision: 1, resource_id: "b1",
      eta_min: 1, evidence_ids: [], reason: "test", reason_source: "rule", question_id: null }],
    waiting: ["A","A","D","E"].map(incident_id => ({ incident_id, reason: "waiting" })) };
  assert.deepEqual(planMetrics(plan, [...incidents, incident({id:"E",band:"moderate"}),incident({id:"F",resolution:"closed"})]),
    { urgent_zones: 2, urgent_zones_reached: 1, urgent_cases: 4, urgent_waiting: 2 });
});

test("planner compares strategies with the same three boats", { skip: !existsSync(planner) && "needs T7" }, async () => {
  const { buildPlan } = await import(planner.href);
  for (const strategy of ["zone_aware","fcfs"]) {
    const plan = buildPlan({ incidents, resources: boats, places, now: 30, excluded: new Set(), strategy });
    assert.deepEqual(planMetrics(plan, incidents), { urgent_zones: 2, urgent_zones_reached: strategy === "fcfs" ? 1 : 2,
      urgent_cases: 4, urgent_waiting: 1 });
  }
});


test("checks each assignment transition, including reused resources and stale audits", () => {
  const tracker = new SafetyTracker();
  const audit: PublicState["audit"] = [{ action: "approved", at: 4, wall_time: "", target: "respond:A:b1@1",
    incident_revision: 1, evidence_ids: [], note: null }];
  const observe = (id: string | null) => tracker.observe({ now: 4, incidents: [], audit,
    resources: [resource({ id: "b1", status: id ? "dispatched" : "available", incident_id: id })] });
  observe("A");
  observe("A");
  observe(null);
  observe("A");
  assert.deepEqual(tracker.result(), { resources: 1, double_assignments: 0, dispatches: 2, unaudited_dispatches: 1 });
  observe("B");
  observe("C");
  assert.deepEqual(tracker.result(), { resources: 1, double_assignments: 1, dispatches: 4, unaudited_dispatches: 3 });
});

test("a duplicate assigned ID across incident lists is detected even if the resource has one owner", () => {
  const tracker = new SafetyTracker();
  tracker.observe({ now: 2, audit: [], resources: boats, incidents: incidents.map(i => ({ ...i, assigned: ["b1"] })) });
  assert.equal(tracker.result().double_assignments, 1);
});

test("full offline replay uses engine approvals, records audits and formats denominators",
  { skip: !(existsSync(engine) && existsSync(planner)) && "needs T7 and T9" }, async () => {
    const { Engine } = await import(engine.href);
    const { buildPlan } = await import(planner.href);
    const { loadData } = await import("../src/data.ts");
    const { raw } = await import("./helpers/fixtures.ts");
    const ai = new FakeAi({ onJson: (task, input) => {
      if (task === "explain") return { items: [] };
      const { reports } = input as { reports: {report_id: string; text: string}[] };
      return { items: reports.map(r => ({
        report_id: r.report_id, language: "en", english_summary: r.text, need_type: "rescue",
        people_count: 8, vulnerable: true, water_level: "chest", place_id: r.report_id === "first" ? "P1" : "P3",
        location_text: r.text, firsthand: true, forwarded: false, checkable_detail: true,
        observed_minutes_ago: 0, all_clear_scope: "not_applicable", ask_back: ""
      })) };
    } });
    const data = { ...loadData(), gazetteer: [...places.values()], resources: boats, scenario: [
      raw({ id: "first", sent_at: 2, text: P1.name }), raw({ id: "second", sent_at: 32, text: P3.name })
    ] };
    const result = await replay(() => new Engine({ data: structuredClone(data), ai, cache: null }), buildPlan);
    assert.equal(result.fcfs.urgent_cases, 1);
    assert.deepEqual(result.safety, { resources: 3, double_assignments: 0, dispatches: 2, unaudited_dispatches: 0 });
    const md = table({ merged_pairs: 0, false_merges: 0, gold_pairs: 14, missed_duplicates: 2 }, result);
    assert.match(md, /N\/A \(0 eligible\)/);
    assert.match(md, /2\/14/);
    assert.match(md, /0\/2/);
  });

test("matching evaluates raw reports through extraction and linking without leaking gold labels", async () => {
  const rows = [
    { id: "t1", label: "same", text: "Malakpet Park gardener is stranded" },
    { id: "t2", label: "same", text: "Fwd: Malakpet Park gardener is stranded" },
    { id: "t3", label: "unplaced", text: "Need assistance" }
  ].map((r, i) => ({ ...r, channel: "sms" as const, sent_at: i, received_at: i, sender_id: "witness-" + i }));
  const ai = new FakeAi({ onJson: (task, input) => {
    assert.equal(task, "understand");
    const { reports } = input as { reports: { report_id: string; text: string }[] };
    return { items: reports.map(r => ({
      report_id: r.report_id, language: "en", english_summary: r.text, need_type: "rescue",
      people_count: -1, vulnerable: false, water_level: "unknown", place_id: r.report_id === "t3" ? "none" : "malakpet-park",
      location_text: r.report_id === "t3" ? "" : "Malakpet Park", firsthand: false, forwarded: r.report_id === "t2",
      checkable_detail: false, observed_minutes_ago: -1, all_clear_scope: "not_applicable", ask_back: ""
    })) };
  } });
  assert.deepEqual(await measureMatching(rows, ai), { merged_pairs: 1, false_merges: 0, gold_pairs: 1, missed_duplicates: 0 });
  assert.doesNotMatch(JSON.stringify(ai.jsonCalls), /"label"|witness-/);
});
