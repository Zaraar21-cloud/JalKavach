import test from "node:test";
import assert from "node:assert/strict";
import { engine, page7, tagAi } from "./helpers/app.ts";

function delayed() {
  const ai = tagAi();
  const original = ai.pipeline.understandBatch;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  ai.pipeline.understandBatch = async (...args) => {
    await gate;
    return original(...args);
  };
  return { ai, release };
}
test("reset discards late AI completion and never recycles an earlier approval", async () => {
  const { ai, release } = delayed();
  const e = engine(ai);
  e.inject({ text: "@P1 rescue 8 chest" });
  const pending = e.step();
  e.reset();
  release();
  await pending;
  assert.deepEqual(e.state().feed, []);
  e.inject({ text: "@P1 rescue 8 chest" });
  await e.step();
  const first = e.state().plan.proposals[0].id;
  e.reset();
  e.inject({ text: "@P1 rescue 8 chest" });
  await e.step();
  assert.equal(e.approve(first).ok, false);
  assert.equal(e.state().audit.length, 0);
});
test("typed input arriving mid-step stays queued exactly once", async () => {
  const { ai, release } = delayed();
  const e = engine(ai);
  e.inject({ text: "@P1 rescue 8 chest" });
  const pending = e.step();
  e.inject({ text: "@P3 rescue 5 waist" });
  release();
  await pending;
  assert.equal(e.state().feed.length, 2);
  await e.step();
  assert.equal(e.state().incidents.length, 2);
  assert.equal(e.state().typed_left, 13);
});
test("an approval during a slow AI response survives the next replay step", async () => {
  const ai = tagAi();
  const e = engine(ai);
  e.inject({ text: "@P1 rescue 8 chest" });
  await e.step();
  const p = e.state().plan.proposals[0];
  const { ai: slow, release } = delayed();
  ai.pipeline.understandBatch = slow.pipeline.understandBatch;
  e.inject({ text: "@P3 rescue 6 waist" });
  const pending = e.step();
  assert.equal(e.approve(p.id).ok, true);
  release();
  await pending;
  await e.step();
  const s = e.state();
  assert.equal(s.incidents.length, 2);
  assert.equal(s.resources.find((r) => r.id === p.resource_id)?.incident_id, p.incident_id);
  assert.equal(s.audit.length, 1);
  assert.ok(!s.plan.proposals.some((x) => x.resource_id === p.resource_id));
});
test("concurrent replies cannot double-count the same callback", async () => {
  const e = await page7();
  const p = e.state().plan.proposals.find((x) => x.kind === "verify")!;
  e.approve(p.id);
  const left = e.state().typed_left;
  assert.ok(e.reply(p.question_id!, "@P1 rescue 12 chest").ok);
  assert.equal(e.reply(p.question_id!, "@P1 all_clear whole").ok, false);
  await e.step();
  assert.equal(e.state().typed_left, left - 1);
  assert.equal(e.state().audit.filter((x) => x.action === "replied").length, 1);
});
test("snapshot changes cannot dispatch units, edit audits or leak into other sessions", async () => {
  const a = engine(),
    b = engine();
  a.inject({ text: "@P1 rescue 8 chest" });
  await a.step();
  const s = a.state();
  s.resources[0].status = "dispatched";
  assert.equal(a.state().resources[0].status, "available");
  a.approve(s.plan.proposals[0].id);
  a.exportAudit().pop();
  assert.equal(a.exportAudit().length, 1);
  assert.equal(b.state().resources[0].status, "available");
  assert.equal(b.state().feed.length, 0);
});
test("a failed batch preserves the last valid plan timestamp across idle ticks", async () => {
  const ai = tagAi();
  const e = engine(ai);
  e.startScenario();
  e.inject({ text: "@P1 rescue 8 chest" });
  await e.step();
  const old = e.state();
  ai.fail = true;
  e.inject({ text: "@P3 rescue 12 waist" });
  await e.step();
  await e.step();
  assert.deepEqual(e.state().plan, old.plan);
  assert.equal(e.state().ai.plan_as_of, old.now);
  assert.equal(e.state().feed[0].parsed?.status, "failed");
});
test("a failed explanation never suppresses a successfully parsed report", async () => {
  const ai = tagAi();
  ai.pipeline.explainPlan = async () => {
    throw Error("Simulated unavailable");
  };
  const e = engine(ai);
  e.inject({ text: "@P1 rescue 8 chest" });
  await e.step();
  assert.equal(e.state().incidents.length, 1);
  assert.equal(e.state().plan.proposals[0].reason_source, "rule");
  assert.equal(e.state().ai.degraded, true);
});
test("a rejected verification is suppressed until its incident changes", async () => {
  const e = await page7();
  const p = e.state().plan.proposals.find((x) => x.kind === "verify")!;
  assert.ok(e.reject(p.id, "waiting for updated evidence").ok);
  await e.step();
  assert.ok(!e.state().questions.some((q) => q.id === p.question_id));
  assert.equal(e.approve(p.id).ok, false);
});
test("a thrown read outage is labelled without leaving a permanent pending item", async () => {
  const ai = tagAi();
  ai.pipeline.understandBatch = async () => {
    throw Error("offline");
  };
  const e = engine(ai);
  e.inject({ text: "one simulated report" });
  await e.step();
  const s = e.state();
  assert.equal(s.feed[0].raw.text, "one simulated report");
  assert.equal(s.feed[0].parsed?.status, "failed");
  assert.equal(s.ai.degraded, true);
  assert.deepEqual(s.plan.proposals, []);
});
test("one matching failure keeps the old plan and marks the new raw report failed", async () => {
  const ai = tagAi();
  const e = engine(ai);
  e.inject({ text: "@P1 rescue 5 waist" });
  await e.step();
  const before = e.state();
  ai.pipeline.linkReports = async () => {
    throw Error("match offline");
  };
  e.inject({ text: "@P3 rescue 8 chest" });
  await e.step();
  const s = e.state();
  assert.deepEqual(s.plan, before.plan);
  assert.deepEqual(s.incidents, before.incidents);
  assert.equal(s.feed[0].parsed?.status, "failed");
  assert.equal(s.ai.degraded, true);
});
