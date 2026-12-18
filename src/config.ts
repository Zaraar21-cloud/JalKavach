const models = process.env.GEMINI_MODELS?.split(",").map(x => x.trim()).filter(Boolean);
const rate = Number(process.env.MAX_CALLS_PER_MIN);

export const CONFIG = {
  STEP_MIN: 2, STEP_REAL_MS: 2000, SCENARIO_END_MIN: 44,
  GPS_SNAP_KM: 0.4, FAR_KM: 1, MERGE_RADIUS_KM: 0.4, MERGE_WINDOW_MIN: 90,
  SIM_MERGE: 0.82, SIM_DIFFERENT: 0.62, COPY_JACCARD: 0.8, LEXICAL_MERGE: 0.5,
  RECONCILE_CONTEXT: 4, LATE_MIN: 10, LINKED_REPLY_MIN: 30,
  WATER_CONFLICT_MIN: 20, WATER_CONFLICT_STEPS: 2, HEADCOUNT_RATIO: 1.5,
  EVIDENCE: { direct: 25, location: 20, time: 15, detail: 15, support: 25 },
  TIER_STRONG: 60, TIER_MODERATE: 35,
  WATER_POINTS: { none: 0, ankle: 5, knee: 12, waist: 22, chest: 32, roof: 40, unknown: 15 },
  NEED_POINTS: { rescue: 25, medical: 25, evacuation: 15, supplies: 5, info: 0, all_clear: 0 },
  DEFAULT_PEOPLE: 4, PEOPLE_MAX: 20, VULNERABLE: 15, WAIT_EVERY_MIN: 5, WAIT_MAX: 10,
  BAND_CRITICAL: 70, BAND_HIGH: 45, SPEED_KMH: { boat: 8, team: 15 }, BOAT_WATER_STEP: 3,
  UNDERSTAND_BATCH: 8, MAX_TEXT: 500, MAX_TYPED_PER_SESSION: 15,
  MAX_SESSIONS: 40, SESSION_TTL_MS: 1800000, PROMPT_VERSION: 1,
  ASK_BACK_FALLBACK: "Please share your area and the nearest landmark.",
  // The first model also identifies the answers shipped in data/ai-cache.json.
  MODELS: models?.length ? models : ["gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-3.1-flash-lite"],
  EMBED_MODEL: "gemini-embedding-001", EMBED_DIMS: 768,
  MAX_CALLS_PER_MIN: Number.isSafeInteger(rate) && rate > 0 ? rate : 8,
  CACHE_FILE: "data/ai-cache.json"
};

export function cacheNs(task: string): string {
  return `${task}:v${CONFIG.PROMPT_VERSION}:${CONFIG.MODELS[0]}`;
}
