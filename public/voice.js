// Talk instead of typing. Gemini asks the questions and the report fills in on screen while you speak.
import { h, icon, s } from "./dom.js";

const WORDS = {
  en: { name: "English", hello: "Speak in English", connecting: "Connecting", listening: "Listening", speaking: "Speaking", muted: "Microphone off", place: "Place", people: "People", depth: "Water", ankle: "Ankle", knee: "Knee", waist: "Waist", chest: "Chest", send: "Send report", sent: "The desk has your report", track: "Follow my report", end: "End call", mute: "Mute", unmute: "Unmute", over: "Call ended", resume: "Talk again" },
  hi: { name: "हिन्दी", hello: "हिन्दी में बोलें", connecting: "जुड़ रहा है", listening: "सुन रहे हैं", speaking: "बोल रहे हैं", muted: "माइक बंद है", place: "जगह", people: "लोग", depth: "पानी", ankle: "टखने तक", knee: "घुटने तक", waist: "कमर तक", chest: "छाती तक", send: "रिपोर्ट भेजें", sent: "आपकी रिपोर्ट मिल गई", track: "मेरी रिपोर्ट देखें", end: "कॉल खत्म करें", mute: "माइक बंद", unmute: "माइक चालू", over: "कॉल खत्म", resume: "फिर बात करें" },
  te: { name: "తెలుగు", hello: "తెలుగులో మాట్లాడండి", connecting: "కలుపుతోంది", listening: "వింటున్నాం", speaking: "మాట్లాడుతోంది", muted: "మైక్ ఆఫ్", place: "స్థలం", people: "మంది", depth: "నీరు", ankle: "చీలమండ", knee: "మోకాలు", waist: "నడుము", chest: "ఛాతీ", send: "రిపోర్ట్ పంపండి", sent: "మీ రిపోర్ట్ అందింది", track: "నా రిపోర్ట్ చూడండి", end: "కాల్ ముగించండి", mute: "మైక్ ఆఫ్", unmute: "మైక్ ఆన్", over: "కాల్ ముగిసింది", resume: "మళ్లీ మాట్లాడండి" },
};
const LIMIT = 5 * 60_000;
const div = (cls, ...kids) => h("div", { class: cls }, ...kids);
const button = (text, symbol, fn, cls) => h("button", { type: "button", class: cls, onclick: fn }, symbol && icon(symbol, 20), text);
const base64 = (buffer) => { let t = ""; for (const b of new Uint8Array(buffer)) t += String.fromCharCode(b); return btoa(t); };

/** Water that rises and moves with whoever is speaking. */
function tide() {
  const wave = (cls, y) => s("path", { class: cls, d: "M-200 " + y + "q25-14 50 0t50 0 50 0 50 0 50 0 50 0 50 0 50 0V260H-200Z" });
  const back = wave("tide-back", 0), front = wave("tide-front", 6);
  const svg = s("svg", { class: "tide", viewBox: "0 0 200 200", "aria-hidden": "true" },
    s("clipPath", { id: "tide-cut" }, s("circle", { cx: 100, cy: 100, r: 96 })),
    s("circle", { cx: 100, cy: 100, r: 96, class: "tide-sky" }), s("g", { "clip-path": "url(#tide-cut)" }, back, front), s("circle", { cx: 100, cy: 100, r: 96, class: "tide-rim" }));
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let level = 0;
  svg.draw = (loud, time) => {
    level += (loud - level) * 0.14;
    const y = 140 - Math.min(1, level) * 92;
    back.style.transform = "translate(" + (still ? 0 : (time / 34) % 100) + "px," + (y - 6) + "px)";
    front.style.transform = "translate(" + (still ? 0 : 100 - ((time / 22) % 100)) + "px," + y + "px)";
  };
  svg.draw(0, 0);
  return svg;
}

class Call {
  constructor(events) {
    this.on = events;
    this.sources = new Set();
    this.mic = this.out = 0; // how loud each side is now
    this.next = 0;
    this.muted = false;
  }
  async open(stream, audio, pass) {
    Object.assign(this, { stream, audio });
    await audio.audioWorklet.addModule("/voice-mic.js");
    const input = audio.createMediaStreamSource(stream), node = new AudioWorkletNode(audio, "mic", { numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
    const quiet = audio.createGain();
    quiet.gain.value = 0; // keeps the microphone running without playing it back
    input.connect(node).connect(quiet).connect(audio.destination);
    this.meter = audio.createAnalyser();
    this.meter.fftSize = 512;
    this.meter.connect(audio.destination);
    node.port.onmessage = ({ data }) => {
      if (this.ended) return;
      const pcm = new Int16Array(data);
      let sum = 0;
      for (const x of pcm) sum += x * x;
      this.mic = this.muted ? 0 : Math.min(1, Math.sqrt(sum / pcm.length) / 4200);
      if (this.ready) this.send({ realtimeInput: { audio: { data: base64(this.muted ? new ArrayBuffer(data.byteLength) : data), mimeType: "audio/pcm;rate=16000" } } });
    };
    const ws = (this.ws = new WebSocket(pass.url));
    ws.onopen = () => this.send({ setup: { model: pass.model } });
    ws.onmessage = async (e) => this.read(JSON.parse(typeof e.data === "string" ? e.data : await e.data.text()));
    ws.onclose = () => this.close(!this.ready);
    this.timer = setTimeout(() => this.close(), LIMIT);
  }
  send(m) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
  }
  async read(m) {
    if (this.ended) return;
    if (m.setupComplete) {
      this.ready = true;
      this.on.ready();
      this.send({ realtimeInput: { text: "(The caller just connected. In one short sentence, say you are the automated JalKavach flood line and ask: Should I use your location or a different location? Wait for their choice.)" } });
    }
    const c = m.serverContent;
    if (c?.interrupted) this.hush();
    for (const part of c?.modelTurn?.parts ?? []) if (part.inlineData) this.play(part.inlineData.data);
    if (c?.inputTranscription?.text) this.on.said("you", c.inputTranscription.text);
    if (c?.outputTranscription?.text) this.on.said("desk", c.outputTranscription.text);
    if (c?.turnComplete) this.on.said("", "");
    if (m.toolCall) {
      const functionResponses = [];
      for (const f of m.toolCall.functionCalls) functionResponses.push({ id: f.id, name: f.name, response: await this.on.tool(f.name, f.args ?? {}) });
      this.send({ toolResponse: { functionResponses } });
    }
  }
  play(data) {
    const raw = atob(data), n = raw.length >> 1, buffer = this.audio.createBuffer(1, n, 24000), to = buffer.getChannelData(0);
    for (let i = 0; i < n; i++) to[i] = (((raw.charCodeAt(2 * i + 1) << 8) | raw.charCodeAt(2 * i)) << 16 >> 16) / 32768;
    const source = this.audio.createBufferSource();
    source.buffer = buffer;
    source.connect(this.meter);
    this.next = Math.max(this.next, this.audio.currentTime + 0.06);
    source.start(this.next);
    this.next += buffer.duration;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
  }
  /** The caller started talking, so the voice stops at once. */
  hush() {
    for (const x of this.sources) x.stop();
    this.sources.clear();
    this.next = 0;
  }
  get speaking() {
    return !!this.audio && this.next > this.audio.currentTime;
  }
  get loud() {
    if (!this.speaking) return this.mic;
    const wave = new Uint8Array(this.meter.fftSize);
    this.meter.getByteTimeDomainData(wave);
    let sum = 0;
    for (const x of wave) sum += (x - 128) ** 2;
    return Math.min(1, Math.sqrt(sum / wave.length) / 26);
  }
  /** Lets the goodbye finish before hanging up. */
  finish() {
    const left = this.audio ? Math.max(0, this.next - this.audio.currentTime) * 1000 : 0;
    setTimeout(() => (this.speaking ? this.finish() : this.close()), left + 900);
  }
  close(failed = false) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.timer);
    this.hush();
    this.ws?.close();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.audio?.close();
    this.on.over(failed);
  }
}

/**
 * `where()` gives the phone's position or null. `done(id)` runs when the caller wants to follow the report.
 * `form(facts)` opens the written form with whatever was collected.
 */
export function talk(api, { where, city, done, form, notify, demo }) {
  if (document.getElementById("voice")) return;
  let call = null, frame = 0, facts = {}, spot = null, reference = "", lines = [], language = "en", near = null, starting = false;
  const box = h("dialog", { id: "voice", "aria-labelledby": "voice-title" });
  const close = () => h("button", { type: "button", class: "link voice-close", "aria-label": "Close", onclick: () => box.close() }, icon("close", 22));
  const t = () => WORDS[language];
  const placed = () => voiceLocation(facts, where(), near, spot);
  const customPending = () => facts.somewhere_else === true && !spot;
  const missing = () => [facts.somewhere_else === undefined ? "current or different location" : !placed() && !customPending() && (facts.place ? "place (" + facts.place + " was not found, ask for a bigger area or another landmark)" : "place"), !(facts.people > 0) && (customPending() || facts.danger !== "standard") && "people", !facts.depth && "depth"].filter(Boolean);

  function choose() {
    box.replaceChildren(close(), div("voice-art", tide()),
      h("h2", { id: "voice-title" }, "Tell us what is happening"),
      div("voice-languages", ...Object.entries(WORDS).map(([k, w]) => h("button", { type: "button", lang: k, onclick: () => begin(k) }, icon("microphone", 22), w.hello))),
      h("small", {}, (demo ? "Practice only. " : "") + "Google Gemini listens and answers. In danger, call ", h("a", { href: "tel:112" }, "112"), "."));
  }
  async function begin(k, again = false) {
    if (starting) return;
    starting = true;
    language = k;
    let stream, audio;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Error("Voice needs the secure link (https). Use the form here.");
      // Both must start inside the tap, or phones keep them silent.
      audio = new AudioContext();
      void audio.resume();
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        .catch(() => { throw Error("Allow the microphone to talk, or use the form."); });
      screen();
      const point = where(), pass = await api.request("voice", { language, ...(point ? { point } : {}), ...(again ? { retry: true } : {}) });
      near = pass.near;
      if (!box.open) throw Error("");
      call = new Call({ ready: show, said, tool, over: (failed) => {
        cancelAnimationFrame(frame);
        if (!box.open) return;
        if (failed && !again) return void begin(k, true);
        if (failed) notify("The voice line did not answer. Use the form.");
        finished();
      } });
      const mine = call;
      starting = false;
      await mine.open(stream, audio, pass);
      draw();
    } catch (error) {
      stream?.getTracks().forEach((x) => x.stop());
      void audio?.close();
      if (box.open) choose();
      if (error.message) notify(error.message);
    } finally {
      starting = false;
    }
  }
  const art = tide(), state = h("strong", { role: "status" }), captions = div("captions"), list = div("facts"), actions = div("voice-actions");
  captions.setAttribute("aria-live", "polite");
  function screen() {
    lines = [];
    box.replaceChildren(close(), div("voice-art", art), h("h2", { id: "voice-title" }, state), captions, list, actions);
    show();
  }
  function draw(time = 0) {
    if (!call || call.ended) return;
    art.draw(call.ready ? call.loud : 0.12, time);
    const now = !call.ready ? t().connecting : call.muted && !call.speaking ? t().muted : call.speaking ? t().speaking : t().listening;
    if (state.textContent !== now) state.textContent = now;
    box.classList.toggle("desk-speaks", call.speaking);
    frame = requestAnimationFrame(draw);
  }
  function said(who, text) {
    const last = lines.at(-1);
    if (!who) { if (last) last.full = true; return; }
    if (last?.who === who && !last.full) last.text += text;
    else lines = [...lines, { who, text }].slice(-3);
    captions.replaceChildren(...lines.map((l) => h("p", { class: l.who }, l.text.trim())));
  }
  function show() {
    const at = placed(), fact = (symbol, label, value) => div("fact" + (value ? " known" : ""), icon(value ? "check" : symbol, 17), h("small", {}, label), h("strong", {}, value || "…"));
    list.replaceChildren(fact("pin", t().place, customPending() ? "Custom location" : at?.name), fact("people", t().people, facts.people > 0 ? String(facts.people) : ""), fact("water", t().depth, facts.depth ? t()[facts.depth] : ""));
    const live = call && !call.ended;
    actions.replaceChildren(...[
      reference ? live && div("voice-sent", icon("check", 22), t().sent) : (at || !live) && (facts.what || facts.people) && button(t().send, "send", () => void send(!live).then((r) => r.sent ? (call?.ended ? finished() : call?.send({ realtimeInput: { text: "(The caller pressed Send. The report was sent. Tell them what happens next.)" } })) : notify(r.reason)), "primary"),
      live && div("pair", button(call.muted ? t().unmute : t().mute, "microphone", () => { call.muted = !call.muted; show(); }, "secondary" + (call.muted ? " on" : "")), button(t().end, "call", () => call.close(), "hangup")),
    ].filter(Boolean));
  }
  async function tool(name, args) {
    if (name === "save_details") {
      const { people, depth, place, area, somewhere_else, danger, what } = args;
      if (Number.isInteger(people) && people > 0 && people < 1000) facts.people = people;
      if (["ankle", "knee", "waist", "chest"].includes(depth)) facts.depth = depth;
      if (["critical", "urgent", "standard"].includes(danger)) facts.danger = danger;
      if (typeof what === "string" && what) facts.what = what.slice(0, 400);
      if (typeof somewhere_else === "boolean" && somewhere_else !== facts.somewhere_else) {
        facts.somewhere_else = somewhere_else;
        spot = null;
        delete facts.place;
        delete facts.area;
      }
      if (typeof place === "string" && place && !/^(custom|different|other|current|my|your)( location)?$/i.test(place.trim()) && (place !== facts.place || area !== facts.area)) {
        Object.assign(facts, { place: place.slice(0, 80), area });
        const found = await api.request("place", { place: place.slice(0, 200), ...(area ? { area: String(area).slice(0, 200) } : {}) }).catch(() => ({}));
        spot = found.point ? { ...found, approx: true } : null;
      }
      show();
      const need = missing();
      return { missing: need, custom_pending: customPending(), ready: !customPending() ? !need.some((x) => x !== "depth") : !need.length, already_sent: !!reference, place: placed()?.name ?? "" };
    }
    if (name === "send_report") return send(args.without_place === true);
    if (name === "end_call") { call.finish(); return { ok: true }; }
    return { error: "unknown" };
  }
  let sending = null;
  function send(lost = false) {
    return (sending ??= (async () => {
      if (reference) return { sent: true };
      const at = placed();
      if (customPending() && !facts.people) return { sent: false, reason: "Ask how many people need help." };
      if (!at && !lost && !customPending()) return { sent: false, reason: "The place is not known yet. Ask for it." };
      const rescue = facts.people > 0 || facts.danger !== "standard";
      const { lat, lng, accuracy } = at?.point ?? {};
      try {
        const { id } = await api.request("reports", { ...(at ? { point: { lat, lng, ...(accuracy ? { accuracy } : {}) } } : { city: city() }), place: at ? at.name.slice(0, 80) : customPending() ? facts.place || "Custom location" : "Location not given", details: (facts.what ?? "").slice(0, 480), priority: facts.danger ?? (rescue ? "urgent" : "standard"),
          depth: facts.depth ?? "unknown", people: facts.people > 0 ? facts.people : rescue ? 1 : 0, phone: "", via: "voice", ...(at?.approx ? { approx: true } : {}), ...(rescue && !(facts.people > 0) ? { atLeast: true } : {}) });
        reference = id;
        show();
        return { sent: true };
      } catch (error) {
        return { sent: false, reason: error.message };
      }
    })().finally(() => { sending = null; }));
  }
  function finished() {
    const any = facts.what || facts.people || facts.place;
    if (!reference && !any) return choose();
    box.classList.remove("desk-speaks");
    state.textContent = reference ? t().sent : t().over;
    show();
    actions.append(...[reference ? button(t().track, "next", () => box.close(), "primary") : button("Open the form", "list", () => { box.close(); form({ ...facts, place: placed()?.name ?? facts.place ?? "" }); }, "soft"),
      !reference && button(t().resume, "microphone", () => begin(language), "secondary")].filter(Boolean));
  }
  box.addEventListener("close", () => { cancelAnimationFrame(frame); call?.close(); box.remove(); if (reference) done(reference); });
  document.body.append(box);
  choose();
  box.showModal();
}

export function voiceLocation(facts, point, near, spot) {
  if (facts.somewhere_else === undefined) return null;
  if (facts.somewhere_else || !point) return spot;
  return { point, name: near || "Shared location" };
}
