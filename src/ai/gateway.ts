import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { CONFIG } from "../config.ts";

export type InputPart = { type: "text"; text: string } | { type: "audio" | "image"; data: string; mime_type: string };
export type AiStats = { live_calls: number; failures: number; last_model: string | null; degraded: boolean };
export class AiUnavailableError extends Error {
  override name = "AiUnavailableError";
}
export interface AiGateway {
  generateJson<T>(req: { task: "understand" | "reconcile" | "explain"; system: string; input: string | InputPart[]; schema: z.ZodType<T> }): Promise<T>;
  embed(texts: string[]): Promise<number[][]>; // one vector per text, same order
  stats(): AiStats;
}
export type GeminiSdk = {
  interactions: { create(args: Record<string, unknown>): Promise<{ output_text?: string | null }> };
  models: { embedContent(args: Record<string, unknown>): Promise<{ embeddings?: { values?: number[] }[] }> };
};

const ATTEMPTS = 3;
const WINDOW_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

function statusOf(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}
function isRetryable(error: unknown): boolean {
  const status = statusOf(error);
  return status === null || status === 408 || status === 429 || status >= 500;
}
/** Message only: SDK error objects can hold the request and its key, so they are never attached or logged. */
function describe(error: unknown): string {
  const status = statusOf(error);
  return `${status === null ? "" : status + " "}${error instanceof Error ? error.message : String(error)}`.slice(0, 300);
}

export function createGeminiGateway(opts: { sdk: GeminiSdk; models: string[]; embedModel: string; embedDims: number;
  maxCallsPerMinute: number; sleep?: (ms: number) => Promise<void>; now?: () => number }): AiGateway {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const now = opts.now ?? Date.now;
  const stats: AiStats = { live_calls: 0, failures: 0, last_model: null, degraded: false };
  let sent: number[] = []; // start times of requests inside the window

  async function takeSlot(): Promise<void> {
    for (;;) {
      const t = now();
      sent = sent.filter((at) => t - at < WINDOW_MS);
      if (sent.length < opts.maxCallsPerMinute) { sent.push(t); return; }
      await sleep(sent[0] + WINDOW_MS - t);
    }
  }

  /** Tries each model up to ATTEMPTS times. Errors that a retry cannot fix are thrown at once. */
  async function withRetry<R>(models: string[], call: (model: string) => Promise<R>): Promise<{ model: string; result: R }> {
    let last: unknown;
    for (const model of models) {
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        if (attempt > 0) await sleep(1000 * 2 ** (attempt - 1) + Math.random() * 250);
        await takeSlot();
        try {
          return { model, result: await call(model) };
        } catch (error) {
          if (!isRetryable(error)) throw error;
          last = error;
        }
      }
    }
    throw last ?? new Error("no model configured");
  }

  async function tracked<R>(what: string, work: () => Promise<R>): Promise<R> {
    try {
      const result = await work();
      stats.live_calls++;
      stats.degraded = false;
      return result;
    } catch (error) {
      stats.failures++;
      stats.degraded = true;
      throw new AiUnavailableError(`Gemini ${what} failed: ${describe(error)}`);
    }
  }

  return {
    generateJson: (req) => tracked(req.task, async () => {
      const { $schema: _dropped, ...schema } = z.toJSONSchema(req.schema);
      const request = (model: string) => opts.sdk.interactions.create({
        model, input: req.input, system_instruction: req.system, store: false,
        generation_config: { thinking_level: "low" },
        response_format: { type: "text", mime_type: "application/json", schema },
      });
      const parse = (text: string | null | undefined) => {
        try { return req.schema.safeParse(JSON.parse(text ?? "")); } catch { return null; }
      };
      let { model, result } = await withRetry(opts.models, request);
      let answer = parse(result.output_text);
      if (!answer?.success) { // one more try on the model that answered badly
        ({ model, result } = await withRetry([model], request));
        answer = parse(result.output_text);
      }
      if (!answer?.success) throw new Error("the answer did not match the schema");
      stats.last_model = model;
      return answer.data;
    }),
    embed: async (texts) => texts.length === 0 ? [] : tracked("embed", async () => {
      const { result } = await withRetry([opts.embedModel], (model) => opts.sdk.models.embedContent({
        model, contents: texts, config: { taskType: "SEMANTIC_SIMILARITY", outputDimensionality: opts.embedDims },
      }));
      const vectors = (result.embeddings ?? []).map((e) => e.values ?? []);
      if (vectors.length !== texts.length || vectors.some((v) => v.length === 0))
        throw new Error(`expected ${texts.length} vectors, got ${vectors.filter((v) => v.length).length}`);
      return vectors;
    }),
    stats: () => ({ ...stats }),
  };
}

/** The SDK with its own retries off: they would multiply ours and bypass the rate budget. */
function liveSdk(): GeminiSdk {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const noKey = async (): Promise<never> => { throw Object.assign(new Error("GEMINI_API_KEY is not set"), { status: 401 }); };
    return { interactions: { create: noKey }, models: { embedContent: noKey } };
  }
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: REQUEST_TIMEOUT_MS } });
  return {
    interactions: { create: async (args) => await ai.interactions.create(
      args as unknown as Parameters<typeof ai.interactions.create>[0],
      { retries: { strategy: "none" }, timeout_ms: REQUEST_TIMEOUT_MS }) as { output_text?: string | null } },
    models: { embedContent: (args) => ai.models.embedContent(args as unknown as Parameters<typeof ai.models.embedContent>[0]) },
  };
}

/** Asks again on the side when an answer is slow, and takes whichever comes first. A weak connection often loses one request, not two. */
export function hedged(ai: AiGateway, after: number, give = 14_000): AiGateway {
  return {
    ...ai,
    generateJson: (req) => new Promise((done, fail) => {
      let open = 1, over = false;
      const end = (f: () => void) => { if (!over) { over = true; clearTimeout(second); clearTimeout(stop); f(); } };
      const ask = () => void ai.generateJson(req).then((x) => end(() => done(x)), (error) => { if (--open === 0) end(() => fail(error)); });
      const second = setTimeout(() => { open++; ask(); }, after);
      const stop = setTimeout(() => end(() => fail(new AiUnavailableError("Gemini took too long"))), give);
      ask();
    }),
  };
}

export function createLiveGateway(maxCallsPerMinute = CONFIG.MAX_CALLS_PER_MIN): AiGateway {
  return createGeminiGateway({ sdk: liveSdk(), models: CONFIG.MODELS, embedModel: CONFIG.EMBED_MODEL,
    embedDims: CONFIG.EMBED_DIMS, maxCallsPerMinute });
}
