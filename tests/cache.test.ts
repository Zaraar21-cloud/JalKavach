import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ItemCache, memoItems } from "../src/ai/cache.ts";

test("memoItems fetches only what is missing, keeps order and labels the source", async () => {
  const cache = new ItemCache(null, { write: false });
  const seen: string[][] = [];
  const fetch = async (xs: string[]) => { seen.push(xs); return xs.map((x) => x.toUpperCase()); };
  assert.deepEqual(await memoItems(cache, "ns", ["a", "b"], (x) => x, fetch),
    [{ value: "A", source: "live" }, { value: "B", source: "live" }]);
  assert.deepEqual((await memoItems(cache, "ns", ["b", "c"], (x) => x, fetch)).map((r) => r.source), ["cache", "live"]);
  assert.deepEqual(seen, [["a", "b"], ["c"]]);
  assert.equal(cache.hits, 1);
});
test("keys ignore object key order; namespaces are separate; a failed fetch stores nothing", async () => {
  const cache = new ItemCache(null, { write: false });
  cache.set("ns", { a: 1, b: 2 }, "v");
  assert.equal(cache.get("ns", { b: 2, a: 1 }), "v");
  assert.equal(cache.get("other", { a: 1, b: 2 }), undefined);
  await assert.rejects(memoItems(cache, "ns", ["x"], (x) => x, async () => { throw new Error("down"); }));
  assert.equal(cache.get("ns", "x"), undefined);
});
test("an undefined answer is returned but not cached; a misaligned answer is refused", async () => {
  const cache = new ItemCache(null, { write: false });
  const out = await memoItems<string, string | undefined>(cache, "ns", ["a", "b"], (x) => x, async () => ["A", undefined]);
  assert.deepEqual(out.map((r) => r.value), ["A", undefined]);
  assert.deepEqual([cache.get("ns", "a"), cache.get("ns", "b")], ["A", undefined]);
  await assert.rejects(memoItems(cache, "ns", ["c", "d"], (x) => x, async () => ["only one"]));
});
test("flush writes only when allowed, a new cache reads it back, and a broken file starts empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "jalkavach-cache-"));
  try {
    const file = join(dir, "cache.json");
    const readOnly = new ItemCache(file, { write: false });
    readOnly.set("ns", "k", 1);
    readOnly.flush();
    assert.equal(existsSync(file), false);
    const writer = new ItemCache(file, { write: true });
    writer.set("ns", "k", { n: 1 });
    writer.flush();
    assert.deepEqual(new ItemCache(file, { write: false }).get("ns", "k"), { n: 1 });
    writeFileSync(file, "{broken");
    assert.equal(new ItemCache(file, { write: false }).get("ns", "k"), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
