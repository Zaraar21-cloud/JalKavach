import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../src/config.ts";
import { engine, tagAi, page7 } from "./helpers/app.ts";
import { resource } from "./helpers/fixtures.ts";
import type { RawReport, PublicState } from "../src/types.ts";
const A_ID = (s: PublicState) => s.incidents.find((i) => i.place_id === "P1")!.id;
const B_ID = (s: PublicState) => s.incidents.find((i) => i.place_id === "P3")!.id;
test("a typed report becomes a scored incident on the map", async () => {
  const e = engine();
  e.inject({ text: "@P1 rescue 12 chest first detail #a" });
  await e.step();
  const s = e.state();
  assert.deepEqual(
    [s.incidents.length, s.incidents[0].place_id, s.feed[0].evidence!.score, s.feed[0].parsed!.ai_source],
    [1, "P1", 60, "live"],
  );
  assert.deepEqual([s.simulated, s.typed_left], [true, CONFIG.MAX_TYPED_PER_SESSION - 1]);
});
test("cross-language match: two reports, one incident; a nearby event stays separate", async () => {
  const e = engine();
  e.inject({ text: "@P1 rescue 12 chest first #a", sender_id: "w-11" });
  e.inject({ text: "@P1 bachao 12 chest first #a", sender_id: "c-07" });
  e.inject({ text: "@P2 rescue 3 chest first #a rel=unrelated", sender_id: "c-23" });
  await e.step();
  const s = e.state();
  assert.deepEqual(s.incidents.map((i) => i.report_ids.length).sort(), [1, 2]);
  assert.equal(s.incidents.find((i) => i.report_ids.length === 2)!.groups.length, 2);
});
test("missing location: no pin, then a linked reply places the case and shows the link", async () => {
  const e = engine();
  const first = e.inject({ text: "help water at door rescue", sender_id: "m-33" }) as RawReport;
  await e.step();
  assert.deepEqual([e.state().incidents.length, e.state().unplaced.length], [0, 1]);
  assert.ok(e.state().unplaced[0].parsed!.ask_back);
  const reply = e.inject({ text: "@P3 info", sender_id: "m-33" }) as RawReport;
  await e.step();
  const item = e.state().feed.find((f) => f.raw.id === first.id)!;
  assert.deepEqual(
    [item.parsed!.place_id, item.parsed!.location_source, item.parsed!.linked_report_id],
    ["P3", "linked_reply", reply.id],
  );
  assert.deepEqual([e.state().unplaced.length, e.state().incidents[0].place_id], [0, "P3"]);
});
test("sender history alone never places a report; the officer can", async () => {
  const e = engine();
  e.inject({ text: "@P3 info", sender_id: "m-1" });
  await e.step();
  const r = e.inject({ text: "help rescue", sender_id: "m-1" }) as RawReport;
  await e.step();
  assert.deepEqual([e.state().unplaced.length, e.state().unplaced[0].parsed!.suggested_place_id], [1, "P3"]);
  assert.deepEqual(e.placeReport(r.id, "P2"), { ok: true });
  await e.step();
  assert.equal(e.state().incidents[0].place_id, "P2");
  assert.equal(e.state().audit[0].action, "placed");
  assert.equal((e.placeReport(r.id, "P2") as any).code, 409);
  assert.equal((e.placeReport("nope", "P2") as any).code, 404);
});
test("an uncertain merge waits for review and the officer can link it", async () => {
  const ai = tagAi({ failReconcile: true, greyKeys: ["#g"] }); // vectors for "#g" texts are 0.70 similar
  const e = engine(ai);
  e.inject({ text: "@P1 rescue 4 chest #g one" });
  await e.step();
  const r = e.inject({ text: "@P1 rescue 4 chest #g two" }) as RawReport;
  await e.step();
  assert.equal(e.state().incidents.length, 2);
  assert.equal(e.state().feed.find((f) => f.raw.id === r.id)!.link!.decision, "review");
  assert.deepEqual(e.linkReport(r.id, "INC-1"), { ok: true });
  await e.step();
  assert.deepEqual(
    [e.state().incidents.length, e.state().incidents[0].report_ids.length, e.state().audit[0].action],
    [1, 2, "linked"],
  );
  assert.equal((e.linkReport(r.id, "INC-1") as any).code, 409);
});
test("Gemini down: reports are kept, labelled and the night runs on", async () => {
  const e = engine(tagAi({ fail: true }));
  e.inject({ text: "@P1 rescue 12 chest" });
  await e.step();
  const s = e.state();
  assert.deepEqual(
    [
      s.feed[0].parsed!.status,
      s.feed[0].parsed!.ai_source,
      s.feed[0].evidence,
      s.incidents.length,
      s.ai.degraded,
    ],
    ["failed", "fallback", null, 0, true],
  );
});
test("off-topic text makes no incident; overlapping steps run once; a replay is identical; pause holds the clock", async () => {
  const e = engine();
  e.inject({ text: "hello info" });
  await Promise.all([e.step(), e.step()]);
  assert.deepEqual([e.state().feed.length, e.state().incidents.length], [1, 0]);
  const run = async () => {
    const x = engine(undefined, { scenario: true });
    x.startScenario();
    while (x.state().running) await x.step();
    return x.state().incidents;
  };
  assert.deepEqual(await run(), await run());
  const p = engine(undefined, { scenario: true });
  p.startScenario();
  await p.step();
  p.pause();
  await p.step();
  assert.deepEqual([p.state().now, p.state().paused], [CONFIG.STEP_MIN, true]);
});
test("the typed cap is per session", () => {
  const e = engine();
  for (let i = 0; i < CONFIG.MAX_TYPED_PER_SESSION; i++) assert.ok("id" in e.inject({ text: "x" + i }));
  assert.equal((e.inject({ text: "one more" }) as any).code, 429);
});
test("nothing is dispatched without approval; approve dispatches once", async () => {
  const e = engine();
  e.inject({ text: "@P1 rescue 8 chest first detail #a" });
  await e.step();
  assert.ok(e.state().resources.every((r) => r.status === "available"));
  const p = e.state().plan.proposals[0];
  assert.deepEqual(e.approve(p.id), { ok: true });
  const s = e.state();
  assert.deepEqual(
    [
      s.resources.filter((r) => r.status === "dispatched").length,
      s.incidents[0].assigned,
      s.incidents[0].outstanding,
    ],
    [1, [p.resource_id], 0],
  );
  assert.deepEqual(
    [s.audit[0].action, s.audit[0].target, s.audit[0].incident_revision, s.audit[0].evidence_ids.length],
    ["approved", p.id, 1, 1],
  );
  assert.equal((e.approve(p.id) as any).code, 409);
  assert.equal((e.approve("respond:INC-9:b1@1") as any).code, 404);
});
test("stale approval: a superseded proposal is refused and changes nothing", async () => {
  const e = engine();
  e.inject({ text: "@P1 rescue 8 chest first detail #a", sender_id: "s1" });
  await e.step();
  const old = e.state().plan.proposals[0].id;
  e.inject({ text: "@P1 bachao 8 chest first detail #a", sender_id: "s2" });
  await e.step(); // a new witness: revision 2
  const fresh = e.state().plan.proposals[0].id;
  assert.notEqual(old, fresh);
  assert.equal((e.approve(old) as any).code, 409);
  assert.ok(e.state().resources.every((r) => r.status === "available"));
  assert.deepEqual(e.approve(fresh), { ok: true });
});
test("a double click succeeds once", async () => {
  const e = engine();
  e.inject({ text: "@P1 rescue 8 chest first detail #a" });
  await e.step();
  const id = e.state().plan.proposals[0].id;
  const results = [e.approve(id), e.approve(id)];
  assert.deepEqual(
    results.map((r) => r.ok),
    [true, false],
  );
  assert.equal(e.state().resources.filter((r) => r.status === "dispatched").length, 1);
});
test("a rejected pairing stays away until the evidence changes", async () => {
  const e = engine(undefined, { boats: 1 });
  e.inject({ text: "@P1 rescue 8 chest first detail #a", sender_id: "s1" });
  await e.step();
  const id = e.state().plan.proposals[0].id;
  assert.deepEqual(e.reject(id, "road blocked"), { ok: true });
  await e.step();
  assert.deepEqual([e.state().plan.proposals.length, e.state().audit[0].note], [0, "road blocked"]);
  e.inject({ text: "@P1 bachao 8 chest first detail #a", sender_id: "s2" });
  await e.step();
  assert.equal(e.state().plan.proposals.length, 1);
});
test("hand assignment is feasibility-checked and recorded", async () => {
  const team = resource({ id: "t1", kind: "team", capacity: 15 });
  const e = engine(undefined, { resources: [team, resource({ id: "b1" })] });
  e.inject({ text: "@P1 rescue 8 chest first detail #a" });
  await e.step();
  assert.equal((e.assign("t1", "INC-1", "try team") as any).code, 409); // chest-deep water needs a boat
  assert.equal((e.assign("zz", "INC-1", "") as any).code, 404);
  assert.deepEqual(e.assign("b1", "INC-1", "officer choice"), { ok: true });
  assert.deepEqual([e.state().audit[0].action, e.state().audit[0].note], ["assigned", "officer choice"]);
  assert.equal((e.assign("b1", "INC-1", "again") as any).code, 409);
});
test("approved assignments stay locked and plan changes are recorded", async () => {
  const e = engine(undefined, { boats: 1 });
  e.inject({ text: "@P3 rescue 8 waist first detail #y" });
  await e.step();
  e.approve(e.state().plan.proposals[0].id);
  e.inject({ text: "@P1 rescue 20 roof first detail vulnerable #x" });
  await e.step();
  const s = e.state();
  assert.equal(s.resources[0].incident_id, s.incidents.find((i) => i.place_id === "P3")!.id);
  assert.equal(s.plan.waiting[0].reason, "No suitable resource free");
  assert.ok(s.changes.length >= 1 && s.changes[0].before.length !== undefined);
  assert.equal(s.tradeoff, null);
});
test("page 7: the question is raised, ranked first and shows both outcomes", async () => {
  const e = await page7();
  const s = e.state(),
    q = s.questions[0];
  assert.deepEqual(
    [q.incident_id, q.about, q.state, q.changes_plan, q.ask_report_id],
    [A_ID(s), "resolution", "proposed", true, s.incidents.find((i) => i.id === A_ID(s))!.report_ids[0]],
  );
  assert.ok(s.plan.proposals.some((p) => p.kind === "verify" && p.question_id === q.id));
  assert.equal(s.plan.proposals.find((p) => p.kind === "respond")!.incident_id, A_ID(s));
  assert.equal((e.reply(q.id, "all safe") as any).code, 409); // not approved yet
});
test("page 7: 'all safe' moves the boat to the depot, keeps committed boats locked, and asks to close", async () => {
  const e = await page7();
  const before = e.state();
  const locked = before.resources.filter((r) => r.status === "dispatched").map((r) => [r.id, r.incident_id]);
  e.approve(before.plan.proposals.find((p) => p.kind === "verify")!.id);
  assert.deepEqual(e.reply(before.questions[0].id, "@P1 all_clear whole"), { ok: true });
  await e.step();
  const s = e.state(),
    a = s.incidents.find((i) => i.id === A_ID(s))!;
  assert.deepEqual([a.resolution, s.questions[0].state], ["confirmed", "answered"]);
  assert.equal(s.plan.proposals.find((p) => p.kind === "respond")!.incident_id, B_ID(s));
  assert.deepEqual(
    s.resources.filter((r) => r.status === "dispatched").map((r) => [r.id, r.incident_id]),
    locked,
  );
  assert.match(s.changes[0].cause, /reply/i);
  const close = s.plan.proposals.find((p) => p.kind === "close")!;
  assert.deepEqual(e.approve(close.id), { ok: true });
  assert.deepEqual(
    [e.state().incidents.find((i) => i.id === a.id)!.resolution, e.state().audit[0].action],
    ["closed", "closed"],
  );
});
test("page 7: 'still 12' keeps Lane 4 first and settles the dispute", async () => {
  const e = await page7();
  const q = e.state().questions[0];
  e.approve(e.state().plan.proposals.find((p) => p.kind === "verify")!.id);
  e.reply(q.id, "@P1 rescue 12 chest first");
  await e.step();
  const s = e.state(),
    a = s.incidents.find((i) => i.id === A_ID(s))!;
  assert.deepEqual(
    [a.resolution, a.people.supported, a.disputes.filter((d) => d.kind === "resolution").length],
    ["none", { min: 12, max: 12 }, 0],
  );
  assert.equal(s.plan.proposals.find((p) => p.kind === "respond")!.incident_id, a.id);
});
test("an ambiguous reply keeps the case open and does not raise the same question again", async () => {
  const e = await page7();
  const q = e.state().questions[0];
  e.approve(e.state().plan.proposals.find((p) => p.kind === "verify")!.id);
  e.reply(q.id, "@P1 all_clear unclear");
  await e.step();
  const s = e.state();
  assert.equal(s.incidents.find((i) => i.id === A_ID(s))!.resolution, "claimed");
  assert.deepEqual(
    s.questions.map((x) => x.state),
    ["answered"],
  );
  assert.equal((e.reply(q.id, "again") as any).code, 409);
  assert.equal((e.reply("Q-99", "x") as any).code, 404);
});
test("closing an incident releases its units, each with an audit entry", async () => {
  const e = engine(undefined, { boats: 1 });
  e.inject({ text: "@P1 rescue 8 chest first detail #a", sender_id: "s1" });
  await e.step();
  e.approve(e.state().plan.proposals[0].id);
  e.inject({ text: "@P1 all_clear whole #a rel=update", sender_id: "s1" });
  await e.step();
  e.approve(e.state().plan.proposals.find((p) => p.kind === "close")!.id);
  const s = e.state();
  assert.deepEqual([s.resources[0].status, s.resources[0].incident_id], ["available", null]);
  assert.deepEqual(
    s.audit
      .slice(0, 2)
      .map((x) => x.action)
      .sort(),
    ["closed", "released"],
  );
});
test("the engine shows Gemini reasons, and keeps the last valid plan with its time when Gemini fails", async () => {
  const ai = tagAi({ explain: "Gemini reason" });
  const e = engine(ai);
  e.inject({ text: "@P1 rescue 8 chest first detail #a" });
  await e.step();
  assert.deepEqual(
    [e.state().plan.proposals[0].reason, e.state().plan.proposals[0].reason_source],
    ["Gemini reason", "live"],
  );
  const asOf = e.state().ai.plan_as_of;
  ai.fail = true;
  e.inject({ text: "@P3 rescue 8 chest first detail #b" });
  await e.step();
  const s = e.state();
  assert.deepEqual(
    [s.plan.proposals.length, s.ai.plan_as_of, s.ai.degraded, s.feed[0].parsed!.status],
    [1, asOf, true, "failed"],
  );
});
