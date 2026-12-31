import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatCents, formatDateLong, formatDateShort, formatMonthName, formatPlanPrice, yearlyPerMonthCents, yearlySavePercent } from "./format";
import { yearlySavings } from "./plans";
import { formatMembershipDate } from "./subscription-action-rules";

// 12 Nov 00:30 IST = 11 Nov 19:00 UTC = 11 Nov 14:00 EST
const AT = "2026-11-11T19:00:00.000Z";

describe("formatMembershipDate(iso, locale, timeZone) (§8.1)", () => {
  it("en-GB / en-US in Asia/Kolkata and America/New_York", () => {
    assert.equal(formatMembershipDate(AT, "en-GB", "Asia/Kolkata"), "12 Nov 2026");
    assert.equal(formatMembershipDate(AT, "en-US", "Asia/Kolkata"), "Nov 12, 2026");
    assert.equal(formatMembershipDate(AT, "en-GB", "America/New_York"), "11 Nov 2026");
    assert.equal(formatMembershipDate(AT, "en-US", "America/New_York"), "Nov 11, 2026");
  });

  it("hi-IN renders the zone's calendar day with the Hindi month", () => {
    const kolkata = formatMembershipDate(AT, "hi-IN", "Asia/Kolkata");
    const newYork = formatMembershipDate(AT, "hi-IN", "America/New_York");
    assert.equal(kolkata, new Intl.DateTimeFormat("hi-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date(AT)));
    assert.match(kolkata, /^12 .+ 2026$/);
    assert.match(newYork, /^11 .+ 2026$/);
    assert.doesNotMatch(kolkata, /Nov/);
  });

  it("keeps the legacy one-argument call (en-US) and bad input", () => {
    assert.equal(formatMembershipDate("2026-09-10T12:00:00Z"), "Sep 10, 2026");
    assert.equal(formatMembershipDate(null), "—");
    assert.equal(formatMembershipDate("not a date", "en-GB", "UTC"), "—");
  });

  it("an unknown zone falls back to UTC instead of throwing", () => {
    assert.equal(formatDateLong(AT, "en-GB", "Mars/Olympus"), "11 Nov 2026");
  });
});

describe("short dates and months", () => {
  const now = new Date("2026-10-01T00:00:00Z");
  it("drops the year inside the current year, keeps it otherwise", () => {
    assert.equal(formatDateShort("2026-10-21T08:00:00Z", "en-GB", "UTC", now), "21 Oct");
    assert.equal(formatDateShort("2027-10-30T08:00:00Z", "en-GB", "UTC", now), "30 Oct 2027");
  });
  it("the current year is the zone's year (New Year's Eve in New York is already 2027 in Kolkata)", () => {
    const nye = new Date("2026-12-31T20:00:00Z");
    assert.equal(formatDateShort("2027-01-05T00:00:00Z", "en-GB", "Asia/Kolkata", nye), "5 Jan");
    assert.equal(formatDateShort("2027-01-05T00:00:00Z", "en-GB", "America/New_York", nye), "4 Jan 2027");
  });
  it("month names", () => {
    assert.equal(formatMonthName(AT, "en-GB", "Asia/Kolkata"), "November");
    assert.equal(formatMonthName("2026-11-30T19:00:00Z", "en-GB", "Asia/Kolkata"), "December");
    assert.equal(formatMonthName(null), "—");
  });
});

describe("plan figures (§8.3)", () => {
  it("save 17%", () => {
    assert.equal(yearlySavePercent(), 17);
    assert.equal(yearlySavePercent(), yearlySavings().percent, "the same figure as the pricing page");
    assert.equal(yearlySavePercent(500, 5000), 17); // 16.67 → 17
    assert.equal(yearlySavePercent(499, 5000), 16); // 16.49 → 16
    assert.equal(yearlySavePercent(1000, 10_000), 17);
    assert.equal(yearlySavePercent(1000, 10_200), 15); // 15.00
    assert.equal(yearlySavePercent(0, 5000), 0);
  });
  it("$4.17 a month", () => {
    assert.equal(yearlyPerMonthCents(), 417);
    assert.equal(formatCents(yearlyPerMonthCents()), "$4.17");
  });
  it("prices and amounts", () => {
    assert.equal(formatPlanPrice(500), "$5");
    assert.equal(formatPlanPrice(450), "$4.50");
    assert.equal(formatPlanPrice(5000), "$50");
    assert.equal(formatCents(4784), "$47.84");
    assert.equal(formatCents(-216), "−$2.16");
  });
});
