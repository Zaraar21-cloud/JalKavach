import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Channels } from "../src/channels.ts";
import { operations } from "../src/operations.ts";
import { speaker } from "../src/speech.ts";
import { openLink } from "../src/tunnel.ts";
import { instructions } from "../src/voice.ts";
import { listen } from "./helpers/app.ts";

async function open(t: TestContext, voice: { key: string; get?: typeof fetch } | null, options: object = { showcase: { phoneOrigin: null } }) {
  const app = operations({ file: ":memory:", random: () => 0, voice, ...options });
  t.after(() => app.locals.close());
  const url = await listen(app);
  return { url, client() {
    const session = randomBytes(24).toString("hex");
    let auth = "";
    return async (path: string, body?: unknown, status = 200) => {
      const res = await fetch(url + "/api/" + path, { method: body ? "POST" : "GET", headers: { "x-session-id": session, "Content-Type": "application/json", Authorization: auth }, body: body ? JSON.stringify(body) : undefined });
      const out = await res.json();
      assert.equal(res.status, status, path + " " + (out.error ?? ""));
      if (out.token) auth = "Bearer " + out.token;
      return out;
    };
  } };
}

test("a voice pass works once, hides the key and locks the rules", async (t) => {
  const asked: any[] = [];
  const get = (async (url: string, init: any) => { asked.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return Response.json({ name: "auth_tokens/one-call" }); }) as unknown as typeof fetch;
  const { client } = await open(t, { key: "real-key", get }), phone = client();
  assert.deepEqual(await phone("voice"), { on: true });
  const pass = await phone("voice", { language: "te", point: { lat: 17.3727, lng: 78.4988 } });
  assert.ok(pass.url.startsWith("wss://generativelanguage.googleapis.com/") && pass.url.includes("one-call"));
  assert.ok(!JSON.stringify(pass).includes("real-key"));
  assert.match(pass.near, /^Near /);
  const { uses, expireTime, bidiGenerateContentSetup: setup } = asked[0].body;
  assert.equal(uses, 1);
  assert.ok(Date.parse(expireTime) - Date.now() < 6 * 60_000);
  assert.equal(setup.generationConfig.speechConfig.languageCode, "te-IN");
  assert.match(setup.systemInstruction.parts[0].text, /Never say that help, a boat or a team is coming/);
  assert.ok(setup.systemInstruction.parts[0].text.includes(pass.near) && setup.systemInstruction.parts[0].text.includes("simulation"));
  for (let i = 0; i < 5; i++) await phone("voice", { language: "en" });
  await phone("voice", { language: "en" }, 429);
  await client()("voice", { language: "en" });
  await client()("voice", { language: "fr" }, 400);
});

test("without voice the form still works, and a failed pass says so plainly", async (t) => {
  const off = (await open(t, null)).client();
  assert.deepEqual(await off("voice"), { on: false });
  await off("voice", { language: "en" }, 503);
  const down = (await open(t, { key: "real-key", get: (async () => Response.json({ error: { message: "quota" } }, { status: 429 })) as unknown as typeof fetch })).client();
  const error = console.error, log: string[] = [];
  console.error = (...a) => void log.push(a.join(" "));
  const answer = await down("voice", { language: "en" }, 503);
  console.error = error;
  assert.match(answer.error, /Use the form/);
  assert.ok(!log.join().includes("real-key"));
});

test("a spoken report is saved like any other and marked when the place is only an area", async (t) => {
  const { client } = await open(t, null), phone = client(), admin = client();
  const found = await phone("place", { place: "Chadarghat bridge" });
  assert.equal(found.name, "Chaderghat");
  assert.deepEqual(await phone("place", { place: "Moon base" }), {});
  const { id } = await phone("reports", { point: found.point, place: found.name, details: "Father needs insulin", priority: "critical", depth: "waist", people: 1, phone: "", via: "voice", approx: true, atLeast: true }, 201);
  await admin("login", { role: "admin", password: "4826" });
  const c = (await admin("desk")).cases.find((c: any) => c.id === id);
  assert.deepEqual([c.via, c.approx, c.atLeast, c.point.accuracy], ["voice", true, true, 400]);
  assert.equal((await phone("mine"))[0].id, id);
  await phone("reports", { point: found.point, place: "x", details: "", priority: "critical", people: 1, phone: "", via: "telegram" }, 400);
});

test("the voice is told what it may not promise, and where the phone is only when it is known", () => {
  const without = instructions("en", null, false, []), near = instructions("hi", "Near Malakpet", true, ["Golnaka"]);
  assert.match(without, /has not shared a position/);
  assert.ok(!without.includes("simulation"));
  assert.match(near, /Start in Hindi/);
  assert.match(near, /Do not ask where they are/);
  for (const prompt of [near, without]) {
    assert.ok(prompt.includes("Should I use your location or a different location?"));
    assert.ok(prompt.includes("Custom location. How many people need help?"));
  }
  assert.match(near, /Golnaka/);
});

test("a blocked or lost public link is explained and comes back by itself", async (t) => {
  // Stands in for cloudflared: blocked on the first start, connected on the second.
  const script = `const fs = require("fs"), f = process.argv[1], first = !fs.existsSync(f); fs.writeFileSync(f, "");
    if (first) { console.error("https://one-two.trycloudflare.com\\nSUMMARY: Environment has critical failures."); setTimeout(() => process.exit(1), 30); }
    else { console.error("https://three-four.trycloudflare.com\\nRegistered tunnel connection"); setInterval(() => {}, 1000); }`;
  const dir = mkdtempSync(join(tmpdir(), "jal-link-")), seen: string[] = [];
  const url = await new Promise<string>((done) => {
    const close = openLink(1, { ready: done, down: (why) => void seen.push(why) }, [process.execPath, "-e", script, join(dir, "started")], 20);
    t.after(() => { close(); rmSync(dir, { recursive: true, force: true }); });
  });
  assert.equal(url, "https://three-four.trycloudflare.com");
  assert.deepEqual(seen, ["This network blocks the free link. Use a phone hotspot"]);
});

test("visitors on the public link cannot reach the control room", async (t) => {
  const { url } = await open(t, null), port = Number(new URL(url).port);
  const call = (path: string, body?: object) => new Promise<{ status: number; body: any }>((done, fail) => {
    const req = request({ port, host: "127.0.0.1", path: "/api/" + path, method: body ? "POST" : "GET", headers: { Host: "some-words.trycloudflare.com", "X-Forwarded-For": "203.0.113.9", "cf-connecting-ip": "203.0.113.9", "x-session-id": "b".repeat(48), "Content-Type": "application/json" } }, (res) => {
      let text = "";
      res.on("data", (x) => (text += x)).on("end", () => done({ status: res.statusCode!, body: JSON.parse(text) }));
    });
    req.on("error", fail).end(body && JSON.stringify(body));
  });
  assert.equal((await call("access")).body.quickCode, undefined);
  assert.equal((await call("login", { role: "admin", password: "4826" })).status, 403);
  assert.equal((await call("login", { role: "super", password: "4826" })).status, 403);
  assert.equal((await call("desk")).status, 401);
  assert.equal((await call("city")).status, 200);
});

test("a reply is spoken once, reused after that, and sent to people who used their voice", async (t) => {
  let made = 0;
  const pcm = Buffer.alloc(48_000);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(Math.round(9000 * Math.sin(i / 20)), i);
  const speak = speaker("real-key", (async (_url: string, init: any) => { made++; assert.equal(JSON.parse(init.body).store, false); return Response.json({ steps: [{ type: "model_output", content: [{ type: "audio", data: pcm.toString("base64"), sample_rate: 24000 }] }] }); }) as unknown as typeof fetch);
  const sound = await speak("Hello");
  await speak("Hello");
  assert.equal(made, 1);
  assert.equal(sound[0], 0xff, "an MP3 frame");
  const sends: any[] = [], out: string[] = [];
  const fake = (async (url: string, init: any) => {
    const method = url.split("/").at(-1)!;
    if (method === "getUpdates") await new Promise((r) => setTimeout(r, 20));
    else out.push(method + (init.body instanceof FormData ? ":" + (init.body.get("voice") as File).size : ""));
    return Response.json({ result: method === "getMe" ? { username: "b" } : [] });
  }) as unknown as typeof fetch;
  const log = console.log;
  console.log = () => {};
  const channels = new Channels({ TELEGRAM_BOT_TOKEN: "1:a" }, { receive: async () => {}, connect: (_via, send) => void sends.push(send) }, fake, speak);
  channels.start();
  t.after(() => channels.stop());
  await sends[0]("7", "Hello", false, false);
  assert.ok(!out.some((x) => x.startsWith("sendVoice")));
  await sends[0]("7", "Hello", false, true);
  console.log = log;
  assert.ok(out.includes("sendVoice:" + sound.length));
});
