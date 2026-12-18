import { after } from "node:test";
import { once } from "node:events";
import type { Express } from "express";
import type { Server } from "node:http";
import { Engine } from "../../src/engine.ts";
import { tagAi } from "./tag-ai.ts";
export { tagAi };
import type { Resource } from "../../src/types.ts";
import { P1, P2, P3, PL, boats, raw } from "./fixtures.ts";

export function engine(
  ai = tagAi(),
  opts: { resources?: Resource[]; boats?: number; scenario?: boolean } = {},
) {
  return new Engine({
    ai,
    cache: null,
    pipeline: ai.pipeline,
    data: {
      gazetteer: [P1, P2, P3, PL],
      resources: opts.resources ?? boats(opts.boats ?? 2),
      sampleReplies: [],
      gauges: [{ zone: "Z1", readings: [{ at: 0, level: "waist" }], offline_from: null }],
      scenario: opts.scenario
        ? [2, 4, 6, 8].map((t) => raw({ id: "r" + t, sent_at: t, text: "@P1 rescue 8 chest" }))
        : [],
    },
  });
}
export async function page7() {
  const e = engine(undefined, { boats: 3 });
  for (const place of ["P2", "PL"]) {
    e.inject({ text: "@" + place + " rescue 8 chest first detail #e" + place });
    await e.step();
    e.approve(e.state().plan.proposals[0].id);
  }
  for (const [sender_id, text] of [
    ["c-07", "@P1 rescue 12 chest first detail vulnerable #a"],
    ["c-20", "@P3 evacuation 8 waist first detail #b"],
    ["c-41", "@P1 all_clear unclear #a rel=contradiction"],
  ]) {
    e.inject({ text, sender_id });
    await e.step();
  }
  return e;
}
const servers: Server[] = [];
after(() => {
  for (const server of servers) server.close();
});
export async function listen(app: Express) {
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("Missing port");
  return "http://127.0.0.1:" + addr.port;
}
export function api(url: string, sid: string) {
  const headers = { "x-session-id": sid, "Content-Type": "application/json" };
  return {
    get: (path: string) => fetch(url + path, { headers }),
    post: (path: string, body: unknown) =>
      fetch(url + path, { headers, method: "POST", body: JSON.stringify(body) }),
  };
}
