/**
 * B-L1 · the old site's two system users (phase-13 plan §6.5 step 1; P13-D2).
 *
 * The old site has a bot account (code CHESS_BOT_001, the opponent of every AI game) and a demo account
 * (DEMO_PLAYER_001, the try-before-signup player). In the new app neither is a person:
 *   - both get `googleId = 'system:<code in lower case>'` (P10's B8 usernames backfill and every person-facing query
 *     exclude `googleId LIKE 'system:%'`; the old values were placeholders, never Clerk ids);
 *   - the demo account is deactivated (`isActive = false`); the bot stays active (its games keep their opponent).
 *
 *   pnpm --filter web exec tsx scripts/launch/system-users.ts            # dry run: what would change (counts)
 *   pnpm --filter web exec tsx scripts/launch/system-users.ts --apply    # one transaction + one audit_logs row
 *   options: --target-env NAME (default PROD_DIRECT_URL); --i-am-in-the-window for a Neon host (launch guard)
 *
 * Idempotent (a second --apply changes 0 rows); 2 rows touched at most. Verification (plan §6.5): the demo user is
 * inactive and both have the `system:` prefix; a missing system user is reported (counts only), not invented.
 * Exit 0 ok, 1 verification failed, 2 usage/guard.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeAudit } from "@repo/db/audit";
import { LaunchGuardError } from "./lib/guard";
import { openDb, redactUrls, resolveTarget, rows } from "./lib/db-target";

export const SYSTEM_CODES = ["CHESS_BOT_001", "DEMO_PLAYER_001"] as const;
export const DEACTIVATED_CODES = ["DEMO_PLAYER_001"] as const;
export const SYSTEM_PREFIX = "system:";

type Db = ReturnType<typeof openDb>;

export interface SystemUsersState {
  present: number;
  notPrefixed: number;
  activeDemo: number;
}

export const STATE_SQL = `SELECT count(*)::int AS present,
       count(*) FILTER (WHERE "googleId" NOT LIKE 'system:%')::int AS "notPrefixed",
       count(*) FILTER (WHERE code = ANY($2::text[]) AND "isActive")::int AS "activeDemo"
  FROM users WHERE code = ANY($1::text[])`;

export async function systemUsersState(db: Db): Promise<SystemUsersState> {
  const [s] = await rows<SystemUsersState>(db, STATE_SQL, [...SYSTEM_CODES], [...DEACTIVATED_CODES]);
  return s ?? { present: 0, notPrefixed: 0, activeDemo: 0 };
}

/** Plan §6.5 step 1's verification. */
export function verified(s: SystemUsersState): boolean {
  return s.present === SYSTEM_CODES.length && s.notPrefixed === 0 && s.activeDemo === 0;
}

export async function applySystemUsers(db: Db): Promise<{ prefixed: number; deactivated: number }> {
  return db.$transaction(async (tx) => {
    const prefixed = await tx.$executeRawUnsafe(
      `UPDATE users SET "googleId" = 'system:' || lower(code), "updatedAt" = (now() AT TIME ZONE 'UTC')
        WHERE code = ANY($1::text[]) AND "googleId" NOT LIKE 'system:%'`,
      [...SYSTEM_CODES],
    );
    const deactivated = await tx.$executeRawUnsafe(
      `UPDATE users SET "isActive" = false, "updatedAt" = (now() AT TIME ZONE 'UTC') WHERE code = ANY($1::text[]) AND "isActive"`,
      [...DEACTIVATED_CODES],
    );
    if (prefixed + deactivated > 0) {
      await writeAudit(tx, { category: "SYSTEM", action: "backfill.system_users", actorKind: "SYSTEM", targetType: "backfill", targetId: "system_users", meta: { prefixed, deactivated } }, { strict: true });
    }
    return { prefixed, deactivated };
  });
}

export async function main(argv: readonly string[], log: (s: string) => void = (s) => console.log(s)): Promise<number> {
  let apply = false;
  let envName: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--apply") apply = true;
    else if (a === "--dry-run" || a === "--i-am-in-the-window") continue;
    else if (a === "--target-env") envName = argv[++i];
    else {
      log(`system-users: unknown argument ${a}`);
      return 2;
    }
  }
  const target = resolveTarget("new", { envName });
  log(`target   ${target.label} (${target.guard.kind})`);
  log(`mode     ${apply ? "APPLY" : "dry run (pass --apply to write)"}`);
  const db = openDb(target);
  try {
    const before = await systemUsersState(db);
    log(`found    ${before.present} of ${SYSTEM_CODES.length} system user(s); ${before.notPrefixed} without the system: prefix; ${before.activeDemo} demo account(s) active`);
    if (apply) {
      const r = await applySystemUsers(db);
      log(`applied  ${r.prefixed} prefixed, ${r.deactivated} deactivated`);
    }
    const after = await systemUsersState(db);
    const ok = verified(after);
    log(`verify   ${ok ? "ok" : apply ? "FAILED" : "pending (dry run)"}: present ${after.present}, unprefixed ${after.notPrefixed}, active demo ${after.activeDemo}`);
    return apply && !ok ? 1 : 0;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`system-users failed: ${redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
      process.exit(err instanceof LaunchGuardError ? 2 : 1);
    },
  );
}
