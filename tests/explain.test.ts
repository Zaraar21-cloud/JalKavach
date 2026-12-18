import test from "node:test";
import assert from "node:assert/strict";
import { explainPlan, unsupportedNumbers } from "../src/pipeline/explain.ts";
import { ItemCache } from "../src/ai/cache.ts";
import type { Plan, Question } from "../src/types.ts";
import { FakeAi } from "./helpers/fakeAi.ts";
import { incident, resource, P1, P3 } from "./helpers/fixtures.ts";

function sample() {
  const a = incident({ id: "A", people: { supported: { min: 12, max: 12 }, disputed: [] }, outstanding: 12 });
  const boat = resource({ id: "b1", name: "Boat 1" });
  const ctx = { incidents: new Map([["A", a], ["B", incident({ id: "B", place_id: "P3" })]]),
    resources: new Map([["b1", boat]]), places: new Map([["P1", P1], ["P3", P3]]) };
  const questions: Question[] = [{ id: "Q-1", incident_id: "A", about: "resolution", ask_report_id: "r001",
    language: "hi", text_local: "Sab theek hain?", text_en: "Is everyone safe?", state: "proposed",
    reply_report_id: null, if_confirmed: "Keep responding", if_resolved: "Propose closure", changes_plan: true }];
  const base = { incident_id: "A", incident_revision: 1, evidence_ids: ["r001"], reason_source: "rule" as const };
  const plan: Plan = { strategy: "zone_aware", coverage: { zones_needing: ["Z1"], zones_reached: ["Z1"] },
    waiting: [{ incident_id: "B", reason: "No boat" }], proposals: [
      { ...base, id: "respond:A:b1@1", kind: "respond", resource_id: "b1", eta_min: 6,
        reason: "Boat available", question_id: null },
      { ...base, id: "verify:A@1", kind: "verify", resource_id: null, eta_min: null,
        reason: "Check the all-clear", question_id: "Q-1" }
    ] };
  return { plan, questions, ctx };
}
test("Gemini reasons and questions replace the rule text", async () => {
  const { plan, questions, ctx } = sample();
  const ai = new FakeAi({ onJson: () => ({ items: [
    { proposal_id: "respond:A:b1@1", reason: "12 people on a roof; Boat 1 is 6 minutes away.", question_local: "", question_en: "" },
    { proposal_id: "verify:A@1", reason: "The all-clear is unverified.", question_local: "Lane 4 mein abhi kitne log phanse hain?", question_en: "How many people are still stuck at Lane 4?" }] }) });
  const out = await explainPlan(plan, questions, ctx, ai, null);
  assert.deepEqual([out.plan.proposals[0].reason, out.plan.proposals[0].reason_source], ["12 people on a roof; Boat 1 is 6 minutes away.", "live"]);
  assert.deepEqual([out.questions[0].text_local, out.questions[0].text_en], ["Lane 4 mein abhi kitne log phanse hain?", "How many people are still stuck at Lane 4?"]);
  assert.equal((ai.jsonCalls[0].input as any).proposals[1].language, "hi");
});
test("a reason with a number that is not in the fact sheet is rejected", async () => {
  const { plan, questions, ctx } = sample();
  assert.deepEqual(unsupportedNumbers("150 people, 6 minutes", { people: 12, eta_min: 6 }), ["150"]);
  const ai = new FakeAi({ onJson: () => ({ items: [{ proposal_id: "respond:A:b1@1", reason: "150 people need this boat.", question_local: "", question_en: "" }] }) });
  const out = await explainPlan(plan, questions, ctx, ai, null);
  assert.deepEqual([out.plan.proposals[0].reason, out.plan.proposals[0].reason_source], [plan.proposals[0].reason, "rule"]);
});
test("Gemini down, a skipped item, or an empty or overlong reason keeps the rule text", async () => {
  const { plan, questions, ctx } = sample();
  assert.deepEqual(await explainPlan(plan, questions, ctx, new FakeAi({ failJson: true }), null), { plan, questions });
  const long = new FakeAi({ onJson: () => ({ items: [{ proposal_id: "verify:A@1", reason: "x".repeat(401), question_local: "", question_en: "" }] }) });
  const out = await explainPlan(plan, questions, ctx, long, null);
  assert.deepEqual(out.plan.proposals.map((p) => p.reason_source), ["rule", "rule"]);
  assert.equal(out.questions[0].text_en, questions[0].text_en);
});
test("unchanged facts cost no second call and are labelled cache; an empty plan costs none", async () => {
  const { plan, questions, ctx } = sample(); const cache = new ItemCache(null, { write: false });
  const ai = new FakeAi({ onJson: (_t, i: any) => ({ items: i.proposals.map((p: any) => ({ proposal_id: p.proposal_id, reason: "ok", question_local: "q", question_en: "q" })) }) });
  await explainPlan(plan, questions, ctx, ai, cache);
  const again = await explainPlan(plan, questions, ctx, ai, cache);
  await explainPlan({ ...plan, proposals: [] }, [], ctx, ai, cache);
  assert.equal(ai.jsonCalls.length, 1);
  assert.equal(again.plan.proposals[0].reason_source, "cache");
});

const reply = (proposal_id: string, reason = "Check the report") =>
  ({ proposal_id, reason, question_local: "Kya sab surakshit hain?", question_en: "Is everyone safe?" });

test("fact sheets track top-ups and waiting places without exposing sender or report IDs", async () => {
  const { plan, questions, ctx } = sample();
  ctx.resources.set("b2", resource({ id: "b2", name: "Boat 2" }));
  plan.proposals.splice(1, 0, { ...plan.proposals[0], id: "respond:A:b2@1", resource_id: "b2" });
  const ai = new FakeAi({ onJson: () => ({ items: [] }) });
  await explainPlan(plan, questions, ctx, ai, null);
  assert.equal(ai.jsonCalls.length, 1);
  assert.equal(ai.jsonCalls[0].task, "explain");
  const { proposals } = ai.jsonCalls[0].input as { proposals: { outstanding_after: number; waiting: string[] }[] };
  assert.deepEqual(proposals.slice(0, 2).map(p => p.outstanding_after), [4, 0]);
  assert.deepEqual(proposals[0].waiting, ["Depot"]);
  assert.doesNotMatch(JSON.stringify(proposals), /r001|sender_id/);
});

test("numbers are checked per proposal, including digit runs in other scripts", async () => {
  assert.deepEqual(unsupportedNumbers("12, 120 and १५", { people: 12 }), ["120", "१५"]);
  const { plan, questions, ctx } = sample();
  const ai = new FakeAi({ onJson: () => ({ items: [
    reply("verify:A@1", "The trip takes 6 minutes."), reply("respond:A:b1@1", "Travel time is 6 minutes.")
  ] }) });
  const out = await explainPlan(plan, questions, ctx, ai, null);
  assert.deepEqual(out.plan.proposals.map(p => p.reason_source), ["live", "rule"]);
  assert.deepEqual(out.questions, questions);
});

test("ambiguous and blank items are retried while a cached response survives a partial outage", async () => {
  const { plan, questions, ctx } = sample();
  const original = structuredClone({ plan, questions });
  const cache = new ItemCache(null, { write: false });
  const ai = new FakeAi({ onJson: () => ({ items: [
    reply("verify:A@1"), reply("verify:A@1", "Other answer"), reply("respond:A:b1@1", "  "), reply("unknown")
  ] }) });
  assert.deepEqual(await explainPlan(plan, questions, ctx, ai, cache), original);
  const next = new FakeAi({ onJson: () => ({ items: [reply("respond:A:b1@1")] }) });
  await explainPlan(plan, questions, ctx, next, cache);
  assert.equal((next.jsonCalls[0].input as { proposals: unknown[] }).proposals.length, 2);
  next.failJson = true;
  const out = await explainPlan(plan, questions, ctx, next, cache);
  assert.deepEqual(out.plan.proposals.map(p => p.reason_source), ["cache", "rule"]);
  const pending = next.jsonCalls[1].input as { proposals: { proposal_id: string }[] };
  assert.deepEqual(pending.proposals.map(p => p.proposal_id), ["verify:A@1"]);
  assert.deepEqual({ plan, questions }, original);
});

test("a partial translation preserves both original questions and approved text is never redrafted", async () => {
  const { plan, questions, ctx } = sample();
  const ai = new FakeAi({ onJson: () => ({ items: [{ ...reply("verify:A@1"), question_en: " " }] }) });
  const out = await explainPlan(plan, questions, ctx, ai, null);
  assert.equal(out.plan.proposals[1].reason_source, "live");
  assert.deepEqual(out.questions, questions);
  questions[0].state = "approved";
  plan.proposals[0].incident_revision = 0;
  assert.deepEqual(await explainPlan(plan, questions, ctx, ai, null), { plan, questions });
  assert.equal(ai.jsonCalls.length, 1);
});

test("a close proposal keeps its rule reason and is never sent to Gemini", async () => {
  const { plan, questions, ctx } = sample();
  plan.proposals.push({ ...plan.proposals[0], id: "close:A@1", kind: "close", resource_id: null, eta_min: null,
    reason: "Resolution confirmed at Lane 4." });
  const ai = new FakeAi({ onJson: (_t, i: any) => ({ items: i.proposals.map((p: any) =>
    ({ proposal_id: p.proposal_id, reason: "People are stranded.", question_local: "", question_en: "" })) }) });
  const close = (await explainPlan(plan, questions, ctx, ai, null)).plan.proposals.at(-1)!;
  assert.deepEqual([close.reason, close.reason_source], ["Resolution confirmed at Lane 4.", "rule"]);
  assert.deepEqual((ai.jsonCalls[0].input as any).proposals.map((p: any) => p.kind), ["respond", "verify"]);
  const only = new FakeAi();
  await explainPlan({ ...plan, proposals: [plan.proposals.at(-1)!] }, questions, ctx, only, null);
  assert.equal(only.jsonCalls.length, 0);
});

test("the same facts reuse a saved explanation when incident numbers change after a reset", async () => {
  const { plan, questions, ctx } = sample(); const cache = new ItemCache(null, { write: false });
  const ai = new FakeAi({ onJson: (_t, i: any) => ({ items: i.proposals.map((p: any) =>
    ({ proposal_id: p.proposal_id, reason: "Help is close.", question_local: "q", question_en: "q" })) }) });
  await explainPlan(plan, questions, ctx, ai, cache);
  const moved = { ...plan, waiting: plan.waiting, proposals: plan.proposals.map(p =>
    ({ ...p, id: p.id.replace(":A", ":Z"), incident_id: "Z" })) };
  const incidents = new Map([["Z", { ...ctx.incidents.get("A")!, id: "Z" }], ["B", ctx.incidents.get("B")!]]);
  const again = await explainPlan(moved, questions.map(q => ({ ...q, incident_id: "Z" })), { ...ctx, incidents }, ai, cache);
  assert.equal(ai.jsonCalls.length, 1);
  assert.deepEqual(again.plan.proposals.map(p => [p.id, p.reason, p.reason_source]),
    [["respond:Z:b1@1", "Help is close.", "cache"], ["verify:Z@1", "Help is close.", "cache"]]);
});
