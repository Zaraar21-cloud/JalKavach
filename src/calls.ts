// A phone call, one question at a time. Twilio writes down what the caller says and reads the next
// question aloud. Gemini reads each answer through the same inbox as a text message, so a report
// is already on the desk if the line drops. This works on Twilio's free trial, which does not
// allow live audio and ends a call after ten steps.
import { timingSafeEqual } from "node:crypto";
import express from "express";
import type { Intake, Need } from "./intake.ts";
import type { Lang } from "./replies.ts";

const VOICE: Record<Lang, [language: string, voice: string]> = { en: ["en-IN", "Google.en-IN-Chirp3-HD-Kore"], hi: ["hi-IN", "Google.hi-IN-Chirp3-HD-Kore"], te: ["te-IN", "Google.te-IN-Chirp3-HD-Kore"] };
const STEPS = 9, THINK_MS = 3600, KEEP_MS = 20 * 60_000;
type Line = Exclude<Need, null> | "what" | "silent" | "wait" | "unsure" | "bye" | "lost" | "person";
const lines: Record<Line, Record<Lang, string>> = {
  what: { en: "Tell me where you are, how many people need help, and how deep the water is.", hi: "बताइए आप कहाँ हैं, कितने लोगों को मदद चाहिए, और पानी कितना गहरा है।", te: "మీరు ఎక్కడ ఉన్నారు, ఎంత మందికి సహాయం కావాలి, నీరు ఎంత లోతుగా ఉంది, చెప్పండి." },
  place: { en: "Where are you? Say your area, and a landmark near you.", hi: "आप कहाँ हैं? अपना इलाका और पास की कोई पहचान वाली जगह बताइए।", te: "మీరు ఎక్కడ ఉన్నారు? మీ ప్రాంతం, దగ్గరలోని గుర్తు చెప్పండి." },
  people: { en: "How many people need help? Say the number, or press it on the keypad.", hi: "कितने लोगों को मदद चाहिए? संख्या बोलिए, या कीपैड पर दबाइए।", te: "ఎంత మందికి సహాయం కావాలి? సంఖ్య చెప్పండి, లేదా కీప్యాడ్‌పై నొక్కండి." },
  depth: { en: "How deep is the water? Say it, or press 1 for ankle, 2 for knee, 3 for waist, 4 for chest.", hi: "पानी कितना गहरा है? बोलिए, या दबाइए: टखने तक 1, घुटने तक 2, कमर तक 3, छाती तक 4।", te: "నీరు ఎంత లోతుగా ఉంది? చెప్పండి, లేదా నొక్కండి: చీలమండ 1, మోకాలు 2, నడుము 3, ఛాతీ 4." },
  landmark: { en: "Which street, building or landmark are you closest to?", hi: "आप किस गली, इमारत या पहचान वाली जगह के सबसे पास हैं?", te: "మీరు ఏ వీధి, భవనం, లేదా గుర్తుకు దగ్గరగా ఉన్నారు?" },
  again: { en: "This line is only for floods. Is anyone in danger from water? Tell me where.", hi: "यह लाइन केवल बाढ़ के लिए है। क्या किसी को पानी से खतरा है? बताइए कहाँ।", te: "ఈ లైన్ వరదల కోసం మాత్రమే. నీటి వల్ల ఎవరికైనా ప్రమాదం ఉందా? ఎక్కడో చెప్పండి." },
  silent: { en: "I did not hear you.", hi: "मुझे आपकी आवाज़ नहीं आई।", te: "మీ మాట వినపడలేదు." },
  wait: { en: "One moment.", hi: "एक पल रुकिए।", te: "ఒక్క క్షణం." },
  unsure: { en: "I did not find that place.", hi: "वह जगह नहीं मिली।", te: "ఆ స్థలం దొరకలేదు." },
  bye: { en: "The rescue desk has your report. A person will review it. Keep this phone on.", hi: "कंट्रोल रूम को आपकी रिपोर्ट मिल गई है। कोई इसे देखेगा। अपना फ़ोन चालू रखिए।", te: "కంట్రోల్ రూమ్‌కు మీ రిపోర్ట్ అందింది. ఒకరు దీన్ని చూస్తారు. మీ ఫోన్ ఆన్‌లో ఉంచండి." },
  lost: { en: "The rescue desk has your report, but not your location. A crew cannot come until the desk knows where you are. Keep this phone on.", hi: "कंट्रोल रूम को आपकी रिपोर्ट मिल गई है, लेकिन जगह पता नहीं है। जगह पता चलने तक टीम नहीं आ सकती। अपना फ़ोन चालू रखिए।", te: "కంట్రోల్ రూమ్‌కు మీ రిపోర్ట్ అందింది, కానీ మీరు ఎక్కడ ఉన్నారో తెలియదు. స్థలం తెలిసే వరకు బృందం రాలేదు. మీ ఫోన్ ఆన్‌లో ఉంచండి." },
  person: { en: "Someone at the desk will read what you said.", hi: "कंट्रोल रूम से कोई आपकी बात पढ़ेगा।", te: "కంట్రోల్ రూమ్‌లో ఒకరు మీరు చెప్పింది చదువుతారు." },
};
const last = {
  real: { en: "If life is in danger, call 1 1 2 now.", hi: "जान को खतरा हो तो अभी 1 1 2 पर कॉल कीजिए।", te: "ప్రాణాపాయం ఉంటే వెంటనే 1 1 2 కు కాల్ చేయండి." },
  demo: { en: "This is a simulation. No real boat will come. In a real emergency, call 1 1 2.", hi: "यह केवल अभ्यास है। कोई असली नाव नहीं आएगी। असली आपातकाल में 1 1 2 पर कॉल कीजिए।", te: "ఇది ప్రాక్టీస్ మాత్రమే. నిజమైన పడవ రాదు. నిజమైన అత్యవసరంలో 1 1 2 కు కాల్ చేయండి." },
};
const xml = (s: string) => s.replace(/[<>&"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const speak = (lang: Lang, ...text: string[]) => '<Say language="' + VOICE[lang][0] + '" voice="' + VOICE[lang][1] + '">' + xml(text.join(" ")) + "</Say>";
const reply = (...parts: string[]) => '<?xml version="1.0" encoding="UTF-8"?><Response>' + parts.join("") + "</Response>";

// Twilio returned no speech at all with a fixed pause length, and heard the same caller with an
// automatic one. The first choice did best on a real call. After a silence the other one listens.
const EARS: Record<Lang, [string, string]> = { en: [' speechModel="deepgram_nova-3"', ""], hi: ["", ""], te: ["", ""] };
const DEPTHS = ["", "ankle deep", "knee deep", "waist deep", "chest deep"];

// Every call is its own conversation. Neighbours share phones in a flood, so the number is not the person.
type Live = { who: string; lang: Lang | null; steps: number; quiet: number; ear: 0 | 1; words: boolean; asked: Partial<Record<Line, number>>; now: Line; thinking?: Promise<void>; until: number };
type Desk = Pick<Intake, "receive" | "needs" | "missed">;
export class Calls {
  #live = new Map<string, Live>();
  #intake: Desk;
  #demo: boolean;
  #wait: number;
  constructor(intake: Desk, demo: boolean, wait = THINK_MS) {
    this.#intake = intake;
    this.#demo = demo;
    this.#wait = wait;
  }

  /** `next` is the address for the following step. `b` is what Twilio posted. */
  async step(b: Record<string, unknown>, next: string): Promise<string> {
    const sid = String(b.CallSid ?? ""), now = Date.now();
    if (!/^CA[0-9a-f]{32}$/i.test(sid)) return reply("<Hangup/>");
    for (const [k, c] of this.#live) if (c.until < now) this.#live.delete(k);
    let c = this.#live.get(sid);
    if (!c) {
      if (this.#live.size >= 20) return reply(speak("en", last.real.en), "<Hangup/>");
      c = { who: String((/^outbound/.test(String(b.Direction)) ? b.To : b.From) ?? sid), lang: null, steps: 0, quiet: 0, ear: 0, words: false, asked: {}, now: "what", until: now + KEEP_MS };
      this.#live.set(sid, c);
      return reply('<Gather input="dtmf" numDigits="1" timeout="5" actionOnEmptyResult="true" method="POST" action="' + xml(next) + '">' +
        speak("en", "This is the automated JalKavach flood line. For English, press 1.") + speak("hi", "हिन्दी के लिए 2 दबाइए।") + speak("te", "తెలుగు కోసం 3 నొక్కండి.") + "</Gather>");
    }
    c.steps++;
    if (!c.lang) {
      c.lang = ({ 2: "hi", 3: "te" } as Record<string, Lang>)[String(b.Digits)] ?? "en";
      return this.#ask(c, "what", next);
    }
    const pressed = String(b.Digits ?? "").replace(/\D/g, "").slice(0, 3), key = !pressed ? "" : c.now === "people" ? Number(pressed) + " people" : c.now === "depth" ? (DEPTHS[Number(pressed)] ?? "") : "";
    const heard = key || String(b.SpeechResult ?? "").trim().slice(0, 1000);
    // What was said is never logged, only whether anything arrived.
    if (!c.thinking) console.log("Call, step " + c.steps + " (" + c.now + "): " + (key ? "keypad" : heard ? heard.split(/\s+/).length + " words, confidence " + Number(b.Confidence ?? 0).toFixed(2) : "nothing heard"));
    if (!c.thinking) {
      if (!heard) {
        c.ear = c.ear ? 0 : 1;
        return ++c.quiet > 2 ? this.#end(sid, c) : this.#ask(c, c.now, next, "silent");
      }
      c.quiet = 0;
      c.words = true;
      const answer = c.now === "what" || c.now === "again" ? heard : "(Asked: " + lines[c.now].en + ") " + heard;
      c.thinking = this.#intake.receive({ via: "call", id: sid + ":" + c.steps, from: sid, to: c.who, text: answer });
    }
    const done = await Promise.race([c.thinking.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), this.#wait).unref())]);
    // Every return trip uses up one of the ten steps, so wait on the line rather than come straight back.
    if (!done && c.steps < STEPS) return reply(speak(c.lang, lines.wait[c.lang]), '<Pause length="3"/>', '<Redirect method="POST">' + xml(next) + "</Redirect>");
    c.thinking = undefined;
    // Each question is asked at most twice, the small ones once. Whatever is still open, the desk sees.
    const asked = c.asked, need = this.#intake.needs("call", sid).find((n) => (asked[n] ?? 0) < (n === "depth" || n === "landmark" || n === "again" ? 1 : 2));
    if (!need || c.steps >= STEPS) return this.#end(sid, c);
    return this.#ask(c, need, next, need === "place" && asked.place ? "unsure" : undefined);
  }
  #ask(c: Live, line: Line, next: string, before?: Line): string {
    const lang = c.lang!;
    c.now = line;
    c.asked[line] = (c.asked[line] ?? 0) + 1;
    const keypad = line === "people" ? 'input="dtmf speech" finishOnKey="#"' : line === "depth" ? 'input="dtmf speech" numDigits="1"' : 'input="speech"';
    return reply("<Gather " + keypad + ' speechTimeout="auto" timeout="7" actionOnEmptyResult="true" language="' + VOICE[lang][0] + '"' + EARS[lang][c.ear] + ' method="POST" action="' + xml(next) + '">' +
      speak(lang, ...(before ? [lines[before][lang]] : []), lines[line][lang]) + "</Gather>");
  }
  #end(sid: string, c: Live): string {
    this.#live.delete(sid);
    if (!c.words) this.#intake.missed("call", sid, sid);
    const lang = c.lang!, left = c.words ? this.#intake.needs("call", sid) : ["again"];
    return reply(speak(lang, lines[left.includes("again") ? "person" : left.includes("place") ? "lost" : "bye"][lang], last[this.#demo ? "demo" : "real"][lang]), "<Hangup/>");
  }
}

/** The routes Twilio calls. The long random part of the address is what lets a request in. */
export function callRoutes(calls: Calls, secret: string, link: () => string) {
  const router = express.Router();
  router.post("/hooks/call/:secret", express.urlencoded({ extended: false, limit: "32kb" }), async (req, res) => {
    const given = Buffer.from(String(req.params.secret)), right = Buffer.from(secret);
    if (given.length !== right.length || !timingSafeEqual(given, right)) return void res.sendStatus(404);
    res.type("text/xml").send(await calls.step(req.body ?? {}, link() + "/hooks/call/" + secret));
  });
  return router;
}
