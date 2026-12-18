import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { AiUnavailableError } from "../src/ai/gateway.ts";
import { FakeAi } from "./helpers/fakeAi.ts";

test("FakeAi parses input, validates answers and can fail and recover", async () => {
  const ai = new FakeAi({ onJson: (_t, input: any) => ({ n: input.n }) });
  const ask = (n: unknown) => ai.generateJson({ task: "explain", system: "", input: JSON.stringify({ n }), schema: z.object({ n: z.int() }) });
  assert.deepEqual(await ask(3), { n: 3 });
  assert.deepEqual(ai.jsonCalls, [{ task: "explain", input: { n: 3 } }]);
  await assert.rejects(ask("three"), AiUnavailableError);
  ai.failJson = true;
  await assert.rejects(ask(3), AiUnavailableError);
  assert.deepEqual(ai.stats(), { live_calls: 1, failures: 2, last_model: "fake", degraded: true });
  const [a, b, c] = await ai.embed(["boat lane", "LANE boat", "something else entirely"]);
  assert.deepEqual([a.length, a, ai.stats().degraded], [16, b, false]);
  assert.notDeepEqual(a, c);
});
