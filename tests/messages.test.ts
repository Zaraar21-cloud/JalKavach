import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";
import { createHmac, randomBytes } from "node:crypto";
import { AiUnavailableError, hedged, type AiGateway } from "../src/ai/gateway.ts";
import { Channels } from "../src/channels.ts";
import { loadCity } from "../src/city.ts";
import { assess } from "../src/desk-ai.ts";
import { Intake, readByRule, type Incoming, type Read } from "../src/intake.ts";
import { operations } from "../src/operations.ts";
import { Places, written } from "../src/places.ts";
import { say } from "../src/replies.ts";
import { cacheOnlyGateway } from "../src/runtime.ts";
import { listen } from "./helpers/app.ts";

const key = "owner-passphrase-1", places = new Places(loadCity());
const blank: Read = { about: "rescue", transcript: "", language: "English", reply_in: "en", english: "Help", people: -1, depth: "unknown", priority: "urgent", place: "", area: "", same_rescue: false, correction: false };
/** Answers with the next prepared reading and keeps what it was asked. */
function reader(...answers: (Partial<Read> | null)[]) {
  const asked: any[] = [];
  const ai = { generateJson: async (req: any) => {
    asked.push(req);
    const next = answers.shift();
    if (!next) throw new AiUnavailableError("down");
    return req.schema.parse({ ...blank, ...next });
  }, embed: async () => [], stats: () => ({ live_calls: 0, failures: 0, last_model: null, degraded: false }) } as AiGateway;
  return { ai, asked };
}
async function open(t: TestContext, ai: AiGateway | null, options: object = { adminKey: key }) {
  const app = operations({ file: ":memory:", reader: ai, random: () => 0, ...options });
  t.after(() => app.locals.close());
  const intake = app.locals.intake as Intake, sent: { to: string; text: string; ask: boolean }[] = [];
  for (const via of ["telegram", "whatsapp", "sms", "bluesky"] as const) intake.connect(via, async (to, text, ask) => void sent.push({ to, text, ask }));
  const url = await listen(app), session = randomBytes(24).toString("hex");
  let auth = "", n = 0;
  const admin = async (path: string, body?: unknown, status = 200) => {
    const res = await fetch(url + "/api/" + path, { method: body ? "POST" : "GET", headers: { "x-session-id": session, "Content-Type": "application/json", Authorization: auth }, body: body ? JSON.stringify(body) : undefined });
    const out = await res.json();
    assert.equal(res.status, status, path + " " + (out.error ?? ""));
    if (out.token) auth = "Bearer " + out.token;
    return out;
  };
  await admin("login", { role: "admin", password: "showcase" in options ? "4826" : key });
  const message = (from: string, text: string, more: Partial<Incoming> = {}) => intake.receive({ via: "telegram", id: String(++n), from, to: "chat-" + from, text, ...more });
  const mine = async () => (await admin("desk")).cases.filter((c: any) => c.via);
  return { app, intake, admin, message, sent, mine, url };
}
const pin = (lat: number, lng: number) => ({ point: { lat, lng } });

test("a message that names a place becomes a report, and the sender is asked for the exact spot", async (t) => {
  const { ai, asked } = reader({ people: 4, depth: "chest", priority: "critical", place: "Chadarghat" });
  const { message, mine, sent, admin } = await open(t, ai);
  await message("a", "4 of us near chadarghat bridge, chest deep");
  const [c] = await mine();
  assert.deepEqual([c.place, c.people, c.depth, c.priority, c.approx, c.via, c.point.accuracy], ["Chaderghat", 4, "chest", "critical", true, "telegram", 400]);
  assert.ok(sent[0].ask && sent[0].text.includes("Chaderghat") && sent[0].text.includes("112"));
  assert.ok(JSON.parse(asked[0].input[0].text).known_places.includes("Chaderghat"));
  const desk = JSON.stringify(await admin("desk"));
  assert.ok(!desk.includes("chat-a") && !desk.includes('"thread"'), "addresses stay on the server");
  assert.equal((await admin("flood-map")).cells?.length ?? 0, 0, "an area is not drawn on the public map");
});

test("an answer completes the first message, and a shared pin makes it exact", async (t) => {
  const { ai, asked } = reader({ depth: "knee" }, { about: "question", people: 5, same_rescue: true }, { place: "Attapur", same_rescue: true, about: "other" });
  const { message, mine, sent, admin } = await open(t, ai);
  await message("b", "water entered our house");
  assert.equal((await admin("desk")).messages[0].state, "where");
  assert.ok(sent[0].ask);
  let [c] = await mine();
  assert.deepEqual([c.point, c.place, c.people, c.atLeast], [undefined, "Location not given", 1, true], "on the desk at once, without a guessed pin");
  await message("b", "5 of us");
  assert.deepEqual([(await mine())[0].people, (await mine())[0].point], [5, undefined]);
  assert.match(sent.at(-1)!.text, /where you are/);
  await message("b", "Attapur");
  [c] = await mine();
  assert.ok((await admin("desk")).messages.every((m: any) => m.state === "map"));
  assert.deepEqual([c.place, c.people, c.depth], ["Attapur", 5, "knee"]);
  assert.equal(JSON.parse(asked[2].input[0].text).earlier.length, 2);
  await message("b", "", pin(17.3671, 78.4302));
  [c] = await mine();
  assert.deepEqual([c.approx, c.located], [undefined, "resident"]);
  assert.deepEqual([c.point.lat, c.point.lng, (await mine()).length], [17.3671, 78.4302, 1]);
});

test("a pin first, then words, is one report. A new problem later is a second one", async (t) => {
  const { ai } = reader({ people: 2 }, { people: 3, same_rescue: true }, { people: 6, place: "Malakpet" });
  const { message, mine } = await open(t, ai);
  await message("c", "", pin(17.377, 78.49));
  assert.equal((await mine()).length, 0);
  await message("c", "two of us on the roof");
  await message("c", "three now");
  assert.deepEqual((await mine()).map((c: any) => [c.people, !!c.approx]), [[3, false]]);
  await message("c", "my uncle also needs help, 6 people in malakpet");
  assert.equal((await mine()).length, 2);
});

test("a text about another place is a new report even from one phone, unless it corrects the first", async (t) => {
  const { ai } = reader({ place: "Charminar", people: 3, depth: "chest" }, { place: "Golnaka", people: 3, depth: "knee", same_rescue: true }, { place: "Golnaka", depth: "knee" }, { place: "Malakpet", people: 2, same_rescue: true, correction: true });
  const { message, mine } = await open(t, ai);
  await message("s", "3 of us at charminar, chest deep");
  await message("s", "I am in golnaka, knee deep");
  const list = async () => (await mine()).map((c: any) => [c.place, c.people, c.depth]).sort();
  assert.deepEqual(await list(), [["Charminar", 3, "chest"], ["Golnaka", 1, "knee"]], "the headcount of the first is not copied");
  await message("s", "sorry, not golnaka, we are 2 in malakpet");
  assert.deepEqual(await list(), [["Charminar", 3, "chest"], ["Malakpet", 2, "knee"]]);
});

test("an unknown headcount is never made up, and a repeated delivery counts once", async (t) => {
  const { ai } = reader({ place: "Golnaka" }, { place: "Golnaka", people: 0 });
  const { intake, mine, sent } = await open(t, ai);
  const m: Incoming = { via: "whatsapp", id: "same", from: "919800000001", to: "+919800000001", text: "help golnaka" };
  await intake.receive(m);
  await intake.receive(m);
  const list = await mine();
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].people, list[0].atLeast, list[0].phone], [1, true, "+919800000001"]);
  assert.match(sent[0].text, /How many people/);
});

test("spam, trick messages and places outside the city never reach the rescue map", async (t) => {
  const { ai } = reader({ about: "other" }, { people: 3 }, { about: "question" });
  const { message, mine, admin, sent } = await open(t, ai);
  await message("d", "50% off pizza");
  await message("e", "3 people stuck", pin(19.07, 72.87));
  await message("f", "is school open?");
  assert.equal((await mine()).length, 0);
  assert.deepEqual((await admin("desk")).messages.map((m: any) => m.state), ["check", "other", "other"]);
  assert.match(sent[1].text, /Hyderabad only/);
});

test("when Gemini is down, rules read what is certain and a person gets the rest", async (t) => {
  const { message, mine, admin, sent } = await open(t, reader(null, null).ai);
  await message("g", "5 people stuck near Tolichowki, waist deep water");
  await message("h", "", { media: { kind: "audio", load: async () => ({ kind: "audio", mime_type: "audio/ogg", data_base64: "AA==" }) } });
  const [c] = await mine();
  assert.deepEqual([c.place, c.people, c.depth], ["Tolichowki", 5, "waist"]);
  const voice = (await admin("desk")).messages[0];
  assert.deepEqual([voice.kind, voice.state], ["voice", "check"]);
  assert.match(sent.at(-1)!.text, /type your message/);
  assert.equal(readByRule("good morning", places).about, "question");
});

test("a voice note goes to Gemini as sound and its words are kept", async (t) => {
  const { ai, asked } = reader({ transcript: "మేము ముగ్గురం మలక్‌పేటలో ఉన్నాం", language: "Telugu", reply_in: "te", people: 3, place: "Malakpet" });
  const { message, mine, sent } = await open(t, ai);
  await message("i", "", { media: { kind: "audio", load: async () => ({ kind: "audio", mime_type: "audio/ogg", data_base64: "AAAA" }) } });
  assert.deepEqual(asked[0].input[1], { type: "audio", data: "AAAA", mime_type: "audio/ogg" });
  assert.match((await mine())[0].details, /మలక్‌పేటలో/);
  assert.match(sent[0].text, /రిపోర్ట్/);
});

test("a private text that Gemini reads is never shown, kept or answered. A real one is", async (t) => {
  const { admin, message, sent, mine } = await open(t, reader({ about: "other" }, { people: 4, place: "Malakpet" }, null).ai), sms = { via: "sms" as const, unsure: true };
  await message("+919800000011", "Please bring water home", sms);
  assert.deepEqual([(await admin("desk")).messages.length, sent.length], [0, 0]);
  await message("+919800000012", "water is rising, 4 of us in malakpet", sms);
  assert.deepEqual([(await mine())[0].people, sent.length], [4, 2]); // the answer and what to do meanwhile
  await message("+919800000013", "bring water", sms);
  const [last] = (await admin("desk")).messages;
  assert.deepEqual([last.state, last.by, sent.length, (await mine()).length], ["check", "rules", 2, 1], "Gemini is down: a person decides, nobody is answered");
});

test("the administrator can place or set aside a waiting message, once", async (t) => {
  const { admin, message, mine, sent } = await open(t, reader({ people: 2 }, {}).ai);
  await message("j", "two of us, hurry");
  await message("k", "help");
  const [k, j] = (await admin("desk")).messages;
  await admin("messages/" + j.id, { point: { lat: 19, lng: 72 } }, 422);
  await admin("messages/" + j.id, { point: { lat: 17.38, lng: 78.48 } });
  await admin("messages/" + j.id, { point: { lat: 17.38, lng: 78.48 } }, 409);
  await admin("messages/" + k.id, { point: null });
  const list = await mine(), done = list.find((c: any) => c.id === j.caseId), gone = list.find((c: any) => c.id === k.caseId);
  assert.deepEqual([done.people, done.located, done.closed, gone.closed], [2, "officer", undefined, "Set aside by the desk"]);
  assert.deepEqual((await admin("desk")).messages.map((m: any) => m.state), ["other", "map"]);
  assert.equal(sent.filter((s) => s.to === "chat-j" && /on the rescue map/.test(s.text)).length, 1, "the sender is told once");
});

test("a pin set from the report itself also settles the message and tells the sender", async (t) => {
  const { admin, message, mine, sent } = await open(t, reader({ people: 2 }).ai);
  await message("m", "two of us, hurry");
  const [c] = await mine();
  await admin("cases/" + c.id + "/locate", { lat: 17.3727, lng: 78.4988 });
  assert.equal((await admin("desk")).messages[0].state, "map");
  assert.match(sent.at(-1)!.text, /on the rescue map: Near/);
  assert.equal((await mine())[0].approved, undefined, "a pin is not an approval");
});

test("the sender hears about every step, and a demo always says that no real boat comes", async (t) => {
  const { admin, message, mine, sent, app } = await open(t, reader({ people: 3 }).ai, { showcase: { phoneOrigin: null } });
  await message("l", "3 people on the roof", pin(17.3771, 78.4902));
  const [c] = await mine();
  assert.ok(c.demo && !c.device && c.phone === "");
  const u = (await admin("desk")).units.find((u: any) => !u.operator && u.capacity >= 3 && !u.stops.length);
  await admin("units/" + u.id + "/action", { action: "assign", caseId: c.id, seats: 3, first: true });
  const demo = app.locals.demo();
  for (let i = 0, now = Date.now(); i < 4000 && !sent.some((s) => /dropped at safety/.test(s.text)); i++) demo.tick((now += 1000), 4);
  const lines = sent.map((s) => s.text).filter((x) => !x.startsWith("Stay safe"));
  assert.equal(sent.length - lines.length, 1);
  for (const step of [u.name + " is on the way", u.name + " has arrived", "You are on board", "dropped at safety"]) assert.equal(lines.filter((l) => l.includes(step)).length, 1, step);
  assert.ok(lines.every((l) => l.includes("No real boat will come")));
});

test("two families who name the same area stay two rescues until a person joins them", async () => {
  const base = { owner: "", details: "", picked: 0, created: 1000, via: "telegram" as const, approx: true, place: "Malakpet", point: { lat: 17.3727, lng: 78.4988, accuracy: 400 } };
  const input = { now: 60_000, units: [], relief: [], localities: loadCity().localities, cases: [
    { ...base, id: "one", owner: "a", people: 4, details: "We are 4 people stuck at Malakpet in knee deep water" },
    { ...base, id: "two", owner: "b", people: 4, details: "We are 4 people stuck at Malakpet in knee deep water", created: 2000 }] };
  const brief = await assess(input, cacheOnlyGateway(), null);
  assert.equal(brief.cases.one.same ?? brief.cases.two.same, null);
  assert.deepEqual([...brief.cases.one.maybe, ...brief.cases.two.maybe].length, 1);
  assert.match(brief.cases.one.flags.join(), /Area only/);
});

test("place words: spelling slips are fine, guesses between places are not", () => {
  for (const [words, name] of [["Chadar ghat bridge", "Chader Ghat Bridge"], ["chadarghat", "Chaderghat"], ["attapoor", "Attapur"], ["toli chowky", "Tolichowki"], ["near MGBS", "MGBS"], ["చాదర్‌ఘాట్", "Chaderghat"]]) assert.equal(places.find(words)?.name, name, words);
  for (const words of ["Sai Nagar", "Krishna Nagar", "my house", "", "Moon base", "Government school", "Hanuman temple", "Apollo hospital", "KFC", "China", "Ramesh house", "St Marys school"]) assert.equal(places.find(words), null, words);
  assert.equal(places.find("Sai Nagar", "Uppal")?.name, "Uppal");
  assert.deepEqual(written("see https://maps.google.com/?q=17.3801,78.4867"), { lat: 17.3801, lng: 78.4867 });
  assert.equal(written("call 9848012345"), null);
});

test("the areas people name every day are known, in both scripts", () => {
  for (const words of ["Bowenpally", "Boinpally", "బోయిన్పల్లి", "Kompally", "Balanagar", "Himayatnagar", "Himayat Nagar", "Mehdipatnam", "Kondapur", "Lingampally", "SR Nagar", "RTC X Roads", "Yamnampet", "Jeedimetla", "Secunderabad", "Kukatpally"]) assert.ok(places.find(words), words);
  assert.equal(places.mention("నేను బోయిన్పల్లి లో ఉన్నాను")?.name, "Bowenpally");
  assert.equal(places.mention("మేము మలక్‌పేటలో ఉన్నాం")?.name, "Malakpet");
});

test("a slow Gemini is asked again on the side, and a dead one gives up in time", async () => {
  const gate = (...waits: number[]) => ({ generateJson: () => new Promise((r) => setTimeout(() => r(waits.length), waits.shift() ?? 5000).unref()), embed: async () => [], stats: () => ({ live_calls: 0, failures: 0, last_model: null, degraded: false }) }) as unknown as AiGateway;
  const ask = (ai: AiGateway) => ai.generateJson({ task: "understand", system: "", input: "", schema: null as any }), began = Date.now();
  await ask(hedged(gate(5000, 10), 20, 1000));
  assert.ok(Date.now() - began < 500);
  await assert.rejects(ask(hedged(gate(5000, 5000), 10, 40)), /too long/);
});

test("landmarks are found by the name people use, and the area decides between branches", () => {
  const at = (words: string, area = "") => { const k = places.find(words, area)!; return [k.name, k.radius]; };
  for (const [words, area] of [["Sreenidhi Institute of Science and Technology", "Ghatkesar"], ["srinidhi college", ""], ["Sreenidhi Institute of Science and Technology road", "Rithik boys hostel, Shiva deluxe hostel, Yamnampet, Ghatkesar"]])
    assert.deepEqual(at(words, area), ["Sreenidhi Institute of Science and Technology", 250], words);
  assert.deepEqual(at("Yashoda hospital", "Malakpet"), at("Yashoda Hospital Malakpet"));
  assert.equal(at("Charminar")[1], 250);
  assert.deepEqual(at("Osmania hospital"), ["Osmania General Hospital", 250]);
  assert.deepEqual(at("KFC", "Dilsukhnagar"), ["KFC, Dilsukh Nagar", 500]);
  assert.deepEqual(at("Malakpet"), ["Malakpet", 400], "an area is not its railway station");
  assert.deepEqual(at("Malakpet metro station"), ["Malakpet", 250]);
  assert.equal(at("Rithik boys hostel", "Ghatkesar")[1], 1500, "an unknown building leaves the area");
  assert.equal(at("Yashoda hospital", "Ghatkesar")[0], "Ghatkesar", "a branch far from the named area is not used");
});

test("every new report is told once what to do meanwhile, in its own language", async (t) => {
  const { ai } = reader({ place: "Malakpet", people: 3, reply_in: "te" }, { people: 4, same_rescue: true, reply_in: "te" }, { about: "other" }, { people: 2 });
  const { message, sent } = await open(t, ai), tips = () => sent.filter((s) => /Stay safe now|సురక్షితంగా ఉండండి|सुरक्षित रहें/.test(s.text));
  await message("w", "malakpet lo mugguram unnam", { via: "sms" });
  assert.deepEqual([sent.length, tips().length], [2, 1]);
  assert.match(tips()[0].text, /పై అంతస్తుకు/);
  assert.ok(tips()[0].ask, "the location button stays");
  await message("w", "naluguram", { via: "sms" });
  await message("v", "pizza offer", { via: "sms" });
  assert.equal(tips().length, 1, "not again for the same report, and not for spam");
  await message("u", "two of us on a roof", { via: "bluesky" });
  assert.equal(tips().length, 1, "not in public");
  for (const lang of ["en", "hi", "te"] as const) assert.ok(!/(on the way|coming|until help|मदद आ|సహాయం వ)/i.test(say("tips", lang, {})!), "it never says that help is coming");
});

test("public replies never repeat a place or a rescue", () => {
  for (const line of ["got", "closer"] as const) assert.ok(!say(line, "en", { place: "Golnaka", open: true })!.includes("Golnaka"));
  for (const line of ["sent", "arrived", "aboard", "landed"] as const) assert.equal(say(line, "en", { crew: "Boat 2", open: true }), null);
});

test("webhooks refuse unsigned calls, and bank and login texts are dropped unread", async (t) => {
  const got: Incoming[] = [], calls: { url: string; body: any }[] = [];
  const fake = (async (url: string, init: any) => { calls.push({ url, body: init.body && JSON.parse(init.body) }); return Response.json(init.method === "POST" ? { id: "hook-1" } : []); }) as unknown as typeof fetch;
  const channels = new Channels({ SMS_GATE_USER: "u", SMS_GATE_PASSWORD: "p", SMS_NUMBER: "+91 98000 00077", WHATSAPP_APP_SECRET: "app", WHATSAPP_VERIFY: "check-me", WHATSAPP_TOKEN: "t", WHATSAPP_PHONE_ID: "1", PUBLIC_HOOK_URL: "https://hooks.example", HOOK_PORT: "0" },
    { receive: async (m) => void got.push(m), connect: () => {}, talking: () => talking }, fake);
  channels.start();
  t.after(() => channels.stop());
  while (!calls.some((c) => c.body)) await new Promise((r) => setTimeout(r, 5));
  let talking = false;
  const path = new URL(calls.find((c) => c.body)!.body.url).pathname, url = await listen(channels.hooks());
  const post = (to: string, body: unknown, headers = {}) => fetch(url + to, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }).then((r) => r.status);
  const sms = (sender: string, message: string) => ({ event: "sms:received", payload: { messageId: sender + message, sender, message } });
  assert.equal(await post("/hooks/sms/wrong", sms("+919800000002", "help")), 404);
  assert.equal(await post(path, sms("AD-HDFCBK", "Rs 500 spent")), 204);
  assert.equal(await post(path, sms("+919800000003", "Your OTP is 1234")), 204);
  assert.equal(got.length, 0);
  for (const text of ["Are you coming for lunch?", "Call me after class", "Stuffed paneer tonight"]) assert.equal(await post(path, sms("+919800000002", text)), 204);
  assert.equal(await post(path, sms("09800000077", "FLOOD our own reply coming back")), 204);
  assert.equal(got.length, 0, "a private text is never used, and the phone never answers itself");
  assert.equal(await post(path, sms("+91 98000 00002", "flood: help at golnaka")), 204);
  assert.deepEqual([got[0].via, got[0].from, got[0].text, got[0].unsure], ["sms", "+919800000002", "help at golnaka", undefined]);
  // No word list is complete, so anything close to water, danger or people in need is read.
  const real: [string, boolean][] = [["“FLOOD 4 people at golnaka”", false], ["flud in our street", false], ["4 people stuck near golnaka, water is knee deep", true], ["wtr coming in house pls", true], ["we are on the terrace, come fast", true],
    ["golnaka lo neellu vachayi", true], ["paani ghar mein aa gaya", true], ["bachao hum chhat par hain", true], ["మా ఇంట్లోకి నీళ్లు వచ్చాయి", true], ["మా వీధిలో వరద", false], ["पानी बहुत बढ़ रहा है", true], ["हमें बचाओ", true], ["مدد چاہیے، پانی بھر گیا", true], ["6 of us here", true], ["SOS", true], ["need ambulance malakpet", true]];
  for (const [text, unsure] of real) {
    await post(path, sms("+919800000005", text));
    assert.ok(got.length > 1, "missed: " + text);
    assert.equal(!!got.pop()!.unsure, unsure, text);
  }
  talking = true;
  await post(path, sms("+919800000002", "4 people"));
  assert.equal(got.pop()!.text, "4 people", "an answer needs no keyword");

  const body = { entry: [{ changes: [{ value: { messages: [{ id: "w1", from: "919800000004", timestamp: "1800000000", type: "location", location: { latitude: 17.4, longitude: 78.5 } }] } }] }] };
  assert.equal(await post("/hooks/whatsapp", body), 404);
  assert.equal(await post("/hooks/whatsapp", body, { "X-Hub-Signature-256": "sha256=" + createHmac("sha256", "app").update(JSON.stringify(body)).digest("hex") }), 200);
  assert.deepEqual(got[1].point, { lat: 17.4, lng: 78.5 });
  assert.equal(await (await fetch(url + "/hooks/whatsapp?hub.mode=subscribe&hub.verify_token=check-me&hub.challenge=42")).text(), "42");
  assert.equal((await fetch(url + "/hooks/whatsapp?hub.mode=subscribe&hub.verify_token=no&hub.challenge=42")).status, 404);
  for (const route of ["/admin", "/api/desk", "/"]) assert.equal((await fetch(url + route)).status, 404, "the public link shows nothing else");
});

test("Telegram messages, pins and voice notes arrive, groups do not, and errors hide the token", async (t) => {
  const got: Incoming[] = [], token = "123:secret", from = { id: 7, is_bot: false }, chat = { id: 7, type: "private" };
  let round = 0;
  const updates = [
    { update_id: 1, message: { message_id: 1, from, chat, date: 1800000000, text: "help" } },
    { update_id: 2, message: { message_id: 2, from, chat, date: 1800000000, location: { latitude: 17.4, longitude: 78.5 } } },
    { update_id: 3, message: { message_id: 3, from, chat, date: 1800000000, voice: { file_id: "f", duration: 5, mime_type: "audio/ogg", file_size: 4 } } },
    { update_id: 4, message: { message_id: 4, from, chat: { id: -1, type: "group" }, date: 1800000000, text: "group talk" } }];
  const fake = (async (url: string, init: any) => {
    if (url.endsWith("/getMe")) return Response.json({ result: { username: "test_bot" } });
    if (url.endsWith("/getFile")) return Response.json({ result: { file_path: "v.oga" } });
    if (url.includes("/file/bot")) return new Response("OggS");
    if (url.endsWith("/getUpdates")) {
      if (!round++) return Response.json({ result: updates });
      assert.equal(JSON.parse(init.body).offset, 5);
      throw Error("connect failed " + url);
    }
    return Response.json({ result: true });
  }) as unknown as typeof fetch;
  const log: string[] = [], old = console.log;
  console.log = (...a) => void log.push(a.join(" "));
  const channels = new Channels({ TELEGRAM_BOT_TOKEN: token }, { receive: async (m) => void got.push(m), connect: () => {} }, fake);
  channels.start();
  while (round < 2) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 10));
  console.log = old;
  assert.equal(got.length, 3);
  assert.deepEqual(got[1].point, { lat: 17.4, lng: 78.5 });
  assert.equal((await got[2].media!.load()).data_base64, Buffer.from("OggS").toString("base64"));
  const link = channels.list().find((l) => l.via === "telegram")!;
  assert.deepEqual([link.state, link.url], ["down", "https://t.me/test_bot"]);
  assert.ok(!(log.join() + JSON.stringify(channels.list())).includes("secret"));
  await channels.stop();
});
