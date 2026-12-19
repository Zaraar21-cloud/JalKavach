// A snapshot shared by every copy of the server, for hosts such as Vercel that run several copies
// at once. Kept in Supabase Storage over HTTPS, so it works on networks that block database ports.
// The local app never uses this: one process owns its own memory there.

export type Snapshot = { v: number; state: unknown; sessions: [string, unknown][]; next: number; nextAt: number | null };
export type Share = { pull(): Promise<Snapshot | null>; push(s: Snapshot): Promise<void> };

export function supabaseShare(url: string, key: string, bucket = "jalkavach", path = "desk.json"): Share {
  const base = url.replace(/\/$/, "") + "/storage/v1";
  const auth = { apikey: key, authorization: "Bearer " + key };
  let ready: Promise<void> | null = null;
  // Creating a bucket that exists already fails harmlessly.
  const ensure = () => (ready ??= fetch(base + "/bucket", {
    method: "POST", headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ id: bucket, name: bucket, public: false }),
  }).then(() => undefined, () => undefined));
  return {
    async pull() {
      await ensure();
      const r = await fetch(`${base}/object/authenticated/${bucket}/${path}?t=${Date.now()}`, { headers: auth, cache: "no-store" });
      if (!r.ok) return null; // nothing saved yet
      return (await r.json()) as Snapshot;
    },
    async push(s) {
      await ensure();
      const r = await fetch(`${base}/object/${bucket}/${path}`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json", "x-upsert": "true", "cache-control": "no-cache" },
        body: JSON.stringify(s),
      });
      if (!r.ok) throw Error("Shared snapshot not saved: " + r.status + " " + (await r.text()).slice(0, 200));
    },
  };
}
