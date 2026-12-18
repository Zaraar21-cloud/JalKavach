import assert from "node:assert/strict";
import test from "node:test";
import { Engine } from "../src/engine.ts";
import { ItemCache } from "../src/ai/cache.ts";
import { loadData } from "../src/data.ts";
import { tagAi } from "./helpers/tag-ai.ts";
import { P1, raw, resource } from "./helpers/fixtures.ts";

test("typed reports cannot inherit a scripted cache hit, even with the same text", async () => {
  const ai = tagAi(),
    cache = new ItemCache(null, { write: false });
  const calls: { ids: string[]; cached: boolean }[] = [];
  const read = ai.pipeline.understandBatch;
  ai.pipeline.understandBatch = async (...args) => {
    calls.push({ ids: args[0].map((r) => r.id), cached: args[3] === cache });
    return read(...args);
  };
  const r = raw({ id: "r1", text: "@P1 rescue 8 chest", sent_at: 2 });
  const e = new Engine({
    ai,
    pipeline: ai.pipeline,
    cache,
    data: {
      scenario: [r],
      gazetteer: [P1],
      resources: [resource({ id: "b1" })],
      gauges: [],
      sampleReplies: [],
    },
  });
  e.inject({ text: r.text });
  e.startScenario();
  await e.step();
  assert.deepEqual(
    calls.sort((a, b) => a.ids[0].localeCompare(b.ids[0])),
    [
      { ids: ["r1"], cached: true },
      { ids: ["u001"], cached: false },
    ],
  );
  assert.equal(e.state().feed.length, 2);
});
test("the entire 24-report clock runs through a gateway outage without losing raw input", async () => {
  const data = loadData(),
    ai = tagAi({ fail: true });
  const e = new Engine({ data, ai, pipeline: ai.pipeline, cache: null });
  e.startScenario();
  for (let t = 2; t <= 44; t += 2) {
    await e.step();
    const state = e.state();
    assert.equal(state.now, t);
    assert.equal(state.feed.length, data.scenario.filter((r) => r.received_at <= t).length);
    assert.equal(state.gauges.find((g) => g.zone === "Malakpet")?.level, t >= 10 ? null : "waist");
    assert.equal(state.plan.proposals.length, 0);
    assert.equal(state.audit.length, 0);
    assert.ok(state.resources.every((r) => r.status === "available"));
  }
  const s = e.state();
  assert.equal(s.running, false);
  assert.equal(s.feed.length, 24);
  assert.equal(new Set(s.feed.map((f) => f.raw.id)).size, 24);
  assert.ok(s.feed.every((f) => f.parsed?.ai_source === "fallback"));
  assert.deepEqual(
    s.feed.filter((f) => f.late).map((f) => f.raw.id),
    ["r010"],
  );
  assert.equal(s.ai.degraded, true);
});
test("the exact ten-minute observation threshold is late", async () => {
  const ai = tagAi();
  const read = ai.pipeline.understandBatch;
  ai.pipeline.understandBatch = async (...args) =>
    (await read(...args)).map((p) => ({ ...p, observed_at: 0 }));
  const e = new Engine({
    ai,
    pipeline: ai.pipeline,
    cache: null,
    data: { ...loadData(), scenario: [raw({ id: "test", sent_at: 10, text: "info" })] },
  });
  e.startScenario();
  for (let n = 0; n < 5; n++) await e.step();
  assert.equal(e.state().feed[0].late, true);
});
