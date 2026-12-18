import type { z } from "zod";
import { AiUnavailableError } from "../../src/ai/gateway.ts";
import type { AiGateway, AiStats, InputPart } from "../../src/ai/gateway.ts";

/** Counts each lowercase word into one of 16 buckets, so texts sharing words are similar. */
function wordVector(text: string): number[] {
  const v = new Array<number>(16).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
    let h = 0;
    for (const ch of word) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
    v[h % 16]++;
  }
  return v;
}

type FakeOptions = { onJson?: (task: string, input: unknown) => unknown; vectorOf?: (text: string) => number[];
  failJson?: boolean; failEmbed?: boolean };

/** Offline stand-in for Gemini. `failJson` and `failEmbed` may be flipped mid-test to simulate an outage. */
export class FakeAi implements AiGateway {
  jsonCalls: { task: string; input: unknown }[] = [];
  embedCalls: string[][] = [];
  failJson: boolean;
  failEmbed: boolean;
  #onJson: FakeOptions["onJson"];
  #vectorOf: (text: string) => number[];
  #stats: AiStats = { live_calls: 0, failures: 0, last_model: null, degraded: false };

  constructor(opts: FakeOptions = {}) {
    this.#onJson = opts.onJson;
    this.#vectorOf = opts.vectorOf ?? wordVector;
    this.failJson = opts.failJson ?? false;
    this.failEmbed = opts.failEmbed ?? false;
  }

  async generateJson<T>(req: { task: "understand" | "reconcile" | "explain"; system: string; input: string | InputPart[]; schema: z.ZodType<T> }): Promise<T> {
    const input: unknown = typeof req.input === "string" ? JSON.parse(req.input) : req.input;
    this.jsonCalls.push({ task: req.task, input });
    if (this.failJson) return this.#fail("failJson is set");
    const answer = req.schema.safeParse(this.#onJson?.(req.task, input));
    if (!answer.success) return this.#fail(`fake ${req.task} answer does not match the schema: ${answer.error.message}`);
    this.#succeed();
    return answer.data;
  }

  async embed(texts: string[]): Promise<number[][]> {
    this.embedCalls.push([...texts]);
    if (this.failEmbed) return this.#fail("failEmbed is set");
    this.#succeed();
    return texts.map((t) => this.#vectorOf(t));
  }

  stats(): AiStats { return { ...this.#stats }; }

  #succeed(): void {
    this.#stats = { ...this.#stats, live_calls: this.#stats.live_calls + 1, last_model: "fake", degraded: false };
  }
  #fail(message: string): never {
    this.#stats = { ...this.#stats, failures: this.#stats.failures + 1, degraded: true };
    throw new AiUnavailableError(message);
  }
}
