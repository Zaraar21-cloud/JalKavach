import { after } from "node:test";
import { once } from "node:events";
import type { Express } from "express";
import type { Server } from "node:http";
import { Engine } from "../../src/engine.ts";
import type { Pipeline } from "../../src/runtime.ts";
import { NEED_TYPES, WATER_LEVELS } from "../../src/types.ts";
import type { Resource } from "../../src/types.ts";
import { P1, P2, P3, PL, boats, raw, parsed, incident, link } from "./fixtures.ts";

// Only for engine unit tests. Use explicit tags rather than interpreting real messages.
export function tagAi(
  opts: { fail?: boolean; failReconcile?: boolean; greyKeys?: string[]; explain?: string } = {},
) {
  const ai = {
    fail: opts.fail ?? false,
    stats: () => ({ degraded: ai.fail, last_model: "fake", live_calls: 0, failures: Number(ai.fail) }),
  };
  const pipeline: Pipeline = {
    async understandBatch(rows, ctx) {
      return rows.map((r) => {
        const tokens = r.text.split(" ");
        const place_id = r.text.match(/@(P[123L])\b/)?.[1] ?? null;
        return parsed({
          report_id: r.id,
          status: ai.fail ? "failed" : "parsed",
          ai_source: ai.fail ? "fallback" : "live",
          place_id,
          need_type: NEED_TYPES.find((t) => tokens.includes(t)) ?? "rescue",
          water_level: WATER_LEVELS.find((t) => tokens.includes(t)) ?? null,
          people_count: Number(tokens.find((t) => /^\d+$/.test(t))) || null,
          location_confidence: place_id ? "exact" : "unknown",
          location_source: place_id ? "text" : "none",
          suggested_place_id: place_id ? null : (ctx.senderLastPlace.get(r.sender_id) ?? null),
          ask_back: place_id ? null : "Which landmark?",
          vulnerable: tokens.includes("vulnerable"),
          all_clear_scope: tokens.includes("whole") ? "whole_incident" : null,
        });
      });
    },
    async linkReports({ fresh, refs, nextId }) {
      const local = structuredClone(refs);
      return fresh.map(({ raw: r, parsed: p }) => {
        const base = { report_id: r.id };
        if (!p.place_id || p.need_type === "info")
          return link({ ...base, decision: p.place_id ? "noted" : "unplaced", incident_id: null });
        const match = local.find((x) => x.place_id === p.place_id && !x.closed);
        const review = match && opts.failReconcile && opts.greyKeys?.some((k) => r.text.includes(k));
        if (match && !review) return link({ ...base, incident_id: match.id });
        const id = nextId();
        local.push({ id, place_id: p.place_id, report_ids: [r.id], last_at: r.sent_at, closed: false });
        return link({
          ...base,
          decision: review ? "review" : "new",
          incident_id: id,
          review_incident_id: review ? match!.id : null,
        });
      });
    },
    deriveIncident(ref, reports, _links, ctx) {
      const latest = reports.at(-1)!;
      const need = reports.filter((x) => x.parsed.need_type !== "all_clear").at(-1)!.parsed;
      const clear = latest.parsed.need_type === "all_clear";
      const resolution = ref.closed
        ? "closed"
        : !clear
          ? "none"
          : latest.parsed.all_clear_scope === "whole_incident"
            ? "confirmed"
            : "claimed";
      const senders = new Set(reports.map((p) => p.raw.sender_id));
      const groups = [...senders].map((sender) =>
        reports.filter((p) => p.raw.sender_id === sender).map((p) => p.raw.id),
      );
      const count = need.people_count ?? 4;
      const prev = ctx.prev;
      const rev = prev
        ? prev.revision + Number(prev.groups.length !== groups.length || prev.resolution !== resolution)
        : 1;
      const i = incident({
        id: ref.id,
        place_id: ref.place_id,
        zone: ctx.place.zone,
        groups,
        report_ids: [...ref.report_ids],
        revision: rev,
        resolution,
        disputes:
          resolution === "claimed" ? [{ kind: "resolution", supporting: [], conflicting: [], note: "" }] : [],
        assigned: ctx.dispatched.map((r) => r.id),
        need_type: need.need_type,
        water_level: need.water_level,
        urgency: need.need_type === "evacuation" ? 50 : 80,
        band: need.need_type === "evacuation" ? "high" : "critical",
        people: { supported: { min: count, max: count }, disputed: [] },
        outstanding:
          resolution === "confirmed" || ref.closed
            ? 0
            : Math.max(0, count - ctx.dispatched.reduce((a, r) => a + r.capacity, 0)),
      });
      return { incident: i, evidence: new Map(reports.map((r) => [r.raw.id, { score: 60, factors: [] }])) };
    },
    async explainPlan(plan, questions) {
      if (opts.explain)
        for (const p of plan.proposals) {
          p.reason = opts.explain;
          p.reason_source = "live";
        }
      return { plan, questions };
    },
  };
  return Object.assign(ai, { pipeline });
}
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
