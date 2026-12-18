import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { engine, listen } from "./helpers/app.ts";
import { SessionStore } from "../src/sessions.ts";
import { createApp } from "../src/server.ts";

test("browser transport, map engine and offline map data are served", async () => {
  const url = await listen(createApp(new SessionStore(() => engine())));
  const app = await fetch(url + "/app.js");
  assert.equal(app.status, 200);
  assert.doesNotMatch(await app.text(), /innerHTML/);
  for (const path of [
    "/vendor/maplibre/maplibre-gl.mjs",
    "/vendor/maplibre/maplibre-gl-worker.mjs",
    "/vendor/maplibre/maplibre-gl.css",
    "/geo/base.json",
    "/geo/flood.json",
    "/geo/closures.json",
    "/fonts/archivo.woff2",
    "/icons.svg",
  ])
    assert.equal((await fetch(url + path)).status, 200, path);
});
test(
  "console exposes the map and imports the shared transport",
  {
    skip: !existsSync("public/index.html") && "Waiting for the console branch",
  },
  async () => {
    const url = await listen(createApp(new SessionStore(() => engine())));
    const page = await (await fetch(url + "/")).text();
    assert.match(page, /id=["']map["']/);
    assert.match(page, /src=["'][^"']*app\.js["']/);
    for (const file of ["/views.js", "/map.js", "/dom.js"]) {
      const script = await fetch(url + file);
      assert.equal(script.status, 200);
      assert.doesNotMatch(await script.text(), /innerHTML|outerHTML|insertAdjacentHTML/);
    }
  },
);
