---
name: JalKavach console
colors:
  mist: "#e9eff4"
  ink: "#0e2240"
  ink-soft: "#43567a"
  orange: "#ff5a1f"
  orange-edge: "#d2410b"
  river: "#3ba0ea"
  sky: "#d9edfc"
  white: "#ffffff"
typography:
  family: Archivo, with Anek Telugu and Anek Devanagari for Indian scripts
  display: weight 810 to 850, width 106 to 116, tracking -0.03em
  body: 16px, weight 500, line height 1.38
rounded: { control: 16px, primary: 20px, sheet: 28px }
---

# Design

**Idea.** The flooded city is the screen. The look comes from rescue equipment: white boats, navy rope, orange life rings.

## Colour has a job

- **Orange** means someone needs help, or a button that sends it. Never decoration.
- **Navy** means handled, closed or official: covered parts of a ring, closed roads, sent crew, text.
- **Blue** is water only, plus the pale selected state.
- Severity always has a second signal: ring size, number, icon or word.

## Map

- Layers, bottom to top: land, parks, water, flood depth, need heat, river, streets, closed roads, routes, markers.
- Heat spreads along real streets within 620 m of a case. Strength follows urgency and fades for weak evidence or covered cases.
- Flood width follows each zone gauge. A lost gauge keeps its last level.
- Closed roads come from gauges at waist or higher and are display only.
- `public/geo` is built by `scripts/build-map.ts` from OpenStreetMap. No outside tiles.

## Signature pieces

- **Life ring.** Orange is unmet need. It turns navy as seats arrive. A dashed grey ring with a question mark is not verified.
- **Depth figure.** A person standing in water at the real level. Grey with a question mark when the gauge is lost.
- **Sending help.** The boat crosses the map along its dotted line, then the ring closes.

## Layout

- One decision at a time in the dock. Reports, plan, crew and log open in one panel.
- Phone: sheet from the bottom, five tabs. Sideways phone: decision on the right. 900px and up: side panel and tab rail.
- The dock lays itself out with container queries, so it works at any width.

## Motion

Curve `cubic-bezier(0.22, 1, 0.36, 1)`, 150 to 500 ms. Only state changes move. Critical open cases pulse. Reduced motion turns all of it off.

## Words

Short verbs. Buttons say what happens: Send Boat 1, Ask them, Close case. If an icon or number says it, leave the words out.
