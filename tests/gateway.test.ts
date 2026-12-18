import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { AiUnavailableError, createGeminiGateway, createLiveGateway } from "../src/ai/gateway.ts";
import type { AiGateway, GeminiSdk } from "../src/ai/gateway.ts";

type FakeSdk = GeminiSdk & { calls: any[]; embedArgs: any[] };
function sdk(script: (string | number)[], opts: { embed?: (texts: string[]) => number[][] } = {}): FakeSdk {
  const calls: any[] = [], embedArgs: any[] = [];
  let i = 0;
  return {
    calls, embedArgs,
    interactions: { create: async (args) => {
      calls.push(args);
      const next = script[i++];
      if (typeof next === "number") throw Object.assign(new Error("http " + next), { status: next });
      return { output_text: next };
    } },
    models: { embedContent: async (args) => {
      embedArgs.push(args);
      return { embeddings: opts.embed!(args.contents as string[]).map((values) => ({ values })) };
    } },
  };
}
const gw = (s: GeminiSdk, opts: Partial<Parameters<typeof createGeminiGateway>[0]> = {}) => createGeminiGateway({
  sdk: s, models: ["m1"], embedModel: "e", embedDims: 768, maxCallsPerMinute: 1000, sleep: async () => {}, ...opts });

const Out = z.object({ ok: z.boolean() });
const ask = (g: AiGateway) => g.generateJson({ task: "explain", system: "SYS", input: "IN", schema: Out });

test("generateJson sends the documented request and validates the answer", async () => {
  const s = sdk(['{"ok":true}']);
  const g = gw(s, { models: ["m1", "m2"] });
  assert.deepEqual(await ask(g), { ok: true });
  const a = s.calls[0];
  assert.deepEqual([a.model, a.system_instruction, a.store, a.input], ["m1", "SYS", false, "IN"]);
  assert.deepEqual(a.generation_config, { thinking_level: "low" });
  assert.deepEqual([a.response_format.type, a.response_format.mime_type], ["text", "application/json"]);
  assert.equal("$schema" in a.response_format.schema, false);
  assert.deepEqual(g.stats(), { live_calls: 1, failures: 0, last_model: "m1", degraded: false });
});
test("429 is retried with backoff, then the next model is tried", async () => {
  const sleeps: number[] = [];
  const s = sdk([429, 429, 429, '{"ok":true}']);
  const g = gw(s, { models: ["m1", "m2"], sleep: async (ms) => { sleeps.push(ms); } });
  await ask(g);
  assert.deepEqual(s.calls.map((c) => c.model), ["m1", "m1", "m1", "m2"]);
  assert.ok(sleeps[0] >= 1000 && sleeps[0] < 1300 && sleeps[1] >= 2000 && sleeps[1] < 2300);
  assert.equal(g.stats().last_model, "m2");
});
test("400 fails at once; bad JSON is retried once then fails; a success clears degraded", async () => {
  const s = sdk([400, '{"ok":true}']);
  const g = gw(s, { models: ["m1", "m2"] });
  await assert.rejects(ask(g), AiUnavailableError);
  assert.deepEqual([s.calls.length, g.stats().degraded, g.stats().failures], [1, true, 1]);
  await ask(g);
  assert.equal(g.stats().degraded, false);
  const s2 = sdk(["not json", '{"ok":"yes"}']);
  await assert.rejects(ask(gw(s2)), AiUnavailableError);
  assert.equal(s2.calls.length, 2);
});
test("embed returns one vector per text and rejects a short answer", async () => {
  const s = sdk([], { embed: (texts) => texts.map(() => [1, 0]) });
  assert.deepEqual(await gw(s).embed(["a", "b", "c"]), [[1, 0], [1, 0], [1, 0]]);
  assert.deepEqual(s.embedArgs[0].config, { taskType: "SEMANTIC_SIMILARITY", outputDimensionality: 768 });
  await assert.rejects(gw(sdk([], { embed: () => [[1, 0]] })).embed(["a", "b"]), AiUnavailableError);
});
test("the rate budget makes the next call wait", async () => {
  let t = 0; const sleeps: number[] = [];
  const g = gw(sdk(['{"ok":true}', '{"ok":true}', '{"ok":true}']),
    { maxCallsPerMinute: 2, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } });
  for (let i = 0; i < 3; i++) await ask(g);
  assert.ok(sleeps.length >= 1 && t >= 60_000);
});

// The SDK retries 409, 429 and 5xx by itself unless told not to, which would bypass the rate budget.
// 409 is retried by the SDK but not by our gateway, so exactly one request proves SDK retries are off.
test("the live gateway sends one request per attempt, and none without a key", async () => {
  const realFetch = globalThis.fetch, realKey = process.env.GEMINI_API_KEY;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return new Response('{"error":{"code":409,"message":"busy"}}', { status: 409, headers: { "content-type": "application/json" } });
  };
  try {
    process.env.GEMINI_API_KEY = "test-key";
    await assert.rejects(ask(createLiveGateway()), AiUnavailableError);
    assert.equal(requests, 1);
    await assert.rejects(createLiveGateway().embed(["a"]), AiUnavailableError);
    assert.equal(requests, 2);
    delete process.env.GEMINI_API_KEY;
    await assert.rejects(ask(createLiveGateway()), /GEMINI_API_KEY/);
    assert.equal(requests, 2);
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = realKey;
  }
});
