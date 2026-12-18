import { z } from "zod";
import { cacheNs } from "../config.ts";
import { memoItems, type ItemCache } from "../ai/cache.ts";
import { AiUnavailableError, type AiGateway } from "../ai/gateway.ts";
import type { Incident, Place, Plan, Question, Resource } from "../types.ts";

export const EXPLAIN_SYSTEM = "You write for a flood control officer. For each proposal write `reason`: at most 40 English words that name the facts behind it and what it leaves waiting. Use only facts and numbers from the fact sheet. For a verify proposal also write `question_local`, one question of at most 25 words in the given language that would settle the open fact, and `question_en`, its English translation. Otherwise leave both empty.";

const itemSchema = z.object({
  proposal_id: z.string(), reason: z.string(), question_local: z.string(), question_en: z.string()
});
const schema = z.object({ items: z.array(itemSchema) });
type Answer = z.infer<typeof itemSchema>;
type Context = { incidents: Map<string, Incident>; resources: Map<string, Resource>; places: Map<string, Place> };

export function unsupportedNumbers(text: string, factSheet: unknown): string[] {
  const digits = (s: string) => s.match(/\p{Nd}+/gu) ?? [];
  const allowed = new Set<string>(digits(JSON.stringify(factSheet) ?? ""));
  return digits(text).filter(n => !allowed.has(n));
}

function factSheets(plan: Plan, questions: Map<string, Question>, ctx: Context) {
  const waiting = plan.waiting.flatMap(w => {
    const incident = ctx.incidents.get(w.incident_id);
    const place = incident && ctx.places.get(incident.place_id);
    return place ? [place.name] : [];
  });
  // A top-up proposal follows the first allocation for the same incident.
  const remaining = new Map<string, number>();
  return plan.proposals.flatMap(p => {
    // A close follows a confirmed all-clear, but the incident summary still describes the original
    // emergency. Keep the rule reason, so the officer never reads "stranded" on a card that closes the case.
    if (p.kind === "close") return [];
    const i = ctx.incidents.get(p.incident_id);
    const place = i && ctx.places.get(i.place_id);
    const resource = p.resource_id ? ctx.resources.get(p.resource_id) : undefined;
    const q = p.kind === "verify" && p.question_id ? questions.get(p.question_id) : undefined;
    if (!i || !place || i.revision !== p.incident_revision || (p.kind === "respond" && !resource) ||
      (p.kind === "verify" && (!q || q.incident_id !== i.id || q.state !== "proposed"))) return [];
    const capacity = p.kind === "respond" && resource ? resource.capacity : 0;
    const outstanding_after = Math.max(0, (remaining.get(i.id) ?? i.outstanding) - capacity);
    remaining.set(i.id, outstanding_after);
    return [{
      proposal_id: p.id, kind: p.kind, place_name: place.name, zone: i.zone, summary: i.summary,
      need_type: i.need_type, people_supported: i.people.supported, people_disputed: i.people.disputed,
      vulnerable: i.vulnerable, water_level: i.water_level, evidence_best: i.evidence_best,
      evidence_tier: i.evidence_tier, disputes: i.disputes.map(d => d.kind),
      resource_name: resource?.name ?? null, eta_min: p.eta_min, outstanding_after, waiting,
      if_confirmed: q?.if_confirmed ?? null, if_resolved: q?.if_resolved ?? null, language: q?.language ?? null
    }];
  });
}

type Sheet = ReturnType<typeof factSheets>[number];

function validated(value: unknown, sheet: Sheet): Answer | undefined {
  const parsed = itemSchema.safeParse(value);
  if (!parsed.success || parsed.data.proposal_id !== sheet.proposal_id) return;
  const { reason } = parsed.data;
  if (!reason.trim() || reason.length > 400 || unsupportedNumbers(reason, sheet).length) return;
  return parsed.data;
}

async function generate(missing: Sheet[], ai: AiGateway): Promise<(Answer | undefined)[]> {
  try {
    const { items } = await ai.generateJson({ task: "explain", system: EXPLAIN_SYSTEM,
      input: JSON.stringify({ proposals: missing }), schema });
    // Never associate an answer by position or guess between conflicting duplicates.
    const byId = new Map<string, Answer | undefined>();
    for (const item of items) {
      byId.set(item.proposal_id, byId.has(item.proposal_id) ? undefined : item);
    }
    return missing.map(sheet => validated(byId.get(sheet.proposal_id), sheet));
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) throw error;
    // Preserve cache hits in a partially uncached batch.
    return missing.map(() => undefined);
  }
}

export async function explainPlan(plan: Plan, questions: Question[], ctx: Context, ai: AiGateway,
  cache: ItemCache | null): Promise<{ plan: Plan; questions: Question[] }> {
  const drafts = new Map(questions.map(q => [q.id, { ...q }]));
  const sheets = factSheets(plan, drafts, ctx);
  // Cache by facts, not by id: incident numbers keep rising after a reset, and the same facts deserve the same words.
  const facts = ({ proposal_id, ...rest }: Sheet) => rest;
  const answers = await memoItems(cache, cacheNs("explain"), sheets, facts, missing => generate(missing, ai));
  const byId = new Map(sheets.map((sheet, index) => [sheet.proposal_id, { sheet, ...answers[index] }]));
  const proposals = plan.proposals.map(p => {
    const result = byId.get(p.id);
    if (!result) return p;
    const answer = validated(result.value && { ...result.value, proposal_id: p.id }, result.sheet);
    if (!answer) return p;
    const q = p.question_id && drafts.get(p.question_id);
    if (p.kind === "verify" && q && answer.question_local.trim() && answer.question_en.trim()) {
      q.text_local = answer.question_local.trim();
      q.text_en = answer.question_en.trim();
    }
    return { ...p, reason: answer.reason.trim(), reason_source: result.source };
  });
  return { plan: { ...plan, proposals }, questions: [...drafts.values()] };
}
