import assert from "node:assert/strict";
import test from "node:test";
import { replay } from "../scripts/eval.ts";
import { z } from "zod";
import { ItemCache } from "../src/ai/cache.ts";
import { AiUnavailableError } from "../src/ai/gateway.ts";
import { CONFIG } from "../src/config.ts";
import { loadData } from "../src/data.ts";
import { Engine } from "../src/engine.ts";
import { buildPlan } from "../src/pipeline/plan.ts";
import { liveDependencies, sessionGateway } from "../src/runtime.ts";
import { createApp } from "../src/server.ts";
import { SessionStore } from "../src/sessions.ts";
import { api, listen } from "./helpers/app.ts";
import { FakeAi } from "./helpers/fakeAi.ts";

const lane = "moosarambagh-lane4";
const data = loadData();
const cache = () => new ItemCache(CONFIG.CACHE_FILE, { write: false });

test("both Telugu callbacks work from the shipped cache, including after a reset", async () => {
  const ai = new FakeAi({ failEmbed: true, failJson: true });
  const store = new SessionStore(() => new Engine({ data, ai, cache: cache() }));
  const url = await listen(createApp(store));
  const session = "cached-demo";
  const client = api(url, session);
  const e = store.get(session);
  const approve = (id: string) => client.post("/api/proposals/" + encodeURIComponent(id) + "/approve", {});
  const at = (place: string) => e.state().incidents.find(i => i.place_id === place)!;
  const boats = () => e.state().resources.filter(r => r.kind === "boat");
  const replies = data.sampleReplies.find(sample => sample.place_id === lane)!.replies;

  for (const [index, target] of [lane, "malakpet-depot"].entries()) {
    assert.ok((await client.post("/api/scenario/start", {})).ok);
    for (let minute = 2; minute <= 30; minute += 2) {
      await e.step();
      const state = e.state();
      assert.equal(state.ai.plan_as_of, minute, "incomplete cache at minute " + minute);
      if (minute === 8) assert.ok(state.unplaced.some(f => f.raw.id === "r004"));
      if (minute === 14) assert.ok(at("malakpet-depot").report_ids.includes("r004"));
      // Follow the presenter's route. Serve each location with one boat and hold Boat 3.
      for (;;) {
        const next = e.state().plan.proposals.find(p => p.kind === "respond" && p.resource_id !== "boat-3" &&
          !boats().some(r => r.incident_id === p.incident_id));
        if (!next) break;
        assert.ok((await approve(next.id)).ok);
      }
    }
    const committed = boats().slice(0, 2);
    assert.ok(committed.every(r => r.status === "dispatched"));
    assert.equal(at(lane).resolution, "claimed");
    assert.equal(at("sai-residency").resolution, "claimed");
    const q = e.state().questions.find(q => q.incident_id === at(lane).id && q.about === "resolution")!;
    const ask = e.state().plan.proposals.find(p => p.question_id === q.id)!;
    assert.equal(ask.reason_source, "cache");
    assert.ok((await approve(ask.id)).ok);
    assert.ok((await client.post("/api/questions/" + q.id + "/reply", { text: replies[index] })).ok);
    await e.step();
    assert.equal(at(lane).resolution, index ? "confirmed" : "none");
    const close = e.state().plan.proposals.find(p => p.kind === "close");
    if (index) {
      assert.equal(close?.reason_source, "rule");
      assert.ok((await approve(close!.id)).ok);
    } else assert.equal(close, undefined);
    const boat = e.state().plan.proposals.find(p => p.resource_id === "boat-3")!;
    assert.equal(boat.incident_id, at(target).id);
    assert.equal(boat.reason_source, "cache");
    assert.equal(boats()[2].status, "available");
    assert.equal((await approve(boat.id)).status, 200);
    assert.equal((await approve(boat.id)).status, 409);
    for (let minute = 34; minute <= CONFIG.SCENARIO_END_MIN; minute += 2) await e.step();
    const end = e.state();
    assert.deepEqual(boats().slice(0, 2), committed);
    assert.equal(boats()[2].incident_id, at(target).id);
    assert.equal(end.audit.filter(a => a.target === boat.id).length, 1);
    assert.deepEqual(await (await client.get("/api/audit/export")).json(), end.audit);
    assert.equal(end.feed.length, 25);
    assert.ok(end.feed.every(f => f.parsed?.ai_source === "cache"));
    assert.deepEqual(end.feed.filter(f => f.late).map(f => f.raw.id), ["r010"]);
    assert.equal(at(lane).resolution, index ? "closed" : "none");
    assert.ok(["r001", "r002"].every(id => at(lane).report_ids.includes(id)));
    assert.deepEqual(at("moosarambagh-lane5").report_ids, ["r018"]);
    const rumour = at("amberpet");
    assert.deepEqual([rumour.report_ids.length, rumour.groups.length, rumour.evidence_tier], [5, 1, "weak"]);
    assert.equal(end.ai.plan_as_of, 44);
    assert.deepEqual([ai.jsonCalls.length, ai.embedCalls.length], [0, 0]);
    assert.ok((await client.post("/api/scenario/reset", {})).ok);
  }
});

test("a typed report during an outage keeps the cached plan and its timestamp", async () => {
  const ai = new FakeAi({ failJson: true, failEmbed: true });
  const e = new Engine({ data, ai, cache: cache() });
  e.startScenario();
  await e.step();
  e.pause();
  const before = e.state();
  assert.equal(before.plan.proposals[0]?.reason_source, "cache");
  const text = before.feed[0].raw.text;
  e.inject({ text });
  await e.step();
  const after = e.state();
  assert.equal(after.feed[0].raw.text, text);
  assert.equal(after.feed[0].parsed?.status, "failed");
  assert.equal(after.ai.degraded, true);
  assert.equal(after.ai.plan_as_of, 2);
  assert.deepEqual(after.plan, before.plan);
  assert.deepEqual(ai.jsonCalls.map(c => c.task), ["understand"]);
});

test("the key-free server can compare both strategies and audit a full replay", async t => {
  const key = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  t.after(() => { if (key !== undefined) process.env.GEMINI_API_KEY = key; });
  const deps = liveDependencies(data);
  const result = await replay(() => new Engine(deps), buildPlan);
  assert.ok(result.fcfs.urgent_cases > 0);
  assert.equal(result.zone.urgent_cases, result.fcfs.urgent_cases);
  assert.equal(result.safety.double_assignments, 0);
  assert.equal(result.safety.unaudited_dispatches, 0);
  assert.ok(result.safety.dispatches > 0);
  assert.equal(deps.ai.stats().live_calls, 0);
});

test("one visitor's outage neither marks another session stale nor survives a reset", async t => {
  const key = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  t.after(() => { if (key !== undefined) process.env.GEMINI_API_KEY = key; });
  const deps = liveDependencies(data);
  const typist = new Engine(deps), watcher = new Engine(deps);
  watcher.startScenario();
  await watcher.step();
  typist.inject({ text: "Four people on a roof near Lane 4" });
  await typist.step();
  assert.equal(typist.state().ai.degraded, true);
  await watcher.step();
  assert.deepEqual([watcher.state().ai.degraded, watcher.state().ai.plan_as_of], [false, 4]);
  typist.reset();
  typist.startScenario();
  await typist.step();
  const { degraded, failures, plan_as_of } = typist.state().ai;
  assert.deepEqual([degraded, failures, plan_as_of], [false, 0, 2]);
});

test("sessions share one live gateway but count their own calls and failures", async () => {
  const shared = new FakeAi({ failJson: true });
  const a = sessionGateway(shared), b = sessionGateway(shared);
  const ask = { task: "explain" as const, system: "", input: "{}", schema: z.object({}) };
  await assert.rejects(a.generateJson(ask), AiUnavailableError);
  assert.deepEqual([a.stats().degraded, a.stats().failures], [true, 1]);
  assert.deepEqual(b.stats(), { live_calls: 0, failures: 0, last_model: null, degraded: false });
  assert.equal((await b.embed(["boat"])).length, 1);
  assert.deepEqual(await b.embed([]), []);
  assert.deepEqual(b.stats(), { live_calls: 1, failures: 0, last_model: "fake", degraded: false });
  assert.equal(a.stats().degraded, true);
  await a.embed(["boat"]);
  assert.equal(a.stats().degraded, false);
  assert.deepEqual([shared.jsonCalls.length, shared.embedCalls.length], [1, 2]);
});
