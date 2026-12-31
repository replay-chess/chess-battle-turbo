// P15 · No live or scheduled tournament on the old site inside the window (plan §8.1 P15). Live: P13-C's guard
// (scripts/ops/oci-live-tournaments.mjs liveTournaments: P12's /api/tournaments?tab=live, else the legacy
// /api/tournament?status=ACTIVE&count=true) against https://www.playchess.tech, through preflight's guarded reader.
// "Scheduled inside the window" is read on the old admin page: owner tick.
import { assertLive, livePart, tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, pass, result } from "./types";

export const OLD_SITE_ORIGIN = "https://www.playchess.tech";
const TICKS = [{ id: "P15.none-scheduled", what: "no tournament is scheduled inside the window (old admin page)" }] as const;

type LiveResult = { state: "none" | "live" | "unknown"; count: number | null; source: string; detail: string };

export default defineCheck({
  id: "P15",
  title: "No live or scheduled tournament on the old site inside the window",
  kind: "live",
  ticks: TICKS,
  async run(ctx: PreflightContext) {
    const parts = await livePart("live now", async () => {
      // liveTournaments turns a fetch error into "unknown": refuse up front when the read may not happen.
      assertLive(ctx, OLD_SITE_ORIGIN, "old site");
      const mod = await ctx.importRepo<{ liveTournaments: (origin: string, o: { fetchImpl: typeof fetch }) => Promise<LiveResult> }>("scripts/ops/oci-live-tournaments.mjs");
      if (!mod) return fail("live now", "scripts/ops/oci-live-tournaments.mjs is missing");
      const fetchImpl = (async (input: string | URL | Request) => {
        const r = await ctx.http(String(input), { label: "old site" });
        return new Response(r.text || null, { status: r.status, headers: r.headers });
      }) as typeof fetch;
      const r = await mod.liveTournaments(OLD_SITE_ORIGIN, { fetchImpl });
      if (r.state === "none") return pass("live now", `none (${r.source})`);
      return fail("live now", r.state === "live" ? `${r.count} live (${r.source})` : `unknown: ${r.detail}`);
    });
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});
