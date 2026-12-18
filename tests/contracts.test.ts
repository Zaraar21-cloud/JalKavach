import test from "node:test";
import assert from "node:assert/strict";
import {CONFIG, cacheNs} from "../src/config.ts";
import {sampleState} from "./helpers/sample-state.ts";

test("the simulated console example round-trips with a linked, undispatched incident", () => {
  const state = sampleState();
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
  assert.equal(state.feed[0].link?.incident_id, state.incidents[0].id);
  assert.equal(state.resources[0].status, "available");
  assert.equal(cacheNs("read"), "read:v1:" + CONFIG.MODELS[0]);
  assert.equal(Object.values(CONFIG.EVIDENCE).reduce((a,b)=>a+b), 100);
});
