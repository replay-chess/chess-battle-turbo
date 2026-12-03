import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GRACE_STATUSES, TERMINAL_STATUSES } from "../../../../apps/web/lib/billing/entitlement-rules";
import {
  ENTITLED_ACTIVE_STATUS,
  ENTITLED_GRACE_STATUSES,
  ENTITLED_SCHEDULED_CANCEL_STATUS,
  UTC_NOW_SQL,
  countEntitledSql,
  entitledSql,
  entitledSqlText,
} from "./entitled-sql";

// The agreement on real rows is test/m7.int.test.ts ("entitled-sql agrees with isEntitled"); these pin the shape.
describe("entitled-sql", () => {
  it("mirrors the web's status lists (entitlement-rules.ts is the source of truth)", () => {
    assert.deepEqual([...ENTITLED_GRACE_STATUSES], [...GRACE_STATUSES]);
    assert.ok(TERMINAL_STATUSES.includes(ENTITLED_SCHEDULED_CANCEL_STATUS), "cancelled is terminal unless scheduled");
    assert.equal(ENTITLED_ACTIVE_STATUS, "active");
  });

  it("text form: the three arms, the database clock by default, an alias and a $n clock on request", () => {
    const text = entitledSqlText();
    assert.equal(
      text,
      `COALESCE(u."subscriptionStatus" = 'active' OR (u."subscriptionStatus" = 'cancelled' AND u."cancelAtPeriodEnd" AND u."currentPeriodEnd" > ${UTC_NOW_SQL})` +
        ` OR (u."subscriptionStatus" IN ('on_hold', 'past_due') AND u."currentPeriodEnd" > ${UTC_NOW_SQL}), false)` +
        // P10 (D6): the pause window.
        ` AND NOT COALESCE(u."pausedFrom" <= ${UTC_NOW_SQL} AND ${UTC_NOW_SQL} < u."pausedUntil", false)`,
    );
    assert.match(entitledSqlText("usr", "$2"), /usr\."currentPeriodEnd" > \$2\), false\) AND NOT COALESCE\(usr\."pausedFrom" <= \$2 AND \$2 < usr\."pausedUntil", false\)$/);
    assert.match(entitledSqlText("u", "$1::timestamp"), /> \$1::timestamp\), false\) AND NOT COALESCE\(u\."pausedFrom" <= \$1::timestamp AND \$1::timestamp < u\."pausedUntil", false\)$/);
  });

  it("refuses an alias or a clock that is not an identifier / the UTC clock / a $n parameter", () => {
    assert.throws(() => entitledSqlText('u"; DROP TABLE users; --'), /bad table alias/);
    assert.throws(() => entitledSqlText("u", "now()"), /UTC clock or a \$n/);
    assert.throws(() => entitledSqlText("u", "'2026-01-01'"), /UTC clock or a \$n/);
    assert.throws(() => entitledSql("1u"), /bad table alias/);
  });

  it("Prisma form: the business clock is a bound parameter, the statuses are parameters", () => {
    const at = new Date("2026-11-18T07:00:00.000Z");
    const sql = entitledSql("u", at);
    assert.equal(typeof sql.sql, "string");
    assert.ok(sql.values.includes(at.toISOString()));
    assert.ok(sql.values.includes("active") && sql.values.includes("on_hold") && sql.values.includes("past_due"));
    assert.doesNotMatch(sql.sql, /2026-11-18/);
    const count = countEntitledSql(at);
    assert.match(count.sql, /^SELECT count\(\*\)::int AS n FROM users u WHERE/);
    assert.equal(countEntitledSql().sql, `SELECT count(*)::int AS n FROM users u WHERE ${entitledSqlText()}`);
  });
});
