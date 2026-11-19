// ME-3a `GET /api/me/preferences` and ME-3b `PATCH /api/me/preferences` (phase-09 plan §7.1, §5.4 prefs row, §7.5).
//
// GET: `private-etag` with `ETag: "<prefsVersion>"`. A revalidation (If-None-Match) runs the version probe only and
// answers 304 when it matches (one statement, no body); otherwise the document (one statement), zod defaults and
// version 0 for a member without a row.
// PATCH: per-leaf last write wins, never 412 (`baseVersion` is informational); `"prefsVersion" + 1` and the upsert in
// ONE statement (@repo/domain/prefs). Unknown keys and other sections are stripped by the contract; an invalid leaf is
// 400. Bucket `prefs` 120 / 60 s per user. After the response, `prefs:updated {version}` goes to the member's user room
// (lib/prefs/emit.server.ts), so other devices refetch; an empty patch writes and emits nothing.
//
// Not gated by `play-hub-v3`: it is a data API that nothing calls while the flag is off (only the v3 hub mounts the
// prefs store), and Phase 10's Settings reuse it. Auth "user": a signed-in non-member keeps their preferences too.
import { playEndpoints } from "@repo/contracts/http/registry";
// The domain modules directly, not the `server-only` entry: route modules are also loaded by the tsx contract and
// authz walkers (test/api/contract.test.ts), where `server-only` does not resolve. This file is server code by itself.
import { getPreferences, getPrefsVersion } from "@repo/domain/prefs/getPreferences";
import { patchPreferences } from "@repo/domain/prefs/patchPreferences";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { emitPrefsUpdated } from "@/lib/prefs/emit.server";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(
  {
    ...playEndpoints.prefsGet,
    etagProbe: async (ctx) => String(await getPrefsVersion(rawDb(prisma), ctx.viewer!.id)),
  },
  async (ctx) => {
    const data = await getPreferences(rawDb(prisma), ctx.viewer!.id);
    return respondWith(data, { etag: String(data.version) });
  },
);

export const PATCH = route(playEndpoints.prefsUpdate, async (ctx) => {
  const viewer = ctx.viewer!;
  const { data, changed } = await patchPreferences(rawDb(prisma), viewer.id, ctx.body.patch);
  if (changed) ctx.after(() => emitPrefsUpdated(viewer.ref, data.version));
  return data;
});
