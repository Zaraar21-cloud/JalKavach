import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { coreModules, moduleURL, loadPipeline } from "../src/runtime.ts";
import { Engine } from "../src/engine.ts";
import { loadData } from "../src/data.ts";
import type { z } from "zod";

// This test uses the actual T3–5 modules when integrated. Only the network boundary is synthetic.
const pending = coreModules.filter((path) => !existsSync(moduleURL(path)));
test(
  "integrated extraction, matching and evidence preserve both languages and separate Lane 5",
  {
    skip: pending.length ? "Waiting on " + pending.join(", ") : false,
  },
  async () => {
    const data = loadData();
    const reports = ["r001", "r002", "r018"].map((id) => data.scenario.find((r) => r.id === id)!);
    const seen = new Set<string>();
    const ai = {
      stats: () => ({ live_calls: 0, failures: 0, last_model: "offline", degraded: false }),
      embed: async (texts: string[]) => texts.map(() => [1, 0]),
      async generateJson<T>(req: { task: string; input: string; schema: z.ZodType<T> }): Promise<T> {
        seen.add(req.task);
        const body = JSON.parse(req.input);
        if (req.task === "explain") return req.schema.parse({ items: [] });
        if (req.task === "reconcile") {
          return req.schema.parse({
            relation: body.new_report.text.includes("lane 5") ? "unrelated" : "independent",
            related_report_id: body.earlier[0].report_id,
            basis: "Compared lane numbers",
          });
        }
        return req.schema.parse({
          items: body.reports.map((r: { report_id: string; text: string }) => {
            const n = reports.findIndex((report) => report.text === r.text);
            const lane = n === 2 ? "5" : "4";
            return {
              report_id: r.report_id,
              language: ["te", "hi", "en"][n],
              english_summary: "People on the roof in lane " + lane,
              need_type: "rescue",
              people_count: [-1, 12, 3][n],
              vulnerable: false,
              water_level: n ? "chest" : "unknown",
              place_id: "moosarambagh-lane" + lane,
              location_text: "lane " + lane,
              firsthand: true,
              forwarded: false,
              checkable_detail: true,
              observed_minutes_ago: -1,
              all_clear_scope: "not_applicable",
              ask_back: "",
            };
          }),
        });
      },
    };
    const engine = new Engine({ data, ai, cache: null, pipeline: await loadPipeline() });
    for (const r of reports) {
      engine.inject({ text: r.text, sender_id: r.sender_id, channel: r.channel });
      await engine.step();
    }
    const state = engine.state();
    assert.ok(seen.has("understand") && seen.has("reconcile"));
    assert.deepEqual(state.incidents.map((i) => i.report_ids.length).sort(), [1, 2]);
    assert.equal(state.incidents.find((i) => i.place_id === "moosarambagh-lane4")?.groups.length, 2);
    assert.ok(state.feed.every((f) => f.evidence && f.evidence.score > 0));
    assert.ok(state.resources.every((r) => r.status === "available"));
  },
);
