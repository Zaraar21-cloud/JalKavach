import test from "node:test";
import assert from "node:assert/strict";
import { ItemCache } from "../src/ai/cache.ts";
import { CONFIG } from "../src/config.ts";
import { normalizeText, understandBatch } from "../src/pipeline/understand.ts";
import type { UnderstandCtx } from "../src/pipeline/understand.ts";
import type { ParsedReport, RawReport } from "../src/types.ts";
import { FakeAi } from "./helpers/fakeAi.ts";
import { P1, P2, P3, PL, raw } from "./helpers/fixtures.ts";

type ItemPart = { report_id: string } & Record<string, unknown>;
const items = (...parts: ItemPart[]) => ({ items: parts.map((p) => ({
  language: "en", english_summary: "s", need_type: "rescue", people_count: -1, vulnerable: false, water_level: "unknown",
  place_id: "none", location_text: "", firsthand: false, forwarded: false, checkable_detail: false,
  observed_minutes_ago: -1, all_clear_scope: "not_applicable", ask_back: "", ...p })) });
const ctx = (): UnderstandCtx => ({ gazetteer: [P1, P2, P3, PL], senderLastPlace: new Map() });
async function one(item: ItemPart, rawO: Partial<RawReport> & { id: string } = { id: "a" }, c = ctx()): Promise<ParsedReport> {
  return (await understandBatch([raw(rawO)], c, new FakeAi({ onJson: () => items(item) }), null))[0];
}

test("sentinels become null and observation time is worked out", async () => {
  const p = await one({ report_id: "a", observed_minutes_ago: 5 }, { id: "a", sent_at: 20 });
  assert.deepEqual([p.people_count, p.water_level, p.place_id, p.all_clear_scope, p.observed_at, p.status, p.ai_source],
    [null, null, null, null, 15, "parsed", "live"]);
});
test("a named landmark is exact, a locality is only an area", async () => {
  const a = await one({ report_id: "a", place_id: "P1", location_text: "near Lane 4 temple" });
  const b = await one({ report_id: "a", place_id: "PL", location_text: "Oldtown side" });
  assert.deepEqual([a.place_id, a.location_source, a.location_confidence], ["P1", "text", "exact"]);
  assert.deepEqual([b.place_id, b.location_confidence], ["PL", "area"]);
});
test("a place the reporter's words do not support is dropped", async () => {
  const p = await one({ report_id: "a", place_id: "P1", location_text: "somewhere in town", ask_back: "Ekkada?" });
  assert.deepEqual([p.place_id, p.location_source, p.location_confidence, p.ask_back], [null, "none", "unknown", "Ekkada?"]);
});
test("lane 45 is not lane 4, but a Telugu ending on the name still matches", async () => {
  assert.equal((await one({ report_id: "a", place_id: "P1", location_text: "lane 45" })).place_id, null);
  assert.equal((await one({ report_id: "a", place_id: "P1", location_text: "Lane 4lo" })).place_id, "P1");
  assert.equal(normalizeText("  Lane-4,  మూసారాంబాగ్!! "), "lane 4 మూసారాంబాగ్");
});
test("a shared alias is flagged ambiguous and downgraded, unless the place is also named", async () => {
  const p = await one({ report_id: "a", place_id: "P1", location_text: "near the bus stop" });
  assert.deepEqual([p.place_id, p.location_flags, p.location_confidence], ["P1", ["ambiguous"], "area"]);
  const q = await one({ report_id: "a", place_id: "P1", location_text: "lane 4 bus stop" });
  assert.deepEqual([q.location_flags, q.location_confidence], [[], "exact"]);
});
test("gps wins and a far-off named place is flagged", async () => {
  const p = await one({ report_id: "a", place_id: "P3", location_text: "depot" }, { id: "a", gps: { lat: 17.3711, lng: 78.5 } });
  assert.deepEqual([p.place_id, p.location_source, p.location_confidence, p.location_flags], ["P2", "gps", "exact", ["gps_conflict"]]);
});
test("sender history is only a suggestion, and a sender reporting elsewhere is flagged", async () => {
  const c = ctx(); c.senderLastPlace.set("s-a", "P3");
  const u = await one({ report_id: "a" }, { id: "a" }, c);
  assert.deepEqual([u.place_id, u.suggested_place_id, u.ask_back], [null, "P3", CONFIG.ASK_BACK_FALLBACK]);
  const e = await one({ report_id: "a", place_id: "P1", location_text: "lane 4" }, { id: "a" }, c);
  assert.deepEqual([e.place_id, e.location_flags], ["P1", ["sender_elsewhere"]]);
});
test("a report the model skipped, or a model that is down, leaves failed reports and never throws", async () => {
  const ai = new FakeAi({ onJson: () => items({ report_id: "a", place_id: "P1", location_text: "lane 4" }) });
  const out = await understandBatch([raw({ id: "a" }), raw({ id: "b", text: "x".repeat(300) })], ctx(), ai, null);
  assert.deepEqual([out[1].report_id, out[1].status, out[1].ai_source, out[1].need_type, out[1].place_id],
    ["b", "failed", "fallback", "info", null]);
  assert.equal(out[1].english_summary.length, 200);
  const down = await understandBatch([raw({ id: "a" }), raw({ id: "b" })], ctx(), new FakeAi({ failJson: true }), null);
  assert.deepEqual(down.map((p) => p.status), ["failed", "failed"]);
});
test("ten reports make two calls, empty text is not sent, cached reports cost no call", async () => {
  const ai = new FakeAi({ onJson: (_t, input: any) => items(...input.reports.map((r: any) => ({ report_id: r.report_id }))) });
  const many = Array.from({ length: 10 }, (_, i) => raw({ id: "r" + i, text: "t" + i }));
  const cache = new ItemCache(null, { write: false });
  const first = await understandBatch([...many, raw({ id: "empty", text: "  " })], ctx(), ai, cache);
  assert.deepEqual(first.map((p) => p.report_id), [...many.map((r) => r.id), "empty"]);
  assert.equal(first[10].status, "failed");
  assert.deepEqual(ai.jsonCalls.map((c: any) => c.input.reports.length), [8, 2]);
  const again = await understandBatch(many.slice(0, 3), ctx(), ai, cache);
  assert.equal(ai.jsonCalls.length, 2);
  assert.deepEqual(again.map((p) => p.ai_source), ["cache", "cache", "cache"]);
});
test("an outage loses only its own batch, and nothing failed is cached", async () => {
  const cache = new ItemCache(null, { write: false });
  const many = Array.from({ length: 10 }, (_, i) => raw({ id: "r" + i, text: "t" + i }));
  const ai = new FakeAi({ onJson: (_t, input: any) => input.reports.length === 8 ? null
    : items(...input.reports.map((r: any) => ({ report_id: r.report_id }))) });
  const out = await understandBatch(many, ctx(), ai, cache);
  assert.deepEqual(out.map((p) => p.status), [...Array(8).fill("failed"), "parsed", "parsed"]);
  const healthy = new FakeAi({ onJson: (_t, input: any) => items(...input.reports.map((r: any) => ({ report_id: r.report_id }))) });
  const retry = await understandBatch(many, ctx(), healthy, cache);
  assert.deepEqual([retry[0].ai_source, retry[9].ai_source], ["live", "cache"]);
});
test("a cached answer is tied to this report, and the model is told when each report was sent", async () => {
  const cache = new ItemCache(null, { write: false });
  const ai = new FakeAi({ onJson: (_t, input: any) => items(...input.reports.map((r: any) => ({ report_id: r.report_id, observed_minutes_ago: 8 }))) });
  await understandBatch([raw({ id: "first", text: "same", sent_at: 13 })], ctx(), ai, cache);
  const [copy] = await understandBatch([raw({ id: "second", text: "same", sent_at: 13 })], ctx(), ai, cache);
  assert.deepEqual([copy.report_id, copy.ai_source, copy.observed_at], ["second", "cache", 5]);
  assert.equal((ai.jsonCalls[0].input as any).reports[0].sent_at, "00:13");
  const [later] = await understandBatch([raw({ id: "third", text: "same", sent_at: 73 })], ctx(), ai, cache);
  assert.deepEqual([later.ai_source, (ai.jsonCalls[1].input as any).reports[0].sent_at], ["live", "01:13"]);
});
