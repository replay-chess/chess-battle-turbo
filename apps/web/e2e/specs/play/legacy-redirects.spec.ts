// Legacy Play URLs (phase-09 plan §7.6, §12.4 `legacy-redirects.spec.ts`; interface-check §0.3). Real HTTP answers of
// the server under test, never followed (maxRedirects 0), so the status and Location are the server's own:
//   flags on (the main projects): `/queue?time=300&increment=3` and `/challenge/new` are page-level 308s to the v3
//     screens; a legacy `/join/<cuid>` of a finished game goes to the game (the segment layout's redirect(), 307);
//   flags off (the flags-off project, play-hub-v3 off): both legacy pages answer 200 themselves, exactly as before.
// In both: the static `/play/queue` and `/play/friend` rules (config/redirects/p09.mjs) and the `X-Robots-Tag: noindex`
// of `/join/<code>` and `/s/<code>` (next.config.js headers()). `/position/<ref>` is Phase 8's 308 (R26) and is checked
// by Phase 8's spec, not here (Phase 8 is not in this base).
// Data: the run's database (the e2e stack's Postgres with every migration and the realistic seeds); the finished game
// is a real COMPLETED row of it.
import { dbFixtureUnavailable, withE2eDb } from "../../fixtures/db";
import { expect, test } from "../../fixtures";

const FLAGS_OFF = process.env.E2E_FLAGS_OFF === "1";

type Answer = { status: number; location: string | null };

async function answer(get: (url: string) => Promise<{ status(): number; headers(): Record<string, string> }>, url: string): Promise<Answer> {
  const res = await get(url);
  const raw = res.headers()["location"] ?? null;
  // Location may be absolute (origin of the server) or relative: compare path + query only.
  const location = raw === null ? null : (() => {
    const u = new URL(raw, "http://e2e.invalid");
    return `${u.pathname}${u.search}`;
  })();
  return { status: res.status(), location };
}

function queryOf(location: string | null): Record<string, string> {
  return Object.fromEntries(new URL(location ?? "/", "http://e2e.invalid").searchParams);
}

test.describe("legacy Play URLs @p9", () => {
  test("static rules: /play/queue and /play/friend are 308s that keep the query", async ({ request }) => {
    const queue = await answer((u) => request.get(u, { maxRedirects: 0 }), "/play/queue?tc=5%2B3&pos=legend");
    expect(queue).toEqual({ status: 308, location: "/play/online?tc=5%2B3&pos=legend" });

    const friend = await answer((u) => request.get(u, { maxRedirects: 0 }), "/play/friend?opponent=%40martin_k");
    expect(friend.status).toBe(308);
    expect(new URL(friend.location!, "http://e2e.invalid").pathname).toBe("/play");
    expect(queryOf(friend.location)).toEqual({ tab: "friend", opponent: "@martin_k" });
  });

  test("challenge links and shared positions are never indexed (X-Robots-Tag)", async ({ request }) => {
    for (const path of ["/join/SEEDAAA1", "/s/seedshr1"]) {
      const res = await request.get(path, { maxRedirects: 0 });
      expect(res.headers()["x-robots-tag"] ?? "", path).toMatch(/\bnoindex\b/);
    }
  });

  test("/queue and /challenge/new: 308 to the v3 screens with the flag on, the legacy pages with it off", async ({ playerO }) => {
    const get = (u: string) => playerO.page.request.get(u, { maxRedirects: 0 });
    const queue = await answer(get, "/queue?time=300&increment=3");
    const challenge = await answer(get, "/challenge/new");
    if (FLAGS_OFF) {
      expect(queue).toEqual({ status: 200, location: null });
      expect(challenge).toEqual({ status: 200, location: null });
      return;
    }
    expect(queue).toEqual({ status: 308, location: "/play/online?tc=5%2B3&pos=start" });
    expect(await answer(get, "/queue?time=300&increment=3&legend=x")).toEqual({ status: 308, location: "/play/online?tc=5%2B3&pos=legend" });
    // A time control outside the nine presets goes to the hub's Online tab in one hop.
    expect(await answer(get, "/queue?time=300&increment=5")).toEqual({ status: 308, location: "/play?tab=online&pos=start" });
    expect(challenge).toEqual({ status: 308, location: "/play?tab=friend" });
  });

  test("a legacy /join/<cuid> of a finished game goes to the game with the flag on", async ({ playerO }) => {
    test.skip(dbFixtureUnavailable() !== null, dbFixtureUnavailable() ?? "");
    const ref = await withE2eDb(async (db) => {
      const rows = await db.$queryRaw<{ ref: string }[]>`
        SELECT "referenceId" AS ref FROM games
         WHERE status = 'COMPLETED' AND "referenceId" ~ '^c[a-z0-9]{20,31}$'
         ORDER BY id DESC LIMIT 1`;
      return rows[0]?.ref ?? null;
    });
    expect(ref, "the run's database holds a completed game").not.toBeNull();
    const res = await answer((u) => playerO.page.request.get(u, { maxRedirects: 0 }), `/join/${ref}`);
    if (FLAGS_OFF) {
      // Flag off: today's behaviour, the legacy join screen (it handles a finished game itself).
      expect(res).toEqual({ status: 200, location: null });
      return;
    }
    expect(res).toEqual({ status: 307, location: `/game/${ref}` });
  });
});
