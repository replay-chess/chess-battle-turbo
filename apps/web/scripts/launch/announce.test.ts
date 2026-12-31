/**
 * announce.ts, the parts that need no database (phase-13 plan §8.8, §12.1 `announce` row): the two committed copy files
 * parse and render as plain text with a one-line subject (no CR/LF), the suppression list holds hashes only, the
 * greeting and masking helpers, the `hash` command, and the refusals that happen before any database is opened. The
 * database half (recipients, budget, cursor, sending through the transport) is announce.int.test.ts on a real Postgres.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { trialLedgerEmailHash } from "../../lib/billing/trial-ledger";
import { AnnounceError, greetingName, loadTemplate, main, maskEmail, parseSuppression, parseTemplate, render, SUPPRESS_FILE, type Io } from "./announce";
import { REPO_ROOT } from "./lib/variant";

const PEPPER = "p13h-test-pepper-0123456789abcdef0123456789abcdef";
const VALUES = { name: "Ada", launchDate: "Sunday 15 March", siteUrl: "https://www.playchess.tech", privacyUrl: "https://www.playchess.tech/privacy", connectUrl: "https://www.playchess.tech/settings/connected" };

const sink = () => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l) };
  return { io, out, err };
};

describe("copy files (apps/web/content/emails/launch-{a,b}.txt)", () => {
  for (const c of ["a", "b"] as const) {
    it(`launch-${c}: plain text, one-line subject, every placeholder filled`, () => {
      const t = loadTemplate(c);
      const { subject, text } = render(t, VALUES);
      assert.ok(!/[\r\n]/.test(subject));
      assert.ok(subject.length > 10 && subject.length <= 200);
      assert.ok(!text.includes("{{"));
      assert.ok(!/<\/?[a-z][^>]*>/i.test(text));
      assert.ok(!text.includes("\r"));
      assert.match(text, /^Hi Ada,/);
      assert.ok(!/!/.test(subject + text), "no exclamation marks (design system voice)");
    });
  }
  it("campaign A names the date, what carries over and the privacy policy; B links Chess.com and Lichess", () => {
    const a = render(loadTemplate("a"), VALUES).text;
    assert.match(a, /Sunday 15 March/);
    assert.match(a, /sign-in/i);
    assert.match(a, /games/);
    assert.match(a, /membership/);
    assert.ok(a.includes("https://www.playchess.tech/privacy"));
    const b = render(loadTemplate("b"), VALUES);
    assert.match(b.subject, /live/);
    assert.ok(b.text.includes("https://www.playchess.tech/settings/connected"));
    assert.match(b.text, /Chess\.com/);
    assert.match(b.text, /Lichess/);
  });
});

describe("template rules", () => {
  it("refuses HTML, unknown placeholders, a name in the subject and a missing Subject line", () => {
    assert.throws(() => parseTemplate("Subject: Hi\n\n<p>x</p>\n"), /plain text/);
    assert.throws(() => parseTemplate("Subject: Hi\n\nHello {{email}}\n"), /unknown placeholder/);
    assert.throws(() => parseTemplate("Subject: Hi {{name}}\n\nx\n"), /must not carry/);
    assert.throws(() => parseTemplate("Hello\n\nx\n"), /Subject/);
  });
  it("a CRLF file parses; a subject that would carry CR or LF after filling is refused", () => {
    const t = parseTemplate("Subject: Moving on {{launchDate}}\r\n\r\nBody\r\n");
    assert.equal(t.subject, "Moving on {{launchDate}}");
    assert.throws(() => render(t, { ...VALUES, launchDate: "Sunday\r\nBcc: x@y" }), (e: unknown) => e instanceof AnnounceError && /CR or LF/.test(e.message));
  });
});

describe("suppression list", () => {
  it("hashes only: comments and blank lines ignored, anything else must be 64 hex", () => {
    const h = trialLedgerEmailHash("Someone+tag@GoogleMail.com", PEPPER);
    assert.deepEqual([...parseSuppression(`# c\n\n${h}\n`)], [h]);
    assert.throws(() => parseSuppression("# c\nsomeone@example.com\n"), /:2: not a 64-character/);
  });
  it("the committed file parses (and holds no address)", () => {
    const text = readFileSync(path.join(REPO_ROOT, SUPPRESS_FILE), "utf8");
    parseSuppression(text);
    assert.ok(!/[^\s#]+@[^\s]+\.[a-z]{2,}/i.test(text.split("\n").filter((l) => !l.startsWith("#")).join("\n")));
  });
  it("`hash` prints the trial-ledger hash of the address on stdin (normalised: case, +tag, googlemail)", async () => {
    const { io, out } = sink();
    assert.equal(await main(["hash"], { env: { HASH_PEPPER: PEPPER }, io, readStdin: async () => " Some.One+launch@googlemail.com \n" }), 0);
    assert.equal(out[0], trialLedgerEmailHash("someone@gmail.com", PEPPER));
  });
});

describe("helpers", () => {
  it("greetingName keeps the first word, drops control characters, falls back to 'there'", () => {
    assert.equal(greetingName("Magnus Carlsen"), "Magnus");
    assert.equal(greetingName("  "), "there");
    assert.equal(greetingName(null), "there");
    assert.equal(greetingName("Eve\r\nBcc: x"), "Eve");
    assert.equal(greetingName("x".repeat(41)), "there");
  });
  it("maskEmail shows the first character and the domain only", () => {
    assert.equal(maskEmail("ada@example.com"), "a***@example.com");
    assert.equal(maskEmail("bad"), "***");
  });
});

describe("refusals before any database is opened", () => {
  const cases: [string[], RegExp][] = [
    [[], /--campaign a\|b is required/],
    [["--campaign", "c"], /--campaign a\|b/],
    [["--campaign", "a"], /needs --date/],
    [["--campaign", "a", "--date", "x\ny"], /one short line/],
    [["--campaign", "b", "--limit", "71"], /--limit takes 1\.\.70/],
    [["--campaign", "b", "--limit", "0"], /--limit takes/],
    [["--campaign", "b", "--to", "x@y.z"], /unknown argument --to/],
  ];
  for (const [argv, re] of cases) {
    it(`${argv.join(" ") || "(no arguments)"} → exit 2`, async () => {
      let opened = 0;
      const { io, err } = sink();
      const code = await main(argv, {
        env: {},
        io,
        openDb: async () => {
          opened++;
          throw new Error("must not open");
        },
      });
      assert.equal(code, 2);
      assert.match(err.join("\n"), re);
      assert.equal(opened, 0);
    });
  }
});
