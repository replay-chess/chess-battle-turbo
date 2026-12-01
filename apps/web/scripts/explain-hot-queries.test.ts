// The P5 hot-query gate's plan rules (scripts/explain-hot-queries.ts): a Seq Scan over a P5 table or game_players
// fails; a full Sort over the listed tables fails; an Incremental Sort is allowed only for a declared (due, id) tie
// break; P3's review reads keep their LATERAL member pick. The query list covers §9.1's paths and every P5 index name
// comes from docs/indexes.json.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { p5HotQueries, p5IndexNames, p5PlanProblems, p6HotQueries, p9HotQueries, p9IndexNames, PURGE_BANK_MIGRATION, PURGE_BANK_STATEMENTS } from "./explain-hot-queries";

const scan = (rel: string, type = "Index Scan") => ({ "Node Type": type, "Relation Name": rel });

describe("P5 explain gate", () => {
  it("flags Seq Scans over P5 tables and Sorts over the hot ones", () => {
    assert.deepEqual(p5PlanProblems(scan("training_cards", "Seq Scan"), {}), ["Seq Scan on training_cards"]);
    assert.deepEqual(p5PlanProblems(scan("users", "Seq Scan"), {}), []);
    assert.deepEqual(p5PlanProblems({ "Node Type": "Sort", Plans: [scan("training_attempts")] }, {}), ["Sort over training_attempts"]);
    assert.deepEqual(p5PlanProblems({ "Node Type": "Sort", Plans: [scan("training_days")] }, {}), []);
  });

  it("an Incremental Sort is a tie break on `due` only where declared; P3's review reads keep their pick", () => {
    const inc = { "Node Type": "Incremental Sort", "Presorted Key": ["c.due"], Plans: [scan("training_cards")] };
    assert.deepEqual(p5PlanProblems(inc, { tieBreak: true }), []);
    assert.equal(p5PlanProblems(inc, {}).length, 1);
    const other = { "Node Type": "Incremental Sort", "Presorted Key": ["\"reviewedAt\""], Plans: [scan("training_attempts")] };
    assert.equal(p5PlanProblems(other, { tieBreak: true }).length, 1);
    assert.deepEqual(p5PlanProblems({ "Node Type": "Sort", Plans: [scan("game_players")] }, { allowSort: ["game_players"] }), []);
  });

  it("lists the §9.1 paths and the P5 indexes", () => {
    const names = p5HotQueries().map((q) => q.name);
    for (const prefix of ["R1 (a)", "R2 complete", "R2 paged", "A1 review read", "A6", "W2 due queue", "W2/W3 recently seen", "W1 locked read", "W1 batch write", "R3/W4 summary", "HOME h1", "/api/me", "W7"]) {
      assert.ok(names.some((n) => n.startsWith(prefix)), prefix);
    }
    const idx = p5IndexNames();
    for (const n of ["training_attempts_puzzle_idx", "training_cards_userId_deck_due_idx", "reports_reporterId_createdAt_idx"]) assert.ok(idx.includes(n), n);
  });

  it("plans the import purge's Mistake Bank statements as the m5c migration writes them", () => {
    // The gate explains copies of import_purge_bank's statements: each must still be in the migration, verbatim (spacing
    // aside, `INTO <variable>` dropped, PERFORM read as SELECT), so a change to the function cannot leave the gate planning an old statement.
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../packages/db/prisma/migrations", PURGE_BANK_MIGRATION, "migration.sql");
    const flat = (sql: string) => sql.replace(/\s+/g, " ").trim();
    const migration = flat(readFileSync(file, "utf8")).replace(/ INTO (touched|gone)\b/g, "").replace(/\bPERFORM 1 /g, "SELECT 1 ");
    for (const s of PURGE_BANK_STATEMENTS) assert.ok(migration.includes(flat(s.sql)), s.name);
    const names = p5HotQueries().map((q) => q.name);
    for (const s of PURGE_BANK_STATEMENTS) assert.ok(names.includes(s.name), s.name);
  });

  it("P6: plans every Weakness Profile statement (Q-W1…Q-W13) and refuses a Seq Scan over its tables", () => {
    const qs = p6HotQueries();
    const names = qs.map((q) => q.name);
    for (const id of ["Q-W1", "Q-W2", "Q-W3", "Q-W3b", "Q-W4", "Q-W5", "Q-W6", "Q-W7", "Q-W9", "Q-W10", "Q-W12", "Q-W13", "TR-12", "J4 coverage", "progress probe", "`analysis` trigger"]) {
      assert.ok(names.some((n) => n.includes(id)), id);
    }
    const point = qs.find((q) => q.name.includes("Q-W1 "))!;
    assert.deepEqual(p5PlanProblems(scan("weakness_snapshots", "Seq Scan"), point), ["Seq Scan on weakness_snapshots"]);
    assert.deepEqual(p5PlanProblems(scan("jobs", "Seq Scan"), point), ["Seq Scan on jobs"]);
    const sweep = qs.find((q) => q.name.includes("weekly roll"))!;
    assert.deepEqual(p5PlanProblems(scan("weakness_snapshots", "Seq Scan"), sweep), []);
    assert.deepEqual(p5PlanProblems(scan("game_players", "Seq Scan"), sweep), ["Seq Scan on game_players"]);
    assert.deepEqual(p5PlanProblems(scan("jobs", "Seq Scan"), sweep), ["Seq Scan on jobs"]);
  });
});

describe("P9 explain gate (phase-09 plan 9.2)", () => {
  it("adds the rating hot paths, a Seq Scan over player_ratings fails, and the M9 indexes come from protected-indexes.txt", () => {
    const names = p9HotQueries().map((q) => q.name);
    for (const prefix of ["P9 createMatchedGame", "P9 finish with the rating fragment", "P9 effective ratings"]) {
      assert.ok(names.some((n) => n.startsWith(prefix)), prefix);
    }
    assert.deepEqual(p5PlanProblems(scan("player_ratings", "Seq Scan"), {}), ["Seq Scan on player_ratings"]);
    // A member's live games: the open-games index, or the two player indexes (BitmapOr); one player index is not enough.
    const idx = (name: string) => ({ "Node Type": "Bitmap Index Scan", "Index Name": name });
    const live: string[][] = [["games_open_idx"], ["games_white_player_idx", "games_black_player_idx"]];
    assert.deepEqual(p5PlanProblems({ "Node Type": "Bitmap Heap Scan", Plans: [idx("games_open_idx")] }, { uses: [live] }), []);
    const or = { "Node Type": "BitmapOr", Plans: [idx("games_white_player_idx"), idx("games_black_player_idx")] };
    assert.deepEqual(p5PlanProblems({ "Node Type": "Bitmap Heap Scan", Plans: [or] }, { uses: [live] }), []);
    assert.deepEqual(p5PlanProblems({ "Node Type": "Bitmap Heap Scan", Plans: [idx("games_white_player_idx")] }, { uses: [live] }), [
      "does not use games_open_idx or games_white_player_idx + games_black_player_idx",
    ]);
    assert.deepEqual(p5PlanProblems(scan("games"), { uses: ["games_open_idx"] }), ["does not use games_open_idx"]);
    assert.deepEqual(p9IndexNames(), ["challenges_open_idx", "user_settings_reminder_idx", "game_players_h2h_idx", "shares_owner_created_idx"]);
  });
});
