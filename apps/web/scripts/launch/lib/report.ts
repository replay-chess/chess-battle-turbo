/**
 * Launch reports and prompts (phase-13 plan §8.5 step 8, §11.4; P13-D2).
 *
 * Reports are JSON files `launch/reports/<label>.json` (or `--report-dir`) holding counts, booleans, digests' pass/fail,
 * table names, step ids and timings — NEVER a row value (no email, name, id, handle, referenceId or URL).
 * `assertNoRowValues` enforces that before anything is written: strings are allowed only for keys on an allow-list
 * and must match a safe shape. The console may name referenceIds (opaque ids the operator needs to act on); reports
 * may not.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { REPO_ROOT } from "./variant";

export const DEFAULT_REPORT_DIR = path.join(REPO_ROOT, "launch/reports");

/** Keys whose string values are allowed in a report (labels, names of tables/steps/checks, enums, ISO times). */
const STRING_KEYS = new Set([
  "label",
  "at",
  "stage",
  "mode",
  "variant",
  "sourceProject",
  "targetBranch",
  "source",
  "target",
  "status",
  "step",
  "id",
  "phase",
  "reason",
  "detail",
  "kind",
  "tool",
  "provider",
  "check",
  "table",
  "column",
  "field",
  "constraint",
  "result",
  "startedAt",
  "finishedAt",
  "command",
  "failures",
  "sequencesBehind",
  // verify-counts --mode drill: how a growing table's source side was counted, and the rule applied (fixed enums)
  "basis",
  "rule",
  "dumpedAt",
]);

/** A string a report may carry: short, no `@`, no URL, no whitespace runs that could hold prose copied from a row. */
const SAFE_STRING = /^[A-Za-z0-9_.:\-+/ ,()=>#%]{0,200}$/;

export class ReportValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportValueError";
  }
}

/** Throws when the value holds anything that could be a row value (see the header). Arrays of table/step names are fine. */
export function assertNoRowValues(value: unknown, at = "report", parentKey = ""): void {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ReportValueError(`${at}: non-finite number`);
    return;
  }
  if (typeof value === "string") {
    const key = parentKey.replace(/\[\d+\]$/, "");
    const allowed = STRING_KEYS.has(key) || /(Tables|tables|steps|checks|names|fields|columns|constraints|labels|warnings|notes)$/.test(key);
    if (!allowed) throw new ReportValueError(`${at}: a string under "${key}" is not allowed in a report`);
    if (!SAFE_STRING.test(value) || /@|:\/\//.test(value)) throw new ReportValueError(`${at}: string value has an unsafe shape`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoRowValues(v, `${at}[${i}]`, `${parentKey}[${i}]`));
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(k)) throw new ReportValueError(`${at}: key ${JSON.stringify(k).slice(0, 40)} has an unsafe shape`);
      // Object keys are table/step/field names: same shape rule as values.
      assertNoRowValues(v, `${at}.${k}`, k);
    }
    return;
  }
  throw new ReportValueError(`${at}: unsupported value type ${typeof value}`);
}

/** Writes `<dir>/<label>.json` after the row-value check; returns the path. */
export function writeReport(label: string, report: Record<string, unknown>, dir: string = DEFAULT_REPORT_DIR): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/.test(label)) throw new ReportValueError(`bad report label ${JSON.stringify(label)}`);
  assertNoRowValues(report);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${label}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  return file;
}

/** Free text (a reason) reduced to the report-safe shape: other characters become spaces, at most 200 characters. */
export function safeText(text: string): string {
  return text
    .replace(/[^A-Za-z0-9_.:\-+/ ,()=>#%]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/@|:\/\//g, " ")
    .trim()
    .slice(0, 200);
}

/** ISO time to the second (reports and logs). */
export function isoNow(d: Date = new Date()): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * The window's confirmation prompt: only the literal answer `yes` proceeds. Without a TTY (a pipe, CI) it answers no:
 * scripted rehearsals pass `--yes` / `--yes-to <step>` on loopback instead.
 */
export async function askYes(question: string, io: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream } = {}): Promise<boolean> {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  if (!io.input && !(process.stdin as { isTTY?: boolean }).isTTY) {
    output.write(`${question}\n(no terminal: answering no)\n`);
    return false;
  }
  const rl = createInterface({ input, output, terminal: false });
  try {
    const answer = await rl.question(question);
    return answer.trim() === "yes";
  } finally {
    rl.close();
  }
}

/** Milliseconds → "1.2 s" / "350 ms" for the console. */
export function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}
