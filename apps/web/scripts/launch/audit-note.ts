/**
 * One `audit_logs` SYSTEM row for a launch or ops milestone (phase-13 plan §4 S4 activity rows, §7.12; P13-D2).
 *
 *   pnpm --filter web exec tsx scripts/launch/audit-note.ts --action backup.restore_drill --meta tables=52 --meta ok=true
 *   pnpm --filter web exec tsx scripts/launch/audit-note.ts --action launch.window_started --apply
 *   options: --target-env NAME (default PROD_DIRECT_URL), --target-id <token>, --i-am-in-the-window (Neon, launch guard)
 *
 * Dry run by default (prints the row it would write); `--apply` writes it with the strict PII rules of
 * @repo/db/audit. Only the actions below are accepted (the admin activity feed, adapter AD-1, renders them), and meta
 * values are numbers, booleans or short lower-case tokens: never a name, e-mail, id or URL. The restore drill
 * (scripts/ops/restore-drill.sh, package E2) and the runbooks call it; verify-counts writes `launch.data_migrated`
 * itself.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeAudit, type AuditMetaValue } from "@repo/db/audit";
import { LAUNCH_OPENED_ACTION } from "./lib/audit-actions";
import { LaunchGuardError } from "./lib/guard";
import { openDb, redactUrls, resolveTarget } from "./lib/db-target";

export const AUDIT_NOTE_ACTIONS = [
  "launch.window_started",
  "launch.window_aborted",
  "launch.data_migrated",
  LAUNCH_OPENED_ACTION,
  "launch.rollback",
  "launch.rehearsal",
  "backup.restore_drill",
] as const;
export type AuditNoteAction = (typeof AUDIT_NOTE_ACTIONS)[number];

const TOKEN = /^[a-z0-9][a-z0-9_.:-]{0,39}$/;
const KEY = /^[a-z][a-zA-Z0-9_]{0,31}$/;

export class AuditNoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditNoteError";
  }
}

/** `key=value` → a meta entry: integer/decimal → number, true/false → boolean, else a lower-case token. */
export function parseMeta(pairs: readonly string[]): Record<string, AuditMetaValue> {
  const meta: Record<string, AuditMetaValue> = {};
  for (const p of pairs) {
    const i = p.indexOf("=");
    if (i <= 0) throw new AuditNoteError(`--meta needs key=value (got ${JSON.stringify(p).slice(0, 40)})`);
    const k = p.slice(0, i);
    const v = p.slice(i + 1);
    if (!KEY.test(k)) throw new AuditNoteError(`meta key ${JSON.stringify(k).slice(0, 40)} must be a short identifier`);
    if (/^-?\d+(\.\d+)?$/.test(v)) meta[k] = Number(v);
    else if (v === "true" || v === "false") meta[k] = v === "true";
    else if (TOKEN.test(v)) meta[k] = v;
    else throw new AuditNoteError(`meta ${k}: only numbers, booleans and short lower-case tokens are allowed`);
  }
  if (Object.keys(meta).length > 16) throw new AuditNoteError("at most 16 meta entries");
  return meta;
}

export interface AuditNoteArgs {
  action: AuditNoteAction;
  meta: Record<string, AuditMetaValue>;
  targetId: string | null;
  apply: boolean;
  envName?: string;
}

export function parseArgs(argv: readonly string[]): AuditNoteArgs {
  let action: string | undefined;
  const pairs: string[] = [];
  let targetId: string | null = null;
  let apply = false;
  let envName: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new AuditNoteError(`${a} needs a value`);
      return v;
    };
    if (a === "--action") action = val();
    else if (a === "--meta") pairs.push(val());
    else if (a === "--target-id") targetId = val();
    else if (a === "--target-env") envName = val();
    else if (a === "--apply") apply = true;
    else if (a === "--dry-run" || a === "--i-am-in-the-window") continue;
    else throw new AuditNoteError(`unknown argument ${a}`);
  }
  if (!action || !(AUDIT_NOTE_ACTIONS as readonly string[]).includes(action)) {
    throw new AuditNoteError(`--action must be one of ${AUDIT_NOTE_ACTIONS.join(", ")}`);
  }
  if (targetId !== null && !TOKEN.test(targetId)) throw new AuditNoteError("--target-id must be a short lower-case token");
  return { action: action as AuditNoteAction, meta: parseMeta(pairs), targetId, apply, envName };
}

export async function main(argv: readonly string[], log: (s: string) => void = (s) => console.log(s)): Promise<number> {
  let args: AuditNoteArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    log(`audit-note: ${(e as Error).message}`);
    return 2;
  }
  const target = resolveTarget("new", { envName: args.envName });
  const entry = {
    category: "SYSTEM" as const,
    action: args.action,
    actorKind: "SYSTEM" as const,
    targetType: args.action.split(".")[0]!,
    targetId: args.targetId,
    meta: args.meta,
  };
  log(`target   ${target.label} (${target.guard.kind})`);
  log(`row      SYSTEM ${entry.action} ${JSON.stringify(entry.meta)}`);
  if (!args.apply) {
    log("dry run: nothing written (pass --apply)");
    return 0;
  }
  const db = openDb(target);
  try {
    await writeAudit(db, entry, { strict: true });
    log("written");
    return 0;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`audit-note failed: ${redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
      process.exit(err instanceof LaunchGuardError ? 2 : 1);
    },
  );
}
