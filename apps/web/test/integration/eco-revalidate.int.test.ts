// P13-K defect D-K4 (owner: Phase 8, app/(marketing)/(learn)/openings/eco/[letter]/page.tsx; found by the launch
// rehearsal): a catalogue tag purge turns the five ECO family pages into 404s. The route is `dynamicParams = false` +
// `revalidate = false`; after `POST /api/internal/revalidate` for any tag its volumes carry (`openings:a`,
// `catalog-version`, …), `next start` answers every `/openings/eco/<letter>` with 404 (`Error: Internal:
// NoFallbackError` in the server log) until the next deploy. Seen on the launch-edge production build (Next 15.5) in
// rehearsal-local-2; the launch needs a catalogue purge after the data restore (D-K3) and every admin catalogue edit
// purges tags, so production would lose these pages. Vercel behaviour not verified (stage A).
// Runs against a production build served on loopback: ECO_REVALIDATE_BASE=http://127.0.0.1:5900 and the server's
// INTERNAL_API_SECRET in the environment (skips without them, the repo convention for server-backed tests).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const base = process.env.ECO_REVALIDATE_BASE;
const token = process.env.INTERNAL_API_SECRET;

describe("ECO family pages survive a catalogue tag purge", { skip: !base || !token ? "needs ECO_REVALIDATE_BASE and INTERNAL_API_SECRET" : false }, () => {
  it("/openings/eco/a and /b answer 200 before and after POST /api/internal/revalidate {tags:[openings:a]}", async () => {
    const status = async (p: string) => (await fetch(`${base}${p}`, { redirect: "manual" })).status;
    assert.equal(await status("/openings/eco/a"), 200, "before the purge");
    const r = await fetch(`${base}/api/internal/revalidate`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-token": token! },
      body: JSON.stringify({ v: 1, tags: ["openings:a"] }),
    });
    assert.equal(r.status, 200, "purge accepted");
    for (let i = 0; i < 3; i++) {
      assert.equal(await status("/openings/eco/a"), 200, `eco/a after the purge (request ${i + 1})`);
      assert.equal(await status("/openings/eco/b"), 200, `eco/b after the purge (request ${i + 1})`);
    }
  });
});
