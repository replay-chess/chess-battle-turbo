// The production smoke's only reporter (playwright.prod.config.ts): a list-style log line per test and a reduced JSON
// file, both after the redaction pass of ./redact.ts. It replaces Playwright's `list` and `json` reporters, which print
// and store the raw error messages, call logs (every request header) included. See redact.ts for why.
//
// The JSON (test-results/prod-results.json, the only file CI uploads on failure) holds per test: project, spec file,
// title path, status, outcome and the first lines of the redacted error. No attachments, no stdout, no headers.
// Before it writes the file the reporter re-checks its own output with `leaks()` and, if anything slipped through,
// writes the titles only and prints why (so a new Playwright message format cannot turn into a leak).
import fs from "node:fs";
import path from "node:path";
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestError, TestResult } from "@playwright/test/reporter";
import { leaks, redactText, secretsFromEnv } from "./redact";

export const RESULTS_FILE = "test-results/prod-results.json";
const MAX_ERROR_LINES = 12;

export interface SafeTestRow {
  project: string;
  file: string;
  title: string;
  status: TestResult["status"];
  outcome: ReturnType<TestCase["outcome"]>;
  retry: number;
  durationMs: number;
  error: string | null;
}

export interface SafeResults {
  version: 1;
  status: FullResult["status"] | "unknown";
  tests: SafeTestRow[];
  errors: string[];
  redactionFallback?: string;
}

type Options = { outputFile?: string; env?: Record<string, string | undefined>; write?: (line: string) => void };

export default class SafeReporter implements Reporter {
  private readonly secrets: string[];
  private readonly outputFile: string;
  private readonly write: (line: string) => void;
  private rootDir = process.cwd();
  private readonly rows = new Map<string, SafeTestRow>();
  private readonly errors: string[] = [];

  constructor(options: Options = {}) {
    this.secrets = secretsFromEnv(options.env ?? process.env);
    this.outputFile = options.outputFile ?? RESULTS_FILE;
    this.write = options.write ?? ((line) => process.stdout.write(`${line}\n`));
  }

  printsToStdio(): boolean {
    return true;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.rootDir = config.rootDir;
    this.write(`Running ${suite.allTests().length} test(s) (redacted output: no headers, cookies or call logs)`);
  }

  onStdOut(chunk: string | Buffer): void {
    this.write(this.clean(String(chunk)).replace(/\n$/, ""));
  }

  onStdErr(chunk: string | Buffer): void {
    this.write(this.clean(String(chunk)).replace(/\n$/, ""));
  }

  onError(error: TestError): void {
    const msg = this.errorText([error]);
    this.errors.push(msg);
    this.write(`ERROR ${msg}`);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const project = test.parent.project()?.name ?? "";
    // titlePath: ["", project, file, ...describes, title]; project and file have their own fields.
    const title = test.titlePath().slice(3).filter(Boolean).join(" › ");
    const file = path.relative(this.rootDir, test.location.file);
    const error = result.errors.length > 0 ? this.errorText(result.errors) : null;
    // One row per test (the last attempt wins; `retry` says which it was).
    this.rows.set(test.id, {
      project,
      file,
      title,
      status: result.status,
      outcome: test.outcome(),
      retry: result.retry,
      durationMs: result.duration,
      error,
    });
    const mark = result.status === "passed" ? "ok  " : result.status === "skipped" ? "skip" : "FAIL";
    const retry = result.retry > 0 ? ` (retry #${result.retry})` : "";
    this.write(`${mark} [${project}] › ${file}:${test.location.line} › ${title}${retry} (${result.duration} ms)`);
    if (error) for (const line of error.split("\n")) this.write(`       ${line}`);
  }

  onEnd(result: FullResult): void {
    const out = this.results(result.status);
    fs.mkdirSync(path.dirname(path.resolve(this.outputFile)), { recursive: true });
    fs.writeFileSync(this.outputFile, `${JSON.stringify(out, null, 2)}\n`);
    const by = (o: string) => out.tests.filter((t) => t.outcome === o).length;
    this.write(
      `${by("expected")} passed, ${by("unexpected")} failed, ${by("flaky")} flaky, ${by("skipped")} skipped · ${result.status}` +
        (out.redactionFallback ? ` · ${out.redactionFallback}` : ""),
    );
  }

  /** The reduced results, re-checked; on any residual leak, the error texts are dropped. */
  results(status: SafeResults["status"]): SafeResults {
    const out: SafeResults = { version: 1, status, tests: [...this.rows.values()], errors: [...this.errors] };
    const why = leaks(JSON.stringify(out), this.secrets);
    if (!why) return out;
    return {
      ...out,
      tests: out.tests.map((t) => ({ ...t, error: t.error ? "(error text withheld)" : null })),
      errors: out.errors.map(() => "(error text withheld)"),
      redactionFallback: `error texts withheld: the redacted output still carried ${why}`,
    };
  }

  private clean(text: string): string {
    // eslint-disable-next-line no-control-regex -- strips the ANSI colours of expect() messages
    return redactText(text.replace(/\u001b\[[0-9;]*m/g, ""), this.secrets);
  }

  private errorText(errors: readonly TestError[]): string {
    return errors
      .map((e) => this.clean(e.message ?? e.value ?? "error").split("\n").slice(0, MAX_ERROR_LINES).join("\n"))
      .join("\n---\n");
  }
}
