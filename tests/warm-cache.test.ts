import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadData } from "../src/data.ts";
import { FakeAi } from "./helpers/fakeAi.ts";
import { warmCache } from "../scripts/warm-cache.ts";

const engine = new URL("../src/engine.ts", import.meta.url);
const lane = "moosarambagh-lane4";
const place = "Moosarambagh Lane 4";
const data = loadData();
const replies = data.sampleReplies.find(sample => sample.place_id === lane)!.replies;
const scenario = [
  { id: "a", sender_id: "witness", text: place + " rescue 12 people", sent_at: 2, received_at: 2, channel: "call" as const },
  { id: "b", sender_id: "stranger", text: place + " water receded", sent_at: 4, received_at: 4, channel: "call" as const }
];
const fixture = { ...data, scenario };

function gateway() {
  return new FakeAi({ onJson(task, input: any) {
    if (task === "explain") return { items: input.proposals.map((p: any) => ({
      proposal_id: p.proposal_id, reason: "Check the rescue request", question_local: "Sab theek?", question_en: "All safe?"
    })) };
    if (task === "reconcile") return { relation: "contradiction", related_report_id: "a", basis: "water receded" };
    return { items: input.reports.map((r: any) => {
      const clear = r.report_id === "b" || r.text === replies[1];
      return { report_id: r.report_id, language: "hi", english_summary: r.text,
        need_type: clear ? "all_clear" : "rescue", people_count: clear ? -1 : 12,
        vulnerable: false, water_level: clear ? "none" : "chest", place_id: r.reply_to ? "none" : lane,
        location_text: place, firsthand: true, forwarded: false, checkable_detail: true,
        observed_minutes_ago: -1, all_clear_scope: clear ? "whole_incident" : "not_applicable", ask_back: "" };
    }) };
  } });
}

test("rejects missing sample replies before writing a cache", async () => {
  await assert.rejects(warmCache({ ...fixture, sampleReplies: [] }, gateway(), "unused"), /sample replies/);
});

test("real Engine warms both callbacks, then replays from disk without AI calls",
  { skip: !existsSync(engine) && "requires T6 engine" }, async t => {
    const dir = mkdtempSync(join(tmpdir(), "jalkavach-warm-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "cache.json");
    const ai = gateway();
    const first = await warmCache(fixture, ai, path);
    assert.ok(first.live_calls > 0);
    assert.equal(first.failures, 0);
    for (const text of replies) assert.ok(JSON.stringify(ai.jsonCalls).includes(text));
    const down = new FakeAi({ failJson: true, failEmbed: true });
    const again = await warmCache(fixture, down, path);
    assert.equal(again.live_calls, 0);
    assert.equal(again.failures, 0);
    assert.ok(again.cache_hits > 0);
    assert.deepEqual([down.jsonCalls.length, down.embedCalls.length], [0, 0]);
  });

test("an outage or missing resolution question leaves the prior cache untouched",
  { skip: !existsSync(engine) && "requires T6 engine" }, async t => {
    const dir = mkdtempSync(join(tmpdir(), "jalkavach-failure-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "cache.json");
    writeFileSync(file, "{}");
    await assert.rejects(warmCache(fixture, new FakeAi({ failJson: true }), file), /incomplete/i);
    await assert.rejects(warmCache({ ...fixture, scenario: scenario.slice(0, 1) }, gateway(), file), /Lane 4/);
    assert.equal(readFileSync(file, "utf8"), "{}");
  });
