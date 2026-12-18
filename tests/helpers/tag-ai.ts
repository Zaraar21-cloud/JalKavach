import type { Pipeline } from "../../src/runtime.ts";
import { NEED_TYPES, WATER_LEVELS } from "../../src/types.ts";
import { parsed, incident, link } from "./fixtures.ts";
// Only for offline tests and explicitly labelled local fixtures. Use explicit tags rather than interpreting real messages.
export function tagAi(
  opts: { fail?: boolean; failReconcile?: boolean; greyKeys?: string[]; explain?: string } = {},
) {
  const ai = {
    fail: opts.fail ?? false,
    async generateJson(): Promise<never> { throw Error("Fixture attempted a model call"); },
    async embed(): Promise<never> { throw Error("Fixture attempted an embedding call"); },
    stats: () => ({ degraded: ai.fail, last_model: "fake", live_calls: 0, failures: Number(ai.fail) }),
  };
  const pipeline: Pipeline = {
    async understandBatch(rows, ctx) {
      return rows.map((r) => {
        const tokens = r.text.split(" ");
        const tag = r.text.match(/@(P[123L])\b/)?.[1];
        const place_id = ctx.gazetteer.find((p) => p.id === tag)?.id ?? null;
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
        if (!match && p.need_type === "all_clear")
          return link({ ...base, decision: "noted", incident_id: null });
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
