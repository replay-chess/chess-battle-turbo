// The P12 `?tournament=<slug>` archive filter (phase-12 plan §4.8 "Review My Games", §13 WP-F): the RSC parser and G1's
// request read it the same way, a malformed slug is dropped, it is one condition on the player row (the counts
// statement still needs no join), and it joins the ETag hash only when set. The SQL runs against Postgres in
// test/api/game-tournament.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GamesQuery } from "@repo/contracts/http/games";
import type { Prisma } from "@repo/db";
import { archiveEtag, archiveRequestOf, parseGamesFilter, withTournament } from "./archive";
import { archiveCountsSql, archivePageSql, filterConditions } from "./archive-sql";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const textOf = (sql: Prisma.Sql) => sql.strings.join("?").replace(/\s+/g, " ");

describe("?tournament= parsing", () => {
  it("the page parser keeps a slug and drops anything else", () => {
    assert.deepEqual(parseGamesFilter({ tournament: "friday-opera-arena-txc" }), { tournament: "friday-opera-arena-txc" });
    assert.deepEqual(parseGamesFilter({ tournament: " Friday-Opera-Arena-TXC " }), { tournament: "friday-opera-arena-txc" });
    assert.deepEqual(parseGamesFilter({ tournament: "friday opera" }), {});
    assert.deepEqual(parseGamesFilter({ tournament: "-bad-" }), {});
    assert.deepEqual(parseGamesFilter({ tournament: "a".repeat(81) }), {});
    assert.deepEqual(parseGamesFilter({ tournament: ["morphy-blitz-12-rta", "x"] }), { tournament: "morphy-blitz-12-rta" });
    assert.deepEqual(parseGamesFilter({ tournament: "morphy-blitz-12-rta", result: "win" }), { result: ["win"], tournament: "morphy-blitz-12-rta" });
  });

  it("G1's request carries it when the query has it (the contract field is a request to the P3 owner)", () => {
    const base = GamesQuery.parse({});
    assert.deepEqual(archiveRequestOf({ ...base, tournament: "morphy-blitz-12-rta" }).filter, { tournament: "morphy-blitz-12-rta" });
    assert.deepEqual(archiveRequestOf(base).filter, {});
    assert.deepEqual(withTournament({ moments: true }, undefined), { moments: true });
  });
});

describe("?tournament= statements", () => {
  it("one condition on game_players.tournamentId by the slug", () => {
    const conds = filterConditions({ tournament: "morphy-blitz-12-rta" });
    assert.equal(conds.length, 1);
    assert.match(textOf(conds[0]!), /gp\."tournamentId" = \(SELECT t\.id FROM tournaments t WHERE t\.slug = \?\)/);
    assert.deepEqual(conds[0]!.values, ["morphy-blitz-12-rta"]);
    const page = archivePageSql(7n, { tournament: "morphy-blitz-12-rta", result: ["win"] }, null, 30);
    assert.match(textOf(page), /AND gp\."tournamentId" = \(SELECT/);
    assert.doesNotMatch(textOf(archivePageSql(7n, {}, null, 30)), /tournamentId/);
  });

  it("the counts statement filters without joining games", () => {
    const sql = textOf(archiveCountsSql(7n, { tournament: "morphy-blitz-12-rta" }));
    assert.match(sql, /count\(\*\) FILTER \(WHERE gp\."tournamentId" = /);
    assert.doesNotMatch(sql, /JOIN games/);
  });

  it("the ETag changes with the slug and is unchanged without one", () => {
    const req = (filter: object) => ({ filter, cursor: null, limit: 30 });
    const plain = archiveEtag(4, req({}), NOW);
    assert.equal(archiveEtag(4, req({}), NOW), plain);
    const a = archiveEtag(4, req({ tournament: "morphy-blitz-12-rta" }), NOW);
    const b = archiveEtag(4, req({ tournament: "friday-opera-arena-txc" }), NOW);
    assert.notEqual(a, plain);
    assert.notEqual(a, b);
  });
});
