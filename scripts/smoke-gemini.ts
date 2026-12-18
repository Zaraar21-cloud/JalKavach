// Live check against the real Gemini API: npm run smoke (needs GEMINI_API_KEY in .env)
import { z } from "zod";
import { createLiveGateway } from "../src/ai/gateway.ts";
import { loadData } from "../src/data.ts";

const ai = createLiveGateway();

async function basic(): Promise<void> {
  const r002 = loadData().scenario.find((r) => r.id === "r002")!;
  const read = await ai.generateJson({ task: "understand",
    system: "Extract the report's language and the number of people who need help. Use -1 when no number is stated.",
    input: JSON.stringify({ report: r002.text }), schema: z.object({ language: z.string(), people: z.int() }) });
  console.log("extraction", read, "model", ai.stats().last_model);
  const [a, b] = await ai.embed(["A family is trapped on a roof in Lane 4.", "Lane 4: people stuck on the terrace need a boat."]);
  const dot = (x: number[], y: number[]) => x.reduce((sum, v, i) => sum + v * y[i], 0);
  console.log("embedding length", a.length, "cosine", (dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b))).toFixed(3));
  if (read.people !== 12) throw new Error(`expected 12 people, got ${read.people}`);
  if (a.length !== 768) throw new Error(`expected 768 dimensions, got ${a.length}`);
}

try {
  const mode = process.argv[2] ?? "basic";
  if (mode !== "basic") throw new Error(`unknown mode ${mode}`);
  await basic();
  console.log("stats", ai.stats());
  console.log("SMOKE OK");
} catch (error) {
  console.error("SMOKE FAILED:", (error as Error).message);
  console.error("stats", ai.stats());
  process.exitCode = 1;
}
