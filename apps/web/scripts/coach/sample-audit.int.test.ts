/**
 * scripts/coach/sample-audit.ts on a real Postgres (phase-07 plan §12.4 "Monthly audit", R-QA-01): answers written by
 * the product's own CO-3 pipeline are sampled by ref, their facts rebuilt by the same loaders CO-3 uses, every stored
 * sentence re-verified, split into the verifier's atomic claims, and the clauses no rule reads are listed for a human.
 * The audit's transaction is READ ONLY (Postgres refuses a write in it), stored replays and templates are never
 * sampled, and the report prints message refs and the database host only.
 *
 * Data: a member written by D1's coach world with the P3 review seed's games (G-01 vs tal_fan_77 analysed through
 * gradeAnalysis, the clean Opera game) by the seed's own persona writer; the answers are CO-3's own rows (the mock
 * provider, an outside party's stand-in), including a regenerated one and a general-thread one. Coach catalogue
 * (PROMPT_VERSION 7): the stored sentences are rendered from claims; the audit re-verifies them all the same.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PROMPT_VERSION } from "../../lib/coach/prompt";
import { askWorld, frameOf, g01Ask, type Member } from "../../test/api/coach/ask-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

describe("sample-audit (Postgres, answers written by CO-3)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = askWorld(url ?? "");
  let audit: typeof import("../../../../scripts/coach/sample-audit");
  let member: Member;
  let refs: Record<string, string>;
  const answers: Record<string, string> = {};

  before(async () => {
    await w.setup();
    audit = await import("../../../../scripts/coach/sample-audit");
    member = await w.member("audit");
    refs = await w.games(member, ["GAME", "CLEAN"]);
    const ask = async (key: string, body: unknown, fault?: string) => {
      const r = await w.ask(member, body, fault ? { fault } : {});
      assert.equal(r.status, 200, r.text);
      const meta = frameOf(r.frames, "meta");
      assert.ok(meta, `${key}: a meta frame`);
      answers[key] = meta.data.coachMessageRef;
      return meta.data;
    };
    await ask("why", g01Ask(refs.GAME!));
    await ask("clean", g01Ask(refs.CLEAN!, { ply: 30, chipKey: "why_good", question: "Why was 16.Qb8+ brilliant?" }));
    await ask("regenerated", g01Ask(refs.GAME!, { kind: "typed", chipKey: undefined, question: "What would Tal play here?" }), "unverified_once");
    await ask("general", { clientId: randomUUID(), scope: "general", kind: "typed", question: "What should I study?" });
    const replay = await ask("replay", g01Ask(refs.GAME!));
    assert.equal(replay.replay, true, "the second why_marked chip is a stored replay");
  });
  after(async () => {
    await w.teardown();
  });

  it("re-verifies every sentence of the answers the pipeline wrote", async () => {
    const out = await audit.runAudit(w.db, { refs: [answers.why!, answers.clean!, answers.regenerated!, answers.general!] });
    assert.equal(out.length, 4);
    for (const a of out) {
      assert.equal(a.noScope, null, `${a.ref}: facts rebuilt`);
      assert.ok(a.sentences.length > 0, `${a.ref}: stored sentences`);
      for (const s of a.sentences) assert.ok(s.ok, `${a.ref}: "${s.text}" ${s.reasons.join("; ")}`);
      assert.equal(audit.needsALook(a), false);
    }
    const why = out.find((a) => a.ref === answers.why)!;
    assert.equal(why.thread, "GAME");
    assert.equal(why.ply, 36);
    assert.equal(why.question, "Why was 19.Qd2 a miss?");
    assert.equal(why.model, "mock");
    assert.equal(why.promptVersion, PROMPT_VERSION);
    assert.equal(out.find((a) => a.ref === answers.regenerated)!.regenerated, true);
    assert.equal(out.find((a) => a.ref === answers.general)!.thread, "GENERAL");
  });

  it("splits sentences into the verifier's claims and lists the clauses a human must judge", async () => {
    const [why] = await audit.runAudit(w.db, { refs: [answers.why!] });
    // Coach catalogue: the mock's why_marked answer is rendered from claims (the grade, the evals, the engine's move).
    const first = why!.sentences.find((s) => s.text.startsWith("19.Qd2 was a miss"))!;
    assert.ok(first.claims.includes("move 19.Qd2") && first.claims.includes("severity miss"), first.claims.join(" · "));
    const engine = why!.sentences.find((s) => s.text.includes("Rxf5"))!;
    assert.ok(engine.claims.some((c) => /^move (19\.)?Rxf5$/.test(c)), engine.claims.join(" · "));
    const evalSentence = why!.sentences.find((s) => s.text.includes("+2.9 for White"))!;
    assert.ok(evalSentence.claims.some((c) => c.startsWith("number +2.9")), evalSentence.claims.join(" · "));
    for (const s of why!.sentences) for (const u of s.unchecked) assert.deepEqual(audit.claimsOf(u), [], `"${u}" carries no claim`);
    // A positional statement (the design's plan answer) has nothing the verifier reads: it is listed for a human.
    const positional = audit.auditSentence("Black’s bishop on g3 is then cut off from its king.", null);
    assert.deepEqual(positional.unchecked, ["Black’s bishop on g3 is then cut off from its king"]);
    assert.equal(positional.ok, false, "no scope: never reported as re-verified");
  });

  it("never samples a stored replay or a template, and samples model answers at random", async () => {
    const byRef = await audit.runAudit(w.db, { refs: [answers.replay!] });
    assert.deepEqual(byRef, [], "a stored replay is not a model answer");
    // The largest sample (500) covers every model answer of an int database, so this suite's own four are in it
    // whatever the other suites wrote first: 50 of ~160 accumulated answers left them out (ci-resume 2026-12-24).
    const sampled = await audit.runAudit(w.db, { sample: audit.MAX_SAMPLE, days: 30, seed: 0.25 });
    assert.ok(sampled.length < audit.MAX_SAMPLE, `fewer model answers than the largest sample (${sampled.length})`);
    const mine = new Set([answers.why, answers.clean, answers.regenerated, answers.general]);
    assert.equal(sampled.filter((a) => mine.has(a.ref)).length, mine.size);
    assert.ok(sampled.every((a) => a.model !== "stored" && a.model !== "template"));
  });

  it("runs in a READ ONLY transaction: a write inside it fails", async () => {
    await assert.rejects(
      w.db.$transaction(async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await tx.$executeRaw`UPDATE coach_messages SET rating = 1 WHERE "referenceId" = ${answers.why!}`;
      }),
      /read-only transaction/,
    );
    const row = await w.coachRow(answers.why!);
    assert.equal(row.rating, null, "nothing was written");
    // The audit itself issues the same SET first (the statement order is the guard).
    const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../../../../scripts/coach/sample-audit.ts", import.meta.url), "utf8"));
    assert.match(src, /\$transaction\(\s*async \(tx\) => \{\s*await tx\.\$executeRaw`SET TRANSACTION READ ONLY`;/);
  });

  it("the CLI prints refs and the host, never the URL, and exits 0 when every sentence re-verifies", async () => {
    const lines: string[] = [];
    const orig = console.log;
    console.log = (m: unknown) => void lines.push(String(m));
    let code: number;
    try {
      code = await audit.main(["--refs", `${answers.why},${answers.general}`], { DATABASE_URL: url });
    } finally {
      console.log = orig;
    }
    const text = lines.join("\n");
    assert.equal(code, 0, text);
    assert.match(text, new RegExp(answers.why!));
    // The host the URL names (ci.yml's service is localhost:5432, the local harness 127.0.0.1:<port>), never more.
    const u = new URL(url!);
    assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(u.hostname), `a loopback test database (${u.hostname})`);
    assert.ok(text.includes(`database host ${u.host}\n`) || text.endsWith(`database host ${u.host}`), text);
    assert.ok(!text.includes(url!), "the connection string is never printed");
    if (u.password) assert.ok(!text.includes(decodeURIComponent(u.password)), "nor its password");
    assert.ok(!text.includes(`${decodeURIComponent(u.username)}@`), "nor its user");
    assert.ok(!text.includes(member.email) && !text.includes(member.name), "no member identity in the report");
    assert.equal(await audit.main(["--sample", "0"], { DATABASE_URL: url }), 2);
    assert.equal(await audit.main([], {}), 2);
  });
});
