// Journal compatibility across socket images (phase-13 plan §12.1, preflight P23, D22, drill D-oci; P2 §7.6): a
// rollback or a deploy must never lose a live game to a journal written by the other image.
//
// Fixtures: test/fixtures/journals/<tag>/*.ndjson + manifest.json, captured by test/fixtures/journals/capture.ts from
// real games played by the socket of image <tag> on a local Postgres, then crashed (the journal ahead of the row).
// This checkout carries one LOCALLY generated set (`local-f2ac48ad`, the base this phase was built on); the sets of the
// real previous production images are captured in R#1 and before each release (owner action), and release-prod.yml
// requires the previous production image's set (JOURNAL_COMPAT_REQUIRE=<tag>).
//
// Direction 1 (older file → this reader): every captured file, relocated onto fresh rows (its `open` line's ref and
// colours), restores on this build exactly as its manifest says: the plies the row did not have are pushed, or the
// game the journal ended is finished at boot.
// Direction 2 (this build's file → the older reader): when the format version is unchanged, the lines this build
// writes for a restored game use only line types the older image wrote, so the older reader folds them; when this
// build's JOURNAL_VERSION is newer, the older reader skips the file and restores from the row (the same rule this
// reader applies to a newer file, checked here on a v+1 file).
//
// Data: rows written by the product's own writers (createLiveGame via the db helpers) on rc-p13's throwaway database;
// the journals are real captures. Skips only without TEST_DATABASE_URL (the repo convention).
import { after, afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { JOURNAL_VERSION, type JournalLine } from "@repo/game-core";
import { parseJournal, snapshotLines } from "../src/persist/journal";
import { closeAllClients } from "./helpers";
import { DB_SKIP, disconnectAdmin, gameRow, makeGame, makeUser, newJournalDir, startDbServer, type DbServer } from "./db";

const ROOT = join(import.meta.dirname, "fixtures", "journals");

interface ManifestGame {
  file: string;
  what: string;
  startingFen: string | null;
  initialTimeSeconds: number;
  incrementSeconds: number;
  lineTypes: string[];
  moves: string[];
  expect: { restore: "journal" | "finished"; endMethod?: string };
}
interface Manifest {
  tag: string;
  journalVersion: number;
  capturedFromCommit: string;
  generatedLocally?: boolean;
  games: ManifestGame[];
}

function fixtureSets(): Manifest[] {
  if (!existsSync(ROOT)) return [];
  return readdirSync(ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(ROOT, d.name, "manifest.json")))
    .map((d) => JSON.parse(readFileSync(join(ROOT, d.name, "manifest.json"), "utf8")) as Manifest)
    .sort((a, b) => a.tag.localeCompare(b.tag));
}

/** The captured lines moved onto a fresh game: the `open` line names the new ref and seats; nothing else changes. */
function relocate(lines: JournalLine[], ref: string, colors: { w: string; b: string }): string {
  return `${lines.map((l) => JSON.stringify(l.t === "open" ? { ...l, ref, colors } : l)).join("\n")}\n`;
}

const SETS = fixtureSets();
// eslint-disable-next-line turbo/no-undeclared-env-vars -- a release-gate input (release-prod.yml), never a build input
const REQUIRED = process.env.JOURNAL_COMPAT_REQUIRE?.trim();

describe("journal fixtures", () => {
  test("at least one captured set is present, and the required previous image's set when one is named", () => {
    assert.ok(SETS.length > 0, `no fixture set under ${ROOT}`);
    if (REQUIRED) assert.ok(SETS.some((s) => s.tag === REQUIRED), `the previous production image's journals (${REQUIRED}) are not captured: run test/fixtures/journals/capture.ts on that tag`);
    for (const s of SETS) {
      assert.ok(Number.isInteger(s.journalVersion) && s.journalVersion >= 1, `${s.tag}: journalVersion`);
      assert.ok(s.games.length >= 3, `${s.tag}: at least the three capture scenarios`);
      for (const g of s.games) assert.ok(existsSync(join(ROOT, s.tag, g.file)), `${s.tag}/${g.file} exists`);
    }
  });
});

describe("journal compatibility (Postgres + journal)", { skip: DB_SKIP }, () => {
  const servers: DbServer[] = [];
  afterEach(async () => {
    closeAllClients();
    for (const s of servers.splice(0)) await s.close();
  });
  after(async () => {
    await disconnectAdmin();
  });

  for (const set of SETS) {
    for (const g of set.games) {
      test(`${set.tag}/${g.file}: restores on this build (${g.expect.restore})`, async () => {
        assert.ok(set.journalVersion <= JOURNAL_VERSION, `${set.tag} wrote format v${set.journalVersion}, newer than this reader's v${JOURNAL_VERSION}`);
        const lines = parseJournal(readFileSync(join(ROOT, set.tag, g.file), "utf8"));
        assert.equal(lines[0]?.t, "open", "a captured file starts with its open line");
        const [w, b] = [await makeUser("jw"), await makeUser("jb")];
        const game = await makeGame(w, b, {
          initialTimeSeconds: g.initialTimeSeconds,
          incrementSeconds: g.incrementSeconds,
          ...(g.startingFen ? { startingFen: g.startingFen } : {}),
        });
        const dir = newJournalDir();
        writeFileSync(join(dir, `${game.ref}.ndjson`), relocate(lines, game.ref, { w: w.ref, b: b.ref }));
        const server = await startDbServer({ journalDir: dir });
        servers.push(server);
        const row = await gameRow(game.id);

        if (g.expect.restore === "journal") {
          const session = server.booted.handle.registry.get(game.ref);
          assert.ok(session, "restored at boot");
          assert.deepEqual(session.state.moves, g.moves, "every ply of the journal");
          assert.ok(session.state.frozen, "frozen until both players attach");
          assert.equal(server.metrics.counts.get("ws.restore{result=journal}"), 1);
          assert.equal(row.plyCount, g.moves.length, "the plies the row lacked were pushed with one checkpoint");
          assert.equal(row.status, "IN_PROGRESS");

          // Direction 2: what this build writes for the restored game, as the older reader will read it.
          const written = snapshotLines(session.state, Date.now());
          if (set.journalVersion === JOURNAL_VERSION) {
            const unknown = [...new Set(written.map((l) => l.t))].filter((t) => !g.lineTypes.includes(t) && !set.games.some((o) => o.lineTypes.includes(t)));
            assert.deepEqual(unknown, [], `line types the ${set.tag} reader never wrote`);
          } else {
            assert.ok(JOURNAL_VERSION > set.journalVersion);
            assert.equal((written[0] as { v?: number }).v, JOURNAL_VERSION, "the newer format is announced, so the older reader skips the file");
          }
        } else {
          assert.equal(row.status, "COMPLETED", "the game the journal ended is finished at boot");
          if (g.expect.endMethod) assert.equal(row.endMethod, g.expect.endMethod);
          assert.equal(row.moves, g.moves.join(" "));
          assert.equal(server.metrics.counts.get("ws.restore{result=finished}"), 1);
        }
      });
    }
  }

  test("a journal in a NEWER format than this reader is skipped for the row (what an older image does with ours)", async () => {
    const set = SETS[0]!;
    const g = set.games.find((x) => x.expect.restore === "journal")!;
    const lines = parseJournal(readFileSync(join(ROOT, set.tag, g.file), "utf8"));
    const [w, b] = [await makeUser("nw"), await makeUser("nb")];
    const game = await makeGame(w, b, { initialTimeSeconds: g.initialTimeSeconds, incrementSeconds: g.incrementSeconds });
    const newer = lines.map((l) => (l.t === "open" ? { ...l, v: JOURNAL_VERSION + 1 } : l));
    const dir = newJournalDir();
    writeFileSync(join(dir, `${game.ref}.ndjson`), relocate(newer, game.ref, { w: w.ref, b: b.ref }));
    const server = await startDbServer({ journalDir: dir });
    servers.push(server);
    assert.equal(server.metrics.counts.get("ws.restore{result=journal_newer}"), 1);
    const row = await gameRow(game.id);
    assert.equal(row.status, "IN_PROGRESS", "not fatal: the game continues from its row");
    assert.equal(row.plyCount, 0, "nothing of the unreadable file was applied");
  });
});
