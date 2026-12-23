/**
 * Launch variant loader (phase-13 plan §2.4, D20, §6.2, §7.12; interface check AD-3, AD-5).
 *
 * `REPO/launch/variant.json` selects one of `REPO/launch/variants/{full,early,launch-a}.json`; preflight, backfill-all,
 * url-parity and the smoke specs read the selected file through `loadVariant()`. Every file is validated with zod and
 * then against the tree:
 *   - `migrations`: the folders production receives in the window (after the 17 it already has, BASELINE_MIGRATIONS),
 *     strictly ascending; each folder exists in packages/db/prisma/migrations, or it is a known later-phase folder
 *     (Phase 12's two, interface check N40) that may be missing only while the SELECTED variant is not `full`
 *     (it is then reported as pending, never silently dropped). For the selected variant every folder on disk after the
 *     baseline must also be listed (`prisma migrate deploy` would otherwise apply a folder nobody expected).
 *   - `backfills`: step ids of the launch backfill registry, a subsequence of BACKFILL_STEP_IDS (plan §6.5 order).
 *   - `flags`: the flags at 100 % (§7.10); for the selected variant each is a registry key or a known later-phase key.
 *   - `smokeTags`, `urlClasses` (§8.7 classes; `chain` and `soft404` are never allowed), `lockTimeoutWaivers` (each a
 *     listed migration with a reason in `reasons`).
 *
 * CLI (read-only, prints names only): `pnpm --filter web exec tsx scripts/launch/lib/variant.ts --check [--all]`
 * exits 1 when the selected variant (or, with --all, any variant) has an error.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";

export const VARIANT_IDS = ["full", "early", "launch-a"] as const;
export type VariantId = (typeof VARIANT_IDS)[number];

/** The 17 folders production already has (the old site's history; preflight's target check expects exactly these). */
export const BASELINE_MIGRATIONS: readonly string[] = [
  "20251020183053_init_complete_schema",
  "20251101000000_remove_invite_code",
  "20251229164010_chess_battle_migration",
  "20260115122112_add_chess_positions_table",
  "20260115124049_add_chess_position_to_game",
  "20260120172333_add_legends_table",
  "20260121112833_add_is_visible_to_legends",
  "20260121113527_change_is_visible_default_to_false",
  "20260124082415_add_unique_constraint_to_legend_name",
  // A committed migration folder of the old site (its previous billing provider's customer column): never renamed.
  "20260217000000_add_dodo_customer_id",
  "20260308000000_sync_catchup",
  "20260308031502_remove_wallet_system",
  "20260310140650_add_explanation_fields",
  "20260312212505_add_opening_explanation_columns",
  "20260313014347_add_opening_id_to_game",
  "20260910000000_add_subscription_entitlement",
  "20261101000000_add_free_trial",
];

/** Folders of phases merged after this branch (Phase 12, interface check N40): allowed missing unless `full` is selected. */
export const KNOWN_LATER_PHASE_MIGRATIONS: Readonly<Record<string, string>> = {
  "20261203100000_m12_tournaments_admin": "P12",
  "20261203100100_m12v_validate_tournament_host_fk": "P12",
  // P12 FIX-1 (verify-1 re-run N4): the join order as an integer, SET lock_timeout '5s' in the file.
  "20261203100200_m12j_join_order_integer": "P12",
};

/** Flag keys registered by a phase merged after this branch (Phase 12): accepted although absent from the registry. */
export const KNOWN_LATER_PHASE_FLAGS: Readonly<Record<string, string>> = {
  "tournaments-v3": "P12",
  "admin-v3": "P12",
};

/** Launch backfill steps in plan §6.5 order (the registry of WEB/scripts/launch/lib/backfill-steps.ts uses these ids). */
export const BACKFILL_STEP_IDS = [
  "system-users", // 1  B-L1
  "play-columns", // 2  B1 + B2
  "onboarding", // 3  B6
  "trial-ledger", // 4  B9
  "linked-accounts", // 5  B5 (without --queue-imports)
  "opening-epd", // 6
  "catalog-keys", // 7  B3
  "explanations-to-r2", // 8  B4
  "learn-content", // 9  B11, J7, J8
  "player-ratings", // 10
  "account-backfills", // 11 B8, B12, B13
  "tournaments", // 12 B7 (P12)
  "clerk-claims", // 13
  "reconcile-billing", // 14 B-L2 (through the billing seam)
  "bank-weakness", // 15 B6-W, B-M5-1
  "milestones", // 16 B14, after opening
  "legacy-analysis", // 17 D14
  "first-imports", // 18 OD-8
  "posthog-alias", // 19 B-L3
] as const;
export type BackfillStepId = (typeof BACKFILL_STEP_IDS)[number];

/** URL parity classes (plan §8.7). `chain` and `soft404` always fail; `gone` only for documented removals. */
export const URL_CLASSES = ["ok", "moved", "gated", "chain", "soft404", "gone"] as const;
const FAIL_CLASSES = new Set(["chain", "soft404"]);

const MIGRATION_NAME = /^\d{14}_[a-z0-9_]+$/;

export const VariantSelectionSchema = z.strictObject({ variant: z.enum(VARIANT_IDS) });

export const VariantFileSchema = z.strictObject({
  $comment: z.string().optional(),
  id: z.enum(VARIANT_IDS),
  migrations: z.array(z.string().regex(MIGRATION_NAME)).min(1),
  backfills: z.array(z.enum(BACKFILL_STEP_IDS)).min(1),
  flags: z.array(z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)),
  smokeTags: z.array(z.string().regex(/^@[a-z0-9-]+$/)).min(1),
  urlClasses: z.record(z.string().regex(/^[a-z0-9-]+$/), z.array(z.enum(URL_CLASSES)).min(1)),
  lockTimeoutWaivers: z.array(z.string().regex(MIGRATION_NAME)),
  reasons: z.record(z.string(), z.string().min(20)),
});
export type VariantFile = z.infer<typeof VariantFileSchema>;

export interface LaunchVariant extends VariantFile {
  /** Listed folders not in the tree yet (known later-phase folders, selected variant not `full`). */
  pendingMigrations: string[];
  /** Listed flags not in the registry yet (known later-phase flags). */
  pendingFlags: string[];
  warnings: string[];
}

export interface VariantCheck {
  id: VariantId;
  selected: boolean;
  errors: string[];
  warnings: string[];
  pendingMigrations: string[];
  pendingFlags: string[];
}

export class VariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VariantError";
  }
}

/** The repository root (this file lives in apps/web/scripts/launch/lib). */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

export interface VariantPaths {
  /** Repository root; `launch/` and `packages/db/prisma/migrations` are resolved from it. */
  root?: string;
  /** Overrides the migrations directory (tests). */
  migrationsDir?: string;
  /** Registry flag keys (default: the web flag registry). */
  flagKeys?: readonly string[];
}

function readJson(file: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    throw new VariantError(`cannot read ${file}`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new VariantError(`${file} is not valid JSON`);
  }
}

function zodIssues(file: string, error: z.ZodError): string {
  return `${file}: ` + error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
}

export function migrationsDirOf(opts: VariantPaths = {}): string {
  return opts.migrationsDir ?? path.join(opts.root ?? REPO_ROOT, "packages/db/prisma/migrations");
}

/** Migration folder names on disk (sorted). */
export function migrationFolders(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && MIGRATION_NAME.test(d.name))
    .map((d) => d.name)
    .sort();
}

async function registryFlagKeys(): Promise<readonly string[]> {
  const mod = await import("../../../lib/flags/registry/index");
  return mod.FLAG_KEYS as readonly string[];
}

/** The id `launch/variant.json` selects. */
export function selectedVariantId(opts: VariantPaths = {}): VariantId {
  const file = path.join(opts.root ?? REPO_ROOT, "launch/variant.json");
  const parsed = VariantSelectionSchema.safeParse(readJson(file));
  if (!parsed.success) throw new VariantError(zodIssues(file, parsed.error));
  return parsed.data.variant;
}

/** Parses one variant file with zod (no tree checks). */
export function readVariantFile(id: VariantId, opts: VariantPaths = {}): VariantFile {
  const file = path.join(opts.root ?? REPO_ROOT, "launch/variants", `${id}.json`);
  const parsed = VariantFileSchema.safeParse(readJson(file));
  if (!parsed.success) throw new VariantError(zodIssues(file, parsed.error));
  if (parsed.data.id !== id) throw new VariantError(`${file}: id ${parsed.data.id} does not match the file name`);
  return parsed.data;
}

/**
 * Checks a parsed variant against the tree. `selected` is the variant launch/variant.json names: only then are the
 * on-disk completeness and the registry-flag rules applied, and only then must a known later-phase folder exist when
 * it is `full`.
 */
export function checkVariant(
  v: VariantFile,
  ctx: { selected: VariantId; folders: readonly string[]; flagKeys: readonly string[] },
): VariantCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pendingMigrations: string[] = [];
  const pendingFlags: string[] = [];
  const isSelected = v.id === ctx.selected;
  const onDisk = new Set(ctx.folders);
  const baseline = new Set(BASELINE_MIGRATIONS);

  // migrations: ascending, unique, no baseline folder, exist (or known-later and allowed pending).
  v.migrations.forEach((m, i) => {
    if (i > 0 && m <= v.migrations[i - 1]!) errors.push(`migrations: ${m} is not after ${v.migrations[i - 1]} (strictly ascending, no duplicates)`);
    if (baseline.has(m)) errors.push(`migrations: ${m} is a baseline folder (production already has it)`);
    if (onDisk.has(m)) return;
    const later = KNOWN_LATER_PHASE_MIGRATIONS[m];
    if (later && ctx.selected !== "full") {
      pendingMigrations.push(m);
      warnings.push(`migrations: ${m} (${later}) is not in the tree yet; allowed while the selected variant is ${ctx.selected}`);
    } else if (later) {
      errors.push(`migrations: ${m} (${later}) is missing; the selected variant is full, so ${later} must be merged first`);
    } else {
      errors.push(`migrations: folder ${m} does not exist`);
    }
  });
  for (const b of BASELINE_MIGRATIONS) {
    if (!onDisk.has(b)) errors.push(`baseline folder ${b} is missing from the tree`);
  }
  if (isSelected) {
    const listed = new Set(v.migrations);
    for (const f of ctx.folders) {
      if (!baseline.has(f) && !listed.has(f)) {
        errors.push(`migrations: folder ${f} is in the tree but not in variant ${v.id} (migrate deploy would apply it)`);
      }
    }
  }

  // backfills: a subsequence of the canonical order.
  let last = -1;
  const seen = new Set<string>();
  for (const b of v.backfills) {
    const idx = BACKFILL_STEP_IDS.indexOf(b);
    if (seen.has(b)) errors.push(`backfills: ${b} is listed twice`);
    else if (idx < last) errors.push(`backfills: ${b} is out of the plan §6.5 order`);
    seen.add(b);
    last = Math.max(last, idx);
  }

  // flags.
  const flagSet = new Set<string>();
  const known = new Set(ctx.flagKeys);
  for (const f of v.flags) {
    if (flagSet.has(f)) errors.push(`flags: ${f} is listed twice`);
    flagSet.add(f);
    if (!isSelected || known.has(f)) continue;
    if (KNOWN_LATER_PHASE_FLAGS[f]) {
      pendingFlags.push(f);
      warnings.push(`flags: ${f} (${KNOWN_LATER_PHASE_FLAGS[f]}) is not registered yet`);
    } else {
      errors.push(`flags: ${f} is not a registered flag key`);
    }
  }

  // smoke tags.
  if (!v.smokeTags.includes("@prod-smoke")) errors.push("smokeTags: @prod-smoke is missing");
  if (new Set(v.smokeTags).size !== v.smokeTags.length) errors.push("smokeTags: duplicate tag");

  // url classes.
  for (const [group, classes] of Object.entries(v.urlClasses)) {
    for (const c of classes) {
      if (FAIL_CLASSES.has(c)) errors.push(`urlClasses.${group}: ${c} is a failing class and can never be allowed`);
    }
    if (new Set(classes).size !== classes.length) errors.push(`urlClasses.${group}: duplicate class`);
  }

  // lock_timeout waivers.
  const listed = new Set(v.migrations);
  for (const w of v.lockTimeoutWaivers) {
    if (!listed.has(w)) errors.push(`lockTimeoutWaivers: ${w} is not one of the variant's migrations`);
    if (!v.reasons[w]) errors.push(`lockTimeoutWaivers: ${w} has no reason in reasons`);
  }
  for (const k of Object.keys(v.reasons)) {
    if (!v.lockTimeoutWaivers.includes(k)) errors.push(`reasons: ${k} is not a waived migration`);
  }

  return { id: v.id, selected: isSelected, errors, warnings, pendingMigrations, pendingFlags };
}

/** Validates every variant file (the selected one with the full tree rules). */
export async function checkAllVariants(opts: VariantPaths = {}): Promise<VariantCheck[]> {
  const selected = selectedVariantId(opts);
  const folders = migrationFolders(migrationsDirOf(opts));
  const flagKeys = opts.flagKeys ?? (await registryFlagKeys());
  return VARIANT_IDS.map((id) => {
    try {
      return checkVariant(readVariantFile(id, opts), { selected, folders, flagKeys });
    } catch (err) {
      const msg = err instanceof VariantError ? err.message : String(err);
      return { id, selected: id === selected, errors: [msg], warnings: [], pendingMigrations: [], pendingFlags: [] };
    }
  });
}

/**
 * Loads and validates the selected variant (or `opts.variant`, checked as if it were selected). Throws VariantError
 * listing every problem; returns the file plus what is pending.
 */
export async function loadVariant(opts: VariantPaths & { variant?: VariantId } = {}): Promise<LaunchVariant> {
  const id = opts.variant ?? selectedVariantId(opts);
  const v = readVariantFile(id, opts);
  const folders = migrationFolders(migrationsDirOf(opts));
  const flagKeys = opts.flagKeys ?? (await registryFlagKeys());
  const check = checkVariant(v, { selected: id, folders, flagKeys });
  if (check.errors.length > 0) {
    throw new VariantError(`launch variant ${id} is invalid:\n  - ${check.errors.join("\n  - ")}`);
  }
  return { ...v, pendingMigrations: check.pendingMigrations, pendingFlags: check.pendingFlags, warnings: check.warnings };
}

async function main(argv: string[]): Promise<number> {
  const all = argv.includes("--all");
  const unknown = argv.filter((a) => a !== "--all" && a !== "--check");
  if (unknown.length > 0) {
    console.error(`variant: unknown argument ${unknown[0]} (use --check [--all])`);
    return 2;
  }
  const checks = await checkAllVariants();
  let failed = false;
  for (const c of checks) {
    const mark = c.errors.length === 0 ? "ok " : "ERR";
    console.log(`${mark} ${c.id}${c.selected ? " (selected)" : ""}: ${c.errors.length} error(s), ${c.warnings.length} warning(s)`);
    for (const e of c.errors) console.log(`    error: ${e}`);
    for (const w of c.warnings) console.log(`    warn:  ${w}`);
    if (c.errors.length > 0 && (all || c.selected)) failed = true;
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof VariantError ? err.message : err);
      process.exit(1);
    },
  );
}
