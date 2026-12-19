// Launch variant loader (phase-13 plan §2.4, D20; interface check AD-3, AD-5; P13-D1).
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  BACKFILL_STEP_IDS,
  BASELINE_MIGRATIONS,
  KNOWN_LATER_PHASE_MIGRATIONS,
  REPO_ROOT,
  VARIANT_IDS,
  VariantError,
  checkAllVariants,
  checkVariant,
  loadVariant,
  migrationFolders,
  readVariantFile,
  selectedVariantId,
  type VariantFile,
} from "./variant";

const MIGRATIONS = path.join(REPO_ROOT, "packages/db/prisma/migrations");
const P12 = Object.keys(KNOWN_LATER_PHASE_MIGRATIONS);

/** A scratch repo root with launch/ copied and a migrations dir holding `folders`. */
function scratchRoot(folders: readonly string[], selected = "early"): string {
  const root = mkdtempSync(path.join(tmpdir(), "p13-variant-"));
  cpSync(path.join(REPO_ROOT, "launch/variants"), path.join(root, "launch/variants"), { recursive: true });
  writeFileSync(path.join(root, "launch/variant.json"), JSON.stringify({ variant: selected }));
  for (const f of folders) mkdirSync(path.join(root, "packages/db/prisma/migrations", f), { recursive: true });
  return root;
}
const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function treeFor(v: VariantFile, extra: readonly string[] = []): string[] {
  return [...BASELINE_MIGRATIONS, ...v.migrations.filter((m) => !P12.includes(m)), ...extra];
}

describe("launch variant files in the repository", () => {
  it("launch/variant.json selects full (AD-3: Phase 12 merged with the Phase 13 merge onto dev)", () => {
    assert.equal(selectedVariantId(), "full");
    assert.deepEqual(JSON.parse(readFileSync(path.join(REPO_ROOT, "launch/variant.json"), "utf8")), { variant: "full" });
  });

  it("the baseline is exactly the first 17 folders of the tree", () => {
    assert.deepEqual(migrationFolders(MIGRATIONS).slice(0, 17), [...BASELINE_MIGRATIONS]);
  });

  it("every variant parses, and the selected one passes every tree check", async () => {
    const checks = await checkAllVariants();
    assert.deepEqual(checks.map((c) => c.id), [...VARIANT_IDS]);
    for (const c of checks) assert.deepEqual(c.errors, [], `${c.id}: ${c.errors.join("; ")}`);
    const v = await loadVariant();
    assert.equal(v.id, "full");
    assert.deepEqual(v.pendingMigrations, []);
  });

  it("full = early + B7 and the P12 flags; both list the three P12 folders (N40 and P12 FIX-1's m12j) since the merge", () => {
    const full = readVariantFile("full");
    const early = readVariantFile("early");
    const p12 = full.migrations.filter((m) => KNOWN_LATER_PHASE_MIGRATIONS[m] === "P12");
    assert.deepEqual(p12, [
      "20261203100000_m12_tournaments_admin",
      "20261203100100_m12v_validate_tournament_host_fk",
      "20261203100200_m12j_join_order_integer",
    ]);
    // Phase 12 is in the tree (the Phase 13 merge onto dev): migrate deploy applies its expand-only folders whatever the
    // variant, so Early lists them too and differs from Full only by B7, the two flags and the tournament smoke rows.
    assert.deepEqual(early.migrations, full.migrations);
    for (const m of p12) assert.ok(migrationFolders(MIGRATIONS).includes(m), `${m} is in the tree`);
    assert.deepEqual(full.backfills, [...BACKFILL_STEP_IDS]);
    assert.deepEqual(early.backfills, BACKFILL_STEP_IDS.filter((b) => b !== "tournaments"));
    assert.deepEqual(full.flags.filter((f) => !early.flags.includes(f)), ["tournaments-v3", "admin-v3"]);
    assert.ok(!early.smokeTags.includes("@smoke-tournaments") && full.smokeTags.includes("@smoke-tournaments"));
  });

  it("every variant waives lock_timeout for m10_billing_order only, with a reason", () => {
    for (const id of VARIANT_IDS) {
      const v = readVariantFile(id);
      assert.deepEqual(v.lockTimeoutWaivers, ["20261202100500_m10_billing_order"]);
      assert.match(v.reasons["20261202100500_m10_billing_order"] ?? "", /lock_timeout/);
    }
  });

  it("launch-a: no P6, P8 or P12 folder, keeps m9 (user_settings) and C3/C3v; plan §2.4 backfills and flags", () => {
    const a = readVariantFile("launch-a");
    for (const m of a.migrations) assert.doesNotMatch(m, /_m6_|_m8b?_|_m12v?_/);
    assert.ok(a.migrations.includes("20261118090000_m9_play_challenges_ratings"));
    assert.ok(a.migrations.includes("20261202100200_c3_user_fk_set_null") && a.migrations.includes("20261202100300_c3v_validate_user_fks"));
    assert.deepEqual(a.backfills, [
      "system-users", "play-columns", "onboarding", "trial-ledger", "linked-accounts", "opening-epd",
      "account-backfills", "clerk-claims", "reconcile-billing", "bank-weakness", "legacy-analysis", "first-imports", "posthog-alias",
    ]);
    for (const f of ["weakness", "learn-v3", "play-hub-v3", "tournaments-v3", "admin-v3"]) assert.ok(!a.flags.includes(f), f);
    assert.deepEqual(a.urlClasses["sitemap-openings"], ["ok", "moved"]);
  });
});

describe("checkVariant rules", () => {
  const full = readVariantFile("full");
  const early = readVariantFile("early");
  const flagKeys = [...full.flags.filter((f) => f !== "tournaments-v3" && f !== "admin-v3")];

  it("P12 folders may be missing while early or launch-a is selected, never when full is", () => {
    const folders = treeFor(full);
    const asEarly = checkVariant(full, { selected: "early", folders, flagKeys });
    assert.deepEqual(asEarly.errors, []);
    assert.deepEqual(asEarly.pendingMigrations, P12);
    const asLaunchA = checkVariant(full, { selected: "launch-a", folders, flagKeys });
    assert.deepEqual(asLaunchA.pendingMigrations, P12);
    const asFull = checkVariant(full, { selected: "full", folders, flagKeys });
    assert.equal(asFull.errors.filter((e) => /P12\) is missing; the selected variant is full/.test(e)).length, P12.length);
    assert.equal(P12.length, 3);
    const merged = checkVariant(full, { selected: "full", folders: [...folders, ...P12].sort(), flagKeys: [...flagKeys, "tournaments-v3", "admin-v3"] });
    assert.deepEqual(merged.errors, []);
  });

  it("a missing folder that is not a known later-phase folder is an error under any selection", () => {
    const folders = treeFor(early).filter((f) => f !== "20261117000000_m6_weakness");
    const r = checkVariant(early, { selected: "full", folders, flagKeys });
    assert.ok(r.errors.some((e) => e === "migrations: folder 20261117000000_m6_weakness does not exist"));
  });

  it("the selected variant must list every folder on disk after the baseline", () => {
    const r = checkVariant(early, { selected: "early", folders: treeFor(early, ["20261299000000_m99_surprise"]), flagKeys });
    assert.ok(r.errors.some((e) => /20261299000000_m99_surprise is in the tree but not in variant early/.test(e)));
    // A variant that is not selected (another SHA's list) is not held to the tree's extra folders.
    const a = readVariantFile("launch-a");
    assert.deepEqual(checkVariant(a, { selected: "early", folders: treeFor(early), flagKeys }).errors, []);
  });

  it("order, duplicates and baseline folders are refused", () => {
    const swapped = { ...early, migrations: [early.migrations[1]!, early.migrations[0]!, ...early.migrations.slice(2)] };
    assert.ok(checkVariant(swapped, { selected: "early", folders: treeFor(early), flagKeys }).errors.some((e) => /strictly ascending/.test(e)));
    const withBase = { ...early, migrations: [BASELINE_MIGRATIONS[16]!, ...early.migrations] };
    assert.ok(checkVariant(withBase, { selected: "early", folders: treeFor(early), flagKeys }).errors.some((e) => /baseline folder/.test(e)));
  });

  it("backfills follow the plan §6.5 order without repeats", () => {
    const bad = { ...early, backfills: ["play-columns", "system-users"] as VariantFile["backfills"] };
    assert.ok(checkVariant(bad, { selected: "early", folders: treeFor(early), flagKeys }).errors.some((e) => /out of the plan §6.5 order/.test(e)));
    const dup = { ...early, backfills: ["system-users", "system-users"] as VariantFile["backfills"] };
    assert.ok(checkVariant(dup, { selected: "early", folders: treeFor(early), flagKeys }).errors.some((e) => /listed twice/.test(e)));
  });

  it("flags: unknown keys fail for the selected variant; P12 keys are pending, not errors", () => {
    const r = checkVariant(full, { selected: "full", folders: [...treeFor(full), ...P12].sort(), flagKeys });
    assert.deepEqual(r.pendingFlags, ["tournaments-v3", "admin-v3"]);
    const typo = { ...early, flags: [...early.flags, "trian"] };
    assert.ok(checkVariant(typo, { selected: "early", folders: treeFor(early), flagKeys }).errors.includes("flags: trian is not a registered flag key"));
  });

  it("url classes: chain and soft404 can never be allowed; waivers need a listed migration and a reason", () => {
    const chain = { ...early, urlClasses: { ...early.urlClasses, "legacy-game": ["gated", "chain"] as VariantFile["urlClasses"][string] } };
    assert.ok(checkVariant(chain, { selected: "early", folders: treeFor(early), flagKeys }).errors.some((e) => /chain is a failing class/.test(e)));
    const waiver = { ...early, lockTimeoutWaivers: ["20261299000000_m99_x"], reasons: {} };
    const errs = checkVariant(waiver, { selected: "early", folders: treeFor(early), flagKeys }).errors;
    assert.ok(errs.some((e) => /not one of the variant's migrations/.test(e)) && errs.some((e) => /has no reason/.test(e)));
    const noProd = { ...early, smokeTags: ["@smoke-public"] };
    assert.ok(checkVariant(noProd, { selected: "early", folders: treeFor(early), flagKeys }).errors.includes("smokeTags: @prod-smoke is missing"));
  });
});

describe("loadVariant on a scratch tree", () => {
  it("throws VariantError with every problem, and zod rejects unknown fields and ids", async () => {
    const early = readVariantFile("early");
    const root = scratchRoot(treeFor(early).filter((f) => f !== "20261111000000_m3_analysis_review"));
    roots.push(root);
    await assert.rejects(loadVariant({ root, flagKeys: early.flags }), (e: unknown) => {
      assert.ok(e instanceof VariantError);
      assert.match(e.message, /folder 20261111000000_m3_analysis_review does not exist/);
      return true;
    });
    writeFileSync(path.join(root, "launch/variant.json"), JSON.stringify({ variant: "launchA" }));
    assert.throws(() => selectedVariantId({ root }), VariantError);
    const file = path.join(root, "launch/variants/early.json");
    writeFileSync(file, JSON.stringify({ ...early, extra: 1 }));
    assert.throws(() => readVariantFile("early", { root }), /extra|Unrecognized/);
    writeFileSync(file, JSON.stringify({ ...early, id: "full" }));
    assert.throws(() => readVariantFile("early", { root }), /does not match the file name/);
    writeFileSync(file, JSON.stringify({ ...early, backfills: ["system-users", "nope"] }));
    assert.throws(() => readVariantFile("early", { root }), VariantError);
  });

  it("selecting full on a tree without P12 refuses to load; the same tree loads as early", async () => {
    const full = readVariantFile("full");
    const root = scratchRoot(treeFor(full), "full");
    roots.push(root);
    await assert.rejects(loadVariant({ root, flagKeys: full.flags }), /P12\) is missing; the selected variant is full/);
    const early = await loadVariant({ root, variant: "early", flagKeys: full.flags });
    assert.equal(early.id, "early");
  });
});
