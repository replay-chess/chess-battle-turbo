/**
 * Phase 9 preflight (phase-09 plan §2.3): every foundation the Play hub, matchmaking, challenges and ratings build on,
 * checked before P9 code is written. It fails loudly, naming the missing item. Paths are the code's real ones, corrected
 * by the P9 interface check (build/phase9/handbacks/interface-check.md), not the plan's sketches.
 *
 *   cd apps/web && npx tsx scripts/p9-preflight.ts                  # files and exports only
 *   cd apps/web && DATABASE_URL=postgresql://…@127.0.0.1:<port>/<db> npx tsx scripts/p9-preflight.ts --db
 *
 * `--db` adds read-only catalogue checks (columns, indexes, roles) through `information_schema`/`pg_*`; it refuses a
 * Neon host unless `--allow-neon-read` is given (stage B on the dev branch; stage A never reads Neon).
 *
 * Phases 7 and 8 are built in parallel with Phase 9 (same base). What P9 consumes from them is reported as
 * "parallel phase: adapter in use" when P9's adapter module exists (or "adapter planned" before it is written), never
 * as a failure: P7 `RenewSheet` → the `/pricing?reason=…&redirect_url=` link (WEB/lib/play/renew.ts); P8 catalogue
 * loaders and `/play/legend/[slug]` → WEB/lib/play/legend-source.ts, which reads today's legend/position tables.
 * Exit 0 = nothing missing; 1 = something P9 needs from a finished phase is missing; 2 = bad arguments.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(WEB, "../..");

type Status = "ok" | "missing" | "parallel" | "info";
type Row = { phase: string; item: string; status: Status; note?: string };
const rows: Row[] = [];

const rel = (p: string) => path.resolve(REPO, p);
const read = (p: string): string | null => (existsSync(rel(p)) ? readFileSync(rel(p), "utf8") : null);

function file(phase: string, p: string, exportsWanted: readonly string[] = []): void {
  const src = read(p);
  if (src === null) {
    rows.push({ phase, item: p, status: "missing", note: "file not found" });
    return;
  }
  const lacking = exportsWanted.filter((name) => !new RegExp(`export\\s+(?:declare\\s+)?(?:async\\s+)?(?:function|const|class|type|interface|let)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`).test(src));
  rows.push(lacking.length ? { phase, item: p, status: "missing", note: `no export ${lacking.join(", ")}` } : { phase, item: p, status: "ok" });
}

function dir(phase: string, p: string): void {
  rows.push(existsSync(rel(p)) ? { phase, item: `${p}/`, status: "ok" } : { phase, item: `${p}/`, status: "missing", note: "directory not found" });
}

function contains(phase: string, p: string, pattern: RegExp, what: string): void {
  const src = read(p);
  if (src === null) rows.push({ phase, item: p, status: "missing", note: "file not found" });
  else rows.push(pattern.test(src) ? { phase, item: `${p}: ${what}`, status: "ok" } : { phase, item: `${p}: ${what}`, status: "missing" });
}

/** A dependency on a phase built in parallel with P9: never a failure. */
function parallel(phase: string, item: string, present: boolean, adapter: string): void {
  if (present) {
    rows.push({ phase, item, status: "ok", note: "landed (swap the adapter, see the cross-phase integration note)" });
    return;
  }
  const adapterExists = existsSync(rel(adapter));
  rows.push({
    phase,
    item,
    status: "parallel",
    note: adapterExists ? `parallel phase: adapter in use (${adapter})` : `parallel phase: adapter planned (${adapter})`,
  });
}

// ── P1: shell, kit, API wrapper, flags, registries, test tooling ───────────────────────────────────────────────────
file("P1", "apps/web/lib/api/route.ts", ["route"]);
file("P1", "apps/web/lib/api/client.ts", ["api"]);
file("P1", "apps/web/lib/api/schema.ts", ["devSchema"]);
file("P1", "apps/web/lib/api/keys/index.ts", ["qk"]);
file("P1", "apps/web/lib/api/keys/play.ts", ["playKeys"]);
file("P1", "apps/web/lib/api/idempotency.ts", ["withIdempotency", "readIdempotencyKey"]);
file("P1", "apps/web/lib/auth/guards.ts", ["requireMember", "requireViewer"]);
file("P1", "apps/web/lib/auth/require-member-page.ts", ["requireMemberPage"]);
file("P1", "apps/web/lib/auth/viewer.ts", ["getViewer"]);
file("P1", "apps/web/lib/auth/membership.ts", ["entitlementOf"]);
file("P1", "apps/web/lib/flags/client.ts", ["useFlag"]);
file("P1", "apps/web/lib/flags/index.ts", ["getFlags"]);
file("P1", "apps/web/lib/test-hooks/registry.ts");
file("P1", "apps/web/lib/shell/shortcuts.ts");
file("P1", "apps/web/playwright.devices.config.ts");
file("P1", "docs/qa/design-states.json");
for (const f of ["users", "lease", "telemetry", "console-guard", "time"]) file("P1", `apps/web/e2e/fixtures/${f}.ts`);
for (const d of [
  "apps/web/lib/api/keys",
  "apps/web/lib/flags/registry",
  "apps/web/lib/auth/route-classes", // the plan's lib/routes/classes/
  "apps/web/config/redirects",
  "apps/web/lib/seo/robots-rules",
  "apps/web/lib/realtime/handlers",
  "packages/contracts/src/http/registry",
  "apps/web/e2e/personas",
  "packages/analytics/src/events",
]) dir("P1", d);
for (const [p, names] of [
  ["apps/web/components/ui/tabs.tsx", ["Tabs", "TabsList", "TabsTrigger"]],
  ["apps/web/components/ui/chip.tsx", ["ChipGroup"]],
  ["apps/web/components/ui/segmented.tsx", ["Segmented"]],
  ["apps/web/components/ui/field.tsx", ["Field", "Input", "Slider", "Textarea"]],
  ["apps/web/components/ui/switch.tsx", ["SwitchRow"]],
  ["apps/web/components/ui/banner.tsx", ["Banner"]],
  ["apps/web/components/ui/skeleton.tsx", ["SkeletonRegion"]],
  ["apps/web/components/ui/empty-state.tsx", ["EmptyState"]],
  ["apps/web/components/ui/responsive-dialog.tsx", ["ResponsiveDialog"]],
  ["apps/web/components/layout/BoardStage.tsx", []],
  ["apps/web/components/layout/ScrollRegion.tsx", []],
  ["apps/web/components/layout/ViewportStage.tsx", []],
] as const) file("P1", p, names);

// ── P2: socket protocol v2, live-game writes, game core ─────────────────────────────────────────────────────────────
file("P2", "packages/contracts/src/socket/rooms.ts", ["ROOM"]);
file("P2", "packages/contracts/src/socket/registry.ts", ["EMIT_EVENTS", "GAME_EVENT_SPECS"]);
file("P2", "packages/contracts/src/socket/token.ts", ["SocketTokenClaims", "mintSocketToken", "verifySocketToken"]);
file("P2", "packages/contracts/src/socket/game.ts", ["GameState", "PlayerView"]);
file("P2", "packages/contracts/src/socket/commands.ts", ["COMMANDS"]);
file("P2", "packages/contracts/src/socket/codes.ts");
file("P2", "packages/contracts/src/socket/limits.ts", ["eventBudget"]);
contains("P2", "packages/contracts/src/socket/events.ts", /ratings:\s*(?:z\.null\(\)|RatingPair\.nullable\(\))/, "game:result.ratings slot (P2 null; P9 RatingPair.nullable())");
file("P2", "apps/web/lib/realtime/connection.ts", ["getRealtime", "RealtimeConnection"]);
contains("P2", "apps/web/lib/realtime/connection.ts", /"queue"/, 'Hold "queue"');
file("P2", "apps/web/lib/internal/fetch.ts", ["internalFetch"]);
file("P2", "packages/db/src/live/finish.ts", ["finishGame", "registerFinishFragment"]);
file("P2", "packages/db/src/live/loadLiveGame.ts", ["loadLiveGame"]);
file("P2", "packages/db/src/live/createRematch.ts", ["createRematch"]);
file("P2", "packages/db/src/live/errors.ts", ["isTransientDbError", "withTransientRetry"]);
file("P2", "packages/db/src/games/createLiveGame.ts");
file("P2", "packages/db/src/json/game-meta.ts", ["GameMetaV1"]);
file("P2", "packages/game-core/src/rules/timeClass.ts", ["poolOf", "timeClassOf", "DESIGN_TIME_CONTROLS"]);
file("P2", "packages/game-core/src/machine/reduce.ts");
file("P2", "packages/game-core/src/machine/timers.ts");
file("P2", "packages/game-core/src/bot/strength.ts", ["LADDER", "UNCALIBRATED_NOTE"]);
file("P2", "apps/web-socket/src/config/timing.ts", ["timingFor"]);
file("P2", "apps/web-socket/src/game/LiveSession.ts");
file("P2", "apps/web-socket/src/persist/drain.ts");
file("P2", "apps/web/lib/games/create-bot-game.server.ts");
file("P2", "apps/web/components/board/MiniBoard.tsx");
file("P2", "apps/web/components/board/StaticBoard.tsx");
file("P2", "apps/web/features/game/screen/PlayerBar.tsx");
file("P2", "apps/web/features/game/screen/GameOverCard.tsx");
contains("P2", "apps/web/features/game/screen/GameOverCard.tsx", /"rating"/, 'result-card slot "rating"');

// ── P3: shares, review menu, worker HOUSEKEEPING slices ────────────────────────────────────────────────────────────
file("P3", "packages/contracts/src/http/share.ts", ["ShareCode", "SHARE_CODE_ALPHABET"]);
file("P3", "apps/web/features/review/components/ReviewMenu.tsx");
dir("P3", "apps/analysis-worker/src/scheduler/recurring");
file("P3", "apps/analysis-worker/src/scheduler/recurring/index.ts", ["RECURRING_SLICES"]);
file("P3", "apps/analysis-worker/src/scheduler/recurring/types.ts", ["RecurringSlice"]);

// ── P4: linked ratings, onboarding level, return paths ─────────────────────────────────────────────────────────────
file("P4", "packages/db/src/json/ratings.ts");
file("P4", "apps/web/lib/accounts/link-service.ts", ["linkChessCom", "linkLichess"]);
file("P4", "apps/web/lib/onboarding/steps.ts");
file("P4", "apps/web/lib/billing/return-url.ts", ["RETURN_PATH_PREFIXES"]);

// ── P5: Glicko-2, Home ──────────────────────────────────────────────────────────────────────────────────────────────
file("P5", "packages/game-core/src/rating/glicko2.ts", ["glicko2", "GLICKO_SCALE"]);
file("P5", "packages/game-core/src/rating/presets.ts", ["PUZZLE"]);
file("P5", "apps/web/lib/home/home.server.ts", ["getHomeData"]);
contains("P5", "packages/contracts/src/http/home.ts", /stats:\s*z\.object\(/, "HomeData.stats");

// ── P9 wave 1 contracts (WP-A1): what every later P9 package imports ───────────────────────────────────────────────
file("P9", "packages/contracts/src/http/challenges.ts", ["ChallengeCode", "PositionSlug", "Username", "ChallengePlayerCard", "PositionPreview", "ChallengeCreateBody", "ChallengePublic", "ChallengeCreateData", "ChallengeAcceptData"]);
file("P9", "packages/contracts/src/http/position-share.ts", ["SharePositionCreateBody", "SharePositionCreateData", "SharePublic"]);
file("P9", "packages/contracts/src/http/preferences.ts", ["TC_PRESET_KEYS", "TcPreset", "PlayPrefs", "PreferencesV1", "PreferencesV1Patch", "PrefsData", "PrefsPatchBody"]);
file("P9", "packages/contracts/src/http/play-paths.ts", ["challengeCacheTag", "challengeJoinPath", "positionSharePath"]);
file("P9", "packages/contracts/src/http/registry/play.ts", ["playEndpoints"]);
contains("P9", "packages/contracts/src/http/codes.ts", /GONE_REASONS/, "GONE_REASONS");
file("P9", "packages/contracts/src/socket/queue.ts", ["QueueJoinCommand", "QueueJoinOk", "QueueMatchedEvent", "queueSub"]);
contains("P9", "packages/contracts/src/socket/commands.ts", /"queue:join"/, "COMMANDS queue:join / queue:leave");
contains("P9", "packages/contracts/src/socket/token.ts", /r: RatingClaim\.optional\(\)/, "optional r claim");
contains("P9", "packages/contracts/src/socket/user.ts", /"challenge:accepted"/, "challenge:* and prefs:updated user events");
file("P9", "packages/analytics/src/events/play.ts", ["playClientEvents", "playServerEvents"]);
file("P9", "apps/web/lib/flags/registry/p09.ts", ["P09_FLAGS"]);
file("P9", "apps/web/lib/auth/route-classes/p09.ts", ["publicPages"]);
file("P9", "apps/web/features/play/api/challenges.ts", ["challengeQuery", "useCreateChallenge", "useAcceptChallenge", "useDeclineChallenge", "useCancelChallenge"]);
file("P9", "apps/web/features/play/api/shares.ts", ["shareQuery", "useCreatePositionShare", "useRevokeShare"]);
file("P9", "apps/web/features/play/api/prefs.ts", ["prefsQuery", "usePatchPrefs"]);
file("P9", "docs/api/socket-events.md");

// ── P7 and P8: built in parallel (never a failure) ───────────────────────────────────────────────────────────────────
const renewSheet = ["apps/web/features/billing", "apps/web/components/billing"].some((d) => {
  const p = rel(d);
  if (!existsSync(p)) return false;
  return existsSync(path.join(p, "RenewSheet.tsx"));
});
parallel("P7", "RenewSheet (402 in-place sheet)", renewSheet, "apps/web/lib/play/renew.ts");
const catalog = existsSync(rel("apps/web/lib/data/catalog/volumes.ts")) || existsSync(rel("apps/web/lib/data/catalog.ts"));
parallel("P8", "positionsVolume() / getPosition(slug) / getPositionForPlay(slug)", catalog, "apps/web/lib/play/legend-source.ts");
parallel("P8", "/play/legend/[slug]", existsSync(rel("apps/web/app/(app)/play/legend/[slug]/page.tsx")), "apps/web/lib/play/legend-source.ts");
parallel("P8", "CAT-5 GET /api/positions", existsSync(rel("apps/web/app/api/positions/route.ts")), "apps/web/lib/play/legend-source.ts");

// ── Database (read-only) ────────────────────────────────────────────────────────────────────────────────────────────
async function dbChecks(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!url) throw new Error("--db needs DATABASE_URL");
  const host = new URL(url).hostname;
  if (/neon\.tech$/.test(host) && !process.argv.includes("--allow-neon-read")) {
    throw new Error(`refusing to read ${host}: stage A checks run on a local Postgres (pass --allow-neon-read in stage B)`);
  }
  const { createPrismaClient } = await import("@repo/db");
  const db = createPrismaClient({ datasourceUrl: url });
  try {
    const cols = await db.$queryRawUnsafe<{ table_name: string; column_name: string }[]>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('games','game_players','shares','users','linked_accounts','idempotency_keys')`,
    );
    const has = (t: string, c: string) => cols.some((r) => r.table_name === t && r.column_name === c);
    const need: Record<string, string[]> = {
      games: ["mode", "rated", "timeClass", "whitePlayerId", "blackPlayerId", "startPly", "phase", "phaseEndsAt", "whiteName", "blackName", "whiteRating", "blackRating", "meta", "expiresAt", "studySeconds", "chessPositionId"],
      game_players: ["rated", "timeClass", "result", "endedAt", "opponentUserId", "ratingBefore", "ratingAfter", "ratingDelta"],
      shares: ["code", "kind", "ownerId", "fen", "note", "themes", "showUsername", "imageVersion", "revokedAt"],
      users: ["initialRating", "ratingBand", "referenceId", "name", "profilePictureUrl"],
      linked_accounts: ["ratings"],
      idempotency_keys: ["key"],
    };
    for (const [t, cs] of Object.entries(need)) {
      const lacking = cs.filter((c) => !has(t, c));
      rows.push(lacking.length ? { phase: "DB", item: t, status: "missing", note: `columns ${lacking.join(", ")}` } : { phase: "DB", item: `${t} columns`, status: "ok" });
    }
    const idx = await db.$queryRawUnsafe<{ indexname: string }[]>(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`);
    for (const name of ["games_open_idx", "game_players_userId_endedAt_gameId_idx", "games_referenceId_key", "shares_code_key"]) {
      rows.push(idx.some((r) => r.indexname === name) ? { phase: "DB", item: name, status: "ok" } : { phase: "DB", item: name, status: "missing" });
    }
    const roles = await db.$queryRawUnsafe<{ rolname: string }[]>(`SELECT rolname FROM pg_roles WHERE rolname IN ('replay_realtime','replay_worker','replay_app')`);
    for (const r of ["replay_realtime", "replay_worker"]) {
      rows.push(roles.some((x) => x.rolname === r) ? { phase: "DB", item: `role ${r}`, status: "ok" } : { phase: "DB", item: `role ${r}`, status: "missing" });
    }
    const m9 = await db.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('challenges','player_ratings','user_settings')`,
    );
    rows.push({ phase: "DB", item: "M9 tables (challenges, player_ratings, user_settings)", status: "info", note: `${m9[0]?.n ?? 0}/3 present` });
  } finally {
    await db.$disconnect();
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !["--db", "--allow-neon-read", "--json"].includes(a));
  if (unknown.length) {
    console.error(`unknown argument(s): ${unknown.join(" ")}`);
    return 2;
  }
  if (args.includes("--db")) await dbChecks();
  if (args.includes("--json")) console.log(JSON.stringify(rows, null, 2));
  else {
    for (const r of rows) {
      const mark = r.status === "ok" ? "ok      " : r.status === "missing" ? "MISSING " : r.status === "parallel" ? "PARALLEL" : "info    ";
      console.log(`${mark} ${r.phase.padEnd(3)} ${r.item}${r.note ? ` (${r.note})` : ""}`);
    }
  }
  const missing = rows.filter((r) => r.status === "missing");
  const par = rows.filter((r) => r.status === "parallel");
  console.log(`\np9-preflight: ${rows.length - missing.length - par.length} ok, ${par.length} parallel-phase (adapter), ${missing.length} missing`);
  return missing.length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`p9-preflight: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
