import { h, icon } from "./dom.js";

const colors = ["#ffcf45", "#ff9326", "#f85729", "#bb1843"];
const labels = { count: ["1", "2", "3–4", "5+"], depth: ["Ankle", "Knee", "Waist", "Chest+"] };
const rank = (c, mode) =>
  mode === "depth" ? c.level : c.count >= 5 ? 4 : c.count >= 3 ? 3 : c.count === 2 ? 2 : 1;

// Each category is its own contour. A chest-deep area therefore shows ankle, knee and waist
// bands around it, and two shallow reports side by side can never look like a deep one.
const SCALE = 0.4; // the surface is soft, so it is drawn small and stretched
const stamp = (() => {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d"),
    fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [at, a] of [[0, 1], [0.35, 0.72], [0.7, 0.24], [1, 0]]) fade.addColorStop(at, "rgba(0,0,0," + a + ")");
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  return c;
})();
const rgb = colors.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
const layer = document.createElement("canvas");

export function shade(surface, cells, mode, shapeOf, project, zoom, width, height) {
  const w = Math.max(1, Math.round(width * SCALE)),
    h = Math.max(1, Math.round(height * SCALE));
  if (surface.width !== w || surface.height !== h) {
    surface.width = layer.width = w;
    surface.height = layer.height = h;
  }
  const out = surface.getContext("2d"),
    ctx = layer.getContext("2d", { willReadFrequently: true });
  out.clearRect(0, 0, w, h);
  if (mode === "off" || !cells.length) return;
  const metre = (512 * 2 ** zoom) / (40075017 * Math.cos((cells[0].lat * Math.PI) / 180));
  const reach = Math.max(24, 215 * metre) * SCALE,
    margin = 420 * metre;
  const shown = cells
    .map((c) => ({ n: rank(c, mode), at: project(c), c }))
    .filter(({ n, at }) => n && at.x > -margin && at.x < width + margin && at.y > -margin && at.y < height + margin)
    .map((x) => ({ ...x, shape: metre * 400 < 22 ? [{ ...x.at, w: 1 }] : shapeOf(x.c).map((p) => ({ ...project(p), w: p.w })) }));
  for (let level = 1; level <= 4; level++) {
    const group = shown.filter((x) => x.n >= level);
    if (!group.length) break;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, w, h);
    for (const { n, shape } of group) {
      const size = reach * (0.72 + 0.16 * (n - level));
      for (const p of shape) {
        if (level < n || p.w > 0.12 + 0.1 * (level - 1)) {
          ctx.globalAlpha = Math.min(1, p.w * 0.62);
          ctx.drawImage(stamp, p.x * SCALE - size, p.y * SCALE - size, size * 2, size * 2);
        }
      }
    }
    ctx.globalAlpha = 1;
    const image = ctx.getImageData(0, 0, w, h),
      d = image.data,
      [r, g, b] = rgb[level - 1];
    for (let i = 3; i < d.length; i += 4) {
      const a = d[i];
      if (!a) continue;
      d[i - 3] = r;
      d[i - 2] = g;
      d[i - 1] = b;
      d[i] = Math.max(0, Math.min(1, (a - 42) / 60)) * 168;
    }
    ctx.putImageData(image, 0, 0);
    out.drawImage(layer, 0, 0);
  }
}

export function floodControls(api, map, notify, past) {
  const area = document.getElementById("area-info");
  const menu = h("details", { class: "layers-menu" });
  const summary = h("summary", {}, icon("heat", 21), "Flood map", icon("down", 16));
  const body = h("div", { class: "layers-body" });
  menu.append(summary, body);
  document.getElementById("layers").append(menu);
  let mode = "depth",
    snapshot = null,
    error = false,
    sequence = 0,
    signature = "";
  function change(value) {
    mode = value;
    menu.open = false;
    summary.focus({ preventScroll: true });
    render();
  }
  function render() {
    const cells = (snapshot?.cells || [])
      .filter((c) => rank(c, mode) > 0)
      .sort((a, b) => rank(a, mode) - rank(b, mode));
    const visible = mode !== "off";
    const next = JSON.stringify([cells, mode, error, !!snapshot, past.on(), snapshot?.demo]);
    if (next === signature) return;
    signature = next;
    map.heat(cells, mode);
    summary.classList.toggle("layer-on", visible);
    body.replaceChildren(
      ...[
        h("strong", {}, "Open reports · last 6 hours"),
        ...[
          ["depth", "Water depth"],
          ["count", "Number of reports"],
          ["off", "Hide heatmap"],
        ].map(([value, label]) =>
          h(
            "button",
            { type: "button", "aria-pressed": String(value === mode), onclick: () => change(value) },
            label,
            value === mode && icon("check", 18),
          ),
        ),
        h(
          "small",
          {},
          mode === "depth"
            ? "Highest reported depth in each area. Reports without a depth are excluded."
            : "Each browser counts once per area. A busy area may have many reports at the same depth.",
        ),
        h("small", {}, "Areas are approximate. No shading does not mean an area is safe."),
        past.count()
          ? h(
              "button",
              {
                type: "button",
                "aria-pressed": String(past.on()),
                onclick: () => {
                  past.toggle();
                  render();
                },
              },
              "Past floods, 2020 to 2025",
              past.on() && icon("check", 18),
            )
          : null,
        cells.length && visible
          ? h(
              "button",
              {
                type: "button",
                class: "see-areas",
                onclick: () => {
                  menu.open = false;
                  map.fit(cells);
                },
              },
              icon("center", 17),
              "Show reported areas",
            )
          : null,
      ].filter(Boolean),
    );
    const text = error
      ? snapshot
        ? "Last update unavailable · older reports shown"
        : "Flood reports unavailable"
      : !snapshot
        ? "Loading flood reports…"
        : !cells.length
          ? mode === "depth"
            ? "No depths reported in 6h"
            : "No open reports in 6h"
          : null;
    area.replaceChildren();
    if (snapshot?.demo) area.append(h("span", { class: "demo-flag" }, icon("info", 15), "Includes demo reports"));
    if (!visible) return;
    const key = h("button", {
      type: "button",
      class: "heat-key",
      "aria-label": "Heatmap legend and options",
      onclick: () => {
        menu.open = true;
        summary.focus({ preventScroll: true });
      },
    });
    if (text) key.append(icon("info", 16), text);
    else
      key.append(
        h("strong", {}, mode === "depth" ? "Depth · 6h" : "Reports · 6h"),
        ...labels[mode].map((label, i) => h("span", {}, h("i", { style: { background: colors[i] } }), label)),
      );
    area.append(key);
  }
  const refresh = async () => {
    const n = ++sequence;
    try {
      const result = await api.request("flood-map");
      if (n !== sequence) return;
      snapshot = result;
      error = false;
    } catch {
      if (n !== sequence) return;
      if (!error && snapshot) notify("Map updates paused. Showing the last available reports.");
      error = true;
    }
    render();
  };
  document.addEventListener("click", (e) => {
    if (!menu.contains(e.target) && !area.contains(e.target)) menu.open = false;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menu.open) {
      menu.open = false;
      summary.focus();
    }
  });
  render();
  void refresh();
  setInterval(() => {
    if (!document.hidden) void refresh();
  }, 10000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refresh();
  });
  return Object.assign(refresh, { render });
}
