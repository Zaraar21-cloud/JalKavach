// Orthographically project a small rigid inflatable rescue boat. Geometry is shared
// between the fleet markers and the larger illustration. Heading follows the route.
export function vessel(heading = 54, width = 108) {
  const c = document.createElement("canvas");
  c.width = Math.round(width * 2);
  c.height = Math.round(width * 1.54);
  c.setAttribute("aria-hidden", "true");
  const ctx = c.getContext("2d");
  ctx.translate(c.width / 2, c.height * 0.55);
  ctx.scale(c.width / 218, c.width / 218);
  const a = (heading * Math.PI) / 180,
    cos = Math.cos(a),
    sin = Math.sin(a);
  const project = ([x, y, z]) => [
    x * cos + y * sin,
    (x * sin - y * cos) * 0.61 - z * 0.793,
    (x * sin - y * cos) * 0.793 + z * 0.61,
  ];
  const shapes = [];
  function face(points, color, lift = 0) {
    const pts = points.map(project);
    shapes.push({ pts, color, d: pts.reduce((s, p) => s + p[2], 0) / pts.length + lift });
  }
  function box(x, y, z, w, l, h, colors) {
    let p = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([i, j]) => [x + (i * w) / 2, y + (j * l) / 2, z]);
    let q = p.map(([x, y]) => [x, y, z + h]);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      face([p[i], p[j], q[j], q[i]], colors[i % 2]);
    }
    face(q, colors[2], 0.4);
  }
  const white = ["#abc0c8", "#c6d7dd", "#faffff"],
    navy = ["#0a233b", "#193955", "#35516d"],
    black = ["#091825", "#0e2438", "#19324c"];
  const deck = ["#748f9c", "#869fab", "#b0c6cd"];
  for (let i = -7; i <= 7; i++) box(0, i * 8, 2, 58, 8, 4, deck);
  for (let i = 0; i < 6; i++) box(0, 60 + i * 4, 2, 54 - i * 8, 4, 5, deck);
  // Buoyant tubes with rubber rub rails, safety bands, and highlight strips.
  function pontoon(x1, y1, x2, y2, z1, z2, band) {
    const l = Math.hypot(x2 - x1, y2 - y1),
      dx = (y2 - y1) / l,
      dy = (x1 - x2) / l;
    const ring = (x, y, z, i) => {
      const t = (i * Math.PI) / 8;
      return [x + 11 * dx * Math.cos(t), y + 11 * dy * Math.cos(t), z + 11 * Math.sin(t)];
    };
    const orange = [
      "#182d42",
      "#fa5824",
      "#ff7334",
      "#ffae61",
      "#ff9047",
      "#fa6226",
      "#e74512",
      "#24364b",
      "#11243a",
      "#a62f0c",
      "#c5360a",
      "#b4320d",
      "#98280a",
      "#a02d0b",
      "#bb330a",
      "#101f30",
    ];
    const colors = band
      ? ["#0e2337", "#aab7c6", "#d8e0e8", "#fff", "#fff", "#ced8e2", "#a6b6c5", "#24364b"]
      : orange;
    for (let i = 0; i < 16; i++)
      face(
        [ring(x1, y1, z1, i), ring(x2, y2, z2, i), ring(x2, y2, z2, i + 1), ring(x1, y1, z1, i + 1)],
        colors[i] || "#364456",
      );
  }
  for (const side of [-1, 1]) {
    const pt = (i) => [side * 32, i, 10];
    for (let i = -72; i < 48; i += 4)
      pontoon(...pt(i).slice(0, 2), ...pt(i + 4).slice(0, 2), 10, 10, [-52, -48, 20, 24].includes(i));
    const bow = (t) => [side * 32 * Math.cos(t), 48 + 32 * Math.sin(t), 10 + 6 * Math.sin(t)];
    for (let i = 0; i < 12; i++) {
      const [x, y, z] = bow((i * Math.PI) / 24),
        [X, Y, Z] = bow(((i + 1) * Math.PI) / 24);
      pontoon(x, y, X, Y, z, Z, i === 5 || i === 6);
    }
    box(side * 32, -73, 5, 17, 5, 12, black);
    for (let i = -42; i <= 32; i += 28) box(side * 32, i, 20, 2.8, 11, 1.7, navy);
  }
  box(0, -62, 6, 47, 6, 11, navy);
  box(0, -77, 0, 20, 24, 19, black);
  box(0, -77, 18, 18, 20, 3, navy);
  box(0, -80, 21, 9, 2, 1, white);
  for (const i of [-43, 25, 46]) {
    box(0, i, 6, 47, 12, 6, white);
    box(0, i, 12, 43, 10, 2, navy);
  }
  box(0, -8, 6, 22, 21, 18, white);
  box(0, -10, 24, 17, 12, 2, navy);
  box(0, 0, 24, 23, 3, 12, ["#39809a", "#42829c", "#a3e3f3"]);
  box(-9, -6, 26, 2, 2, 16, navy);
  box(-9, -6, 42, 4, 4, 4, ["#006ae7", "#339ade", "#82edff"]);
  box(0, 65, 11, 16, 11, 4, white);
  box(0, 65, 15, 8, 2, 1, ["red", "red", "#eb481c"]);
  box(0, 65, 15, 2, 8, 1, ["red", "red", "#eb481c"]);
  ctx.lineJoin = "round";
  for (const { pts, color } of shapes.sort((a, b) => a.d - b.d)) {
    ctx.beginPath();
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.closePath();
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.lineWidth = 0.75;
    ctx.fill();
    ctx.stroke();
  }
  return c;
}
