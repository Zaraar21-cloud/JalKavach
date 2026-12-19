import { h, s, icon } from "./dom.js";
import { vessel } from "./vessel.js";

const cities = [
  ["hyderabad", "Hyderabad", "Telangana"],
  ["bengaluru", "Bengaluru", "Karnataka"],
  ["chennai", "Chennai", "Tamil Nadu"],
  ["mumbai", "Mumbai", "Maharashtra"],
  ["delhi", "New Delhi", "Delhi"],
  ["kolkata", "Kolkata", "West Bengal"],
];
const portrait = (id) => s("svg", { class: "portrait", viewBox: "0 0 120 100", "aria-hidden": true },
  s("use", { href: "/cities.svg#" + id }));
const line = (text) => h("p", {}, text);
const div = (cls, ...kids) => h("div", { class: cls }, ...kids);

export function cityDirectory(access, open) {
  const local = !!access.quickCode;
  return div("directory",
    div("city-art",
      div("city-intro", h("h1", {}, "Flood control room"),
        line("Coordinate rescues, track crews and guide residents to relief points.")),
      div("city-view", portrait("hyderabad"), vessel(65, 310))),
    div("city-list",
      h("h2", {}, "Choose your city"),
      line(local ? "Select a city to open its rescue desk." : "Open the control room on the host laptop."),
      div("city-rows", ...cities.map(([id, city, region], i) => {
        const ready = i === 0 && local;
        return h("button", { type: "button", class: "city-row", disabled: !ready,
            onclick: () => ready && open(id, access.quickCode) },
          portrait(id), div("city-name", h("strong", {}, city), h("small", {}, region)),
          ready ? div("enter-city", "Open", icon("next", 18)) : h("small", {}, icon("lock", 15), i ? "Coming soon" : "Laptop only"));
      }))));
}

export function crewEntry(boats, submit) {
  const crew = h("select", { name: "crew", required: true },
    h("option", { value: "", disabled: true, selected: true }, "Select a crew"),
    ...boats.map(b => h("option", { value: b.name, disabled: b.manual }, b.name + (b.manual ? " (operator connected)" : ""))));
  return div("crew-entry",
    div("crew-art", vessel(62, 228)),
    h("h1", {}, "Operator desk"),
    line("Select a boat to take control. Sign out to resume automatic operation."),
    h("form", { onsubmit: (event) => {
      event.preventDefault();
      if (crew.value) submit(crew.value);
    } }, h("label", {}, "Crew", crew),
    h("button", { type: "submit", class: "primary" }, icon("boat"), "Open operator desk")));
}

export async function pairDevices(api, notify) {
  let pair;
  try { pair = await api.request("pair"); } catch (e) { return notify(e.message); }
  if (!api.token || document.getElementById("pair-devices")) return;
  const close = h("button", { type: "button", class: "link", "aria-label": "Close", onclick: () => box.close() }, icon("close"));
  const card = (kind, label, route, hint) => {
    const url = pair.origin + route;
    return h("section", {}, h("h3", {}, label),
      h("img", { src: pair[kind], alt: "QR code for " + label, width: 198, height: 198 }),
      h("a", { href: url, target: "_blank", rel: "noopener" }, url),
      h("small", {}, hint));
  };
  const box = h("dialog", { id: "pair-devices", "aria-labelledby": "pair-title" },
    div("row", h("h2", { id: "pair-title" }, "Connect phones"), close),
    pair.origin ? [
      line(pair.origin.startsWith("https:") ? "Scan one code on each phone. Any network works." : "Join the laptop’s Wi-Fi or hotspot. Scan one code on each phone."),
      div("pair-grid",
        card("resident", "Resident", "/", "Set a pin, then request a rescue."),
        card("operator", "Operator", "/operator", "Select any available boat.")),
      h("small", {}, pair.origin.startsWith("https:") ? "Simulation. Use fictional details. Voice and location work on this link." : "Simulation. Use fictional details and a map pin. Voice and GPS need the secure link: start with npm run share. If a link won’t open, check that the network allows devices to reach each other."),
    ] : [line("No private network is available. Connect to Wi-Fi or a hotspot and restart the app."),
      line("Open / and /operator in separate tabs. Select any available boat.")]);
  document.body.append(box);
  box.addEventListener("close", () => box.remove());
  box.addEventListener("click", (e) => {
    const r = box.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) box.close();
  });
  box.showModal();
}
