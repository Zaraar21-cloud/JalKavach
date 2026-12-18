import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { engine, listen } from "./helpers/app.ts";
import { SessionStore } from "../src/sessions.ts";
import { createApp } from "../src/server.ts";

test("browser transport and local Leaflet assets are served", async () => {
  const url = await listen(createApp(new SessionStore(() => engine())));
  const app = await fetch(url + "/app.js");
  assert.equal(app.status, 200);
  assert.doesNotMatch(await app.text(), /innerHTML/);
  assert.equal((await fetch(url + "/vendor/leaflet/leaflet.js")).status, 200);
  assert.equal((await fetch(url + "/vendor/leaflet/leaflet.css")).status, 200);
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
    const views = await fetch(url + "/views.js");
    assert.equal(views.status, 200);
    assert.doesNotMatch(await views.text(), /innerHTML/);
  },
);
