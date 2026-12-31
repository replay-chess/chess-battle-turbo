/**
 * Launch emails (phase-13 plan §8.8, §7.12, §12.1 `announce` row; interface check N21). Two plain-text service notices
 * about the account the user already has: campaign A (T-5/-4 d: the date, "sign-in, games and membership carry over",
 * the new privacy policy) and campaign B (T+60 min, members first: "We're live", what's new, linking Chess.com and
 * Lichess). Copy: `apps/web/content/emails/launch-{a,b}.txt` (first line `Subject: …`, a blank line, the body).
 *
 *   cd apps/web
 *   pnpm exec tsx scripts/launch/announce.ts --campaign a --date "Sunday 15 March"            # DRY RUN (default)
 *   pnpm exec tsx scripts/launch/announce.ts --campaign b --send                               # owner, stage B
 *   pnpm exec tsx scripts/launch/announce.ts hash < email.txt                                  # a suppression entry
 *
 * Recipients: `users WHERE "isActive" AND email IS NOT NULL AND "googleId" NOT LIKE 'system:%'`, minus the suppression
 * list `REPO/launch/email-suppress.txt` (one hash per line: `trialLedgerEmailHash`, i.e. sha256 of HASH_PEPPER and the
 * normalised address, so the public repository never holds an address), ordered members first (admins and entitled
 * members, packages/db `entitledSqlText`), then by `createdAt`, then id.
 *
 * Budget (D15): at most 70 a run and a UTC day, taken from P10's durable daily email budget
 * (`@repo/domain/notify/email-budget`: one `EMAIL_BUDGET_RESERVE_SQL` reservation per send as a bulk email, so P10's
 * transactional reserve of 20 stays free, plus the bulk month guard). A full budget stops the run without an error;
 * the next run (the next UTC day) resumes. The cursor file (`--cursor`, default
 * `REPO/launch/reports/announce-<campaign>.json`) stores the ids sent so far and the last sent id, written after every
 * send, so a run that stops for any reason resumes after the last delivered email. 250 ms between sends.
 *
 * Safety: a DRY RUN unless `--send`; `--send` with RESEND_API_KEY or EMAIL_FROM blank is a dry run too (the transport is
 * P11's `lib/email/send.ts`, which never sends without them); a real send asks for the typed line
 * `send <n> launch emails (campaign <c>)` (or `--yes`). The database host passes D1's guard (loopback, or listed in
 * LAUNCH_ALLOWED_HOSTS; Neon also needs --i-am-in-the-window). Addresses are printed masked unless `--show-emails`; the
 * cursor and the report hold user ids only. Subjects never contain CR/LF; bodies are plain text (no HTML).
 */
import { readFileSync, renameSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { EMAIL_BUDGET_BULK, EMAIL_BUDGET_MONTH_BULK } from "@repo/contracts/http/notifications.plain";
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { EMAIL_BUDGET_MONTH_SQL, EMAIL_BUDGET_RESERVE_SQL, reserveDecision } from "@repo/domain/notify/email-budget";
import { cleanSubject, sendEmail, type SendResult } from "../../lib/email/send";
import { trialLedgerEmailHash } from "../../lib/billing/trial-ledger";
import { assertDbTargetAllowed, LaunchGuardError } from "./lib/guard";
import { REPO_ROOT } from "./lib/variant";

export const CAMPAIGNS = ["a", "b"] as const;
export type Campaign = (typeof CAMPAIGNS)[number];
/** Per run and per UTC day (plan §8.8): the bulk share of P10's budget. */
export const PER_RUN_MAX = EMAIL_BUDGET_BULK;
export const SEND_GAP_MS = 250;
export const MAX_CONSECUTIVE_FAILURES = 3;
export const REPLY_TO = "hello@playchess.tech";
export const SITE_URL = "https://www.playchess.tech";
export const SUPPRESS_FILE = "launch/email-suppress.txt";
export const CONTENT_DIR = path.join(REPO_ROOT, "apps/web/content/emails");
const PLACEHOLDERS = ["name", "launchDate", "siteUrl", "privacyUrl", "connectUrl"] as const;
type Placeholder = (typeof PLACEHOLDERS)[number];

export class AnnounceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnnounceError";
  }
}

// ── Template ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Template {
  subject: string;
  body: string;
}

/** `Subject: …`, a blank line, the body. Refuses CR/LF in the subject, HTML in the body and unknown placeholders. */
export function parseTemplate(text: string, label = "template"): Template {
  const normalised = text.replace(/\r\n?/g, "\n");
  const m = /^Subject: ([^\n]+)\n\n([\s\S]+)$/.exec(normalised);
  if (!m) throw new AnnounceError(`${label}: the first line must be "Subject: …", then a blank line, then the body`);
  const subject = m[1]!.trim();
  const body = m[2]!.replace(/\s+$/, "\n");
  if (/<\/?[a-z][^>]*>/i.test(body)) throw new AnnounceError(`${label}: the body must be plain text (no HTML tags)`);
  for (const p of [...subject.matchAll(/{{\s*([a-zA-Z]+)\s*}}/g), ...body.matchAll(/{{\s*([a-zA-Z]+)\s*}}/g)]) {
    if (!(PLACEHOLDERS as readonly string[]).includes(p[1]!)) throw new AnnounceError(`${label}: unknown placeholder {{${p[1]}}}`);
  }
  if (/{{\s*name\s*}}/.test(subject)) throw new AnnounceError(`${label}: the subject must not carry the recipient's name`);
  return { subject, body };
}

export function loadTemplate(campaign: Campaign, dir = CONTENT_DIR): Template {
  const file = path.join(dir, `launch-${campaign}.txt`);
  return parseTemplate(readFileSync(file, "utf8"), path.relative(REPO_ROOT, file));
}

/** A display name for the greeting: the first word of `name`, letters only kept safe; "there" when empty. */
export function greetingName(name: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex
  const first = (name ?? "").replace(/[\u0000-\u001f\u007f<>]+/g, " ").trim().split(/\s+/)[0] ?? "";
  return first.length > 0 && first.length <= 40 ? first : "there";
}

export function render(t: Template, values: Record<Placeholder, string>): { subject: string; text: string } {
  const fill = (s: string) => s.replace(/{{\s*([a-zA-Z]+)\s*}}/g, (_, k: string) => values[k as Placeholder] ?? "");
  const subject = fill(t.subject);
  if (/[\r\n]/.test(subject)) throw new AnnounceError("a subject may not contain CR or LF");
  const clean = cleanSubject(subject);
  if (clean !== subject) throw new AnnounceError("a subject may not contain control characters or more than 200 characters");
  return { subject, text: fill(t.body) };
}

// ── Suppression ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The hashes of the suppression file (comments `#` and blank lines ignored; anything else must be 64 hex). */
export function parseSuppression(text: string, label = SUPPRESS_FILE): Set<string> {
  const out = new Set<string>();
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    if (!/^[0-9a-f]{64}$/.test(line)) throw new AnnounceError(`${label}:${i + 1}: not a 64-character lower-case hex hash (never an address)`);
    out.add(line);
  });
  return out;
}

// ── Recipients, budget, cursor ──────────────────────────────────────────────────────────────────────────────────────

export type RawDb = {
  $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(sql: string, ...values: unknown[]): Promise<number>;
};

export interface Recipient {
  id: string;
  email: string;
  name: string;
  member: boolean;
}

/** The §8.8 recipient query, members first. `scope` restricts it to those user ids (integration tests only). */
export async function listRecipients(db: RawDb, scope?: readonly string[]): Promise<Recipient[]> {
  const where = scope ? `AND u.id = ANY($1::bigint[])` : "";
  const sql = `SELECT u.id::text AS id, u.email, u.name, (u.role = 'ADMIN' OR ${entitledSqlText("u")}) AS member
FROM users u
WHERE u."isActive" AND u.email IS NOT NULL AND u."googleId" NOT LIKE 'system:%' ${where}
ORDER BY member DESC, u."createdAt", u.id`;
  const rows = scope ? await db.$queryRawUnsafe<Recipient[]>(sql, scope) : await db.$queryRawUnsafe<Recipient[]>(sql);
  return rows.map((r) => ({ id: String(r.id), email: r.email, name: r.name, member: r.member === true }));
}

/** How many bulk sends P10's budget admits right now (read-only; the same rule as the reservation SQL). */
export async function budgetLeft(db: RawDb): Promise<{ left: number; todayTotal: number; monthTotal: number }> {
  const today = (await db.$queryRawUnsafe<{ total: number; bulk: number }[]>(
    `SELECT total, bulk FROM email_budget_days WHERE day = (now() AT TIME ZONE 'UTC')::date`,
  ))[0];
  const month = Number((await db.$queryRawUnsafe<{ total: number }[]>(EMAIL_BUDGET_MONTH_SQL))[0]?.total ?? 0);
  let state = today ? { total: Number(today.total), bulk: Number(today.bulk) } : null;
  let left = 0;
  let monthTotal = month;
  for (let i = 0; i < PER_RUN_MAX; i++) {
    const d = reserveDecision({ today: state, isBulk: true, monthTotal });
    if (!d.ok) break;
    left++;
    state = { total: d.total, bulk: (state?.bulk ?? 0) + 1 };
    monthTotal++;
  }
  return { left, todayTotal: today ? Number(today.total) : 0, monthTotal: month };
}

/** One bulk reservation through P10's SQL; false = today's (or the month's) budget is used up. */
export async function reserveOne(db: RawDb): Promise<boolean> {
  const month = Number((await db.$queryRawUnsafe<{ total: number }[]>(EMAIL_BUDGET_MONTH_SQL))[0]?.total ?? 0);
  if (month >= EMAIL_BUDGET_MONTH_BULK) return false;
  const rows = await db.$queryRawUnsafe<{ total: number }[]>(EMAIL_BUDGET_RESERVE_SQL, 1);
  return rows.length > 0;
}

export interface Cursor {
  campaign: Campaign;
  /** User ids sent so far (decimal strings; never an address). */
  sentIds: string[];
  lastSentId: string | null;
  updatedAt: string;
  runs: { at: string; sent: number; failed: number; stoppedBy: StopReason }[];
}

export type StopReason = "done" | "run_limit" | "budget" | "failures" | "dry_run";

export function readCursor(file: string, campaign: Campaign): Cursor {
  if (!existsSync(file)) return { campaign, sentIds: [], lastSentId: null, updatedAt: new Date(0).toISOString(), runs: [] };
  const c = JSON.parse(readFileSync(file, "utf8")) as Cursor;
  if (c.campaign !== campaign || !Array.isArray(c.sentIds)) throw new AnnounceError(`${file} is not a cursor of campaign ${campaign}`);
  return c;
}

/** Writes the cursor atomically (a temp file renamed over it), so a crash never leaves half a file. */
export function writeCursor(file: string, c: Cursor): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(c, null, 2)}\n`);
  renameSync(tmp, file);
}

export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${email[0]}***@${email.slice(at + 1)}`;
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Plan {
  recipients: number;
  suppressed: number;
  alreadySent: number;
  remaining: Recipient[];
  budget: { left: number; todayTotal: number; monthTotal: number };
  /** This run's batch: the first min(limit, budget left) remaining recipients. */
  batch: Recipient[];
  /** The later runs at ≤ 70 a UTC day (dry-run listing). */
  laterBatches: Recipient[][];
}

export async function planRun(args: { db: RawDb; campaign: Campaign; suppress: Set<string>; pepper?: string; cursor: Cursor; limit: number; scope?: readonly string[] }): Promise<Plan> {
  const all = await listRecipients(args.db, args.scope);
  const sent = new Set(args.cursor.sentIds);
  if (args.suppress.size > 0 && !args.pepper) throw new AnnounceError("HASH_PEPPER is needed to match the suppression list (it is not empty)");
  let suppressed = 0;
  let alreadySent = 0;
  const remaining: Recipient[] = [];
  for (const r of all) {
    if (args.suppress.size > 0 && args.suppress.has(trialLedgerEmailHash(r.email, args.pepper))) {
      suppressed++;
      continue;
    }
    if (sent.has(r.id)) {
      alreadySent++;
      continue;
    }
    remaining.push(r);
  }
  const budget = await budgetLeft(args.db);
  const size = Math.min(args.limit, budget.left);
  const batch = remaining.slice(0, size);
  const laterBatches: Recipient[][] = [];
  for (let i = size; i < remaining.length; i += PER_RUN_MAX) laterBatches.push(remaining.slice(i, i + PER_RUN_MAX));
  return { recipients: all.length, suppressed, alreadySent, remaining, budget, batch, laterBatches };
}

export interface SendDepsLite {
  send: (m: { to: string; subject: string; text: string; replyTo: string }) => Promise<SendResult>;
  wait: (ms: number) => Promise<void>;
}

export interface SendOutcome {
  sent: number;
  failed: number;
  stoppedBy: StopReason;
  failures: { id: string; code: string }[];
}

/** Sends the batch: one budget reservation per email, the cursor written after every delivered one. */
export async function sendBatch(args: {
  db: RawDb;
  campaign: Campaign;
  template: Template;
  values: Omit<Record<Placeholder, string>, "name">;
  batch: readonly Recipient[];
  cursor: Cursor;
  cursorFile: string;
  deps: SendDepsLite;
  log: (line: string) => void;
}): Promise<SendOutcome> {
  const out: SendOutcome = { sent: 0, failed: 0, stoppedBy: "done", failures: [] };
  let consecutive = 0;
  for (let i = 0; i < args.batch.length; i++) {
    const r = args.batch[i]!;
    if (!(await reserveOne(args.db))) {
      out.stoppedBy = "budget";
      args.log("the email budget for today is used up: stopping (the next run resumes after the last sent id)");
      break;
    }
    const { subject, text } = render(args.template, { ...args.values, name: greetingName(r.name) });
    const res = await args.deps.send({ to: r.email, subject, text, replyTo: REPLY_TO });
    if (res.ok) {
      consecutive = 0;
      out.sent++;
      args.cursor.sentIds.push(r.id);
      args.cursor.lastSentId = r.id;
      args.cursor.updatedAt = new Date().toISOString();
      writeCursor(args.cursorFile, args.cursor);
    } else {
      consecutive++;
      out.failed++;
      out.failures.push({ id: r.id, code: res.code });
      args.log(`  failed user ${r.id}: ${res.code}`);
      if (consecutive >= MAX_CONSECUTIVE_FAILURES) {
        out.stoppedBy = "failures";
        args.log(`${MAX_CONSECUTIVE_FAILURES} failures in a row: stopping`);
        break;
      }
    }
    if (i < args.batch.length - 1) await args.deps.wait(SEND_GAP_MS);
  }
  return out;
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Io {
  out(line: string): void;
  err(line: string): void;
  ask?(prompt: string): Promise<string>;
}
const processIo: Io = { out: (l) => process.stdout.write(`${l}\n`), err: (l) => process.stderr.write(`${l}\n`) };

export interface Deps {
  env?: Record<string, string | undefined>;
  io?: Io;
  argvForGuard?: readonly string[];
  openDb?: () => Promise<{ db: RawDb; close: () => Promise<void> }>;
  fetchImpl?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
  scope?: readonly string[];
  suppressText?: string;
  readStdin?: () => Promise<string>;
}

function opt(args: readonly string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new AnnounceError(`${name} needs a value`);
  return v;
}

const USAGE = `usage: announce.ts --campaign a|b [--date <launch date text>] [--limit <1..70>] [--cursor <file>] [--send [--yes]] [--show-emails] [--i-am-in-the-window]
       announce.ts hash            (reads one address on stdin, prints its suppression hash; HASH_PEPPER)`;

async function ttyAsk(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) throw new AnnounceError("the confirmation needs a terminal (or --yes)");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(prompt);
  } finally {
    rl.close();
  }
}

async function stdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function defaultOpenDb(env: Record<string, string | undefined>, argv: readonly string[], io: Io): Promise<{ db: RawDb; close: () => Promise<void> }> {
  const url = env.DIRECT_URL || env.DATABASE_URL;
  const g = assertDbTargetAllowed(url, { env, argv, label: "DATABASE_URL", lists: ["LAUNCH_ALLOWED_HOSTS"] });
  const { createPrismaClient } = await import("@repo/db");
  const db = createPrismaClient({ datasourceUrl: url! });
  io.out(`database ${g.host} (${g.kind})`);
  return { db, close: () => db.$disconnect() };
}

export async function main(argv: readonly string[], deps: Deps = {}): Promise<number> {
  const env = deps.env ?? process.env;
  const io = deps.io ?? processIo;
  try {
    if (argv[0] === "hash") {
      const email = (await (deps.readStdin ?? stdinText)()).trim();
      if (!email.includes("@")) throw new AnnounceError("hash reads one email address on stdin");
      io.out(trialLedgerEmailHash(email, env.HASH_PEPPER));
      return 0;
    }
    const known = new Set(["--campaign", "--date", "--limit", "--cursor", "--send", "--yes", "--show-emails", "--i-am-in-the-window"]);
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (!known.has(a)) throw new AnnounceError(`unknown argument ${a}\n${USAGE}`);
      if (["--campaign", "--date", "--limit", "--cursor"].includes(a)) i++;
    }
    const campaign = opt(argv, "--campaign");
    if (campaign !== "a" && campaign !== "b") throw new AnnounceError(`--campaign a|b is required\n${USAGE}`);
    const date = opt(argv, "--date");
    if (campaign === "a" && !date) throw new AnnounceError('campaign a needs --date "<the launch day, as readers see it>"');
    if (date !== undefined && (date.length > 60 || /[\r\n]/.test(date))) throw new AnnounceError("--date must be one short line");
    const limit = opt(argv, "--limit") === undefined ? PER_RUN_MAX : Number(opt(argv, "--limit"));
    if (!Number.isInteger(limit) || limit < 1 || limit > PER_RUN_MAX) throw new AnnounceError(`--limit takes 1..${PER_RUN_MAX}`);
    const cursorFile = path.resolve(REPO_ROOT, opt(argv, "--cursor") ?? `launch/reports/announce-${campaign}.json`);
    const showEmails = argv.includes("--show-emails");
    const template = loadTemplate(campaign);
    const values = {
      launchDate: date ?? "",
      siteUrl: SITE_URL,
      privacyUrl: `${SITE_URL}/privacy`,
      connectUrl: `${SITE_URL}/settings/connected`,
    };
    // The transport: P11's sender. Without its key (or its from address) every run is a dry run.
    const wantsSend = argv.includes("--send");
    const transportReady = Boolean(env.RESEND_API_KEY) && Boolean(env.EMAIL_FROM);
    const live = wantsSend && transportReady;
    const suppress = parseSuppression(deps.suppressText ?? readFileSync(path.join(REPO_ROOT, SUPPRESS_FILE), "utf8"));

    const { db, close } = await (deps.openDb ?? (() => defaultOpenDb(env, deps.argvForGuard ?? process.argv, io)))();
    try {
      const cursor = readCursor(cursorFile, campaign);
      const plan = await planRun({ db, campaign, suppress, pepper: env.HASH_PEPPER, cursor, limit, scope: deps.scope });
      const show = (r: Recipient) => `  ${r.id.padStart(6)}  ${r.member ? "member " : "account"}  ${showEmails ? r.email : maskEmail(r.email)}`;
      io.out(`campaign ${campaign}: ${plan.recipients} recipients, ${plan.suppressed} suppressed, ${plan.alreadySent} already sent, ${plan.remaining.length} remaining`);
      io.out(`budget: ${plan.budget.left} bulk send(s) left today (today's total ${plan.budget.todayTotal}, month ${plan.budget.monthTotal}); this run: ${plan.batch.length} (limit ${limit})`);
      const preview = render(template, { ...values, name: "there" });
      io.out(`subject: ${preview.subject}`);
      io.out(`batch 1 (this run${plan.batch.length < Math.min(limit, plan.remaining.length) ? ", cut by today's budget" : ""}): ${plan.batch.length}`);
      for (const r of plan.batch) io.out(show(r));
      plan.laterBatches.forEach((b, i) => {
        io.out(`batch ${i + 2} (a later run, one per UTC day): ${b.length}`);
        for (const r of b) io.out(show(r));
      });
      if (!live) {
        const why = !wantsSend ? "dry run (pass --send to send)" : "dry run: RESEND_API_KEY or EMAIL_FROM is blank, so nothing can be sent";
        io.out(`${why}; nothing was sent, reserved or written`);
        return 0;
      }
      if (plan.batch.length === 0) {
        io.out(plan.remaining.length === 0 ? "nothing left to send" : "the budget admits nothing today; run again tomorrow (UTC)");
        return 0;
      }
      const line = `send ${plan.batch.length} launch emails (campaign ${campaign})`;
      if (!argv.includes("--yes")) {
        const typed = (await (io.ask ?? ttyAsk)(`Type exactly "${line}" to continue: `)).trim();
        if (typed !== line) throw new AnnounceError("confirmation not given: nothing was sent");
      }
      const result = await sendBatch({
        db,
        campaign,
        template,
        values,
        batch: plan.batch,
        cursor,
        cursorFile,
        deps: {
          send: (m) => sendEmail(m, { env, ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}) }),
          wait: deps.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
        },
        log: (l) => io.out(l),
      });
      const stoppedBy: StopReason = result.stoppedBy === "done" && plan.batch.length < plan.remaining.length ? (plan.batch.length < plan.budget.left ? "run_limit" : "budget") : result.stoppedBy;
      cursor.runs.push({ at: new Date().toISOString(), sent: result.sent, failed: result.failed, stoppedBy });
      writeCursor(cursorFile, cursor);
      io.out(`sent ${result.sent}, failed ${result.failed}, stopped: ${stoppedBy}; cursor → ${path.relative(REPO_ROOT, cursorFile) || cursorFile}`);
      return result.stoppedBy === "failures" ? 1 : 0;
    } finally {
      await close();
    }
  } catch (err) {
    if (err instanceof AnnounceError || err instanceof LaunchGuardError) {
      io.err(`announce: ${err.message}`);
      return 2;
    }
    io.err(`announce: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

const isEntry = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(`announce failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
