// P10-2 `GET /api/me/games/export.pgn?refs=a,b,…(≤500)|all=1` (phase-10 plan §7.1, §7.3; AP-02): the viewer's games as
// one PGN file. Member only; `private, no-store` + `Content-Disposition: attachment`; `export-pgn` 20 / 3600 s
// durable. `refs`: one statement over the viewer's finished games among them; `all=1`: keyset pages of 200, capped at
// 2,000 games (the file then ends with a PGN comment pointing to Account › Download your data). The page loop stops
// when the request is aborted (Vercel `supportsCancellation` on this function, vercel.json). Stored PGNs are served
// as they are; legacy rows without one are built from their moves (never written back: a GET writes nothing).
import { exportPgnFilename } from "@repo/contracts/http/profile";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { readOwnUsername } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate, exportPgnStream } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const GET = route({ ...accountEndpoints.meGamesExportPgn, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const db = rawDb(prisma);
  const username = (await readOwnUsername(db, viewer.id)) ?? viewer.user.code ?? "player";
  const body = exportPgnStream(db, viewer.id, ctx.query, ctx.req.signal);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/x-chess-pgn; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportPgnFilename(username, ctx.now)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
