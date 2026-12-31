// DEV-6 `POST /api/dev/fixtures/game` (test hook `dev-fixtures-game`, phase-10 plan §7.1, §12.5): one game between the
// signed-in caller and `opponent` (a username), from a committed CC0 game of packages/chess-fixtures
// (`weakness/persona-games.json`, key `<band>-<pool>-<nn>`, e.g. `1500-blitz-01`), written through the product's own
// live writers (P2 `createMatchedGame`, then `finishGame` with the game's real moves and final position). `live: true`
// stops after the create: an IN_PROGRESS game (the deletion blocker spec). The caller takes the colour the source
// game's member had. Unrated (the rated pair cap and ratings are not what these specs test).
// Only with testHooksEnabled() and `x-e2e-token`; 404 otherwise. Not a route() handler (as /api/dev/notifications).
import { NextResponse, type NextRequest } from "next/server";
import { DevGameFixtureBody } from "@repo/contracts/http/account";
import { usernameKeyOf } from "@repo/contracts/http/profile.rules";
import { errorResponse } from "@/lib/auth/error-response";
import { tokenMatchesSecret } from "@/lib/auth/secrets";
import { testHooksEnabled } from "@/lib/env-server";

export const dynamic = "force-dynamic";

type SourceGame = { k: string; c: "w" | "b"; res: "1-0" | "0-1" | "1/2-1/2"; term: string; uci: string };

/** `1500:BLITZ#01` → `1500-blitz-01` (the body's `fixture`). */
function fixtureKeyOf(k: string): string {
  return k.toLowerCase().replace(":", "-").replace("#", "-");
}

/** Never a valid method: a GET answers 404 like a missing route (P1 prod-guard probes GET; a 405 would show the path). */
export async function GET(): Promise<NextResponse> {
  return errorResponse("not_found", "Not found.");
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!testHooksEnabled() || !tokenMatchesSecret(req.headers.get("x-e2e-token"), process.env.E2E_TEST_TOKEN)) {
    return errorResponse("not_found", "Not found.");
  }
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return errorResponse("invalid_json", "The body is not JSON.");
  }
  const body = DevGameFixtureBody.safeParse(json);
  if (!body.success) return errorResponse("validation_failed", "Bad body.");
  const { getViewer } = await import("@/lib/auth/viewer");
  const viewer = await getViewer();
  if (!viewer) return errorResponse("unauthorized", "Sign in first.");

  const [{ Prisma }, { prisma }, live, chess, constants, extract] = await Promise.all([
    import("@repo/db"),
    import("@/lib/prisma"),
    import("@repo/db/live"),
    import("@repo/game-core/rules/chess"),
    import("@repo/game-core/constants"),
    import("@repo/chess-fixtures/weakness/persona-games.json"),
  ]);
  const cells = (extract as unknown as { default?: { cells: Record<string, SourceGame[]> }; cells?: Record<string, SourceGame[]> });
  const all = Object.values((cells.default ?? cells).cells ?? {}).flat();
  const source = all.find((g) => fixtureKeyOf(g.k) === body.data.fixture);
  if (!source) return errorResponse("not_found", "No such fixture game.");

  const opponent = (
    await prisma.$queryRaw<{ id: bigint; name: string }[]>(Prisma.sql`SELECT id, COALESCE("displayName", username, name) AS name
      FROM users WHERE "usernameKey" = ${usernameKeyOf(body.data.opponent)} AND "isActive" LIMIT 1`)
  )[0];
  if (!opponent) return errorResponse("not_found", "No such opponent.");
  if (opponent.id === viewer.id) return errorResponse("validation_failed", "Pick another opponent.");

  const me = { userId: viewer.id, name: (viewer.user.name || "Player").slice(0, 40), rating: 1500 };
  const them = { userId: opponent.id, name: opponent.name.slice(0, 40), rating: 1500 };
  const now = new Date();
  const startsAt = new Date(now.getTime() - (body.data.live ? 5_000 : 15 * 60_000));
  const created = await live.createMatchedGame(prisma, {
    white: source.c === "w" ? me : them,
    black: source.c === "w" ? them : me,
    initialSeconds: 300,
    incrementSeconds: 3,
    startingFen: constants.INITIAL_FEN,
    ratedEligible: false,
    startsAt,
    joinDeadline: new Date(startsAt.getTime() + 15_000),
  });
  if (!body.data.live) {
    const r = chess.replay(constants.INITIAL_FEN, source.uci.trim());
    if (!r.ok) return errorResponse("internal", "The fixture game does not replay.");
    const winner = source.res === "1-0" ? "w" : source.res === "0-1" ? "b" : null;
    const last = r.sans[r.sans.length - 1] ?? "";
    const method = winner === null ? "agreement" : /#$/.test(last) ? "checkmate" : source.term === "Time forfeit" ? "timeout" : "resignation";
    await live.finishGame(prisma, {
      gameId: created.id,
      moves: source.uci.trim(),
      clocksMs: [],
      plyCount: r.sans.length,
      fen: r.chess.fen(),
      whiteTimeMs: 120_000,
      blackTimeMs: 120_000,
      method,
      winner,
      pgn: null,
      endedAt: new Date(now.getTime() - 60_000),
    } as Parameters<typeof live.finishGame>[1]);
  }
  return NextResponse.json({ data: { gameRef: created.ref } }, { status: 201, headers: { "cache-control": "no-store" } });
}
