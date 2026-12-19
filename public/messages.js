// Reports that arrive from outside the app: Telegram, WhatsApp, SMS and Bluesky.
import { h, icon } from "./dom.js";

export const VIA = { telegram: ["Telegram", "telegram"], whatsapp: ["WhatsApp", "whatsapp"], sms: ["SMS", "sms"], bluesky: ["Bluesky", "bluesky"], voice: ["Spoken", "microphone"], call: ["Phone call", "call"] };
const KIND = { voice: ["microphone", "Voice note"], photo: ["image", "Photo"], pin: ["pin", "Location"] };
const STATE = { reading: ["Gemini is reading", "reading"], map: ["On the map", "good"], where: ["Needs a place", "ask"], check: ["Needs a person", "ask"], other: ["Set aside", "quiet"] };
const LINK = { on: "Connected", wait: "Connecting", down: "Not working", off: "Not set up" };
const div = (cls, ...kids) => h("div", { class: cls }, ...kids);
const button = (text, symbol, fn, cls) => h("button", { type: "button", class: cls, onclick: fn }, icon(symbol, 18), text);
const LANG = { Telugu: "te", Hindi: "hi", Urdu: "ur" };

export const waiting = (list = []) => list.filter((m) => m.state === "where" || m.state === "check");
export const viaTag = (via) => h("span", { class: "via via-" + via }, icon(VIA[via][1], 15), VIA[via][0]);

export function messagesPage({ list, links, only, setOnly, place, hide, openCase, connect, age }) {
  const todo = waiting(list), shown = only ? todo : list, on = links?.filter((l) => l.state === "on") ?? [];
  return [
    div("queue-head", h("h1", {}, "Messages"), button("Connect", "add", connect, "soft")),
    links && div("linkline", links.map((l) => h("button", { type: "button", class: "link-" + (l.state === "on" && l.note ? "wait" : l.state), title: VIA[l.via][0] + ": " + (l.note || LINK[l.state]), "aria-label": VIA[l.via][0] + ", " + (l.note || LINK[l.state]), onclick: connect }, icon(VIA[l.via][1], 22), h("i", {})))),
    ...on.filter((l) => l.note).map((l) => div("notice caution", icon("warning", 20), l.note + ".")),
    list.length > 0 && h("div", { class: "filters", role: "group", "aria-label": "Show messages" },
      [[false, "All", list.length], [true, "Needs you", todo.length]].map(([k, t, n]) => h("button", { type: "button", class: only === k ? "current" : "", "aria-pressed": String(only === k), onclick: () => setOnly(k) }, t + " ", h("span", {}, n)))),
    !shown.length && div("empty", icon("sms", 36), h("h2", {}, list.length ? "Nothing needs you" : "No messages yet"),
      h("p", {}, list.length ? "Every message has been handled." : on.length ? "Send one to " + on.map((l) => VIA[l.via][0]).join(" or ") + " to try it." : "Connect a channel to receive reports from outside the app.")),
    ...shown.map((m) => {
      const [state, tone] = STATE[m.state], kind = KIND[m.kind], foreign = m.english && m.language && !["English", "Not read"].includes(m.language);
      return h("article", { class: "message is-" + m.state },
        div("row", h("span", { class: "tags" }, viaTag(m.via), kind && h("span", { class: "kind" }, icon(kind[0], 15), kind[1])), h("small", {}, age(m.at))),
        m.text && h("p", { lang: foreign ? LANG[m.language] : null, class: "said" }, m.text),
        foreign && h("p", { class: "english" }, h("small", {}, "From " + m.language), m.english),
        div("row", h("span", { class: "state " + tone }, state), m.caseId && h("button", { type: "button", class: "link", onclick: () => openCase(m.caseId) }, "Open report", icon("next", 15))),
        (m.state === "where" || m.state === "check") && div("pair", button("Set aside", "close", () => hide(m), "secondary"), button("Place on map", "pin", () => place(m), "primary")));
    }),
  ];
}

async function ring(api, notify) {
  try {
    await api.request("call", {});
    document.getElementById("pair-devices")?.close();
    notify("Your phone will ring in a moment.");
  } catch (e) { notify(e.message); }
}

/** Scan a code to message the desk. Shown on the laptop so that anyone in the room can try it. */
export async function connectDialog(api, notify) {
  let links;
  try { links = await api.request("channels"); } catch (e) { return notify(e.message); }
  if (!api.token || document.getElementById("pair-devices")) return;
  const codes = links.filter((l) => l.qr), rest = links.filter((l) => !l.qr), line = links.find((l) => l.hook), text = links.find((l) => l.via === "sms" && l.state === "on" && l.url);
  const copy = async () => {
    try { await navigator.clipboard.writeText(line.hook); notify("Copied. Paste it in Twilio under Inbound."); } catch { notify("Copying is blocked in this browser."); }
  };
  const box = h("dialog", { id: "pair-devices", "aria-labelledby": "pair-title" },
    div("row", h("h2", { id: "pair-title" }, "Send a message"), h("button", { type: "button", class: "link", "aria-label": "Close", onclick: () => box.close() }, icon("close"))),
    codes.length > 0 && h("p", {}, "Scan, then say where you are, how many people and how deep the water is."),
    codes.length > 0 && div("pair-grid" + (codes.length === 1 ? " single" : ""), codes.map((l) => h("section", {}, h("h3", {}, VIA[l.via][0]),
      h("img", { src: l.qr, alt: "QR code for " + VIA[l.via][0], width: 198, height: 198 }),
      h("a", { href: l.url, target: "_blank", rel: "noopener" }, l.url.replace(/^(https:\/\/|sms:|tel:)|\?.*$/g, "")), h("small", {}, l.via === "sms" && l.url.includes("body=") ? "Start with " + decodeURIComponent(l.url.split("body=")[1]).trim() : l.via === "call" ? "Verified phones only" : LINK[l.state])))),
    line && text && h("p", { class: "callback" }, icon("call", 20), h("span", {}, "Or text ", h("strong", {}, "CALL"), " to ", h("strong", {}, text.url.replace(/^sms:|\?.*$/g, "")), " and we ring you back. Free for the caller.")),
    line && div("pair", button("Call my phone", "call", () => ring(api, notify), "soft"), button("Copy call address", "copy", copy, "soft")),
    h("ul", { class: "linklist" }, rest.map((l) => h("li", {}, icon(VIA[l.via][1], 21), h("strong", {}, VIA[l.via][0]), h("small", {}, l.state === "on" ? LINK.on : l.note || LINK[l.state])))));
  document.body.append(box);
  box.addEventListener("close", () => box.remove());
  box.addEventListener("click", (e) => { if (e.target === box) box.close(); });
  box.showModal();
}
