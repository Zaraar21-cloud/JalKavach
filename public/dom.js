// Small DOM helpers. Text always goes in as text, never as markup.
const SVG = "http://www.w3.org/2000/svg";

export function s(tag, attrs = {}, ...kids) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) node.setAttribute(k, v);
  node.append(...kids.filter((k) => k != null && k !== false));
  return node;
}
export function icon(name, size = 22) {
  const svg = s("svg", { class: "i i-" + name, width: size, height: size, viewBox: "0 0 256 256", fill: "currentColor", "aria-hidden": "true" });
  svg.append(s("use", { href: "/icons.svg#" + name }));
  return svg;
}
export function model(name, size = 48) {
  return s("svg", { class: "model model-" + name, width: size, height: size, viewBox: "0 0 100 100", "aria-hidden": true },
    s("use", { href: "/rescue.svg#" + name }));
}
export function h(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "class") node.className = v;
    else if (k === "value") node.value = v;
    else if (k === "style") for (const [p, x] of Object.entries(v)) node.style.setProperty(p, x);
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...kids.flat(3).filter((k) => k != null && k !== false && k !== ""));
  return node;
}
export const clock = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");

/** Rebuilds a region only when its data changed, so typing, focus and scroll survive every poll. */
export function mount(box, signature, build) {
  if (box._signature === signature) return false;
  const active = box.contains(document.activeElement) ? document.activeElement : null;
  const key = active?.dataset.k;
  const caret = active && "selectionStart" in active ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = box.scrollTop;
  box._signature = signature;
  box.replaceChildren(...[build()].flat(3).filter(Boolean));
  box.scrollTop = scroll;
  const next = key && box.querySelector(`[data-k="${CSS.escape(key)}"]`);
  if (next) {
    next.focus({ preventScroll: true });
    if (caret && caret[0] != null) try { next.setSelectionRange(...caret); } catch { /* not a text field */ }
  }
  return true;
}

// A person standing in water at the real depth: dry, ankle, knee, waist, chest, roof.
const SURFACE = [66, 57, 47, 33.5, 22.5, 6];
let figures = 0;
export function depthFigure(level, size = 44) {
  const id = "depth" + ++figures;
  const water = s("g", { class: "depth-water" },
    s("path", { d: "M-12 0q6-3.600 12 0t12 0 12 0 12 0 12 0 12 0 12 0V80H-12Z", class: "depth-fill" }),
    s("path", { d: "M-12 0q6-3.600 12 0t12 0 12 0 12 0 12 0 12 0 12 0", class: "depth-line" }));
  const svg = s("svg", { class: "depth", width: size, height: size, viewBox: "0 0 64 64", "aria-hidden": "true" },
    s("clipPath", { id }, s("rect", { width: 64, height: 64, rx: 15 })),
    s("g", { "clip-path": `url(#${id})` },
      s("rect", { width: 64, height: 64, class: "depth-sky" }),
      s("g", { class: "depth-body" },
        s("circle", { cx: 32, cy: 13.5, r: 6.6 }),
        s("path", { d: "M24.300 22.500h15.400a4.600 4.600 0 0 1 4.600 4.600v13.200a2.700 2.700 0 0 1-5.400 0V30.500h-.9V58a3.200 3.200 0 0 1-6.400.3V43h-1.200v15.300a3.200 3.200 0 0 1-6.400-.3V30.500h-.9v9.800a2.700 2.700 0 0 1-5.400 0V27.100a4.600 4.600 0 0 1 4.600-4.600Z" })),
      water),
    s("text", { class: "depth-unknown", x: 47, y: 24, "text-anchor": "middle" }, "?"));
  svg.setDepth = (n) => {
    svg.classList.toggle("is-unknown", n == null);
    water.style.transform = `translateY(${SURFACE[n ?? 0]}px)`;
  };
  svg.setDepth(level);
  return svg;
}
