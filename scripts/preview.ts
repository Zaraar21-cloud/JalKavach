// Local interface fixture. No AI credentials, network model calls or automatic approvals.
import { Engine } from "../src/engine.ts";
import { SessionStore } from "../src/sessions.ts";
import { createApp } from "../src/server.ts";
import { tagAi } from "../tests/helpers/tag-ai.ts";
import { P1, P3, raw, resource } from "../tests/helpers/fixtures.ts";

const replies = ["@P1 rescue 12 chest", "@P1 all_clear whole"];
export function previewEngine() {
  const ai = tagAi();
  const { understandBatch, linkReports } = ai.pipeline;
  ai.pipeline.understandBatch = async (...args) => {
    const parsed = await understandBatch(...args);
    return parsed.map((p, n) => ({
      ...p,
      ai_source: "rule" as const,
      english_summary: "Offline fixture • " + args[0][n].text,
    }));
  };
  ai.pipeline.linkReports = async (...args) =>
    (await linkReports(...args)).map((l) => ({ ...l, source: "rule" as const }));
  return new Engine({
    ai: { ...ai, stats: () => ({ last_model: "Offline fixture", live_calls: 0, failures: 0, degraded: false }) },
    cache: null,
    pipeline: ai.pipeline,
    data: {
      gazetteer: [P1, P3],
      gauges: [
        { zone: "Z1", offline_from: null, readings: [{ at: 0, level: "chest" }] },
        { zone: "Z2", offline_from: 6, readings: [{ at: 0, level: "waist" }] },
      ],
      sampleReplies: [{ place_id: "P1", replies }],
      resources: [resource({ id: "b3", name: "Boat 3" })],
      scenario: [
        raw({ id: "demo1", sender_id: "c-07", sent_at: 2, text: "@P1 rescue 12 chest" }),
        raw({ id: "demo2", sender_id: "f-02", sent_at: 4, text: "@P3 evacuation 8 waist" }),
        raw({ id: "demo3", sender_id: "c-41", sent_at: 6, text: "@P1 all_clear unclear" }),
      ],
    },
  });
}

export function previewApp() {
  const app = createApp(new SessionStore(previewEngine));
  // If the console hasn't landed, expose a read-only example without creating a browser session.
  const sample = async () => {
    const engine = previewEngine();
    engine.startScenario();
    for (let n = 0; n < 3; n++) await engine.step();
    engine.pause();
    return engine.state();
  };
  app.get(["/", "/example.json"], async (_req, res) => res.json(await sample()));
  return app;
}
if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3100);
  previewApp().listen(port, "127.0.0.1", () =>
    console.log("Offline UI fixture only • http://127.0.0.1:" + port + "/example.json"),
  );
}
