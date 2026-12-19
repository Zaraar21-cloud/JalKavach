import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import type { AiGateway } from "../src/ai/gateway.ts";
import { Calls } from "../src/calls.ts";
import { Channels } from "../src/channels.ts";
import type { Intake, Need, Read } from "../src/intake.ts";
import { operations } from "../src/operations.ts";
import { listen } from "./helpers/app.ts";

const blank: Read = { about: "rescue", transcript: "", language: "English", reply_in: "en", english: "Help", people: -1, depth: "unknown", priority: "urgent", place: "", area: "", same_rescue: true, correction: false };
const sid = () => "CA" + randomBytes(16).toString("hex"), me = "+919800000009";
function desk(t: TestContext, ...answers: Partial<Read>[]) {
  const ai = { generateJson: async (req: any) => req.schema.parse({ ...blank, ...answers.shift() }), embed: async () => [], stats: () => ({ live_calls: 0, failures: 0, last_model: null, degraded: false }) } as AiGateway;
  const app = operations({ file: ":memory:", reader: ai, adminKey: "owner-passphrase-1", random: () => 0 });
  t.after(() => app.locals.close());
  return { app, intake: app.locals.intake as Intake };
}

test("a call asks only for what is missing, and the report is on the desk before it ends", async (t) => {
  const { app, intake } = desk(t, { people: 4 }, { place: "Chaderghat", people: 4 }, { place: "Chaderghat", people: 4, depth: "chest", priority: "critical" }, { place: "Chaderghat", people: 4, depth: "chest" });
  const calls = new Calls(intake, true), CallSid = sid(), say = (extra: object) => calls.step({ CallSid, Direction: "outbound-api", From: "+15005550006", To: me, ...extra }, "https://x.example/next");
  assert.match(await say({}), /press 1.*2 दबाइए.*3 నొక్కండి/s);
  const first = await say({ Digits: "1" });
  assert.match(first, /Tell me where you are/);
  assert.match(first, /speechTimeout="auto"/, "a fixed pause made Twilio return silence on a real call");
  assert.match(await say({ SpeechResult: "we are four people on the roof" }), /Where are you\?/);
  assert.equal(intake.needs("call", CallSid)[0], "place");
  assert.match(await say({ SpeechResult: "charter ghat" }), /How deep is the water/);
  const admin = await login(app);
  let [c] = (await admin("desk")).cases;
  assert.deepEqual([c.via, c.place, c.people, c.depth], ["call", "Chaderghat", 4, "unknown"], "saved before the call is over");
  assert.match(await say({ SpeechResult: "up to the chest" }), /landmark are you closest to/);
  const end = await say({ SpeechResult: "next to the mosque" });
  assert.match(end, /The rescue desk has your report.*No real boat will come.*<Hangup\/>/s);
  assert.ok(!/on the way|coming to you/.test(end));
  const list = (await admin("desk")).cases;
  [c] = list;
  assert.deepEqual([list.length, c.depth, c.priority, c.phone], [1, "chest", "critical", me]);
  assert.match(c.details, /next to the mosque/);
});

test("Telugu and Hindi callers are heard and answered in their language", async (t) => {
  const { intake } = desk(t);
  for (const [Digits, code, words] of [["2", "hi-IN", /बताइए/], ["3", "te-IN", /చెప్పండి/]] as const) {
    const calls = new Calls(intake, false), CallSid = sid();
    await calls.step({ CallSid, From: me }, "n");
    const ask = await calls.step({ CallSid, From: me, Digits }, "n");
    assert.match(ask, words);
    assert.ok(ask.includes('language="' + code + '"') && ask.includes("Google." + code));
  }
});

test("silence, a slow reading and an endless call all finish politely within Twilio's ten steps", async () => {
  const missed: string[] = [];
  const fake = (needs: Exclude<Need, null>[], ms = 0) => ({ receive: () => new Promise<void>((r) => setTimeout(r, ms)), needs: () => needs, missed: (_via: string, id: string) => void missed.push(id) });
  const quiet = new Calls(fake(["again"]), false), a = { CallSid: sid(), From: me };
  await quiet.step(a, "n");
  await quiet.step(a, "n");
  const second = await quiet.step({ ...a, Digits: "" }, "n");
  assert.match(second, /I did not hear you/);
  assert.ok(!second.includes("deepgram"), "another listener takes over after a silence");
  assert.match(await quiet.step(a, "n"), /deepgram.*I did not hear you/s);
  assert.match(await quiet.step(a, "n"), /Someone at the desk.*1 1 2.*<Hangup/s);
  assert.deepEqual(missed, [a.CallSid]);

  const slow = new Calls(fake(["people"], 60), false, 20), b = { CallSid: sid(), From: me };
  await slow.step(b, "n");
  await slow.step(b, "n");
  assert.match(await slow.step({ ...b, SpeechResult: "help" }, "n"), /One moment.*<Redirect method="POST">n<\/Redirect>/s);
  await new Promise((r) => setTimeout(r, 60));
  assert.match(await slow.step(b, "n"), /How many people/);

  const endless = new Calls(fake(["place", "people", "depth"]), false), d = { CallSid: sid(), From: me };
  let steps = 0, out = await endless.step(d, "n");
  while (!out.includes("<Hangup/>")) { out = await endless.step({ ...d, SpeechResult: "hello" }, "n"); steps++; }
  assert.ok(steps <= 9, String(steps));
  assert.match(await endless.step({ CallSid: "junk" }, "n"), /^<\?xml.*<Response><Hangup\/><\/Response>$/);
});

test("the desk can ring only the number in .env, and the call address needs its secret", async (t) => {
  const asked: { url: string; form?: URLSearchParams }[] = [];
  const get = (async (url: string, init: any) => { asked.push({ url, form: init.body }); return Response.json({ sid: "CA1" }); }) as unknown as typeof fetch;
  const channels = new Channels({ TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "hidden", TWILIO_NUMBER: "+1 500 555 0006", TWILIO_CALL_TO: "+91 98000 00009", PUBLIC_HOOK_URL: "https://hooks.example", HOOK_PORT: "0" }, { receive: async () => {}, connect: () => {}, needs: () => [] }, get);
  const log = console.log;
  console.log = () => {};
  channels.start();
  t.after(() => channels.stop());
  while (channels.list().find((l) => l.via === "call")!.state !== "on") await new Promise((r) => setTimeout(r, 5));
  console.log = log;
  await channels.ring();
  const form = asked.at(-1)!.form!;
  assert.deepEqual([form.get("To"), form.get("From")], [me, "+15005550006"]);
  assert.deepEqual([...form.keys()].sort(), ["From", "To", "Url"], "a trial account accepts nothing else");
  await assert.rejects(channels.ring(), /just started/);
  const url = await listen(channels.hooks()), path = new URL(form.get("Url")!).pathname;
  const again = new Channels({ TWILIO_AUTH_TOKEN: "hidden" }, { receive: async () => {}, connect: () => {} }), link = channels.list().find((l) => l.via === "call")!;
  assert.deepEqual([link.url, link.hook], ["tel:+15005550006", "https://hooks.example" + path]);
  assert.ok(!path.includes("hidden"));
  assert.equal((await fetch((await listen(again.hooks())) + path, { method: "POST", body: new URLSearchParams({ CallSid: sid(), From: me }) })).status, 200, "the address Twilio keeps still works after a restart");
  const post = (to: string) => fetch(url + to, { method: "POST", body: new URLSearchParams({ CallSid: sid(), From: me }) });
  assert.equal((await post("/hooks/call/wrong")).status, 404);
  const good = await post(path);
  assert.match(good.headers.get("content-type")!, /text\/xml/);
  assert.ok((await good.text()).includes("https://hooks.example" + path));
});

test("a lost connection after a change of network does not switch calls or texts off", async (t) => {
  let fails = 5;
  const rang: string[] = [], get = (async (url: string, init: any) => {
    if (fails-- > 0) throw Error("network");
    if (url.endsWith("/Calls.json")) rang.push(init.body.get("To"));
    return Response.json(url.endsWith("/webhooks") && init.method === "GET" ? [] : { id: "x" });
  }) as unknown as typeof fetch, log = console.log;
  console.log = () => {};
  t.after(() => { console.log = log; });
  const channels = new Channels({ TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "hidden", TWILIO_NUMBER: "+15005550006", TWILIO_CALL_TO: me, SMS_GATE_USER: "u", SMS_GATE_PASSWORD: "p", PUBLIC_HOOK_URL: "https://hooks.example", HOOK_PORT: "0" }, { receive: async () => {}, connect: () => {}, needs: () => [] }, get, null, { demo: true, again: 10 });
  channels.start();
  t.after(() => channels.stop());
  for (let i = 0; i < 200 && !channels.list().filter((l) => ["call", "sms"].includes(l.via)).every((l) => l.state === "on"); i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(channels.list().filter((l) => ["call", "sms"].includes(l.via)).map((l) => [l.state, l.note]), [["on", ""], ["on", ""]]);
  fails = 2;
  await channels.ring();
  assert.deepEqual(rang, [me], "the call itself is tried again too");
});

test("texting CALL rings the sender back, and an unverified phone is told to write instead", async (t) => {
  const rang: string[] = [], texts: any[] = [], got: unknown[] = [], senders = new Map<string, any>();
  const get = (async (url: string, init: any) => {
    if (url.endsWith("/Calls.json")) { const to = init.body.get("To"); rang.push(to); return to.endsWith("5") ? Response.json({ message: "The number " + to + " is unverified" }, { status: 400 }) : Response.json({ sid: "CA1" }); }
    if (url.endsWith("/messages")) texts.push(JSON.parse(init.body));
    return Response.json(url.endsWith("/webhooks") && init.method === "GET" ? [] : { id: "x", state: "Sent" });
  }) as unknown as typeof fetch, log = console.log, warn = console.warn, said: string[] = [];
  console.log = console.warn = (...a) => void said.push(a.join(" "));
  t.after(() => { console.log = log; console.warn = warn; });
  const channels = new Channels({ TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "hidden", TWILIO_NUMBER: "+15005550006", SMS_GATE_USER: "u", SMS_GATE_PASSWORD: "p", SMS_NUMBER: me, PUBLIC_HOOK_URL: "https://hooks.example", HOOK_PORT: "0" }, { receive: async (m) => void got.push(m), connect: (via, send) => void senders.set(via, send), needs: () => [], talking: () => false }, get);
  channels.start();
  t.after(() => channels.stop());
  while (!channels.list().filter((l) => ["call", "sms"].includes(l.via)).every((l) => l.state === "on")) await new Promise((r) => setTimeout(r, 5));
  const url = await listen(channels.hooks()), path = new URL(channels.list().find((l) => l.via === "call")!.hook!).pathname.replace("/call/", "/sms/");
  const text = async (sender: string, message: string) => { await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: "sms:received", payload: { messageId: sender + message, sender, message } }) }); await new Promise((r) => setTimeout(r, 25)); };
  await text("+919800000001", "Call");
  await text("09800000002", "కాల్");
  await text(me, "CALL!");
  await text("+919800000001", "call");
  assert.deepEqual(rang, ["+919800000001", "+919800000002", me], "once each, also for the desk's own phone");
  await text("+919800000005", "CALL");
  assert.match(texts[0].textMessage.text, /could not call you/);
  await text("+919800000001", "Call me when you are free");
  assert.deepEqual([rang.length, texts.length, got.length], [4, 1, 0], "a friend who writes about a call is left alone");
  await senders.get("sms")("+919800000001", "Your report is on the map", true, false);
  await senders.get("sms")("+919800000001", "Stay safe now", true, false, true);
  assert.ok(texts.at(-2).priority > texts.at(-1).priority, "the phone sends the answer before the advice");
  assert.ok(!said.join().match(/98000000/), "numbers are never logged");
});

test("two people who share a phone make two reports, and the second changes nothing in the first", async (t) => {
  const { app, intake } = desk(t, { place: "Charminar", people: 3, depth: "chest", priority: "critical" }, { place: "Golnaka" }, { place: "Golnaka", people: 5 });
  const calls = new Calls(intake, true), one = { CallSid: sid(), From: me }, two = { CallSid: sid(), From: me };
  for (const [call, ...words] of [[one, "at charminar, three of us, chest deep"], [two, "I am in golnaka", "five"]] as const) {
    await calls.step(call, "n");
    await calls.step({ ...call, Digits: "1" }, "n");
    let out = "";
    for (const SpeechResult of words) out = await calls.step({ ...call, SpeechResult }, "n");
    if (call === two) assert.match(out, /How deep is the water/, "the second caller is asked everything again");
  }
  const cases = (await (await login(app))("desk")).cases.map((c: any) => [c.place, c.people, c.depth]).sort();
  assert.deepEqual(cases, [["Charminar", 3, "chest"], ["Golnaka", 5, "unknown"]]);
});

test("a call with nothing heard still shows on the desk, and the keypad can answer", async (t) => {
  const { app, intake } = desk(t, { place: "Golnaka" }, { people: 12, about: "question" }, { depth: "waist", about: "question" });
  const calls = new Calls(intake, true), first = { CallSid: sid(), From: "+919800000001" }, second = { CallSid: sid(), From: me };
  for (let i = 0, out = ""; !out.includes("<Hangup/>") && i < 9; i++) out = await calls.step(first, "n");
  const admin = await login(app);
  assert.deepEqual((await admin("desk")).messages.map((m: any) => [m.via, m.state, m.text]), [["call", "check", "Somebody called, but nothing was heard."]]);
  await calls.step(second, "n");
  await calls.step({ ...second, Digits: "1" }, "n");
  assert.match(await calls.step({ ...second, SpeechResult: "help near golnaka" }, "n"), /input="dtmf speech" finishOnKey="#".*How many people/s);
  assert.match(await calls.step({ ...second, Digits: "12" }, "n"), /numDigits="1".*press 1 for ankle/s);
  await calls.step({ ...second, Digits: "3" }, "n");
  const [c] = (await admin("desk")).cases;
  assert.deepEqual([c.place, c.people, c.depth], ["Golnaka", 12, "waist"]);
  assert.match(c.details, /12 people[\s\S]*waist deep/);
});

test("somebody who cannot say where they are still leaves a report, and is told why no crew can come yet", async (t) => {
  const { app, intake } = desk(t, { people: 2 }, {}, {}, { depth: "waist" });
  const calls = new Calls(intake, true), CallSid = sid(), say = (extra: object) => calls.step({ CallSid, From: me, ...extra }, "n");
  await say({});
  await say({ Digits: "1" });
  let out = await say({ SpeechResult: "two of us need help" });
  for (const words of ["I do not know", "it is dark", "waist"]) out = await say({ SpeechResult: words });
  assert.match(out, /but not your location/);
  const [c] = (await (await login(app))("desk")).cases;
  assert.deepEqual([c.point, c.people, c.depth], [undefined, 2, "waist"]);
});

async function login(app: ReturnType<typeof operations>) {
  const url = await listen(app), headers: Record<string, string> = { "x-session-id": randomBytes(24).toString("hex"), "Content-Type": "application/json" };
  const ask = async (path: string, body?: object) => (await fetch(url + "/api/" + path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body) })).json();
  headers.Authorization = "Bearer " + (await ask("login", { role: "admin", password: "owner-passphrase-1" })).token;
  return ask;
}
