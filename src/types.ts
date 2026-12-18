export const WATER_LEVELS = ["none", "ankle", "knee", "waist", "chest", "roof"] as const; // index = step 0..5
export type WaterLevel = (typeof WATER_LEVELS)[number];
export const CHANNELS = ["call", "sms", "whatsapp", "app", "social", "field"] as const;
export type Channel = (typeof CHANNELS)[number];
export const NEED_TYPES = ["rescue", "medical", "evacuation", "supplies", "info", "all_clear"] as const;
export type NeedType = (typeof NEED_TYPES)[number];
export const RELATIONS = ["copy", "independent", "update", "contradiction", "unrelated"] as const;
export type Relation = (typeof RELATIONS)[number];
export type AiSource = "live" | "cache" | "fallback" | "rule";

export type Place = { id: string; name: string; zone: string; lat: number; lng: number; aliases: string[]; kind: "landmark" | "locality" };
export type Gauge = { zone: string; readings: { at: number; level: WaterLevel }[]; offline_from: number | null };
export type Media = { kind: "audio" | "image"; mime_type: string; data_base64: string };
export type RawReport = { id: string; channel: Channel; sender_id: string; text: string; media?: Media;
  gps?: { lat: number; lng: number }; sent_at: number; received_at: number; reply_to?: string }; // minutes after 00:00
export type ParsedReport = { report_id: string; status: "parsed" | "failed"; ai_source: AiSource; language: string;
  english_summary: string; need_type: NeedType; people_count: number | null; vulnerable: boolean;
  water_level: WaterLevel | null; firsthand: boolean; forwarded: boolean; checkable_detail: boolean;
  observed_at: number | null; all_clear_scope: "whole_incident" | "household" | "unclear" | null;
  place_id: string | null; location_text: string | null;
  location_source: "gps" | "text" | "linked_reply" | "officer" | "none"; linked_report_id: string | null;
  location_confidence: "exact" | "area" | "unknown";
  location_flags: ("ambiguous" | "gps_conflict" | "sender_elsewhere")[];
  suggested_place_id: string | null; ask_back: string | null };
export type ReportPair = { raw: RawReport; parsed: ParsedReport };
export type IncidentRef = { id: string; place_id: string; report_ids: string[]; last_at: number; closed: boolean };
export type Link = { report_id: string; decision: "linked" | "new" | "unplaced" | "noted" | "review";
  incident_id: string | null; relation: Relation | null; related_report_id: string | null; basis: string | null;
  similarity: number | null; source: AiSource; review_incident_id: string | null };
export type EvidenceFactor = { key: "direct" | "location" | "time" | "detail" | "support"; label: string; points: number; max: number };
export type Evidence = { score: number; factors: EvidenceFactor[] };
export type Dispute = { kind: "resolution" | "headcount" | "water_level"; supporting: string[]; conflicting: string[]; note: string };
export type Incident = { id: string; revision: number; place_id: string; zone: string; report_ids: string[];
  groups: string[][]; first_at: number; last_at: number; need_type: NeedType; vulnerable: boolean;
  water_level: WaterLevel | null; people: { supported: { min: number; max: number } | null; disputed: number[] };
  resolution: "none" | "claimed" | "confirmed" | "closed"; disputes: Dispute[]; late_report_ids: string[];
  evidence_best: number; evidence_tier: "strong" | "moderate" | "weak"; urgency: number;
  band: "critical" | "high" | "moderate"; outstanding: number; assigned: string[]; summary: string };
export type Resource = { id: string; kind: "boat" | "team"; name: string; capacity: number; lat: number; lng: number;
  zone: string; available_from: number; status: "available" | "dispatched"; incident_id: string | null };
export type Question = { id: string; incident_id: string; about: "resolution" | "headcount" | "existence";
  ask_report_id: string; language: string; text_local: string; text_en: string;
  state: "proposed" | "approved" | "answered"; reply_report_id: string | null;
  if_confirmed: string; if_resolved: string; changes_plan: boolean };
export type Proposal = { id: string; kind: "respond" | "verify" | "close"; incident_id: string; incident_revision: number;
  resource_id: string | null; eta_min: number | null; evidence_ids: string[]; reason: string;
  reason_source: AiSource; question_id: string | null }; // id: "respond:INC-1:b3@2", "verify:INC-1@2", "close:INC-1@2"
export type Waiting = { incident_id: string; reason: string };
export type Plan = { strategy: "zone_aware" | "rank_only" | "fcfs"; proposals: Proposal[]; waiting: Waiting[];
  coverage: { zones_needing: string[]; zones_reached: string[] } };
export type PlanChange = { at: number; cause: string; before: { id: string; text: string }[]; after: { id: string; text: string }[] };
export type AuditEntry = { at: number; wall_time: string;
  action: "approved" | "rejected" | "assigned" | "placed" | "linked" | "replied" | "closed" | "released";
  target: string; incident_revision: number | null; evidence_ids: string[]; note: string | null };
export type LoadedData = { gazetteer: Place[]; scenario: RawReport[]; resources: Resource[]; gauges: Gauge[];
  sampleReplies: { place_id: string; replies: string[] }[] };

// src/engine.ts
export type FeedItem = { raw: Omit<RawReport, "media"> & { has_media: boolean }; parsed: ParsedReport | null;
  link: Link | null; evidence: Evidence | null; late: boolean };
export type PublicState = { simulated: true; now: number; running: boolean; paused: boolean; typed_left: number;
  feed: FeedItem[]; incidents: Incident[]; unplaced: FeedItem[]; resources: Resource[];
  plan: Plan; tradeoff: string | null; questions: Question[]; changes: PlanChange[]; audit: AuditEntry[];
  places: Place[]; gauges: { zone: string; level: WaterLevel | null }[];
  sample_replies: LoadedData["sampleReplies"];
  ai: { live_calls: number; failures: number; last_model: string | null; degraded: boolean } & { cache_hits: number; plan_as_of: number } };
export type Result = { ok: true } | { ok: false; code: 404 | 409 | 429; error: string };
