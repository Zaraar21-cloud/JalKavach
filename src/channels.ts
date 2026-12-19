// Connects the outside message services to the inbox. Each one starts only when its keys are in .env.
// Telegram and Bluesky are asked for new messages. WhatsApp and SMS call a small separate web server
// that serves nothing else, so a public link to it never reaches the desk.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Server } from "node:http";
import express from "express";
import { z } from "zod";
import { Calls, callRoutes } from "./calls.ts";
import type { Incoming, Intake, Via } from "./intake.ts";
import { say } from "./replies.ts";
import type { Speak } from "./speech.ts";
import { openLink } from "./tunnel.ts";

export type Link = { via: Via; state: "off" | "wait" | "on" | "down"; note: string; url?: string; hook?: string };
type Env = Record<string, string | undefined>;
type Inbox = Pick<Intake, "receive" | "connect"> & Partial<Pick<Intake, "needs" | "missed" | "talking">>;
type Get = typeof fetch;
const MAX_MEDIA = 8_000_000;
// Any one of these is enough for Gemini to read a text, in English, Hindi, Telugu or Urdu, with the usual
// slips. Too wide is the safe side: Gemini decides, and an everyday text is deleted without an answer.
const SURE = "f+l+[ou]+d+|baa?dh|baarh|varada|बाढ़|बाढ़|వరద|سیلاب";
const HINT = [
  "w[ao]*t+[ae]*r", "paa?ni", "nee?l+u", "neeru", "rain", "varsham", "baa?rish", "vaa?na\\b", "storm", "cyclone", "overflow", "submerge", "drown", "doob", "dub", "munig", "nala", "dam\\b", "river", "musi\\b", "lake",
  "stuck", "stranded", "trap+ed", "rescue", "h+e+l+p", "save (?:us|me)", "sos", "emergency", "urgent", "danger", "112", "boat", "roof", "terrace", "evacuat", "shelter", "injur", "bleed", "unconscious", "ambulance", "insulin", "dialysis", "oxygen", "pregnan", "electr", "current\\b", "collaps",
  "bacha+o", "bachalo", "madad", "ma+dat", "phas", "fas(?:a|e|i|ge|gaye)", "khatra", "jaldi", "naav", "chhat", "sahaa?yam", "kaa?paa?d", "rakshi", "chikku", "pramaa?dam", "padava", "midde", "meda\\b", "tondara", "twaraga", "tvaraga",
  "ankle", "knee", "waist", "chest", "neck", "\\d+ ?(?:of us|ppl|persons?|members?|kids|log|mandi)", "people", "famil(?:y|ies)", "child", "elderly",
  "पानी", "बारिश", "डूब", "फंस", "फँस", "मदद", "बचाओ", "बचा", "खतरा", "ख़तरा", "छत", "नाव", "जल्दी", "घायल", "लोग",
  "నీళ్", "నీరు", "నీటి", "వర్షం", "వాన", "మునిగ", "మునుగ", "చిక్కు", "సహాయం", "సాయం", "కాపాడ", "రక్షి", "ప్రమాదం", "పడవ", "మిద్దె", "మేడ", "త్వరగా", "మంది", "గాయ",
  "پانی", "مدد", "بچاؤ", "پھنس", "بارش", "ڈوب", "خطرہ",
].join("|");
const WORD = "(?<![\\p{L}\\p{M}\\p{N}])(?:";
/** Whether a text may be for the desk. `sure` is false when only Gemini can tell. */
function meant(text: string, word: string): { text: string; sure: boolean } | null {
  const own = word.toLowerCase(), plain = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (own === "all") return { text, sure: false };
  const sure = new RegExp(WORD + (own === "flood" ? SURE : plain) + ")", "iu").test(text);
  if (!sure && (own !== "flood" || !new RegExp(WORD + HINT + ")", "iu").test(text))) return null;
  return { sure, text: text.replace(new RegExp("^[\\s\\p{P}\\p{S}]*" + plain + "(?![\\p{L}\\p{M}])[\\s:,.!-]*", "iu"), "") || "hello" };
}
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref());
const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const hmac = (key: string, text: string | Buffer) => createHmac("sha256", key).update(text).digest("hex");

export class Channels {
  #env: Env;
  #intake: Inbox;
  #get: Get;
  #links: Record<Via, Link>;
  #stopped = false;
  #abort = new AbortController();
  #server?: Server;
  #tunnel?: () => void;
  #speak: Speak | null;
  #secret: string; // part of every address, so that only the service that was given it can post
  #smsHook = "";
  #link = ""; // the public address of the hooks server while it is open
  #calls: Calls;
  #demo: boolean;
  #rang = new Map<string, number>();
  #again = 8000;

  constructor(env: Env, intake: Inbox, get: Get = fetch, speak: Speak | null = null, about: { demo: boolean; again?: number } = { demo: true }) {
    this.#again = about.again ?? this.#again;
    this.#calls = new Calls({ receive: (m) => intake.receive(m), needs: (via, from) => intake.needs?.(via, from) ?? [], missed: (via, id, from) => intake.missed?.(via, id, from) }, about.demo);
    this.#speak = speak;
    this.#demo = about.demo;
    this.#env = env;
    // Twilio keeps the address for incoming calls, so this part must survive a restart. It comes from a key only we hold.
    const key = env.TWILIO_AUTH_TOKEN || env.SMS_GATE_PASSWORD || env.WHATSAPP_APP_SECRET;
    this.#secret = key ? hmac(key.trim(), "jalkavach hooks").slice(0, 48) : randomBytes(24).toString("hex");
    this.#intake = intake;
    this.#get = get;
    const off = (via: Via, note: string): Link => ({ via, state: "off", note });
    this.#links = {
      telegram: off("telegram", "Add TELEGRAM_BOT_TOKEN"),
      whatsapp: off("whatsapp", "Add the WhatsApp keys"),
      sms: off("sms", "Add SMS_GATE_USER and SMS_GATE_PASSWORD"),
      bluesky: off("bluesky", "Add BLUESKY_HANDLE and BLUESKY_APP_PASSWORD"),
      call: off("call", "Add the Twilio keys"),
    };
  }
  list(): Link[] {
    return Object.values(this.#links);
  }
  #set(via: Via, change: Partial<Link>) {
    const was = this.#links[via].state;
    Object.assign(this.#links[via], change);
    if (change.state && change.state !== was) console.log(via + ": " + change.state + (this.#links[via].note ? ", " + this.#links[via].note : ""));
  }

  start() {
    const e = this.#env;
    if (e.TELEGRAM_BOT_TOKEN) void this.#telegram(e.TELEGRAM_BOT_TOKEN.trim());
    if (e.BLUESKY_HANDLE && e.BLUESKY_APP_PASSWORD) void this.#bluesky(e.BLUESKY_HANDLE.trim().replace(/^@/, ""), e.BLUESKY_APP_PASSWORD.trim());
    const sms = !!(e.SMS_GATE_USER && e.SMS_GATE_PASSWORD), whatsapp = !!(e.WHATSAPP_TOKEN && e.WHATSAPP_PHONE_ID && e.WHATSAPP_APP_SECRET && e.WHATSAPP_VERIFY);
    const call = !!(e.TWILIO_ACCOUNT_SID && e.TWILIO_AUTH_TOKEN && e.TWILIO_NUMBER);
    const hooked = ([sms && "sms", whatsapp && "whatsapp", call && "call"] as const).filter((x) => !!x);
    if (!hooked.length) return;
    for (const via of hooked) this.#set(via, { state: "wait", note: "Opening the public link" });
    if (sms) this.#intake.connect("sms", async (to, text, _ask, _aloud, later) => {
      // The phone sends its newest message first, unless the older one matters more.
      const { id } = await this.#sms("messages", { textMessage: { text }, phoneNumbers: [to], priority: later ? 100 : 120 });
      setTimeout(() => void this.#sent(id), 25_000).unref();
    });
    if (whatsapp) this.#intake.connect("whatsapp", (to, text, ask) => this.#whatsappSend(to, text, ask));
    const port = Number(e.HOOK_PORT || 3100);
    this.#server = this.hooks().listen(port, "127.0.0.1", () => void this.#open(port, hooked));
    this.#server.on("error", () => { for (const via of hooked) this.#set(via, { state: "down", note: "Port " + port + " is in use" }); });
  }
  async stop() {
    this.#stopped = true;
    if (this.#smsHook) await this.#sms("webhooks/" + encodeURIComponent(this.#smsHook), undefined, "DELETE").catch(() => {});
    this.#abort.abort();
    this.#server?.close();
    this.#tunnel?.();
  }

  /** JSON over HTTPS. Errors never carry the address, because a Telegram address holds the token. */
  async #json(what: string, url: string, init: RequestInit = {}, ms = 20_000): Promise<any> {
    let res: Response;
    try {
      res = await this.#get(url, { ...init, signal: AbortSignal.any([this.#abort.signal, AbortSignal.timeout(ms)]) });
    } catch {
      throw Error(what + ": no connection");
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(Error(what + ": " + res.status + " " + String(body?.description ?? body?.error?.message ?? body?.message ?? "").slice(0, 160)), { status: res.status, code: body?.error });
    return body;
  }
  async #file(what: string, url: string, headers: Record<string, string> = {}): Promise<string> {
    const res = await this.#get(url, { headers, signal: AbortSignal.any([this.#abort.signal, AbortSignal.timeout(20_000)]) }).catch(() => null);
    if (!res?.ok || Number(res.headers.get("content-length") ?? 0) > MAX_MEDIA) throw Error(what + ": the file is not available");
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > MAX_MEDIA) throw Error(what + ": the file is too large");
    return data.toString("base64");
  }
  /** Keeps asking until the server stops. A failure slows it down, then it recovers by itself. */
  async #loop(via: Via, every: number, once: () => Promise<void>) {
    let failed = 0;
    while (!this.#stopped) {
      try {
        await once();
        failed = 0;
        this.#set(via, { state: "on", note: "" });
        if (every) await wait(every);
      } catch (error) {
        if (this.#stopped) return;
        const e = error as Error & { status?: number };
        this.#set(via, { state: "down", note: e.status === 409 ? "Another copy of JalKavach is using this account" : e.status === 401 ? "The key was not accepted" : e.message });
        await wait(Math.min(60_000, 3000 * 2 ** Math.min(failed++, 5)));
      }
    }
  }

  // Telegram: long polling, so it needs no public address.
  async #telegram(token: string) {
    const api = "https://api.telegram.org/bot" + token + "/";
    const call = async (method: string, body: object, ms?: number) => (await this.#json("Telegram", api + method, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, ms)).result;
    this.#intake.connect("telegram", async (to, text, ask, aloud) => {
      await call("sendMessage", { chat_id: to, text, reply_markup: ask
        ? { keyboard: [[{ text: "📍 Send my location", request_location: true }]], resize_keyboard: true, one_time_keyboard: true } : { remove_keyboard: true } });
      // Somebody who spoke gets an answer they can listen to. The words are already there if this fails.
      const sound = aloud && this.#speak ? await this.#speak(text).catch((error) => void console.error((error as Error).message)) : null;
      if (!sound) return;
      const form = new FormData();
      form.set("chat_id", to);
      form.set("voice", new Blob([new Uint8Array(sound)], { type: "audio/mpeg" }), "reply.mp3");
      await this.#json("Telegram", api + "sendVoice", { method: "POST", body: form });
    });
    const load = (id: string, mime_type: string, kind: "audio" | "image") => async () => {
      const { file_path } = await call("getFile", { file_id: id });
      return { kind, mime_type, data_base64: await this.#file("Telegram", "https://api.telegram.org/file/bot" + token + "/" + file_path) };
    };
    let offset = 0, named = false;
    this.#set("telegram", { state: "wait", note: "Connecting" });
    await this.#loop("telegram", 0, async () => {
      if (!named) {
        const me = await call("getMe", {});
        await call("deleteWebhook", {});
        this.#set("telegram", { url: "https://t.me/" + me.username });
        named = true;
      }
      const updates = await call("getUpdates", { offset, timeout: this.#links.telegram.state === "on" ? 25 : 0, allowed_updates: ["message"] }, 35_000);
      for (const u of updates) {
        offset = u.update_id + 1;
        const m = u.message;
        if (!m || m.chat?.type !== "private" || m.from?.is_bot) continue;
        const sound = m.voice ?? m.audio, photo = m.photo?.at(-1), spot = m.location ?? m.venue?.location;
        const incoming: Incoming = { via: "telegram", id: String(m.message_id), from: String(m.from.id), to: String(m.chat.id), text: m.text ?? m.caption ?? "", at: m.date * 1000 };
        if (spot) incoming.point = { lat: spot.latitude, lng: spot.longitude, ...(spot.horizontal_accuracy ? { accuracy: spot.horizontal_accuracy } : {}) };
        if (sound && (sound.file_size ?? 0) < MAX_MEDIA && sound.duration <= 180) incoming.media = { kind: "audio", load: load(sound.file_id, sound.mime_type ?? "audio/ogg", "audio") };
        else if (photo) incoming.media = { kind: "image", load: load(photo.file_id, "image/jpeg", "image") };
        if (incoming.text || incoming.point || incoming.media) void this.#intake.receive(incoming);
      }
    });
  }

  // Bluesky: public posts that mention or answer the account.
  async #bluesky(handle: string, password: string) {
    const api = "https://bsky.social/xrpc/";
    let login: { accessJwt: string; did: string } | null = null, since = new Date(Date.now() - 600_000).toISOString();
    const post = (body: object, auth = "") => ({ method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer " + auth } : {}) }, body: JSON.stringify(body) });
    const session = async () => (login ??= await this.#json("Bluesky", api + "com.atproto.server.createSession", post({ identifier: handle, password })));
    this.#intake.connect("bluesky", async (to, text) => {
      const { accessJwt, did } = (await session())!;
      const cut = [...new Intl.Segmenter().segment(text)].slice(0, 290).map((s) => s.segment).join("");
      await this.#json("Bluesky", api + "com.atproto.repo.createRecord", post({ repo: did, collection: "app.bsky.feed.post", record: { $type: "app.bsky.feed.post", text: cut, createdAt: new Date().toISOString(), reply: JSON.parse(to) } }, accessJwt));
    });
    this.#set("bluesky", { state: "wait", note: "Connecting", url: "https://bsky.app/profile/" + handle });
    await this.#loop("bluesky", 15_000, async () => {
      const { accessJwt } = (await session())!;
      const { notifications } = await this.#json("Bluesky", api + "app.bsky.notification.listNotifications?limit=40&reasons=mention&reasons=reply", { headers: { Authorization: "Bearer " + accessJwt } }).catch((error) => {
        if (error.status === 400 || error.status === 401) login = null; // the session ran out: sign in again
        throw error;
      });
      for (const n of [...notifications].reverse()) {
        if (!["mention", "reply"].includes(n.reason) || n.indexedAt <= since) continue;
        since = n.indexedAt;
        const here = { uri: n.uri, cid: n.cid }, text = String(n.record?.text ?? "").replaceAll("@" + handle, "").trim();
        if (text) void this.#intake.receive({ via: "bluesky", id: n.uri, from: n.author.did, to: JSON.stringify({ root: n.record.reply?.root ?? here, parent: here }), text, at: Date.parse(n.indexedAt) });
      }
    });
  }

  // SMS: an Android phone running SMS Gateway passes on each text.
  #sms(path: string, body?: object, method = body ? "POST" : "GET") {
    const { SMS_GATE_USER, SMS_GATE_PASSWORD } = this.#env;
    return this.#json("SMS", "https://api.sms-gate.app/3rdparty/v1/" + path, { method, body: body && JSON.stringify(body),
      headers: { Authorization: "Basic " + Buffer.from(SMS_GATE_USER!.trim() + ":" + SMS_GATE_PASSWORD!.trim()).toString("base64"), ...(body ? { "Content-Type": "application/json" } : {}) } });
  }
  /** Android can put the phone's app to sleep. The desk should know that answers are waiting there. */
  async #sent(id: string) {
    const m = await this.#sms("messages/" + encodeURIComponent(id)).catch(() => null);
    if (!m || this.#stopped || this.#links.sms.state !== "on") return;
    const note = m.state === "Pending" ? "Replies are waiting. Open SMS Gate on the phone" : m.state === "Failed" ? "The phone could not send a reply" : "";
    if (note && note !== this.#links.sms.note) console.warn("sms: " + note);
    this.#set("sms", { note });
  }
  #whatsapp(path: string, body?: object) {
    return this.#json("WhatsApp", "https://graph.facebook.com/" + (this.#env.WHATSAPP_VERSION || "v24.0") + "/" + path, { method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: { Authorization: "Bearer " + this.#env.WHATSAPP_TOKEN!.trim(), ...(body ? { "Content-Type": "application/json" } : {}) } });
  }
  async #whatsappSend(to: string, text: string, ask: boolean) {
    await this.#whatsapp(this.#env.WHATSAPP_PHONE_ID!.trim() + "/messages", { messaging_product: "whatsapp", to: to.replace("+", ""),
      ...(ask ? { type: "interactive", interactive: { type: "location_request_message", body: { text }, action: { name: "send_location" } } } : { type: "text", text: { body: text } }) });
  }

  // Calls: Twilio rings the phone in .env, because a call to its foreign number would cost the caller.
  #twilio(path: string, form?: Record<string, string>) {
    const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN } = this.#env, sid = TWILIO_ACCOUNT_SID!.trim();
    return this.#json("Twilio", "https://api.twilio.com/2010-04-01/Accounts/" + encodeURIComponent(sid) + path, { method: form ? "POST" : "GET", body: form && new URLSearchParams(form),
      headers: { Authorization: "Basic " + Buffer.from(sid + ":" + TWILIO_AUTH_TOKEN!.trim()).toString("base64") } });
  }
  /** Rings the desk's own phone, or somebody who just asked for a call by text. */
  async ring(to = this.#env.TWILIO_CALL_TO?.replace(/[\s()-]/g, "")): Promise<void> {
    if (!to || !/^\+\d{10,15}$/.test(to)) throw Error("Add TWILIO_CALL_TO with your phone number, starting with +91.");
    // Without a link Twilio has nobody to ask what to say. With one, try even if the last check failed.
    if (!this.#link || this.#links.call.state === "off" || /not accepted/.test(this.#links.call.note)) throw Error(this.#links.call.note || "Calls are not ready.");
    const now = Date.now();
    for (const [k, at] of this.#rang) if (now - at > 3_600_000) this.#rang.delete(k);
    if (now - (this.#rang.get(to) ?? 0) < 20_000) throw Error("A call was just started. Wait a moment.");
    if (this.#rang.size >= 15) throw Error("Too many calls this hour.");
    this.#rang.set(to, now);
    // A trial account refuses every other setting, even the default request method.
    const place = () => this.#twilio("/Calls.json", { To: to, From: this.#env.TWILIO_NUMBER!.replace(/[\s()-]/g, ""), Url: this.#link + "/hooks/call/" + this.#secret });
    for (let left = 3; ; left--)
      try {
        await place();
        return;
      } catch (error) {
        if (!/no connection/.test((error as Error).message) || left === 1) {
          this.#rang.delete(to); // it never rang, so they may ask again at once
          throw error;
        }
        await wait(this.#again / 2);
      }
  }

  /** The only routes a public link can reach. Every request must prove where it came from. */
  hooks() {
    const app = express(), e = this.#env;
    app.disable("x-powered-by");
    app.use(express.json({ limit: "256kb", verify: (req, _res, raw) => { (req as any).raw = raw; } }));
    const raw = (req: express.Request): Buffer => (req as any).raw ?? Buffer.alloc(0);
    const text = z.object({ event: z.literal("sms:received"), payload: z.object({ messageId: z.string().max(200), message: z.string().max(4000), sender: z.string().max(40).optional(), phoneNumber: z.string().max(40).optional(), receivedAt: z.string().optional() }) });
    app.post("/hooks/sms/:secret", (req, res) => {
      const stamp = req.get("x-timestamp") ?? "", key = e.SMS_GATE_SIGNING_KEY?.trim();
      const signed = !key || (same(hmac(key, Buffer.concat([raw(req), Buffer.from(stamp)])), req.get("x-signature") ?? "") && Math.abs(Date.now() / 1000 - Number(stamp)) < 300);
      if (!e.SMS_GATE_USER || !same(String(req.params.secret), this.#secret) || !signed) return void res.sendStatus(404);
      const m = text.safeParse(req.body);
      res.sendStatus(204);
      // The phone may be somebody's own. A text with no sign of water, danger or people in need is dropped
      // here: not stored, not read. The sender may already be talking to the desk, and then all of it counts.
      const word = e.SMS_KEYWORD?.trim() || "FLOOD";
      const from = (m.data?.payload.sender ?? m.data?.payload.phoneNumber ?? "").replace(/[\s()-]/g, "");
      // Banks, shops and login codes come from names and short numbers. They are dropped unread.
      // The log says why a text was dropped, never who sent it or what it said.
      const drop = (why: string) => console.log("SMS dropped: " + why), own = e.SMS_NUMBER?.replace(/\D/g, "").slice(-10);
      if (!m.success) return drop("not a text message");
      if (!/^\+?\d{10,15}$/.test(from)) return drop("sent by a company or short number");
      // The single word CALL: we ring back, so nobody pays for a call to a foreign number.
      const call = m.data.payload.message.trim().match(/^[^\p{L}\p{M}]*(call|कॉल|కాల్)[^\p{L}\p{M}]*$/iu);
      if (call && this.#links.call.state !== "off") {
        const digits = from.replace(/\D/g, ""), to = "+" + (digits.length === 10 ? "91" + digits : digits.length === 11 && digits[0] === "0" ? "91" + digits.slice(1) : digits);
        console.log("SMS asked for a call");
        return void this.ring(to).catch(async (error: Error) => {
          console.warn("The call back did not start: " + error.message.replace(/\+?\d{8,}/g, "…"));
          if (/just started/.test(error.message) || (own && from.endsWith(own))) return;
          await this.#sms("messages", { textMessage: { text: say("nocall", call[1] === "कॉल" ? "hi" : call[1] === "కాల్" ? "te" : "en", { demo: this.#demo })! }, phoneNumbers: [from], priority: 100 }).catch(() => {});
        });
      }
      if (own && from.endsWith(own)) return drop("sent by this phone itself"); // or our own reply would come back as a new message
      if (/\b(otp|one[- ]time|verification code|passcode)\b/i.test(m.data.payload.message)) return drop("a login code");
      const body = m.data.payload.message.trim(), known = this.#intake.talking?.("sms", from), said = known ? { text: body, sure: true } : meant(body, word);
      if (!said) return drop("no sign of water, danger or people in need");
      const at = Date.parse(m.data.payload.receivedAt ?? "");
      void this.#intake.receive({ via: "sms", id: m.data.payload.messageId, from, to: from, text: said.text, ...(said.sure ? {} : { unsure: true }), ...(at ? { at } : {}) });
    });
    app.get("/hooks/whatsapp", (req, res) => {
      if (e.WHATSAPP_VERIFY && req.query["hub.mode"] === "subscribe" && same(String(req.query["hub.verify_token"]), e.WHATSAPP_VERIFY.trim())) return void res.type("text").send(String(req.query["hub.challenge"]).replace(/\D/g, ""));
      res.sendStatus(404);
    });
    app.post("/hooks/whatsapp", (req, res) => {
      if (!e.WHATSAPP_APP_SECRET || !same("sha256=" + hmac(e.WHATSAPP_APP_SECRET.trim(), raw(req)), req.get("x-hub-signature-256") ?? "")) return void res.sendStatus(404);
      res.sendStatus(200);
      for (const entry of req.body?.entry ?? []) for (const { value } of entry.changes ?? []) for (const m of value?.messages ?? []) {
        if (!/^\d{8,15}$/.test(m.from) || typeof m.id !== "string") continue;
        const file = m.audio ?? m.image, load = async () => {
          const { url, mime_type } = await this.#whatsapp(encodeURIComponent(file.id));
          return { kind: m.audio ? ("audio" as const) : ("image" as const), mime_type: String(mime_type).split(";")[0], data_base64: await this.#file("WhatsApp", url, { Authorization: "Bearer " + e.WHATSAPP_TOKEN!.trim() }) };
        };
        void this.#intake.receive({ via: "whatsapp", id: m.id, from: m.from, to: "+" + m.from, text: String(m.text?.body ?? m.image?.caption ?? ""), at: Number(m.timestamp) * 1000 || Date.now(),
          ...(m.location ? { point: { lat: Number(m.location.latitude), lng: Number(m.location.longitude) } } : {}), ...(file ? { media: { kind: m.audio ? "audio" : "image", load } } : {}) });
      }
    });
    app.use(callRoutes(this.#calls, this.#secret, () => this.#link));
    app.use((_req, res) => res.sendStatus(404));
    app.use(((_err, _req, res, _next) => res.sendStatus(400)) as express.ErrorRequestHandler);
    return app;
  }

  /** A public https address for the hooks server. Cloudflare's quick link is free and needs no account. */
  async #open(port: number, hooked: ("sms" | "whatsapp" | "call")[]) {
    const [sms, whatsapp, call] = [hooked.includes("sms"), hooked.includes("whatsapp"), hooked.includes("call")];
    const down = (note: string) => {
      this.#link = "";
      for (const via of hooked) this.#set(via, { state: "down", note });
    };
    // Right after a change of network the first tries often fail. Keep at it until the service answers,
    // the key turns out to be wrong, or a newer link takes over.
    const keep = async (via: "sms" | "call", link: string, work: () => Promise<Partial<Link>>) => {
      while (!this.#stopped && this.#link === link) {
        try {
          const now = await work();
          if (this.#link === link) this.#set(via, { state: "on", note: "", ...now });
          return;
        } catch (error) {
          const { status, message } = error as Error & { status?: number }, wrong = status === 401 || (via === "call" && status === 404);
          this.#set(via, { state: "down", note: wrong ? (via === "sms" ? "The username or password was not accepted" : "The account SID or auth token was not accepted") : message + ". Trying again" });
          if (wrong) return;
          await wait(this.#again);
        }
      }
    };
    const ready = async (link: string) => {
      this.#link = link;
      if (whatsapp) {
        this.#set("whatsapp", { state: "on", note: "", ...(this.#env.WHATSAPP_NUMBER ? { url: "https://wa.me/" + this.#env.WHATSAPP_NUMBER.replace(/\D/g, "") } : {}) });
        console.log("WhatsApp callback URL: " + link + "/hooks/whatsapp");
      }
      if (call) void keep("call", link, async () => {
        await this.#twilio(".json");
        return { url: "tel:" + this.#env.TWILIO_NUMBER!.replace(/[^+\d]/g, ""), hook: link + "/hooks/call/" + this.#secret };
      });
      if (sms) void keep("sms", link, async () => {
        for (const old of await this.#sms("webhooks")) if (String(old.url).includes("/hooks/sms/")) await this.#sms("webhooks/" + encodeURIComponent(old.id), undefined, "DELETE");
        this.#smsHook = (await this.#sms("webhooks", { url: link + "/hooks/sms/" + this.#secret, event: "sms:received" })).id;
        return this.#env.SMS_NUMBER ? { url: "sms:" + this.#env.SMS_NUMBER.replace(/[^+\d]/g, "") + (this.#env.SMS_KEYWORD?.trim().toLowerCase() === "all" ? "" : "?body=" + encodeURIComponent((this.#env.SMS_KEYWORD?.trim() || "FLOOD") + " ")) } : {};
      });
    };
    if (this.#env.PUBLIC_HOOK_URL) return ready(this.#env.PUBLIC_HOOK_URL.trim().replace(/\/$/, ""));
    this.#tunnel = openLink(port, { ready: (url) => void ready(url), down });
  }
}
