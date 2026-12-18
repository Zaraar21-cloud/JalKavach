import { CONFIG } from "./config.ts";
import { gaugeLevelAt } from "./data.ts";
import { defaultPipeline } from "./runtime.ts";
import type { Dependencies, Pipeline } from "./runtime.ts";
import type { AiGateway } from "./ai/gateway.ts";
import type {
  AuditEntry,
  Channel,
  Evidence,
  FeedItem,
  Incident,
  IncidentRef,
  Link,
  Media,
  ParsedReport,
  Plan,
  PlanChange,
  Proposal,
  PublicState,
  Question,
  RawReport,
  ReportPair,
  Resource,
  Result,
} from "./types.ts";
import {
  active,
  baseKey,
  buildPlan,
  free,
  proposalId,
  questionImpact,
  ruleQuestion,
  suitable,
  tradeoff,
  verifyCandidates,
} from "./pipeline/plan.ts";
export type { FeedItem, PublicState, Result } from "./types.ts";

const ok: Result = { ok: true };
const missing: Result = { ok: false, code: 404, error: "Unknown target" };
const stale: Result = { ok: false, code: 409, error: "State changed. Refresh the simulation." };
const limit: Result = { ok: false, code: 429, error: "Session report limit reached" };
const index = <T extends { id: string }>(rows: T[]) => new Map(rows.map((o) => [o.id, o]));
function initial(resources: Resource[]) {
  return {
    now: 0,
    running: false,
    paused: false,
    typed: 0,
    cursor: 0,
    asOf: 0,
    degraded: false,
    resources: structuredClone(resources),
    raw: new Map<string, RawReport>(),
    pending: new Set<string>(),
    pairs: new Map<string, ReportPair>(),
    vectors: new Map<string, number[]>(),
    senders: new Map<string, string>(),
    refs: new Map<string, IncidentRef>(),
    incidents: new Map<string, Incident>(),
    links: new Map<string, Link>(),
    evidence: new Map<string, Evidence>(),
    questions: [] as Question[],
    answered: new Set<string>(),
    rejected: new Set<string>(),
    seen: new Set<string>(),
    changes: [] as PlanChange[],
    audit: [] as AuditEntry[],
    tradeoff: null as string | null,
    plan: {
      strategy: "zone_aware",
      proposals: [],
      waiting: [],
      coverage: { zones_reached: [], zones_needing: [] },
    } as Plan,
  };
}
type Simulation = ReturnType<typeof initial>;
const questionKey = (q: Question, i: Incident) => [i.id, q.about, i.revision].join(":");
function unavailable(raw: RawReport): ParsedReport {
  return {
    report_id: raw.id,
    status: "failed",
    ai_source: "fallback",
    language: "unknown",
    english_summary: raw.text.slice(0, 200),
    need_type: "info",
    people_count: null,
    vulnerable: false,
    water_level: null,
    firsthand: false,
    forwarded: false,
    checkable_detail: false,
    observed_at: null,
    all_clear_scope: null,
    place_id: null,
    location_text: null,
    location_source: "none",
    linked_report_id: null,
    location_confidence: "unknown",
    location_flags: [],
    suggested_place_id: null,
    ask_back: null,
  };
}

export class Engine {
  private deps: Dependencies;
  private pipeline: Pipeline;
  private ai: AiGateway;
  private s: Simulation;
  private places;
  private last = -Infinity;
  private busy = false;
  private version = 0;
  private serial = 0;
  private questionSerial = 0;
  private reportSerial = 0;
  constructor(deps: Dependencies) {
    this.deps = deps;
    this.s = initial(deps.data.resources);
    this.places = index(deps.data.gazetteer);
    this.pipeline = deps.pipeline ?? defaultPipeline;
    this.ai = deps.openAi?.() ?? deps.ai;
  }
  startScenario() {
    this.s.running = true;
    this.s.paused = false;
  }
  pause() {
    this.s.paused = true;
  }
  resume() {
    this.s.paused = false;
  }
  reset() {
    this.version++;
    this.s = initial(this.deps.data.resources);
    this.ai = this.deps.openAi?.() ?? this.deps.ai;
    this.last = -Infinity;
    this.busy = false;
  }
  inject(input: { text: string; channel?: Channel; sender_id?: string; media?: Media }): RawReport | Result {
    const s = this.s;
    if (s.typed >= CONFIG.MAX_TYPED_PER_SESSION) return limit;
    s.typed++;
    const id = "u" + String(++this.reportSerial).padStart(3, "0");
    const r: RawReport = {
      id,
      text: input.text,
      channel: input.channel ?? "sms",
      sender_id: input.sender_id ?? "u-" + id,
      sent_at: s.now,
      received_at: s.now,
      ...(input.media ? { media: input.media } : {}),
    };
    s.raw.set(id, r);
    s.pending.add(id);
    return r;
  }
  advance(wallMs: number) {
    if (this.busy || wallMs - this.last < CONFIG.STEP_REAL_MS) return;
    if (!this.s.pending.size && (!this.s.running || this.s.paused)) return;
    this.last = wallMs;
    void this.step().catch((error) => console.error("Simulation step failed", error.name));
  }

  async step() {
    if (this.busy) return;
    this.busy = true;
    const version = this.version;
    const live = this.s;
    const ai = this.ai;
    const { cache, data } = this.deps;
    try {
      if (live.running && !live.paused) {
        live.now = Math.min(CONFIG.SCENARIO_END_MIN, live.now + CONFIG.STEP_MIN);
        if (live.now >= CONFIG.SCENARIO_END_MIN) live.running = false;
        while (data.scenario[live.cursor]?.received_at <= live.now) {
          const raw = data.scenario[live.cursor++];
          live.raw.set(raw.id, raw);
          live.pending.add(raw.id);
        }
      }
      const pipeline = this.pipeline;
      // Work on a snapshot. Officer actions and resets invalidate outstanding async work.
      const s = structuredClone(live);
      const batch = [...s.pending].map((id) => s.raw.get(id)!);
      s.pending.clear();
      const fresh = new Map<string, ReportPair>();
      const read = batch.filter((r) => !s.pairs.has(r.id));
      const ctx = { gazetteer: data.gazetteer, senderLastPlace: s.senders };
      // Keep visitor input out of the shared replay cache. Only scripted reports and
      // the two prepared callback answers may reuse a cached extraction.
      const scripted = (r: RawReport) =>
        data.scenario.some((item) => item.id === r.id) ||
        (!!r.reply_to && data.sampleReplies.some((sample) => sample.replies.includes(r.text)));
      for (let n = 0; n < read.length; ) {
        const replay = scripted(read[n]);
        const chunk: RawReport[] = [];
        while (n < read.length && chunk.length < CONFIG.UNDERSTAND_BATCH && scripted(read[n]) === replay) {
          chunk.push(read[n++]);
        }
        const parsed = await pipeline.understandBatch(chunk, ctx, ai, replay ? cache : null).catch(() => []);
        for (const raw of chunk) {
          const item = parsed.find((p) => p.report_id === raw.id);
          s.pairs.set(raw.id, { raw, parsed: item ?? unavailable(raw) });
        }
      }
      const failed = batch.filter((r) => s.pairs.get(r.id)!.parsed.status === "failed");
      s.degraded = failed.length > 0;
      for (const raw of batch) {
        const pair = s.pairs.get(raw.id)!;
        if (pair.parsed.status === "failed") continue;
        fresh.set(raw.id, pair);
        const { place_id, location_confidence } = pair.parsed;
        if (!place_id || raw.reply_to) continue;
        s.senders.set(raw.sender_id, place_id);
        for (const old of s.pairs.values()) {
          if (old.raw.id === raw.id) break;
          const age = raw.received_at - old.raw.received_at;
          if (
            old.parsed.status === "failed" ||
            old.parsed.place_id ||
            old.parsed.need_type === "info" ||
            old.raw.sender_id !== raw.sender_id ||
            age < 0 ||
            age > CONFIG.LINKED_REPLY_MIN
          )
            continue;
          Object.assign(old.parsed, {
            place_id,
            location_confidence,
            location_source: "linked_reply",
            linked_report_id: raw.id,
            ask_back: null,
            suggested_place_id: null,
          });
          fresh.set(old.raw.id, old);
        }
      }
      const normal = [...fresh.values()].filter((p) => !p.raw.reply_to);
      let links: Link[] = [];
      if (normal.length) {
        try {
          links = await pipeline.linkReports(
            {
              fresh: normal,
              refs: [...s.refs.values()],
              byId: s.pairs,
              vectors: s.vectors,
              places: this.places,
              nextId: () => "INC-" + ++this.serial,
            },
            ai,
            cache,
          );
          const linked = new Set(links.map((l) => l.report_id));
          if (linked.size !== normal.length || normal.some((r) => !linked.has(r.raw.id))) {
            throw new Error("Incomplete report links");
          }
        } catch {
          // Discard partial linking work as a unit. Leave any later arrivals queued.
          if (this.version !== version) return;
          live.degraded = true;
          for (const raw of batch) {
            if (raw.reply_to || live.pairs.has(raw.id)) continue;
            live.pairs.set(raw.id, { raw, parsed: unavailable(raw) });
            live.pending.delete(raw.id);
          }
          return;
        }
      }
      let cause = batch.length ? "new report " + batch.at(-1)!.id : "simulation clock";
      const replies: Question[] = [];
      for (const { raw, parsed } of fresh.values()) {
        if (!raw.reply_to) continue;
        const q = s.questions.find((x) => x.id === raw.reply_to)!;
        const ref = s.refs.get(q.incident_id)!;
        parsed.place_id = ref.place_id;
        parsed.location_source = "linked_reply";
        parsed.linked_report_id = q.ask_report_id;
        parsed.location_confidence = "exact";
        parsed.ask_back = null;
        links.push({
          report_id: raw.id,
          incident_id: ref.id,
          decision: "linked",
          source: "rule",
          relation: "update",
          related_report_id: q.ask_report_id,
          review_incident_id: null,
          basis: "Approved callback",
          similarity: null,
        });
        q.state = "answered";
        q.reply_report_id = raw.id;
        replies.push(q);
        cause = "reply to " + q.id;
      }
      for (const l of links) {
        s.links.set(l.report_id, l);
        if (!l.incident_id || l.decision === "noted" || l.decision === "unplaced") continue;
        const { raw, parsed } = s.pairs.get(l.report_id)!;
        if (!parsed.place_id) continue;
        const ref: IncidentRef = s.refs.get(l.incident_id) ?? {
          id: l.incident_id,
          place_id: parsed.place_id,
          report_ids: [],
          last_at: raw.sent_at,
          closed: false,
        };
        if (!ref.report_ids.includes(raw.id)) ref.report_ids.push(raw.id);
        ref.last_at = Math.max(ref.last_at, raw.sent_at);
        s.refs.set(ref.id, ref);
      }
      if (!failed.length || fresh.size) {
        this.recompute(s, cause, replies);
        if (pipeline.explainPlan && s.plan.proposals.length) {
          try {
            const result = await pipeline.explainPlan(
              structuredClone(s.plan),
              structuredClone(s.questions),
              { incidents: s.incidents, resources: index(s.resources), places: this.places },
              ai,
              cache,
            );
            s.plan = result.plan;
            s.questions = result.questions;
            if (s.changes[0]?.at === s.now) s.changes[0].after = this.describe(s);
          } catch {
            // Reasons are optional. Keep the deterministic decisions and all evidence.
            s.degraded = true;
          }
        }
        if (!s.degraded && !ai.stats().degraded) s.asOf = s.now;
      }
      if (version !== this.version) return;
      // Preserve new input and pause/resume events received while awaiting Gemini.
      for (const id of live.pending)
        if (!s.raw.has(id)) {
          s.raw.set(id, live.raw.get(id)!);
          s.pending.add(id);
        }
      s.typed = live.typed;
      s.running = live.running;
      s.paused = live.paused;
      this.s = s;
    } catch (error) {
      if (version === this.version) live.degraded = true;
      throw error;
    } finally {
      if (this.s === live || version === this.version) this.busy = false;
    }
  }

  private recompute(s: Simulation, cause: string, replies: Question[] = []) {
    const before = this.describe(s);
    const prev = s.incidents;
    s.incidents = new Map();
    s.evidence.clear();
    for (const ref of s.refs.values()) {
      const result = this.pipeline.deriveIncident(
        ref,
        ref.report_ids.map((id) => s.pairs.get(id)!),
        s.links,
        {
          place: this.places.get(ref.place_id)!,
          now: s.now,
          prev: prev.get(ref.id) ?? null,
          dispatched: s.resources.filter((r) => r.incident_id === ref.id && r.status === "dispatched"),
        },
      );
      s.incidents.set(ref.id, result.incident);
      for (const [id, ev] of result.evidence) s.evidence.set(id, ev);
    }
    for (const q of replies) s.answered.add(questionKey(q, s.incidents.get(q.incident_id)!));
    const incidents = [...s.incidents.values()];
    const excluded = new Set(
      [...s.rejected]
        .filter((id) =>
          incidents.some((i) => id.split(":")[1]?.split("@")[0] === i.id && id.endsWith("@" + i.revision)),
        )
        .map(baseKey),
    );
    const input = {
      incidents,
      resources: s.resources,
      places: this.places,
      now: s.now,
      excluded,
      strategy: "zone_aware" as const,
    };
    const previous = index(s.plan.proposals);
    s.plan = buildPlan(input);
    s.tradeoff = tradeoff(s.plan, buildPlan({ ...input, strategy: "rank_only" }), s.incidents, this.places);
    const history = s.questions.filter((q) => q.state === "answered");
    const current = s.questions.filter((q) => q.state === "approved");
    const verify: Proposal[] = [];
    for (const { incident_id, about } of verifyCandidates(incidents)) {
      const i = s.incidents.get(incident_id)!;
      const id = proposalId("verify", i, null);
      if (excluded.has(baseKey(id)) || current.some((q) => q.incident_id === i.id)) continue;
      const reports = i.report_ids.map((r) => s.pairs.get(r)!).sort((a, b) => a.raw.sent_at - b.raw.sent_at);
      const ask = reports.find((p) => !["all_clear", "info"].includes(p.parsed.need_type)) ?? reports[0];
      const text = ruleQuestion(i, this.places.get(i.place_id)!, about);
      const old = s.questions.find((q) => q.id === previous.get(id)?.question_id && q.about === about);
      const q: Question = {
        id: old?.id ?? "Q-" + ++this.questionSerial,
        incident_id,
        about,
        ask_report_id: ask.raw.id,
        language: ask.parsed.language,
        text_en: old?.text_en ?? text,
        text_local: old?.text_local ?? text,
        state: "proposed",
        reply_report_id: null,
        ...questionImpact(input, i.id),
      };
      if (s.answered.has(questionKey(q, i))) continue;
      current.push(q);
    }
    const urgency = (q: Question) => s.incidents.get(q.incident_id)?.urgency ?? 0;
    current.sort((a, b) => Number(b.changes_plan) - Number(a.changes_plan) || urgency(b) - urgency(a));
    s.questions = [...current, ...history];
    for (const q of current.filter((q) => q.state === "proposed")) {
      const i = s.incidents.get(q.incident_id)!;
      verify.push({
        id: proposalId("verify", i, null),
        incident_id: i.id,
        incident_revision: i.revision,
        kind: "verify",
        question_id: q.id,
        resource_id: null,
        eta_min: null,
        evidence_ids: [...i.report_ids],
        reason: q.text_en,
        reason_source: "rule",
      });
    }
    s.plan.proposals.push(...verify);
    for (const p of s.plan.proposals) {
      s.seen.add(p.id);
      const old = previous.get(p.id);
      if (old && old.reason_source !== "rule") {
        p.reason = old.reason;
        p.reason_source = old.reason_source;
      }
    }
    const after = this.describe(s);
    if (before.length !== after.length || before.some((p, n) => p.id !== after[n].id)) {
      s.changes.unshift({ at: s.now, cause, before, after });
      s.changes.length = Math.min(5, s.changes.length);
    }
  }

  private describe(s: Simulation) {
    return s.plan.proposals.map((p) => {
      const i = s.incidents.get(p.incident_id)!;
      const name = this.places.get(i.place_id)!.name;
      const unit = s.resources.find((r) => r.id === p.resource_id)?.name;
      return { id: p.id, text: [p.kind, name, unit].filter(Boolean).join(", ") + ": " + p.reason };
    });
  }
  private audit(
    action: AuditEntry["action"],
    target: string,
    i: Incident | null,
    note: string | null = null,
    ids?: string[],
  ) {
    this.version++;
    this.s.audit.unshift({
      action,
      target,
      at: this.s.now,
      wall_time: new Date().toISOString(),
      incident_revision: i?.revision ?? null,
      evidence_ids: [...(ids ?? i?.report_ids ?? [])],
      note,
    });
  }
  private unknown(id: string) {
    return this.s.seen.has(id) || this.s.plan.proposals.some((p) => baseKey(p.id) === baseKey(id))
      ? stale
      : missing;
  }
  approve(id: string): Result {
    const s = this.s,
      p = s.plan.proposals.find((p) => p.id === id);
    if (!p) return this.unknown(id);
    const i = s.incidents.get(p.incident_id)!;
    if (i.revision !== p.incident_revision) return stale;
    if (p.kind === "respond") {
      const r = s.resources.find((r) => r.id === p.resource_id);
      if (!r || !free(r, s.now) || !active(i) || !suitable(i, r)) return stale;
      r.status = "dispatched";
      r.incident_id = i.id;
    } else if (p.kind === "verify") {
      const q = s.questions.find((q) => q.id === p.question_id);
      if (!q || q.state !== "proposed") return stale;
      q.state = "approved";
    } else {
      if (i.resolution !== "confirmed") return stale;
      s.refs.get(i.id)!.closed = true;
      for (const r of s.resources.filter((r) => r.incident_id === i.id)) {
        r.status = "available";
        r.incident_id = null;
        this.audit("released", r.id, i);
      }
    }
    this.audit(p.kind === "close" ? "closed" : "approved", id, i);
    this.recompute(s, "officer approved " + id);
    return ok;
  }
  reject(id: string, note = ""): Result {
    const p = this.s.plan.proposals.find((p) => p.id === id);
    if (!p) return this.unknown(id);
    this.s.rejected.add(id);
    this.audit("rejected", id, this.s.incidents.get(p.incident_id)!, note);
    this.recompute(this.s, "officer rejected " + id);
    return ok;
  }
  assign(resourceId: string, incidentId: string, note: string): Result {
    const s = this.s,
      i = s.incidents.get(incidentId),
      r = s.resources.find((r) => r.id === resourceId);
    if (!r || !i) return missing;
    if (!free(r, s.now) || !active(i) || !suitable(i, r) || i.outstanding <= 0) return stale;
    r.status = "dispatched";
    r.incident_id = i.id;
    this.audit("assigned", r.id + " to " + i.id, i, note);
    this.recompute(s, "officer assigned " + r.id);
    return ok;
  }
  reply(questionId: string, text: string): Result {
    const s = this.s,
      q = s.questions.find((q) => q.id === questionId);
    if (!q) return missing;
    const i = s.incidents.get(q.incident_id);
    if (
      !i ||
      i.resolution === "closed" ||
      q.state !== "approved" ||
      [...s.pending].some((id) => s.raw.get(id)?.reply_to === q.id)
    )
      return stale;
    const r = this.inject({ text, channel: "call", sender_id: s.raw.get(q.ask_report_id)!.sender_id });
    if (!("id" in r)) return r;
    r.reply_to = q.id;
    this.audit("replied", q.id, i, null, [r.id]);
    return ok;
  }
  placeReport(id: string, placeId: string): Result {
    const s = this.s,
      p = s.pairs.get(id);
    if (!s.raw.has(id) || !this.places.has(placeId)) return missing;
    if (!p || p.parsed.place_id || p.parsed.status === "failed") return stale;
    Object.assign(p.parsed, {
      place_id: placeId,
      location_source: "officer",
      location_confidence: "exact",
      ask_back: null,
      suggested_place_id: null,
    });
    s.pending.add(id);
    this.audit("placed", id, null, placeId, [id]);
    return ok;
  }
  linkReport(id: string, incidentId: string): Result {
    const s = this.s,
      l = s.links.get(id),
      dest = s.refs.get(incidentId);
    if (!s.raw.has(id) || !dest) return missing;
    if (!l?.incident_id || l.decision !== "review" || l.review_incident_id !== incidentId || dest.closed)
      return stale;
    const from = s.refs.get(l.incident_id)!;
    if (
      s.resources.some((r) => r.incident_id === from.id) ||
      s.questions.some((q) => q.incident_id === from.id && q.state === "approved")
    )
      return stale;
    from.report_ids = from.report_ids.filter((x) => x !== id);
    if (!from.report_ids.length) s.refs.delete(from.id);
    else from.last_at = Math.max(...from.report_ids.map((x) => s.raw.get(x)!.sent_at));
    dest.report_ids.push(id);
    dest.last_at = Math.max(dest.last_at, s.raw.get(id)!.sent_at);
    Object.assign(l, {
      incident_id: incidentId,
      decision: "linked",
      relation: "independent",
      source: "rule",
      review_incident_id: null,
    });
    this.audit("linked", id, s.incidents.get(incidentId)!, incidentId, [id]);
    this.recompute(s, "officer linked " + id);
    return ok;
  }
  exportAudit() {
    return structuredClone(this.s.audit);
  }
  state(): PublicState {
    const s = this.s,
      { cache, data } = this.deps,
      stats = this.ai.stats();
    const feed: FeedItem[] = [...s.raw.values()].reverse().map(({ media, ...raw }) => ({
      raw: { ...raw, has_media: !!media },
      parsed: s.pairs.get(raw.id)?.parsed ?? null,
      link: s.links.get(raw.id) ?? null,
      evidence: s.evidence.get(raw.id) ?? null,
      late: raw.received_at - (s.pairs.get(raw.id)?.parsed.observed_at ?? raw.sent_at) >= CONFIG.LATE_MIN,
    }));
    return structuredClone({
      simulated: true,
      now: s.now,
      running: s.running,
      paused: s.paused,
      typed_left: CONFIG.MAX_TYPED_PER_SESSION - s.typed,
      feed,
      incidents: [...s.incidents.values()],
      unplaced: feed.filter(
        (f) => f.parsed?.status === "parsed" && !f.parsed.place_id && f.parsed.need_type !== "info",
      ),
      resources: s.resources,
      plan: s.plan,
      tradeoff: s.tradeoff,
      questions: s.questions,
      changes: s.changes,
      audit: s.audit,
      places: data.gazetteer,
      gauges: data.gauges.map((g) => ({ zone: g.zone, level: gaugeLevelAt(data.gauges, g.zone, s.now) })),
      sample_replies: data.sampleReplies,
      ai: {
        ...stats,
        degraded: s.degraded || stats.degraded,
        cache_hits: cache?.hits ?? 0,
        plan_as_of: s.asOf,
      },
    });
  }
}
