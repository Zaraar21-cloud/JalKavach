import assert from "node:assert/strict";
import test from "node:test";

const { createClient } = await import(new URL("./helpers/legacy-client.js", import.meta.url).href);

test("a slow poll cannot overwrite a newer officer decision", async () => {
  const frames: number[] = [];
  let release!: (value: Response) => void;
  const slow = new Promise<Response>((resolve) => {
    release = resolve;
  });
  let step = 0;
  const client = createClient(
    (s: { now: number }) => frames.push(s.now),
    "test-browser",
    async (path: string, options: RequestInit) => {
      assert.equal(new Headers(options.headers).get("x-session-id"), "test-browser");
      if (step++ === 0) return slow;
      if (path === "/api/state") return Response.json({ now: 4 });
      assert.equal(options.method, "POST");
      assert.equal(options.body, "{}");
      return Response.json({ ok: true });
    },
  );
  const first = client.refresh();
  await client.post("/api/scenario/start");
  release(Response.json({ now: 2 }));
  await first;
  assert.deepEqual(frames, [4]);
});

test("409 refreshes state before rejecting and never paints a local approval", async () => {
  const frames: string[] = [];
  const client = createClient(
    (s: { status: string }) => frames.push(s.status),
    "test-browser",
    async (path: string) =>
      path === "/api/state"
        ? Response.json({ status: "available" })
        : Response.json({ error: "Stale" }, { status: 409 }),
  );
  await assert.rejects(client.post("/api/proposals/old/approve"), { status: 409 });
  assert.deepEqual(frames, ["available"]);
  await assert.rejects(client.post("https://example.invalid/"), /Expected/);
});
