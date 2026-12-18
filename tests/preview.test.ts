import test from "node:test";
import assert from "node:assert/strict";
import { previewEngine } from "../scripts/preview.ts";
import { createApp } from "../src/server.ts";
import { SessionStore } from "../src/sessions.ts";
import { api, listen } from "./helpers/app.ts";
import type { PublicState } from "../src/types.ts";

test("offline preview changes the proposed destination without making a dispatch", async () => {
  const e = previewEngine();
  e.startScenario();
  for (let tick = 0; tick < 3; tick++) await e.step();
  const state = e.state();
  assert.equal(state.ai.live_calls, 0);
  assert.ok(state.feed.every((f) => f.parsed?.ai_source === "rule" && f.link?.source === "rule"));
  assert.equal(state.questions[0].changes_plan, true);
  const verify = state.plan.proposals.find((p) => p.kind === "verify")!;
  assert.ok(e.approve(verify.id).ok);
  assert.ok(e.reply(verify.question_id!, state.sample_replies[0].replies[1]).ok);
  await e.step();
  const next = e.state();
  const target = next.plan.proposals.find((p) => p.kind === "respond")!;
  assert.equal(next.incidents.find((i) => i.id === target.incident_id)?.place_id, "P3");
  assert.ok(next.resources.every((r) => r.status === "available"));
});

test("a browser session can check in, poll, verify, reply and export with isolated HTTP state", async () => {
  const store = new SessionStore(previewEngine);
  const id = "offline-browser";
  const url = await listen(createApp(store));
  const a = api(url, id);
  assert.equal((await a.post("/api/scenario/start", {})).status, 200);
  const e = store.get(id);
  for (let i = 0; i < 3; i++) await e.step();
  await a.post("/api/scenario/pause", {});
  const state = (await (await a.get("/api/state")).json()) as PublicState;
  assert.equal(state.paused, true);
  const q = state.questions[0],
    p = state.plan.proposals.find((p) => p.question_id === q.id)!;
  const callback = "/api/questions/" + q.id + "/reply";
  assert.equal((await a.post(callback, { text: "@P1 all_clear whole" })).status, 409);
  const path = "/api/proposals/" + encodeURIComponent(p.id) + "/approve";
  const both = await Promise.all([a.post(path, {}), a.post(path, {})]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await a.post(callback, { text: "   " })).status, 400);
  assert.equal((await a.post(callback, { text: "@P1 rescue 12 chest" })).status, 200);
  await e.step();
  assert.equal(e.state().questions[0].state, "answered");
  const log = await a.get("/api/audit/export");
  assert.match(log.headers.get("content-disposition") ?? "", /attachment/);
  assert.deepEqual(
    (await log.json()).map((x: { action: string }) => x.action),
    ["replied", "approved"],
  );
  assert.equal((await a.post("/api/scenario/reset", {})).status, 200);
  assert.equal(e.state().feed.length, 0);
  assert.equal(e.state().audit.length, 0);
});
