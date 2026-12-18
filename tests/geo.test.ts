import test from "node:test";
import assert from "node:assert/strict";
import {haversineKm,etaMinutes,nearestPlace} from "../src/geo.ts";
import {P1,P2,P3} from "./helpers/fixtures.ts";
test("distance, travel time and nearest place", () => {
  const km = haversineKm({ lat: 17.37, lng: 78.5 }, { lat: 17.38, lng: 78.5 });
  assert.ok(km > 1.10 && km < 1.12);
  assert.deepEqual([etaMinutes(2, "boat"), etaMinutes(2, "team")], [15, 8]);
  assert.equal(nearestPlace({ lat: 17.3711, lng: 78.5 }, [P1, P2, P3], 0.4)?.id, "P2");
  assert.equal(nearestPlace({ lat: 17.5, lng: 78.5 }, [P1, P2, P3], 0.4), null);
});
